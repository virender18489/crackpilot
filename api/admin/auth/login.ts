import type { IncomingMessage, ServerResponse } from "http";
import {
  buildAdminSetCookieHeader,
  signAdminSessionToken,
  verifyAdminCredentials,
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

  let body: { identifier?: string; email?: string; password?: string } = {};
  try {
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const hdr = String(req.headers["x-requested-with"] || "").trim();
  if (hdr !== "CrackpilotAdmin") {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "Missing required CSRF header." }));
    return;
  }

  const verified = verifyAdminCredentials(
    String(body.identifier || body.email || ""),
    String(body.password || "")
  );

  if (!verified.valid) {
    res.statusCode = 401;
    res.end(
      JSON.stringify({ error: "Invalid Super-Admin email/username or password." })
    );
    return;
  }

  const sessionToken = signAdminSessionToken(verified.subject);
  res.setHeader("Set-Cookie", buildAdminSetCookieHeader(sessionToken));
  res.statusCode = 200;
  res.end(
    JSON.stringify({ ok: true, authenticated: true, subject: verified.subject })
  );
}
