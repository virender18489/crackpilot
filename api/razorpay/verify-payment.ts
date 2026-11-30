import crypto from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  creditPurchasedPlan,
} from "../../server/adminStore.ts";
import {
  listBillingInvoices,
  verifyServerRazorpayPayment,
} from "../../server/workspaceDataStore.ts";
import {
  isFirebaseConfigured,
  upsertFirestoreUser,
} from "../_firebase.ts";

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
    const verification = verifyServerRazorpayPayment({
      razorpay_order_id: String(body.razorpay_order_id || ""),
      razorpay_payment_id: String(body.razorpay_payment_id || ""),
      razorpay_signature: String(body.razorpay_signature || ""),
      token: typeof body.token === "string" ? body.token : undefined,
      email: typeof body.email === "string" ? body.email : undefined,
    });

    if (!verification.ok) {
      res.statusCode = verification.status;
      res.end(JSON.stringify({ ok: false, error: verification.error }));
      return;
    }

    const { order, invoice } = verification;
    const targetToken =
      (typeof body.token === "string" ? body.token.trim() : "") ||
      order.token ||
      `CP-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    const credited = creditPurchasedPlan({
      token: targetToken,
      minutes: order.durationMinutes,
      captures: order.captureQuota,
      email: typeof body.email === "string" ? body.email : order.email,
    });
    if (isFirebaseConfigured()) {
      await upsertFirestoreUser(credited);
    }
    const quota = buildQuotaSnapshot(credited);

    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        verified: true,
        token: {
          token: credited.token,
          createdAt: credited.createdAt,
          authenticated: false,
          sessionActive: false,
          quota,
        },
        quota,
        invoice,
        invoices: listBillingInvoices(),
      })
    );
  } catch (err) {
    res.statusCode = 500;
    res.end(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : "Could not verify payment.",
      })
    );
  }
}
