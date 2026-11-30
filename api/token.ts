import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  consumeAccountUsage,
  findAccountByToken,
  registerRegularToken,
} from "../server/adminStore.ts";
import type { TargetProfile } from "../src/types.ts";
import {
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  generateCrackpilotTokenId,
  getFirestoreUserRecord,
  isFirebaseConfigured,
  syncFirestoreRemainingSeconds,
  verifyFirestoreToken,
} from "./_firebase.ts";

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object" && !Buffer.isBuffer(existing)) {
    return existing as T;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

function resolveAction(req: IncomingMessage): { url: URL; action: string } {
  const url = new URL(req.url || "/api/token", "http://localhost");
  const fromQuery = (url.searchParams.get("__path") || "").trim();
  const raw = fromQuery
    ? fromQuery
    : url.pathname.replace(/^\/api\/token\/?/, "");
  const action = raw.split("/").filter(Boolean)[0] || "";
  return { url, action };
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const { url, action } = resolveAction(req);
  const method = (req.method || "GET").toUpperCase();

  // POST /api/token/generate
  if (action === "generate" && method === "POST") {
    let body: {
      name?: string;
      email?: string;
      minutes?: number;
      promptLimit?: number;
      targetProfile?: TargetProfile | null;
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
    const promptLimit =
      Number(body.promptLimit) > 0 ? Number(body.promptLimit) : 80;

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
            source: "firebase",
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
    return;
  }

  // POST /api/token/verify
  if (action === "verify" && method === "POST") {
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
      res.end(
        JSON.stringify({ error: "Please paste your generated CP-... token." })
      );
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
          source: "firebase",
        })
      );
      return;
    }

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
    return;
  }

  // GET /api/token/quota
  if (action === "quota" && method === "GET") {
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
          source: "firebase",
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
    return;
  }

  // POST /api/token/consume
  if (action === "consume" && method === "POST") {
    let body: { token?: string; elapsedSeconds?: number } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON payload." }));
      return;
    }

    const token = (body.token || "").trim();
    const elapsedSeconds =
      typeof body.elapsedSeconds === "number" ? body.elapsedSeconds : 0;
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
      res.end(JSON.stringify({ ok: true, quota, source: "firebase" }));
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
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Token endpoint not found." }));
}
