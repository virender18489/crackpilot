import type { IncomingMessage, ServerResponse } from "http";
import {
  buildAdminSetCookieHeader,
  claimFirstRunAdmin,
  signAdminSessionToken,
} from "../../../server/adminStore.ts";
import { applyAdminCors, readAdminJsonBody } from "../_auth.ts";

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

  const hdr = String(req.headers["x-requested-with"] || "").trim();
  if (hdr !== "CrackpilotAdmin") {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "Missing required CSRF header." }));
    return;
  }

  let body: { identifier?: string; email?: string; password?: string } = {};
  try {
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const claim = claimFirstRunAdmin({
    identifier: String(body.identifier || body.email || ""),
    password: String(body.password || ""),
  });
  if (!claim.ok) {
    res.statusCode = claim.status;
    res.end(JSON.stringify({ error: claim.error }));
    return;
  }

  const jwt = signAdminSessionToken(claim.email);
  res.setHeader("Set-Cookie", buildAdminSetCookieHeader(jwt));
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true, authenticated: true, subject: claim.email }));
}
