import type { IncomingMessage, ServerResponse } from "http";
import { buildAdminClearCookieHeader } from "../../../server/adminStore.ts";
import { applyAdminCors } from "../_auth.ts";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (applyAdminCors(req, res)) return;
  res.setHeader("Set-Cookie", buildAdminClearCookieHeader());
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true }));
}
