import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  updateAccountPaymentStatus,
  type PaymentStatus,
} from "../../../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  isFirebaseConfigured,
  updateFirestoreUserPayment,
} from "../../../_firebase.ts";
import {
  applyAdminCors,
  readAdminJsonBody,
  requireVercelAdmin,
} from "../../_auth.ts";

function extractTokenParam(req: IncomingMessage): string {
  const queryToken = (
    req as IncomingMessage & { query?: Record<string, string | string[]> }
  ).query?.token;
  if (typeof queryToken === "string" && queryToken.trim()) {
    return decodeURIComponent(queryToken.trim());
  }
  if (Array.isArray(queryToken) && queryToken[0]) {
    return decodeURIComponent(queryToken[0].trim());
  }
  const url = new URL(req.url || "/", "http://localhost");
  const segments = url.pathname.split("/").filter(Boolean);
  const idx = segments.indexOf("accounts");
  if (idx >= 0 && segments[idx + 1]) {
    return decodeURIComponent(segments[idx + 1].trim());
  }
  return "";
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (applyAdminCors(req, res)) return;

  if (req.method !== "PATCH") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  if (!requireVercelAdmin(req, res, true)) return;

  const targetToken = extractTokenParam(req);
  if (!targetToken) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Account token is required." }));
    return;
  }

  let body: { paymentStatus?: PaymentStatus } = {};
  try {
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  if (body.paymentStatus !== "Paid" && body.paymentStatus !== "Pending") {
    res.statusCode = 400;
    res.end(
      JSON.stringify({ error: "paymentStatus must be Paid or Pending." })
    );
    return;
  }

  if (isFirebaseConfigured()) {
    const updated = await updateFirestoreUserPayment(
      targetToken,
      body.paymentStatus
    );
    if (!updated) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Account token not found." }));
      return;
    }
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        account: updated,
        quota: buildFirestoreQuotaSnapshot(updated, updated.status === "Active"),
      })
    );
    return;
  }

  const updated = updateAccountPaymentStatus(targetToken, body.paymentStatus);
  if (!updated) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Account token not found." }));
    return;
  }
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      account: updated,
      quota: buildQuotaSnapshot(updated),
    })
  );
}
