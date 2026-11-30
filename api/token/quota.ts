import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  findAccountByToken,
} from "../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  getFirestoreUserRecord,
  isFirebaseConfigured,
} from "../_firebase.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  const token = (url.searchParams.get("token") || "").trim();
  if (!token) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "No token provided." }));
    return;
  }

  if (isFirebaseConfigured()) {
    const found = await getFirestoreUserRecord(token);
    if (!found) {
      res.statusCode = 404;
      res.end(
        JSON.stringify({
          error: "This token has been revoked or deleted by the administrator.",
          revoked: true,
        })
      );
      return;
    }
    const quota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        quota,
        profile: found.targetProfile || undefined,
      })
    );
    return;
  }

  const acc = findAccountByToken(token);
  if (!acc) {
    res.statusCode = 404;
    res.end(
      JSON.stringify({
        error: "This token has been revoked or deleted by the administrator.",
        revoked: true,
      })
    );
    return;
  }
  res.statusCode = 200;
  res.end(JSON.stringify({ ok: true, quota: buildQuotaSnapshot(acc) }));
}
