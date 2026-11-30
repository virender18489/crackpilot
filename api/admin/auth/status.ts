import type { IncomingMessage, ServerResponse } from "http";
import { getAdminAuthConfigStatus } from "../../../server/adminStore.ts";
import { applyAdminCors, checkVercelAdminSession } from "../_auth.ts";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (applyAdminCors(req, res)) return;
  const config = getAdminAuthConfigStatus();
  const session = checkVercelAdminSession(req);
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      authenticated: session.authenticated,
      subject: session.subject,
      ...config,
    })
  );
}
