import type { IncomingMessage, ServerResponse } from "http";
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

  let body: { token?: string } = {};
  try {
    body = await readJsonBody(req);
  } catch {
    body = {};
  }

  const submitted = (body.token || "").trim();
  if (submitted && isFirebaseConfigured()) {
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
        profile: verified.targetProfile || undefined,
      })
    );
    return;
  }

  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      token: {
        token: submitted,
        createdAt: new Date().toISOString(),
        authenticated: true,
        sessionActive: true,
      },
    })
  );
}
