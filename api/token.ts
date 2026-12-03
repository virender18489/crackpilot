import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  consumeAccountUsage,
  findAccountByToken,
  registerRegularToken,
  type PlanTier,
  type PlanType,
} from "../server/adminStore.ts";
import {
  FREE_TRIAL_MAX_CAPTURES,
  FREE_TRIAL_MAX_QUESTIONS,
  FREE_TRIAL_MINUTES,
  FREE_TRIAL_SECONDS,
  getOrInitUserTrialCredits,
} from "../server/trialCreditsStore.ts";
import {
  appLog,
  applySecurityHeaders,
  checkRateLimit,
  getClientIpFromReq,
} from "../server/securityOps.ts";
import {
  extractAppVersionFromRequest,
  getLatestSoftwareRelease,
  recordClientAppVersionState,
} from "../server/releaseService.ts";
import type { TargetProfile } from "../src/types.ts";
import {
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  generateCrackpilotTokenId,
  getFirestoreUserRecord,
  isFirebaseConfigured,
  syncFirestoreRemainingSeconds,
  syncFirestoreUserToken,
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
  applySecurityHeaders(req, res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Crackpilot-Version");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const { url, action } = resolveAction(req);
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIpFromReq(req);

  if (method === "POST") {
    const rl = checkRateLimit({ key: `token-post:${ip}`, limit: 40, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      appLog("warn", "security", "Token API rate limit exceeded", { ip, action });
      res.statusCode = 429;
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.end(JSON.stringify({ ok: false, error: "Too many token requests. Please wait." }));
      return;
    }
  }

  // POST /api/token/sync — Upsert CP-... token into Firestore `users/{token}` without resetting existing usage
  if (action === "sync" && method === "POST") {
    let body: {
      token?: string;
      email?: string;
      phone?: string;
      userName?: string;
      name?: string;
      plan?: string;
      planTier?: PlanTier;
      remainingSeconds?: number;
      promptLimit?: number;
      screenshotLimit?: number;
      captureLimit?: number;
      targetProfile?: TargetProfile | null;
      appVersion?: string;
    } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
      return;
    }

    const cleanToken = (body.token || "").trim().toUpperCase();
    if (!cleanToken) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Missing token." }));
      return;
    }

    const email = (body.email || "").trim().toLowerCase();
    const phone = (body.phone || "").trim().slice(0, 40);
    const userName = (body.userName || body.name || "Candidate Session").trim();
    const appVersion = extractAppVersionFromRequest(req, body);
    if (appVersion) {
      await recordClientAppVersionState({
        role: "user",
        email: email || undefined,
        token: cleanToken,
        appVersion,
      });
    }

    if (isFirebaseConfigured()) {
      const existingFb = await getFirestoreUserRecord(cleanToken);
      const userCredits = email ? getOrInitUserTrialCredits(email) : null;
      // Never allow untrusted client payloads to mint Pro/unlimited quotas via /api/token/sync
      const synced = await syncFirestoreUserToken({
        token: cleanToken,
        email,
        phone,
        userName,
        plan: existingFb?.account.planType || "Free Trial",
        planTier:
          existingFb?.account.planTier ||
          (userCredits?.planTier === "pro" ? "pro" : "free_trial"),
        remainingSeconds:
          existingFb?.account.remainingSeconds ??
          Math.min(FREE_TRIAL_SECONDS, userCredits?.remainingSeconds ?? FREE_TRIAL_SECONDS),
        promptLimit:
          existingFb?.account.promptLimit ??
          Math.min(FREE_TRIAL_MAX_QUESTIONS, userCredits?.maxQuestions ?? FREE_TRIAL_MAX_QUESTIONS),
        screenshotLimit:
          existingFb?.account.captureLimit ??
          Math.min(FREE_TRIAL_MAX_CAPTURES, userCredits?.maxCaptures ?? FREE_TRIAL_MAX_CAPTURES),
        targetProfile: body.targetProfile ?? null,
      });
      if (synced) {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            existed: synced.existed,
            source: "firebase",
            token: {
              token: synced.account.token,
              createdAt: synced.account.createdAt,
              expiresAt: synced.account.expiresAt,
              authenticated: false,
              sessionActive: false,
              quota: synced.quota,
            },
            remainingSeconds: synced.quota.remainingSeconds,
            promptsUsed: synced.quota.promptsUsed,
            promptLimit: synced.quota.promptLimit,
            capturesUsed: synced.quota.capturesUsed,
            captureLimit: synced.quota.captureLimit,
            isActive: synced.isActive,
            quota: synced.quota,
          })
        );
        return;
      }
    }

    // Local store fallback (never resets existing usage if token already exists)
    const existing = findAccountByToken(cleanToken);
    if (existing) {
      const quota = buildQuotaSnapshot(existing);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          existed: true,
          source: "local",
          token: {
            token: existing.token,
            createdAt: existing.createdAt,
            expiresAt: existing.expiresAt,
            authenticated: false,
            sessionActive: false,
            quota,
          },
          remainingSeconds: quota.remainingSeconds,
          promptsUsed: quota.promptsUsed,
          promptLimit: quota.promptLimit,
          capturesUsed: quota.capturesUsed,
          captureLimit: quota.captureLimit,
          isActive: existing.status === "Active",
          quota,
        })
      );
      return;
    }

    const userCredits = email ? getOrInitUserTrialCredits(email) : null;
    // Security guard: newly synced tokens default strictly to Free Trial limits unless already upgraded via verified payment/Admin
    const resolvedTier: PlanTier = userCredits?.planTier === "pro" ? "pro" : "free_trial";
    const resolvedPlanType: PlanType =
      resolvedTier === "pro" ? "Pro Plan" : "Free Trial";

    const created = registerRegularToken({
      token: cleanToken,
      label: userName,
      email,
      planTier: resolvedTier,
      planType: resolvedPlanType,
      paymentStatus: resolvedTier === "pro" ? "Paid" : "Pending",
      remainingSeconds: userCredits?.remainingSeconds ?? FREE_TRIAL_SECONDS,
      promptLimit: userCredits?.maxQuestions ?? FREE_TRIAL_MAX_QUESTIONS,
      promptsUsed: userCredits?.usedQuestions ?? 0,
      captureLimit: userCredits?.maxCaptures ?? FREE_TRIAL_MAX_CAPTURES,
      capturesUsed: userCredits?.usedCaptures ?? 0,
      nextRefillAt: userCredits?.nextRefillAt ?? null,
    });
    const quota = buildQuotaSnapshot(created);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        existed: false,
        source: "local",
        token: {
          token: created.token,
          createdAt: created.createdAt,
          expiresAt: created.expiresAt,
          authenticated: false,
          sessionActive: false,
          quota,
        },
        remainingSeconds: quota.remainingSeconds,
        promptsUsed: quota.promptsUsed,
        promptLimit: quota.promptLimit,
        capturesUsed: quota.capturesUsed,
        captureLimit: quota.captureLimit,
        isActive: created.status === "Active",
        quota,
      })
    );
    return;
  }

  // POST /api/token/generate
  if (action === "generate" && method === "POST") {
    let body: {
      name?: string;
      email?: string;
      phone?: string;
      minutes?: number;
      promptLimit?: number;
      captureLimit?: number;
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
    const phone = (body.phone || "").trim().slice(0, 40);
    const userCredits = email ? getOrInitUserTrialCredits(email) : null;
    const isPro = userCredits?.planTier === "pro";
    const minutes =
      Number(body.minutes) > 0
        ? Number(body.minutes)
        : userCredits
          ? userCredits.remainingMinutes
          : FREE_TRIAL_MINUTES;
    const promptLimit =
      Number(body.promptLimit) > 0
        ? Number(body.promptLimit)
        : userCredits
          ? userCredits.maxQuestions
          : FREE_TRIAL_MAX_QUESTIONS;
    const captureLimit =
      Number(body.captureLimit) > 0
        ? Number(body.captureLimit)
        : userCredits
          ? userCredits.maxCaptures
          : FREE_TRIAL_MAX_CAPTURES;

    if (isFirebaseConfigured()) {
      const acc = await createFirestoreAdminUser({
        token: rawToken,
        label,
        email,
        phone,
        accountType: "REGULAR",
        planType: isPro ? "Pro Plan" : "Free Trial",
        paymentStatus: isPro ? "Paid" : "Pending",
        minutes: Math.max(1, minutes),
        captureLimit,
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
      planTier: isPro ? "pro" : "free_trial",
      planType: isPro ? "Pro Plan" : "Free Trial",
      paymentStatus: isPro ? "Paid" : "Pending",
      remainingSeconds: userCredits ? userCredits.remainingSeconds : minutes * 60,
      minutes,
      captureLimit,
      capturesUsed: userCredits?.usedCaptures ?? 0,
      promptLimit,
      promptsUsed: userCredits?.usedQuestions ?? 0,
      nextRefillAt: userCredits?.nextRefillAt ?? null,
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
    let body: { token?: string; appVersion?: string } = {};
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
    const appVersion = extractAppVersionFromRequest(req, body);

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
      if (appVersion) {
        await recordClientAppVersionState({
          role: "user",
          email: verified.account.email,
          token: verified.account.token,
          appVersion,
        });
      }
      const release = await getLatestSoftwareRelease(false);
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
          release,
          installedAppVersion: appVersion ?? undefined,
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
    if (appVersion) {
      await recordClientAppVersionState({
        role: "user",
        email: localAcc.email,
        token: localAcc.token,
        appVersion,
      });
    }
    const release = await getLatestSoftwareRelease(false);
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
        release,
        installedAppVersion: appVersion ?? undefined,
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
    const appVersion = extractAppVersionFromRequest(req);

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
      if (appVersion) {
        await recordClientAppVersionState({
          role: "user",
          email: found.account.email,
          token: found.account.token,
          appVersion,
        });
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
