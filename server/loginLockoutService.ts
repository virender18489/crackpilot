import crypto from "crypto";
import type { IncomingMessage } from "http";
import {
  clearFirestoreAccountLockout,
  getFirestoreAccountLockoutState,
  isFirebaseConfigured,
  saveFirestoreAccountLockoutState,
} from "../api/_firebase.ts";
import { sendSecurityLockoutAlertEmail } from "./emailHelper.ts";
import {
  appLog,
  maskClientIp,
  maskUserAgent,
} from "./securityOps.ts";

export type LockoutAccountScope = "user" | "agent" | "admin";

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const ACCOUNT_LOCKOUT_DURATION_MS = 30 * 60 * 1000; // 30 minutes
export const LOCKED_ACCOUNT_MESSAGE =
  "Account locked after 5 failed password attempts. A security alert & unlock link has been sent to your registered email.";

export interface AccountLockoutRecord {
  scope: LockoutAccountScope;
  identifier: string;
  failedLoginAttempts: number;
  lastFailedLoginAt: number;
  lockedUntil: number;
  unlockTokenHash: string | null;
  unlockTokenExpiresAt: number;
  alertSentForLockUntil: number;
}

const localLockoutStore = new Map<string, AccountLockoutRecord>();

function normalizeIdentifier(identifier: string): string {
  return String(identifier || "").trim().toLowerCase();
}

function storeKey(scope: LockoutAccountScope, identifier: string): string {
  return `${scope}:${normalizeIdentifier(identifier)}`;
}

function hashUnlockToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

export function resolvePublicAppOrigin(req?: IncomingMessage): string {
  const configured = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;

  if (req) {
    const fwdProto = String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      ?.trim();
    const fwdHost = String(
      req.headers["x-forwarded-host"] || req.headers.host || ""
    )
      .split(",")[0]
      ?.trim();
    if (fwdHost) {
      const proto =
        fwdProto ||
        (fwdHost.startsWith("localhost") || fwdHost.startsWith("127.0.0.1")
          ? "http"
          : "https");
      return `${proto}://${fwdHost}`;
    }
  }
  return "https://crackpilot.vercel.app";
}

export function resetLoginLockoutStoreForTest(): void {
  localLockoutStore.clear();
}

async function loadLockoutRecord(
  scope: LockoutAccountScope,
  identifier: string
): Promise<AccountLockoutRecord | null> {
  const cleanId = normalizeIdentifier(identifier);
  if (!cleanId) return null;
  const key = storeKey(scope, cleanId);
  const local = localLockoutStore.get(key) || null;

  if (isFirebaseConfigured()) {
    const remote = await getFirestoreAccountLockoutState(scope, cleanId);
    if (remote) {
      const merged: AccountLockoutRecord = {
        scope,
        identifier: cleanId,
        failedLoginAttempts: Math.max(
          local?.failedLoginAttempts ?? 0,
          remote.failedLoginAttempts ?? 0
        ),
        lastFailedLoginAt: Math.max(
          local?.lastFailedLoginAt ?? 0,
          remote.lastFailedLoginAt ?? 0
        ),
        lockedUntil: Math.max(local?.lockedUntil ?? 0, remote.lockedUntil ?? 0),
        unlockTokenHash:
          remote.unlockTokenHash || local?.unlockTokenHash || null,
        unlockTokenExpiresAt: Math.max(
          local?.unlockTokenExpiresAt ?? 0,
          remote.unlockTokenExpiresAt ?? 0
        ),
        alertSentForLockUntil: Math.max(
          local?.alertSentForLockUntil ?? 0,
          remote.lockedUntil ?? 0
        ),
      };
      localLockoutStore.set(key, merged);
      return merged;
    }
  }

  return local;
}

export async function checkAccountLockout(
  scope: LockoutAccountScope,
  identifier: string,
  nowMs = Date.now()
): Promise<{
  locked: boolean;
  lockedUntil: number;
  retryAfterSec: number;
  failedLoginAttempts: number;
  message: string;
}> {
  const cleanId = normalizeIdentifier(identifier);
  if (!cleanId) {
    return {
      locked: false,
      lockedUntil: 0,
      retryAfterSec: 0,
      failedLoginAttempts: 0,
      message: "",
    };
  }

  const record = await loadLockoutRecord(scope, cleanId);
  if (!record) {
    return {
      locked: false,
      lockedUntil: 0,
      retryAfterSec: 0,
      failedLoginAttempts: 0,
      message: "",
    };
  }

  if (record.lockedUntil > nowMs) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((record.lockedUntil - nowMs) / 1000)
    );
    return {
      locked: true,
      lockedUntil: record.lockedUntil,
      retryAfterSec,
      failedLoginAttempts: record.failedLoginAttempts,
      message: LOCKED_ACCOUNT_MESSAGE,
    };
  }

  // Auto-expire elapsed lockout window cleanly
  if (record.lockedUntil > 0 && record.lockedUntil <= nowMs) {
    await clearAccountLockout(scope, cleanId);
  }

  return {
    locked: false,
    lockedUntil: 0,
    retryAfterSec: 0,
    failedLoginAttempts: record.lockedUntil > 0 ? 0 : record.failedLoginAttempts,
    message: "",
  };
}

export async function recordFailedLoginAttempt(params: {
  scope: LockoutAccountScope;
  identifier: string;
  alertEmail?: string;
  userName?: string;
  ip: string;
  userAgent?: string;
  req?: IncomingMessage;
  nowMs?: number;
}): Promise<{
  locked: boolean;
  status: 401 | 429;
  failedLoginAttempts: number;
  remainingAttempts: number;
  lockedUntil: number;
  retryAfterSec: number;
  message: string;
  alertEmailDispatched: boolean;
}> {
  const cleanId = normalizeIdentifier(params.identifier);
  const now = params.nowMs ?? Date.now();
  const key = storeKey(params.scope, cleanId);

  const existing = await loadLockoutRecord(params.scope, cleanId);

  // If already locked, keep blocking with HTTP 429 without regenerating token spam
  if (existing && existing.lockedUntil > now) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((existing.lockedUntil - now) / 1000)
    );
    return {
      locked: true,
      status: 429,
      failedLoginAttempts: existing.failedLoginAttempts,
      remainingAttempts: 0,
      lockedUntil: existing.lockedUntil,
      retryAfterSec,
      message: LOCKED_ACCOUNT_MESSAGE,
      alertEmailDispatched: false,
    };
  }

  // Reset attempt counter if last failure was > 30 minutes ago or previous lock expired
  const isStaleWindow =
    !existing ||
    (existing.lockedUntil > 0 && existing.lockedUntil <= now) ||
    (existing.lastFailedLoginAt > 0 &&
      now - existing.lastFailedLoginAt > ACCOUNT_LOCKOUT_DURATION_MS);

  const nextAttempts = isStaleWindow
    ? 1
    : (existing?.failedLoginAttempts ?? 0) + 1;

  const shouldLock = nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS;
  const lockedUntil = shouldLock ? now + ACCOUNT_LOCKOUT_DURATION_MS : 0;
  const rawUnlockToken = shouldLock
    ? crypto.randomBytes(32).toString("hex")
    : null;
  const unlockTokenHash = rawUnlockToken
    ? hashUnlockToken(rawUnlockToken)
    : null;
  const unlockTokenExpiresAt = shouldLock ? lockedUntil : 0;

  const updated: AccountLockoutRecord = {
    scope: params.scope,
    identifier: cleanId,
    failedLoginAttempts: nextAttempts,
    lastFailedLoginAt: now,
    lockedUntil,
    unlockTokenHash,
    unlockTokenExpiresAt,
    alertSentForLockUntil: shouldLock ? lockedUntil : 0,
  };

  localLockoutStore.set(key, updated);

  if (isFirebaseConfigured()) {
    await saveFirestoreAccountLockoutState({
      scope: params.scope,
      identifier: cleanId,
      failedLoginAttempts: updated.failedLoginAttempts,
      lastFailedLoginAt: updated.lastFailedLoginAt,
      lockedUntil: updated.lockedUntil,
      unlockTokenHash: updated.unlockTokenHash,
      unlockTokenExpiresAt: updated.unlockTokenExpiresAt,
    });
  }

  let alertEmailDispatched = false;
  if (shouldLock) {
    appLog("warn", "security", "Account locked after 5 consecutive failed logins", {
      scope: params.scope,
      identifier: cleanId,
      ip: maskClientIp(params.ip),
      lockedUntil,
    });

    const recipient = normalizeIdentifier(params.alertEmail || cleanId);
    if (recipient && recipient.includes("@") && rawUnlockToken) {
      const origin = resolvePublicAppOrigin(params.req);
      const unlockLink = `${origin}/api/auth/unlock?token=${encodeURIComponent(
        rawUnlockToken
      )}&email=${encodeURIComponent(cleanId)}&scope=${encodeURIComponent(
        params.scope
      )}`;
      const resetPasswordLink =
        params.scope === "admin"
          ? `${origin}/admin?forgot=1`
          : `${origin}/login?forgot=1&email=${encodeURIComponent(recipient)}`;

      const mailRes = await sendSecurityLockoutAlertEmail({
        to: recipient,
        userName: params.userName,
        accountScope: params.scope,
        failedAttempts: nextAttempts,
        lockedMinutes: Math.round(ACCOUNT_LOCKOUT_DURATION_MS / 60_000),
        attemptedAtIso: new Date(now).toISOString(),
        maskedIp: maskClientIp(params.ip),
        deviceSummary: maskUserAgent(params.userAgent || ""),
        unlockLink,
        resetPasswordLink,
      });
      alertEmailDispatched = mailRes.ok;
    }

    return {
      locked: true,
      status: 429,
      failedLoginAttempts: nextAttempts,
      remainingAttempts: 0,
      lockedUntil,
      retryAfterSec: Math.ceil(ACCOUNT_LOCKOUT_DURATION_MS / 1000),
      message: LOCKED_ACCOUNT_MESSAGE,
      alertEmailDispatched,
    };
  }

  const remainingAttempts = Math.max(
    1,
    MAX_FAILED_LOGIN_ATTEMPTS - nextAttempts
  );
  return {
    locked: false,
    status: 401,
    failedLoginAttempts: nextAttempts,
    remainingAttempts,
    lockedUntil: 0,
    retryAfterSec: 0,
    message: `Invalid password. ${remainingAttempts} attempt(s) remaining before temporary security lock.`,
    alertEmailDispatched: false,
  };
}

export async function clearAccountLockout(
  scope: LockoutAccountScope,
  identifier: string
): Promise<void> {
  const cleanId = normalizeIdentifier(identifier);
  if (!cleanId) return;
  localLockoutStore.delete(storeKey(scope, cleanId));
  if (isFirebaseConfigured()) {
    await clearFirestoreAccountLockout(scope, cleanId);
  }
}

export async function verifyAndUnlockAccount(params: {
  token: string;
  email: string;
  scope?: LockoutAccountScope;
  nowMs?: number;
}): Promise<{
  ok: boolean;
  status: number;
  scope?: LockoutAccountScope;
  message: string;
}> {
  const rawToken = String(params.token || "").trim();
  const cleanId = normalizeIdentifier(params.email);
  const now = params.nowMs ?? Date.now();

  if (!rawToken || rawToken.length < 16 || !cleanId) {
    return {
      ok: false,
      status: 400,
      message: "Invalid or missing unlock token.",
    };
  }

  const incomingHash = hashUnlockToken(rawToken);
  const scopesToCheck: LockoutAccountScope[] = params.scope
    ? [params.scope]
    : ["user", "agent", "admin"];

  for (const scope of scopesToCheck) {
    const record = await loadLockoutRecord(scope, cleanId);
    if (!record || !record.unlockTokenHash) continue;

    if (!timingSafeHexEqual(record.unlockTokenHash, incomingHash)) {
      continue;
    }

    if (record.unlockTokenExpiresAt > 0 && record.unlockTokenExpiresAt < now) {
      return {
        ok: false,
        status: 410,
        scope,
        message: "This unlock link has expired. You may sign in again or reset your password.",
      };
    }

    await clearAccountLockout(scope, cleanId);
    appLog("info", "security", "Account verified and unlocked via owner email link", {
      scope,
      identifier: cleanId,
    });
    return {
      ok: true,
      status: 200,
      scope,
      message: "Your Crackpilot account has been verified and unlocked. You can sign in now.",
    };
  }

  return {
    ok: false,
    status: 400,
    message: "Invalid or already-used unlock link.",
  };
}
