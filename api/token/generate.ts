import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  registerRegularToken,
} from "../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  generateCrackpilotTokenId,
  isFirebaseConfigured,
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

  let body: {
    name?: string;
    email?: string;
    minutes?: number;
    promptLimit?: number;
    targetProfile?: import("../../src/types.ts").TargetProfile | null;
  } = {};
  try {
    body = await readJsonBody(req);
  } catch {
    body = {};
  }

  const rawToken = generateCrackpilotTokenId();
  const label = (body.name || "Candidate Session").trim();
  const email = (body.email || "").trim().toLowerCase();
  const minutes = Number(body.minutes) > 0 ? Number(body.minutes) : 240;
  const promptLimit = Number(body.promptLimit) > 0 ? Number(body.promptLimit) : 80;

  if (isFirebaseConfigured()) {
    const acc = await createFirestoreAdminUser({
      token: rawToken,
      label,
      email,
      accountType: "REGULAR",
      planType: "Starter",
      paymentStatus: "Pending",
      minutes,
      captureLimit: promptLimit,
      promptLimit,
      expiryHours: 48,
      targetProfile: body.targetProfile ?? null,
    });
    if (acc) {
      const quota = buildFirestoreQuotaSnapshot(acc, true);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          token: {
            token: acc.token,
            createdAt: acc.createdAt,
            expiresAt: acc.expiresAt,
            authenticated: false,
            sessionActive: false,
            quota,
          },
        })
      );
      return;
    }
  }

  const fallbackAcc = registerRegularToken({
    token: rawToken,
    label,
    email,
    minutes,
    captureLimit: promptLimit,
    promptLimit,
  });
  const quota = buildQuotaSnapshot(fallbackAcc);
  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      token: {
        token: fallbackAcc.token,
        createdAt: fallbackAcc.createdAt,
        expiresAt: fallbackAcc.expiresAt,
        authenticated: false,
        sessionActive: false,
        quota,
      },
    })
  );
}
