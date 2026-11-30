import type { IncomingMessage, ServerResponse } from "http";
import { consumeAccountUsage } from "../../server/adminStore.ts";
import {
  isFirebaseConfigured,
  syncFirestoreRemainingSeconds,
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

  let body: { token?: string; elapsedSeconds?: number } = {};
  try {
    body = await readJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const token = (body.token || "").trim();
  const elapsedSeconds = typeof body.elapsedSeconds === "number" ? body.elapsedSeconds : 0;
  if (!token) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Missing token." }));
    return;
  }

  if (isFirebaseConfigured()) {
    const quota = await syncFirestoreRemainingSeconds(token, elapsedSeconds);
    if (!quota) {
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
    res.end(JSON.stringify({ ok: true, quota }));
    return;
  }

  const updated = consumeAccountUsage(token, { elapsedSeconds });
  if (!updated) {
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
  res.end(JSON.stringify({ ok: true, quota: updated }));
}
