import type { IncomingMessage, ServerResponse } from "http";
import {
  adjustAccountQuotas,
  buildQuotaSnapshot,
} from "../../../../server/adminStore.ts";
import {
  adjustFirestoreUserQuotas,
  buildFirestoreQuotaSnapshot,
  isFirebaseConfigured,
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

  if (req.method !== "POST") {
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

  let body: {
    deltaMinutes?: number;
    deltaCaptures?: number;
    deltaPrompts?: number;
    resetUsed?: boolean;
    extendExpiryHours?: number;
  } = {};
  try {
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const opts = {
    deltaMinutes:
      typeof body.deltaMinutes === "number" ? body.deltaMinutes : undefined,
    deltaCaptures:
      typeof body.deltaCaptures === "number" ? body.deltaCaptures : undefined,
    deltaPrompts:
      typeof body.deltaPrompts === "number" ? body.deltaPrompts : undefined,
    resetUsed: Boolean(body.resetUsed),
    extendExpiryHours:
      typeof body.extendExpiryHours === "number"
        ? body.extendExpiryHours
        : undefined,
  };

  if (isFirebaseConfigured()) {
    const updated = await adjustFirestoreUserQuotas(targetToken, opts);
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

  const updated = adjustAccountQuotas(targetToken, opts);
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
