import type { IncomingMessage, ServerResponse } from "http";
import {
  getAdminCookieName,
  parseCookieHeader,
  verifyAdminSessionToken,
} from "../../server/adminStore.ts";

export function applyAdminCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PATCH,DELETE,OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type,Authorization,X-Requested-With"
  );
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

export async function readAdminJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object") return existing as T;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

export function checkVercelAdminSession(req: IncomingMessage): {
  authenticated: boolean;
  subject: string | null;
} {
  const cookies = parseCookieHeader(req.headers.cookie);
  const rawCookie = cookies[getAdminCookieName()];
  const verified = verifyAdminSessionToken(rawCookie);
  if (verified.valid) {
    return { authenticated: true, subject: verified.subject };
  }
  return { authenticated: false, subject: null };
}

export function requireVercelAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  checkCsrf = false
): string | null {
  const session = checkVercelAdminSession(req);
  if (!session.authenticated || !session.subject) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "Admin authentication required." }));
    return null;
  }
  if (checkCsrf) {
    const hdr = String(req.headers["x-requested-with"] || "").trim();
    if (hdr !== "CrackpilotAdmin") {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: "Missing required CSRF header." }));
      return null;
    }
  }
  return session.subject;
}
