import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  FREE_TRIAL_MAX_CAPTURES,
  FREE_TRIAL_MAX_QUESTIONS,
  FREE_TRIAL_MINUTES,
  FREE_TRIAL_SECONDS,
  buildTrialCooldownMessage,
  syncUserCreditsFromAccountSnapshot,
  syncUserTrialCredits,
  type PlanTier,
  type UserTrialCreditRecord,
} from "./trialCreditsStore.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type AccountType = "REGULAR" | "DEMO";
export type PlanType = "Free Trial" | "Demo" | "Starter" | "Pro Plan" | "Unlimited";
export type PaymentStatus = "Pending" | "Paid";
export type AccountStatus = "Active" | "Suspended" | "Expired";
export type { PlanTier };

export interface AdminAccountRecord {
  id: string;
  token: string;
  label: string;
  email: string;
  phone?: string;
  payerPhone?: string;
  paymentMethod?: string;
  razorpayPaymentId?: string;
  paidAmount?: number;
  paidAt?: string | null;
  accountType: AccountType;
  planTier: PlanTier;
  planType: PlanType;
  paymentStatus: PaymentStatus;
  status: AccountStatus;
  remainingSeconds: number;
  totalMinutesGranted: number;
  capturesUsed: number;
  captureLimit: number;
  promptsUsed: number;
  promptLimit: number;
  customQuotaSet?: boolean;
  createdAt: string;
  expiresAt: string | null;
  nextRefillAt: number | null;
  lastActiveAt: string | null;
  notes?: string;
}

interface StoredAccountInternal extends AdminAccountRecord {
  passwordSalt?: string;
  passwordHash?: string;
}

export interface AccountQuotaSnapshot {
  token: string;
  label: string;
  email: string;
  phone?: string;
  payerPhone?: string;
  accountType: AccountType;
  planTier: PlanTier;
  planType: PlanType;
  paymentStatus: PaymentStatus;
  status: AccountStatus;
  remainingSeconds: number;
  remainingMinutes: number;
  capturesUsed: number;
  captureLimit: number;
  promptsUsed: number;
  promptLimit: number;
  expiresAt: string | null;
  nextRefillAt: number | null;
  nextRefillRemainingSeconds: number;
  blockedReason: string | null;
}

interface StoredAdminCredential {
  email: string;
  salt: string;
  passwordHash: string;
  claimedAt: string;
}

interface StoredAdminResetToken {
  email: string;
  resetTokenHash: string;
  resetTokenExpiresAt: number;
}

interface PersistedAdminDb {
  adminCredential: StoredAdminCredential | null;
  adminPasswordOverride?: StoredAdminCredential | null;
  adminPasswordReset?: StoredAdminResetToken | null;
  accounts: StoredAccountInternal[];
}

const DATA_DIR = path.resolve(__dirname, "data");
const STORE_PATH = path.resolve(DATA_DIR, "admin-store.json");
let customStorePath: string | null = null;

// Authorized default owner admin email (password is NEVER hardcoded — configured via env or first-run scrypt claim)
export const OWNER_ADMIN_EMAIL = "virender18489@gmail.com";

const FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString("hex");
const ADMIN_SESSION_COOKIE_NAME = "crackpilot_admin_session";
const ADMIN_SESSION_TTL_SEC = 12 * 60 * 60; // 12 hours

let dbCache: PersistedAdminDb | null = null;

function resolveAccountPlanTier(acc: Partial<StoredAccountInternal>): PlanTier {
  if (acc.planTier === "pro" || acc.planTier === "free_trial") {
    return acc.planTier;
  }
  if (
    acc.paymentStatus === "Paid" ||
    acc.planType === "Pro Plan" ||
    acc.planType === "Unlimited"
  ) {
    return "pro";
  }
  if (acc.planType === "Free Trial") {
    return "free_trial";
  }
  return "free_trial";
}

function normalizePhoneClean(raw?: string): string {
  return (raw || "").trim().slice(0, 40);
}

function stripPhoneDigits(raw?: string): string {
  return (raw || "").replace(/[^0-9]/g, "");
}

function sanitizePublicAccount(acc: StoredAccountInternal): AdminAccountRecord {
  const planTier = resolveAccountPlanTier(acc);
  return {
    id: acc.id,
    token: acc.token,
    label: acc.label,
    email: acc.email,
    phone: acc.phone || "",
    payerPhone: acc.payerPhone || "",
    paymentMethod: acc.paymentMethod || "",
    razorpayPaymentId: acc.razorpayPaymentId || "",
    paidAmount: typeof acc.paidAmount === "number" ? acc.paidAmount : undefined,
    paidAt: acc.paidAt ?? null,
    accountType: acc.accountType,
    planTier,
    planType:
      acc.planType ||
      (planTier === "free_trial"
        ? "Free Trial"
        : acc.accountType === "DEMO"
          ? "Demo"
          : "Pro Plan"),
    paymentStatus: acc.paymentStatus || "Pending",
    status: acc.status,
    remainingSeconds: acc.remainingSeconds,
    totalMinutesGranted: acc.totalMinutesGranted,
    capturesUsed: acc.capturesUsed,
    captureLimit: acc.captureLimit,
    promptsUsed: acc.promptsUsed,
    promptLimit: acc.promptLimit,
    customQuotaSet: Boolean(acc.customQuotaSet),
    createdAt: acc.createdAt,
    expiresAt: acc.expiresAt,
    nextRefillAt: planTier === "pro" ? null : (acc.nextRefillAt ?? null),
    lastActiveAt: acc.lastActiveAt,
    notes: acc.notes,
  };
}

function generateCrackpilotToken(): string {
  const seg1 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const seg2 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const seg3 = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `CP-${seg1}-${seg2}-${seg3}`;
}

function resolveStorePath(): string {
  if (customStorePath) return customStorePath;
  if (process.env.VERCEL) return "/tmp/crackpilot-data/admin-store.json";
  return STORE_PATH;
}

export function configureAdminStorePathForTest(filePath: string | null): void {
  customStorePath = filePath;
  dbCache = null;
}

export function resetAdminStoreForTest(): void {
  dbCache = { adminCredential: null, accounts: [] };
  const target = resolveStorePath();
  if (fs.existsSync(target)) {
    try {
      fs.unlinkSync(target);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function ensureStoreLoaded(): PersistedAdminDb {
  if (dbCache) return dbCache;
  const targetPath = resolveStorePath();
  try {
    if (fs.existsSync(targetPath)) {
      const raw = fs.readFileSync(targetPath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<PersistedAdminDb>;
      const rawAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
      dbCache = {
        adminCredential: parsed.adminCredential ?? null,
        accounts: rawAccounts.map((acc) => {
          const planTier = resolveAccountPlanTier(acc);
          return {
            ...acc,
            planTier,
            planType:
              acc.planType ||
              (planTier === "free_trial"
                ? "Free Trial"
                : acc.accountType === "DEMO"
                  ? "Demo"
                  : "Starter"),
            paymentStatus: acc.paymentStatus || "Pending",
            nextRefillAt: planTier === "pro" ? null : (acc.nextRefillAt ?? null),
          };
        }),
      };
      return dbCache;
    }
  } catch (err) {
    console.error("[AdminStore] Failed to load admin-store.json, starting fresh:", err);
  }
  dbCache = { adminCredential: null, accounts: [] };
  return dbCache;
}

function persistStore(): void {
  if (!dbCache) return;
  try {
    const targetPath = resolveStorePath();
    const targetDir = path.dirname(targetPath);
    fs.mkdirSync(targetDir, { recursive: true });
    const tmpPath = `${targetPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(dbCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (!process.env.VERCEL) {
      console.error("[AdminStore] Failed to persist admin-store.json:", err);
    }
  }
}

let asyncPersistTimer: ReturnType<typeof setTimeout> | null = null;
let asyncPersistInFlight = false;
let asyncPersistDirty = false;

/**
 * Non-blocking coalesced async disk writer for high-frequency hot-path usage increments
 * so 10,000+ concurrent requests never block the Node event loop with fs.writeFileSync.
 */
function schedulePersistStore(): void {
  if (!dbCache) return;
  asyncPersistDirty = true;
  if (asyncPersistTimer) return;
  asyncPersistTimer = setTimeout(() => {
    asyncPersistTimer = null;
    void flushAsyncPersistStore();
  }, 50);
  asyncPersistTimer.unref?.();
}

async function flushAsyncPersistStore(): Promise<void> {
  if (asyncPersistInFlight || !asyncPersistDirty || !dbCache) return;
  asyncPersistInFlight = true;
  try {
    while (asyncPersistDirty && dbCache) {
      asyncPersistDirty = false;
      const snapshot = JSON.stringify(dbCache, null, 2);
      const targetPath = resolveStorePath();
      const targetDir = path.dirname(targetPath);
      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.promises.mkdir(targetDir, { recursive: true });
      await fs.promises.writeFile(tmpPath, snapshot, { mode: 0o600 });
      await fs.promises.rename(tmpPath, targetPath);
    }
  } catch (err) {
    if (!process.env.VERCEL) {
      console.error("[AdminStore] Async persist failed:", err);
    }
  } finally {
    asyncPersistInFlight = false;
  }
}

function getSigningSecret(): string {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;

  // Deterministic across separate Vercel serverless Lambda instances when ADMIN_SESSION_SECRET is unset
  const seedParts = [
    process.env.ADMIN_PASSWORD?.trim() || "",
    process.env.ADMIN_EMAIL?.trim() || process.env.ADMIN_USERNAME?.trim() || "",
    process.env.FIREBASE_PROJECT_ID?.trim() || "",
    process.env.FIREBASE_CLIENT_EMAIL?.trim() || "",
  ].filter(Boolean);

  if (seedParts.length > 0) {
    return crypto
      .createHash("sha256")
      .update(`crackpilot-admin-session-v1:${seedParts.join("|")}`)
      .digest("hex");
  }
  return FALLBACK_SESSION_SECRET;
}

function timingSafeCompare(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString("hex");
}

function getEnvAdminCredentials(): {
  identifier: string;
  password: string;
  configured: boolean;
} {
  const email =
    process.env.SUPER_ADMIN_EMAIL?.trim() ||
    process.env.ADMIN_EMAIL?.trim() ||
    "";
  const username = process.env.ADMIN_USERNAME?.trim() || "";
  const password = process.env.ADMIN_PASSWORD?.trim() || "";
  const identifier = email || username;
  return {
    identifier,
    password,
    configured: Boolean(identifier && password),
  };
}

export function isAuthorizedAdminEmail(email?: string | null): boolean {
  const clean = (email || "").trim().toLowerCase();
  if (!clean) return false;
  if (clean === OWNER_ADMIN_EMAIL.toLowerCase()) return true;
  const superEnvEmail = (process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
  const envEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const envUser = (process.env.ADMIN_USERNAME || "").trim().toLowerCase();
  if (superEnvEmail && clean === superEnvEmail) return true;
  if (envEmail && clean === envEmail) return true;
  if (envUser && clean === envUser) return true;
  const db = ensureStoreLoaded();
  if (db.adminCredential && clean === db.adminCredential.email.toLowerCase()) return true;
  if (db.adminPasswordOverride && clean === db.adminPasswordOverride.email.toLowerCase()) return true;
  return false;
}

export function getAdminAuthConfigStatus(): {
  envConfigured: boolean;
  claimedConfigured: boolean;
  setupRequired: boolean;
  configuredIdentifierHint: string | null;
  suggestedOwnerEmail: string;
} {
  const db = ensureStoreLoaded();
  const env = getEnvAdminCredentials();
  const claimedConfigured = Boolean(db.adminCredential || db.adminPasswordOverride);
  const setupRequired = !env.configured && !claimedConfigured;
  const activeIdentifier = env.configured
    ? env.identifier
    : db.adminPasswordOverride?.email || db.adminCredential?.email || null;

  let hint: string | null = null;
  if (activeIdentifier) {
    const atIdx = activeIdentifier.indexOf("@");
    if (atIdx > 2) {
      hint = `${activeIdentifier.slice(0, 2)}***${activeIdentifier.slice(atIdx)}`;
    } else if (activeIdentifier.length > 2) {
      hint = `${activeIdentifier.slice(0, 2)}***`;
    } else {
      hint = "***";
    }
  }

  return {
    envConfigured: env.configured,
    claimedConfigured,
    setupRequired,
    configuredIdentifierHint: hint,
    suggestedOwnerEmail: OWNER_ADMIN_EMAIL,
  };
}

export function claimFirstRunAdmin(params: {
  identifier: string;
  password: string;
}): { ok: true; email: string } | { ok: false; status: number; error: string } {
  const env = getEnvAdminCredentials();
  const db = ensureStoreLoaded();

  if (env.configured) {
    return {
      ok: false,
      status: 403,
      error: "Admin credentials are already configured via server environment variables.",
    };
  }
  if (db.adminCredential) {
    return {
      ok: false,
      status: 403,
      error: "Super-admin account has already been claimed.",
    };
  }

  const cleanId = params.identifier.trim().toLowerCase();
  const cleanPass = params.password;
  if (!cleanId || cleanId.length < 3 || cleanId.length > 120) {
    return {
      ok: false,
      status: 400,
      error: "Enter a valid admin email or username (at least 3 characters).",
    };
  }
  if (!cleanPass || cleanPass.length < 8 || cleanPass.length > 128) {
    return {
      ok: false,
      status: 400,
      error: "Admin password must be between 8 and 128 characters.",
    };
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(cleanPass, salt);
  db.adminCredential = {
    email: cleanId,
    salt,
    passwordHash,
    claimedAt: new Date().toISOString(),
  };
  persistStore();
  return { ok: true, email: cleanId };
}

export function verifyAdminCredentials(
  identifier: string,
  password: string
): { valid: boolean; subject: string } {
  const submittedId = identifier.trim().toLowerCase();
  const submittedPass = password || "";
  if (!submittedId || !submittedPass) {
    return { valid: false, subject: "" };
  }

  const db = ensureStoreLoaded();
  if (db.adminPasswordOverride) {
    const allowedOverrideIds = new Set<string>([
      db.adminPasswordOverride.email.toLowerCase(),
      OWNER_ADMIN_EMAIL.toLowerCase(),
      (process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase(),
      (process.env.ADMIN_EMAIL || "").trim().toLowerCase(),
      (process.env.ADMIN_USERNAME || "").trim().toLowerCase(),
    ]);
    allowedOverrideIds.delete("");
    const idMatches = allowedOverrideIds.has(submittedId);
    const computedHash = hashPasswordScrypt(submittedPass, db.adminPasswordOverride.salt);
    const passMatches = timingSafeCompare(computedHash, db.adminPasswordOverride.passwordHash);
    return {
      valid: idMatches && passMatches,
      subject: db.adminPasswordOverride.email,
    };
  }

  const env = getEnvAdminCredentials();
  if (env.configured) {
    const superEnvEmail = (process.env.SUPER_ADMIN_EMAIL || "").trim().toLowerCase();
    const emailEnv = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const userEnv = (process.env.ADMIN_USERNAME || "").trim().toLowerCase();
    const idMatches =
      (Boolean(superEnvEmail) && timingSafeCompare(submittedId, superEnvEmail)) ||
      (Boolean(emailEnv) && timingSafeCompare(submittedId, emailEnv)) ||
      (Boolean(userEnv) && timingSafeCompare(submittedId, userEnv));
    const passMatches = timingSafeCompare(submittedPass, env.password);
    return {
      valid: idMatches && passMatches,
      subject: env.identifier,
    };
  }

  if (!db.adminCredential) {
    return { valid: false, subject: "" };
  }

  const idMatches = timingSafeCompare(submittedId, db.adminCredential.email.toLowerCase());
  const computedHash = hashPasswordScrypt(submittedPass, db.adminCredential.salt);
  const passMatches = timingSafeCompare(computedHash, db.adminCredential.passwordHash);
  return {
    valid: idMatches && passMatches,
    subject: db.adminCredential.email,
  };
}

export function saveLocalSuperAdminResetToken(params: {
  email: string;
  resetTokenHash: string;
  resetTokenExpiresAt: number;
}): void {
  const db = ensureStoreLoaded();
  db.adminPasswordReset = {
    email: params.email.trim().toLowerCase(),
    resetTokenHash: params.resetTokenHash,
    resetTokenExpiresAt: params.resetTokenExpiresAt,
  };
  persistStore();
}

export function verifyAndSaveLocalSuperAdminPassword(params: {
  email: string;
  token: string;
  newPassword: string;
}): { ok: true; email: string } | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const reset = db.adminPasswordReset;
  const cleanEmail = params.email.trim().toLowerCase();
  const rawToken = params.token.trim();

  if (!reset || !reset.resetTokenHash || typeof reset.resetTokenExpiresAt !== "number") {
    return {
      ok: false,
      status: 400,
      error: "Invalid or expired admin password reset link.",
    };
  }
  if (reset.email !== cleanEmail) {
    return {
      ok: false,
      status: 403,
      error: "Unauthorized: This email does not match the Super Admin reset request.",
    };
  }
  if (reset.resetTokenExpiresAt <= Date.now()) {
    return {
      ok: false,
      status: 400,
      error: "This admin password reset link has expired. Please request a new one.",
    };
  }
  const candidateHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  if (!timingSafeCompare(candidateHash, reset.resetTokenHash)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid or expired admin password reset link.",
    };
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(params.newPassword, salt);
  db.adminPasswordOverride = {
    email: cleanEmail,
    salt,
    passwordHash,
    claimedAt: new Date().toISOString(),
  };
  db.adminPasswordReset = null;
  persistStore();
  return { ok: true, email: cleanEmail };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf-8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  return Buffer.from(padded, "base64").toString("utf-8");
}

export function signAdminSessionToken(subject: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: subject,
      role: "super_admin",
      iat: nowSec,
      exp: nowSec + ADMIN_SESSION_TTL_SEC,
      jti: crypto.randomBytes(12).toString("hex"),
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(signingInput)
    .digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyAdminSessionToken(
  token: string
): { valid: true; subject: string; exp: number } | { valid: false } {
  if (!token || typeof token !== "string") return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false };

  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = base64UrlEncode(
    crypto
      .createHmac("sha256", getSigningSecret())
      .update(`${headerB64}.${payloadB64}`)
      .digest()
  );

  if (!timingSafeCompare(sigB64, expectedSig)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(base64UrlDecode(payloadB64)) as {
      sub?: string;
      role?: string;
      exp?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.role !== "super_admin" ||
      !payload.sub ||
      typeof payload.exp !== "number" ||
      payload.exp <= nowSec
    ) {
      return { valid: false };
    }
    return { valid: true, subject: payload.sub, exp: payload.exp };
  } catch {
    return { valid: false };
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function getAdminCookieName(): string {
  return ADMIN_SESSION_COOKIE_NAME;
}

export function buildAdminSetCookieHeader(jwt: string, maxAgeSec = ADMIN_SESSION_TTL_SEC): string {
  return `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(jwt)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAgeSec}`;
}

export function buildAdminClearCookieHeader(): string {
  return `${ADMIN_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`;
}

// =========================================================================
// User / License Token & Demo ID Store + Quota Enforcement
// =========================================================================

function syncAccountExpiry(account: StoredAccountInternal, nowMs = Date.now()): boolean {
  let changed = false;
  const planTier = resolveAccountPlanTier(account);
  if (account.planTier !== planTier) {
    account.planTier = planTier;
    changed = true;
  }

  if (planTier === "free_trial" && !account.customQuotaSet && account.status !== "Suspended") {
    const trialView: UserTrialCreditRecord = {
      email: account.email,
      planTier: "free_trial",
      remainingMinutes: Math.max(0, Math.ceil(account.remainingSeconds / 60)),
      remainingSeconds: Math.max(0, Math.round(account.remainingSeconds)),
      usedQuestions: Math.max(0, account.promptsUsed),
      maxQuestions: account.promptLimit > 0 ? account.promptLimit : FREE_TRIAL_MAX_QUESTIONS,
      usedCaptures: Math.max(0, account.capturesUsed),
      maxCaptures: account.captureLimit > 0 ? account.captureLimit : FREE_TRIAL_MAX_CAPTURES,
      nextRefillAt: account.nextRefillAt ?? null,
      updatedAt: account.lastActiveAt || account.createdAt,
    };

    if (syncUserTrialCredits(trialView, nowMs)) {
      account.remainingSeconds = trialView.remainingSeconds;
      account.promptsUsed = trialView.usedQuestions;
      account.promptLimit = trialView.maxQuestions;
      account.capturesUsed = trialView.usedCaptures;
      account.captureLimit = trialView.maxCaptures;
      account.nextRefillAt = trialView.nextRefillAt;
      if (account.remainingSeconds > 0 && account.status === "Expired") {
        account.status = "Active";
      }
      changed = true;

      if (account.email) {
        syncUserCreditsFromAccountSnapshot(
          {
            email: account.email,
            planTier: "free_trial",
            remainingSeconds: account.remainingSeconds,
            usedQuestions: account.promptsUsed,
            maxQuestions: account.promptLimit,
            usedCaptures: account.capturesUsed,
            maxCaptures: account.captureLimit,
            nextRefillAt: account.nextRefillAt,
          },
          nowMs
        );
      }
    }
  }

  if (
    !account.customQuotaSet &&
    account.status === "Active" &&
    (account.promptLimit < FREE_TRIAL_MAX_QUESTIONS ||
      account.captureLimit < FREE_TRIAL_MAX_CAPTURES)
  ) {
    account.promptLimit = Math.max(account.promptLimit, FREE_TRIAL_MAX_QUESTIONS);
    account.captureLimit = Math.max(account.captureLimit, FREE_TRIAL_MAX_CAPTURES);
    if (
      typeof account.nextRefillAt === "number" &&
      account.remainingSeconds > 0 &&
      account.promptsUsed < account.promptLimit &&
      account.capturesUsed < account.captureLimit
    ) {
      account.nextRefillAt = null;
    }
    changed = true;
  }

  if (
    account.status === "Active" &&
    account.expiresAt &&
    Date.parse(account.expiresAt) <= nowMs
  ) {
    account.status = "Expired";
    changed = true;
  }
  return changed;
}

export function buildQuotaSnapshot(
  account: AdminAccountRecord,
  nowMs = Date.now()
): AccountQuotaSnapshot {
  const db = ensureStoreLoaded();
  const internal = db.accounts.find((a) => a.token === account.token);
  if (internal && syncAccountExpiry(internal, nowMs)) {
    persistStore();
  }
  const src = internal || account;
  const planTier = resolveAccountPlanTier(src);
  const nextRefillAt = planTier === "pro" ? null : (src.nextRefillAt ?? null);
  const nextRefillRemainingSeconds =
    planTier === "free_trial" && typeof nextRefillAt === "number"
      ? Math.max(0, Math.ceil((nextRefillAt - nowMs) / 1000))
      : 0;

  const hasPromptHeadroom = src.promptLimit > 0 && src.promptsUsed < src.promptLimit;
  const hasCaptureHeadroom = src.captureLimit > 0 && src.capturesUsed < src.captureLimit;
  const hasCustomQuotaOverride = Boolean(src.customQuotaSet);

  let blockedReason: string | null = null;
  if (src.status === "Suspended") {
    blockedReason =
      "Your account has been suspended by the administrator. Contact support to restore access.";
  } else if (src.status === "Expired") {
    blockedReason =
      src.accountType === "DEMO"
        ? "This Demo ID has expired. Request an extension or new Demo ID from the admin."
        : "Your session license has expired. Request extra time from the admin.";
  } else if (planTier === "free_trial" && !hasCustomQuotaOverride && src.remainingSeconds <= 0) {
    blockedReason =
      typeof nextRefillAt === "number"
        ? buildTrialCooldownMessage(nextRefillAt, nowMs)
        : "Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in 15:00 (or Upgrade in Billing & Credits for continuous hours).";
  } else if (
    planTier === "free_trial" &&
    !hasCustomQuotaOverride &&
    src.promptsUsed >= src.promptLimit &&
    src.capturesUsed >= src.captureLimit
  ) {
    blockedReason =
      typeof nextRefillAt === "number"
        ? buildTrialCooldownMessage(nextRefillAt, nowMs)
        : "Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in 15:00 (or Upgrade in Billing & Credits for continuous hours).";
  } else if (src.remainingSeconds <= 0 && !hasPromptHeadroom && !hasCaptureHeadroom) {
    blockedReason =
      "All allocated minutes, question prompts, and screenshot credits are exhausted. Contact Admin to add credits.";
  }

  return {
    token: src.token,
    label: src.label,
    email: src.email,
    phone: src.phone || "",
    payerPhone: src.payerPhone || "",
    accountType: src.accountType,
    planTier,
    planType:
      src.planType ||
      (planTier === "free_trial"
        ? "Free Trial"
        : src.accountType === "DEMO"
          ? "Demo"
          : "Pro Plan"),
    paymentStatus: src.paymentStatus || "Pending",
    status: src.status,
    remainingSeconds: Math.max(0, Math.round(src.remainingSeconds)),
    remainingMinutes: Math.max(0, Math.ceil(src.remainingSeconds / 60)),
    capturesUsed: src.capturesUsed,
    captureLimit: src.captureLimit,
    promptsUsed: src.promptsUsed,
    promptLimit: src.promptLimit,
    expiresAt: src.expiresAt,
    nextRefillAt,
    nextRefillRemainingSeconds,
    blockedReason,
  };
}

export function registerRegularToken(params: {
  token: string;
  label?: string;
  email?: string;
  phone?: string;
  payerPhone?: string;
  paymentMethod?: string;
  razorpayPaymentId?: string;
  paidAmount?: number;
  paidAt?: string | null;
  minutes?: number;
  remainingSeconds?: number;
  captureLimit?: number;
  capturesUsed?: number;
  promptLimit?: number;
  promptsUsed?: number;
  planTier?: PlanTier;
  planType?: PlanType;
  paymentStatus?: PaymentStatus;
  nextRefillAt?: number | null;
}): AdminAccountRecord {
  const db = ensureStoreLoaded();
  const existing = db.accounts.find((a) => a.token === params.token);
  if (existing) {
    if (params.label) existing.label = params.label;
    if (params.email) existing.email = params.email;
    if (params.phone && !existing.phone) existing.phone = normalizePhoneClean(params.phone);
    if (params.payerPhone) existing.payerPhone = normalizePhoneClean(params.payerPhone);
    if (!existing.customQuotaSet) {
      if (existing.promptLimit < FREE_TRIAL_MAX_QUESTIONS) {
        existing.promptLimit = FREE_TRIAL_MAX_QUESTIONS;
      }
      if (existing.captureLimit < FREE_TRIAL_MAX_CAPTURES) {
        existing.captureLimit = FREE_TRIAL_MAX_CAPTURES;
      }
    }
    persistStore();
    return sanitizePublicAccount(existing);
  }

  const resolvedTier: PlanTier =
    params.planTier ??
    (params.paymentStatus === "Paid" ||
    params.planType === "Pro Plan" ||
    params.planType === "Unlimited"
      ? "pro"
      : "free_trial");

  const defaultMins = resolvedTier === "free_trial" ? FREE_TRIAL_MINUTES : 240;
  const defaultCap = resolvedTier === "free_trial" ? FREE_TRIAL_MAX_CAPTURES : 100;
  const defaultPrompts = resolvedTier === "free_trial" ? FREE_TRIAL_MAX_QUESTIONS : 100;

  const minutes = Math.max(0, Math.min(43200, Math.round(params.minutes ?? defaultMins)));
  const remainingSeconds =
    typeof params.remainingSeconds === "number"
      ? Math.max(0, Math.round(params.remainingSeconds))
      : resolvedTier === "free_trial" && params.minutes === undefined
        ? FREE_TRIAL_SECONDS
        : minutes * 60;
  const captureLimit = Math.max(0, Math.min(50000, Math.round(params.captureLimit ?? defaultCap)));
  const promptLimit = Math.max(0, Math.min(50000, Math.round(params.promptLimit ?? defaultPrompts)));

  const record: StoredAccountInternal = {
    id: `acc-${crypto.randomBytes(4).toString("hex")}`,
    token: params.token,
    label: (params.label || "Candidate Session").trim().slice(0, 80),
    email: (params.email || "").trim().slice(0, 120),
    phone: normalizePhoneClean(params.phone),
    payerPhone: normalizePhoneClean(params.payerPhone),
    paymentMethod: params.paymentMethod || "",
    razorpayPaymentId: params.razorpayPaymentId || "",
    paidAmount: typeof params.paidAmount === "number" ? params.paidAmount : undefined,
    paidAt: params.paidAt ?? (params.paymentStatus === "Paid" ? new Date().toISOString() : null),
    accountType: "REGULAR",
    planTier: resolvedTier,
    planType:
      params.planType ?? (resolvedTier === "free_trial" ? "Free Trial" : "Pro Plan"),
    paymentStatus: params.paymentStatus ?? (resolvedTier === "pro" ? "Paid" : "Pending"),
    status: "Active",
    remainingSeconds,
    totalMinutesGranted: Math.max(minutes, Math.ceil(remainingSeconds / 60)),
    capturesUsed: Math.max(0, Math.round(params.capturesUsed ?? 0)),
    captureLimit,
    promptsUsed: Math.max(0, Math.round(params.promptsUsed ?? 0)),
    promptLimit,
    customQuotaSet:
      captureLimit === 0 ||
      promptLimit === 0 ||
      remainingSeconds === 0,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
    nextRefillAt: resolvedTier === "pro" ? null : (params.nextRefillAt ?? null),
    lastActiveAt: null,
  };

  db.accounts.unshift(record);
  persistStore();
  return sanitizePublicAccount(record);
}

export function createManagedAccount(params: {
  label: string;
  email?: string;
  phone?: string;
  payerPhone?: string;
  password?: string;
  accountType: AccountType;
  planType?: PlanType;
  paymentStatus?: PaymentStatus;
  minutes: number;
  captureLimit: number;
  promptLimit?: number;
  expiryHours: number | null;
  notes?: string;
}): { account: AdminAccountRecord; generatedPassword?: string } {
  const db = ensureStoreLoaded();
  const isDemo = params.accountType === "DEMO" || params.planType === "Demo";
  const accountType: AccountType = isDemo ? "DEMO" : "REGULAR";
  const planType: PlanType =
    params.planType && ["Demo", "Starter", "Pro Plan", "Unlimited"].includes(params.planType)
      ? params.planType
      : isDemo
        ? "Demo"
        : "Starter";
  const paymentStatus: PaymentStatus =
    params.paymentStatus === "Paid" ? "Paid" : "Pending";

  const cleanLabel =
    params.label.trim().slice(0, 80) || (isDemo ? "Demo Agent" : "Regular User");
  const cleanEmail =
    (params.email || "").trim().toLowerCase().slice(0, 120) ||
    (isDemo
      ? `demo-${crypto.randomBytes(3).toString("hex")}@crackpilot.demo`
      : `user-${crypto.randomBytes(3).toString("hex")}@crackpilot.app`);

  const rawMins = Number(params.minutes);
  const cleanMinutes = Number.isFinite(rawMins)
    ? Math.max(0, Math.min(43200, Math.round(rawMins)))
    : isDemo
      ? 30
      : 240;
  const rawCaps = Number(params.captureLimit);
  const cleanCaptureLimit = Number.isFinite(rawCaps)
    ? Math.max(0, Math.min(50000, Math.round(rawCaps)))
    : 100;
  const rawPrompts = params.promptLimit === undefined ? cleanCaptureLimit : Number(params.promptLimit);
  const cleanPromptLimit = Number.isFinite(rawPrompts)
    ? Math.max(0, Math.min(50000, Math.round(rawPrompts)))
    : cleanCaptureLimit;

  const token = generateCrackpilotToken();
  const rawPassword =
    (params.password || "").trim() ||
    `CP#${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const passwordSalt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(rawPassword, passwordSalt);

  const expiresAt =
    params.expiryHours && params.expiryHours > 0
      ? new Date(Date.now() + params.expiryHours * 60 * 60 * 1000).toISOString()
      : new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

  const resolvedTier: PlanTier =
    paymentStatus === "Paid" || planType === "Pro Plan" || planType === "Unlimited"
      ? "pro"
      : planType === "Free Trial"
        ? "free_trial"
        : "pro";

  const cleanPhone = normalizePhoneClean(params.phone);
  const cleanPayerPhone = normalizePhoneClean(params.payerPhone) || (paymentStatus === "Paid" ? cleanPhone : "");

  const record: StoredAccountInternal = {
    id: `acc-${crypto.randomBytes(4).toString("hex")}`,
    token,
    label: cleanLabel,
    email: cleanEmail,
    phone: cleanPhone,
    payerPhone: cleanPayerPhone,
    paymentMethod: paymentStatus === "Paid" ? "Admin Confirmed" : "",
    paidAt: paymentStatus === "Paid" ? new Date().toISOString() : null,
    accountType,
    planTier: resolvedTier,
    planType,
    paymentStatus,
    status: "Active",
    remainingSeconds: cleanMinutes * 60,
    totalMinutesGranted: cleanMinutes,
    capturesUsed: 0,
    captureLimit: cleanCaptureLimit,
    promptsUsed: 0,
    promptLimit: cleanPromptLimit,
    customQuotaSet: true,
    createdAt: new Date().toISOString(),
    expiresAt,
    nextRefillAt: null,
    lastActiveAt: null,
    notes: params.notes?.trim().slice(0, 240),
    passwordSalt,
    passwordHash,
  };

  db.accounts.unshift(record);
  persistStore();
  return {
    account: sanitizePublicAccount(record),
    generatedPassword: rawPassword,
  };
}

export function findAccountByToken(
  token: string,
  nowMs = Date.now()
): AdminAccountRecord | null {
  const db = ensureStoreLoaded();
  const clean = token.trim().toUpperCase();
  if (!clean) return null;
  const found =
    db.accounts.find((a) => a.token.trim().toUpperCase() === clean) ?? null;
  if (!found) return null;
  if (syncAccountExpiry(found, nowMs)) {
    persistStore();
  }
  return sanitizePublicAccount(found);
}

export function findAccountByEmail(
  email: string,
  nowMs = Date.now()
): AdminAccountRecord | null {
  const db = ensureStoreLoaded();
  const clean = email.trim().toLowerCase();
  if (!clean) return null;
  const found = db.accounts.find((a) => a.email.toLowerCase() === clean) ?? null;
  if (!found) return null;
  if (syncAccountExpiry(found, nowMs)) {
    persistStore();
  }
  return sanitizePublicAccount(found);
}

export function listAllAccounts(opts?: {
  search?: string;
  filter?: "all" | "paid" | "pending" | "active" | "demo" | "expired";
}): AdminAccountRecord[] {
  const db = ensureStoreLoaded();
  let dirty = false;
  for (const acc of db.accounts) {
    if (syncAccountExpiry(acc)) dirty = true;
  }
  if (dirty) persistStore();

  const q = (opts?.search || "").trim().toLowerCase();
  const filter = opts?.filter || "all";

  return db.accounts
    .filter((acc) => {
      if (filter === "active" && acc.status !== "Active") return false;
      if (filter === "paid" && acc.paymentStatus !== "Paid") return false;
      if (filter === "pending" && acc.paymentStatus !== "Pending") return false;
      if (filter === "demo" && acc.accountType !== "DEMO") return false;
      if (filter === "expired" && acc.status !== "Expired" && acc.status !== "Suspended") {
        return false;
      }
      if (q) {
        const qDigits = stripPhoneDigits(q);
        const hay =
          `${acc.token} ${acc.label} ${acc.email} ${acc.phone || ""} ${acc.payerPhone || ""} ${acc.paymentMethod || ""} ${acc.razorpayPaymentId || ""} ${acc.accountType} ${acc.planType} ${acc.paymentStatus} ${acc.status} ${acc.notes || ""}`.toLowerCase();
        const hayDigits = `${stripPhoneDigits(acc.phone)} ${stripPhoneDigits(acc.payerPhone)}`;
        if (!hay.includes(q) && (!qDigits || !hayDigits.includes(qDigits))) {
          return false;
        }
      }
      return true;
    })
    .map(sanitizePublicAccount);
}

export function computeAdminStats(): {
  totalUsers: number;
  activeDemoIds: number;
  totalPaidAccounts: number;
  totalMinutesAllocated: number;
} {
  const all = listAllAccounts();
  return {
    totalUsers: all.length,
    activeDemoIds: all.filter((a) => a.accountType === "DEMO" && a.status === "Active").length,
    totalPaidAccounts: all.filter((a) => a.paymentStatus === "Paid").length,
    totalMinutesAllocated: all.reduce((sum, a) => sum + Math.round(a.remainingSeconds / 60), 0),
  };
}

export function updateAccountStatus(
  token: string,
  status: AccountStatus,
  extendHoursIfExpired?: number
): AdminAccountRecord | null {
  const db = ensureStoreLoaded();
  const cleanUpper = token.trim().toUpperCase();
  const acc = db.accounts.find((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (!acc) return null;

  acc.status = status;
  if (status === "Active") {
    if (acc.expiresAt && Date.parse(acc.expiresAt) <= Date.now()) {
      const addHours = extendHoursIfExpired && extendHoursIfExpired > 0 ? extendHoursIfExpired : 48;
      acc.expiresAt = new Date(Date.now() + addHours * 60 * 60 * 1000).toISOString();
    }
    if (acc.remainingSeconds <= 0) {
      acc.remainingSeconds = 30 * 60;
      acc.totalMinutesGranted += 30;
    }
  }
  persistStore();
  return sanitizePublicAccount(acc);
}

export function updateAccountPaymentStatus(
  token: string,
  paymentStatus: PaymentStatus,
  meta?: {
    payerPhone?: string;
    phone?: string;
    paymentMethod?: string;
    razorpayPaymentId?: string;
    paidAmount?: number;
  }
): AdminAccountRecord | null {
  const db = ensureStoreLoaded();
  const cleanUpper = token.trim().toUpperCase();
  const acc = db.accounts.find((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (!acc) return null;

  acc.paymentStatus = paymentStatus;
  if (meta?.phone !== undefined && meta.phone.trim()) {
    acc.phone = normalizePhoneClean(meta.phone);
  }
  if (meta?.payerPhone !== undefined) {
    acc.payerPhone = normalizePhoneClean(meta.payerPhone);
  }
  if (meta?.paymentMethod !== undefined) {
    acc.paymentMethod = meta.paymentMethod.trim().slice(0, 60);
  }
  if (meta?.razorpayPaymentId !== undefined) {
    acc.razorpayPaymentId = meta.razorpayPaymentId.trim().slice(0, 80);
  }
  if (typeof meta?.paidAmount === "number" && Number.isFinite(meta.paidAmount)) {
    acc.paidAmount = meta.paidAmount;
  }

  if (paymentStatus === "Paid") {
    acc.planTier = "pro";
    acc.nextRefillAt = null;
    if (!acc.paidAt) acc.paidAt = new Date().toISOString();
    if (!acc.paymentMethod) acc.paymentMethod = "Admin Confirmed";
    if (!acc.payerPhone && acc.phone) acc.payerPhone = acc.phone;
    if (acc.planType === "Starter" || acc.planType === "Demo" || acc.planType === "Free Trial") {
      acc.planType = "Pro Plan";
    }
    if (acc.accountType === "DEMO") {
      acc.accountType = "REGULAR";
    }
    if (acc.status !== "Active") {
      acc.status = "Active";
      if (acc.expiresAt && Date.parse(acc.expiresAt) <= Date.now()) {
        acc.expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
      }
    }
    // Unlock generous Pro minimums if currently depleted and not explicitly customized to 0
    if (!acc.customQuotaSet) {
      if (acc.remainingSeconds < 60 * 60) {
        acc.remainingSeconds = Math.max(acc.remainingSeconds, 240 * 60);
        acc.totalMinutesGranted = Math.max(acc.totalMinutesGranted, 240);
      }
      if (acc.captureLimit < 80) {
        acc.captureLimit = 80;
      }
      if (acc.promptLimit < 80) {
        acc.promptLimit = 80;
      }
    }
    if (acc.email) {
      syncUserCreditsFromAccountSnapshot({
        email: acc.email,
        planTier: "pro",
        remainingSeconds: acc.remainingSeconds,
        usedQuestions: acc.promptsUsed,
        maxQuestions: acc.promptLimit,
        usedCaptures: acc.capturesUsed,
        maxCaptures: acc.captureLimit,
        nextRefillAt: null,
      });
    }
  } else {
    acc.paidAt = null;
  }
  persistStore();
  return sanitizePublicAccount(acc);
}

export function adjustAccountQuotas(
  token: string,
  patch: {
    deltaMinutes?: number;
    setMinutes?: number;
    deltaCaptures?: number;
    setCaptures?: number;
    deltaPrompts?: number;
    setPrompts?: number;
    resetUsed?: boolean;
    extendExpiryHours?: number;
  }
): AdminAccountRecord | null {
  const db = ensureStoreLoaded();
  const cleanUpper = token.trim().toUpperCase();
  const acc = db.accounts.find((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (!acc) return null;

  acc.customQuotaSet = true;

  if (typeof patch.setMinutes === "number" && Number.isFinite(patch.setMinutes)) {
    const mins = Math.max(0, Math.min(43200, Math.round(patch.setMinutes)));
    acc.remainingSeconds = mins * 60;
    acc.totalMinutesGranted = Math.max(acc.totalMinutesGranted, mins);
    if (mins > 0 && acc.status === "Expired") acc.status = "Active";
  } else if (typeof patch.deltaMinutes === "number" && Number.isFinite(patch.deltaMinutes)) {
    const deltaMin = Math.max(-43200, Math.min(43200, Math.round(patch.deltaMinutes)));
    acc.remainingSeconds = Math.max(0, acc.remainingSeconds + deltaMin * 60);
    if (deltaMin > 0) {
      acc.totalMinutesGranted += deltaMin;
      if (acc.status === "Expired") {
        acc.status = "Active";
        if (acc.expiresAt && Date.parse(acc.expiresAt) <= Date.now()) {
          acc.expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        }
      }
    }
  }

  if (typeof patch.setCaptures === "number" && Number.isFinite(patch.setCaptures)) {
    acc.captureLimit = Math.max(0, Math.min(50000, Math.round(patch.setCaptures)));
  } else if (typeof patch.deltaCaptures === "number" && Number.isFinite(patch.deltaCaptures)) {
    const deltaCap = Math.max(-50000, Math.min(50000, Math.round(patch.deltaCaptures)));
    acc.captureLimit = Math.max(0, Math.min(50000, acc.captureLimit + deltaCap));
  }

  if (typeof patch.setPrompts === "number" && Number.isFinite(patch.setPrompts)) {
    acc.promptLimit = Math.max(0, Math.min(50000, Math.round(patch.setPrompts)));
  } else if (typeof patch.deltaPrompts === "number" && Number.isFinite(patch.deltaPrompts)) {
    const deltaPr = Math.max(-50000, Math.min(50000, Math.round(patch.deltaPrompts)));
    acc.promptLimit = Math.max(0, Math.min(50000, acc.promptLimit + deltaPr));
  }

  if (patch.resetUsed) {
    acc.capturesUsed = 0;
    acc.promptsUsed = 0;
  }

  if (
    typeof patch.extendExpiryHours === "number" &&
    Number.isFinite(patch.extendExpiryHours) &&
    patch.extendExpiryHours > 0
  ) {
    const baseMs =
      acc.expiresAt && Date.parse(acc.expiresAt) > Date.now()
        ? Date.parse(acc.expiresAt)
        : Date.now();
    acc.expiresAt = new Date(
      baseMs + Math.min(8760, patch.extendExpiryHours) * 60 * 60 * 1000
    ).toISOString();
    if (acc.status === "Expired") {
      acc.status = "Active";
    }
  }

  persistStore();
  return sanitizePublicAccount(acc);
}

export function creditPurchasedPlan(params: {
  token: string;
  minutes: number;
  captures: number;
  label?: string;
  email?: string;
  phone?: string;
  payerPhone?: string;
  paymentMethod?: string;
  razorpayPaymentId?: string;
  paidAmount?: number;
}): AdminAccountRecord {
  const db = ensureStoreLoaded();
  const cleanToken = params.token.trim();
  const cleanUpper = cleanToken.toUpperCase();
  const addMinutes = Math.max(1, Math.min(43200, Math.round(params.minutes)));
  const addCaptures = Math.max(1, Math.min(50000, Math.round(params.captures)));

  const existing = db.accounts.find((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (!existing) {
    const created = registerRegularToken({
      token: cleanToken,
      label: params.label || "Candidate Session",
      email: params.email || "",
      phone: params.phone,
      payerPhone: params.payerPhone || params.phone,
      paymentMethod: params.paymentMethod || "Razorpay",
      razorpayPaymentId: params.razorpayPaymentId,
      paidAmount: params.paidAmount,
      paidAt: new Date().toISOString(),
      minutes: addMinutes,
      captureLimit: addCaptures,
      promptLimit: addCaptures,
      planTier: "pro",
      planType: "Pro Plan",
      paymentStatus: "Paid",
      nextRefillAt: null,
    });
    if (created.email) {
      syncUserCreditsFromAccountSnapshot({
        email: created.email,
        planTier: "pro",
        remainingSeconds: created.remainingSeconds,
        usedQuestions: created.promptsUsed,
        maxQuestions: created.promptLimit,
        usedCaptures: created.capturesUsed,
        maxCaptures: created.captureLimit,
        nextRefillAt: null,
      });
    }
    return created;
  }

  const wasTrial = resolveAccountPlanTier(existing) === "free_trial";
  existing.remainingSeconds = Math.max(0, existing.remainingSeconds) + addMinutes * 60;
  existing.totalMinutesGranted += addMinutes;
  if (wasTrial) {
    existing.capturesUsed = 0;
    existing.promptsUsed = 0;
    existing.captureLimit = addCaptures;
    existing.promptLimit = addCaptures;
  } else {
    existing.captureLimit = Math.max(0, existing.captureLimit) + addCaptures;
    existing.promptLimit = Math.max(existing.captureLimit, existing.promptLimit + addCaptures);
  }
  existing.planTier = "pro";
  existing.planType = "Pro Plan";
  existing.paymentStatus = "Paid";
  existing.accountType = "REGULAR";
  existing.nextRefillAt = null;
  existing.status = "Active";
  existing.paidAt = new Date().toISOString();
  if (params.phone && !existing.phone) existing.phone = normalizePhoneClean(params.phone);
  if (params.payerPhone) existing.payerPhone = normalizePhoneClean(params.payerPhone);
  else if (params.phone && !existing.payerPhone) existing.payerPhone = normalizePhoneClean(params.phone);
  if (params.paymentMethod) existing.paymentMethod = params.paymentMethod;
  if (params.razorpayPaymentId) existing.razorpayPaymentId = params.razorpayPaymentId;
  if (typeof params.paidAmount === "number") existing.paidAmount = params.paidAmount;
  if (existing.expiresAt && Date.parse(existing.expiresAt) <= Date.now()) {
    existing.expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  }
  if (params.email && !existing.email) {
    existing.email = params.email.trim().slice(0, 120);
  }
  if (params.label && existing.label === "Candidate Session") {
    existing.label = params.label.trim().slice(0, 80);
  }

  if (existing.email) {
    syncUserCreditsFromAccountSnapshot({
      email: existing.email,
      planTier: "pro",
      remainingSeconds: existing.remainingSeconds,
      usedQuestions: existing.promptsUsed,
      maxQuestions: existing.promptLimit,
      usedCaptures: existing.capturesUsed,
      maxCaptures: existing.captureLimit,
      nextRefillAt: null,
    });
  }

  persistStore();
  return sanitizePublicAccount(existing);
}

export function deleteAccountByToken(token: string): boolean {
  const db = ensureStoreLoaded();
  const cleanUpper = token.trim().toUpperCase();
  const idx = db.accounts.findIndex((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (idx === -1) return false;
  db.accounts.splice(idx, 1);
  persistStore();
  return true;
}

export function consumeAccountUsage(
  token: string,
  usage: {
    elapsedSeconds?: number;
    addCaptures?: number;
    addPrompts?: number;
  },
  nowMs = Date.now()
): AccountQuotaSnapshot | null {
  const db = ensureStoreLoaded();
  const cleanUpper = token.trim().toUpperCase();
  const acc = db.accounts.find((a) => a.token.trim().toUpperCase() === cleanUpper);
  if (!acc) return null;

  // Evaluate any pending 15-minute trial refill BEFORE applying new usage
  syncAccountExpiry(acc, nowMs);

  if (
    typeof usage.elapsedSeconds === "number" &&
    Number.isFinite(usage.elapsedSeconds) &&
    usage.elapsedSeconds > 0
  ) {
    const bounded = Math.min(300, Math.round(usage.elapsedSeconds));
    acc.remainingSeconds = Math.max(0, acc.remainingSeconds - bounded);
  }
  if (
    typeof usage.addCaptures === "number" &&
    Number.isFinite(usage.addCaptures) &&
    usage.addCaptures > 0
  ) {
    acc.capturesUsed += Math.min(10, Math.round(usage.addCaptures));
  }
  if (
    typeof usage.addPrompts === "number" &&
    Number.isFinite(usage.addPrompts) &&
    usage.addPrompts > 0
  ) {
    acc.promptsUsed += Math.min(10, Math.round(usage.addPrompts));
  }

  // Trigger 15-minute cooldown immediately if any free_trial limit was reached
  syncAccountExpiry(acc, nowMs);

  acc.lastActiveAt = new Date(nowMs).toISOString();
  if (acc.email) {
    syncUserCreditsFromAccountSnapshot(
      {
        email: acc.email,
        planTier: resolveAccountPlanTier(acc),
        remainingSeconds: acc.remainingSeconds,
        usedQuestions: acc.promptsUsed,
        maxQuestions: acc.promptLimit,
        usedCaptures: acc.capturesUsed,
        maxCaptures: acc.captureLimit,
        nextRefillAt: acc.nextRefillAt ?? null,
      },
      nowMs
    );
  }
  schedulePersistStore();
  return buildQuotaSnapshot(acc, nowMs);
}

export function checkQuotaForAction(
  token: string | undefined,
  action: "answer" | "capture",
  nowMs = Date.now()
):
  | { allowed: true; account?: AdminAccountRecord }
  | { allowed: false; reason: string; quota?: AccountQuotaSnapshot } {
  if (!token || !token.trim()) {
    return { allowed: true };
  }
  const acc = findAccountByToken(token, nowMs);
  if (!acc) {
    return { allowed: true };
  }

  const snap = buildQuotaSnapshot(acc, nowMs);
  if (snap.blockedReason) {
    return { allowed: false, reason: snap.blockedReason, quota: snap };
  }
  if (action === "capture" && acc.captureLimit <= 0) {
    return {
      allowed: false,
      reason: "Screen capture is disabled (0 capture quota) on your plan. Contact Admin to add captures.",
      quota: snap,
    };
  }
  if (action === "capture" && acc.capturesUsed >= acc.captureLimit) {
    const reason =
      snap.planTier === "free_trial" && typeof snap.nextRefillAt === "number"
        ? buildTrialCooldownMessage(snap.nextRefillAt, nowMs)
        : `Screenshot capture limit exhausted (${acc.capturesUsed}/${acc.captureLimit}). Ask the admin to add extra captures, then click Reconnect.`;
    return {
      allowed: false,
      reason,
      quota: snap,
    };
  }
  if (action === "answer" && acc.promptLimit <= 0) {
    return {
      allowed: false,
      reason: "Question generation is disabled (0 question quota) on your plan. Contact Admin to add questions.",
      quota: snap,
    };
  }
  if (action === "answer" && acc.promptsUsed >= acc.promptLimit) {
    const reason =
      snap.planTier === "free_trial" && typeof snap.nextRefillAt === "number"
        ? buildTrialCooldownMessage(snap.nextRefillAt, nowMs)
        : `AI prompt limit exhausted (${acc.promptsUsed}/${acc.promptLimit}). Ask the admin to add extra prompts, then click Reconnect.`;
    return {
      allowed: false,
      reason,
      quota: snap,
    };
  }
  return { allowed: true, account: acc };
}
