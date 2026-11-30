import type { IncomingMessage, ServerResponse } from "http";
import { deleteAccountByToken } from "../../../server/adminStore.ts";
import { deleteFirestoreUser, isFirebaseConfigured } from "../../_firebase.ts";
import { applyAdminCors, requireVercelAdmin } from "../_auth.ts";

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

  if (req.method !== "DELETE") {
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

  if (isFirebaseConfigured()) {
    const deleted = await deleteFirestoreUser(targetToken);
    if (!deleted) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Account token not found." }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const deleted = deleteAccountByToken(targetToken);
  if (!deleted) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Account token not found." }));
    return;
  }
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true }));
}
