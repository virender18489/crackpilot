import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  findAccountByToken,
} from "../../server/adminStore.ts";
import {
  isFirebaseConfigured,
  verifyFirestoreToken,
} from "../_firebase.ts";

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object") return existing as T;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  let body: { token?: string } = {};
  try {
    body = await readJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const submitted = (body.token || "").trim();
  if (!submitted) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Please paste your generated CP-... token." }));
    return;
  }

  if (isFirebaseConfigured()) {
    const verified = await verifyFirestoreToken(submitted);
    if (!verified.ok) {
      res.statusCode = verified.status;
      res.end(
        JSON.stringify({
          error: verified.error,
          ...(verified.quota ? { quota: verified.quota } : {}),
        })
      );
      return;
    }

    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        token: {
          token: verified.account.token,
          createdAt: verified.account.createdAt,
          expiresAt: verified.account.expiresAt,
          authenticated: true,
          sessionActive: true,
          quota: verified.quota,
        },
        quota: verified.quota,
        profile: verified.targetProfile || undefined,
      })
    );
    return;
  }

  // Fallback when Firebase env vars are not configured
  const localAcc = findAccountByToken(submitted);
  if (!localAcc) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "Invalid or unknown token." }));
    return;
  }
  const quota = buildQuotaSnapshot(localAcc);
  if (quota.blockedReason) {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: quota.blockedReason, quota }));
    return;
  }
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      token: {
        token: localAcc.token,
        createdAt: localAcc.createdAt,
        expiresAt: localAcc.expiresAt,
        authenticated: true,
        sessionActive: true,
        quota,
      },
      quota,
    })
  );
}
