import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  updateAccountStatus,
  type AccountStatus,
} from "../../../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  isFirebaseConfigured,
  updateFirestoreUserStatus,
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

  let body: { status?: AccountStatus } = {};
  try {
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  if (
    body.status !== "Active" &&
    body.status !== "Suspended" &&
    body.status !== "Expired"
  ) {
    res.statusCode = 400;
    res.end(
      JSON.stringify({ error: "Status must be Active, Suspended, or Expired." })
    );
    return;
  }

  if (isFirebaseConfigured()) {
    const updated = await updateFirestoreUserStatus(targetToken, body.status);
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

  const updated = updateAccountStatus(targetToken, body.status);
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
