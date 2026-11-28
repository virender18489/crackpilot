import type { IncomingMessage, ServerResponse } from "http";
import { createServerRazorpayOrder } from "../../server/workspaceDataStore.ts";

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object" && !Buffer.isBuffer(existing)) {
    return existing as Record<string, unknown>;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: "Method not allowed." }));
    return;
  }

  try {
    const body = await readJsonBody(req);
    const stepIndex = Number(body.stepIndex);
    if (!Number.isFinite(stepIndex) || stepIndex < 0 || stepIndex > 40) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Invalid plan stepIndex (expected 0..40)." }));
      return;
    }

    const created = await createServerRazorpayOrder({
      stepIndex,
      currency: body.currency === "USD" ? "USD" : "INR",
      token: typeof body.token === "string" ? body.token : undefined,
      email: typeof body.email === "string" ? body.email : undefined,
    });

    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        checkoutProvider: created.checkoutProvider,
        keyId: created.keyId,
        orderId: created.order.orderId,
        mode: created.order.mode,
        amount: created.order.amount,
        amountSubunits: created.order.amountSubunits,
        currency: created.order.currency,
        planLabel: created.order.planLabel,
        durationMinutes: created.order.durationMinutes,
        captureQuota: created.order.captureQuota,
        testPaymentHint: created.testPaymentHint,
      })
    );
  } catch (err) {
    res.statusCode = 500;
    res.end(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : "Could not create Razorpay order.",
      })
    );
  }
}
