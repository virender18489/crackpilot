import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type PlanTier = "free_trial" | "pro";

export const FREE_TRIAL_MINUTES = 5;
export const FREE_TRIAL_SECONDS = FREE_TRIAL_MINUTES * 60; // 300s
export const FREE_TRIAL_MAX_QUESTIONS = 100;
export const FREE_TRIAL_MAX_CAPTURES = 100;
export const FREE_TRIAL_REFILL_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes (900,000 ms)

export interface UserTrialCreditRecord {
  email: string;
  planTier: PlanTier;
  remainingMinutes: number;
  remainingSeconds: number;
  usedQuestions: number;
  maxQuestions: number;
  usedCaptures: number;
  maxCaptures: number;
  nextRefillAt: number | null;
  updatedAt: string;
}

export interface UserTrialCreditSnapshot extends UserTrialCreditRecord {
  nextRefillRemainingSeconds: number;
}

interface PersistedTrialCreditsDb {
  users: Record<string, UserTrialCreditRecord>;
}

const DATA_DIR = path.resolve(__dirname, "data");
const DEFAULT_STORE_PATH = path.resolve(DATA_DIR, "trial-credits.json");

let customStorePath: string | null = null;
let dbCache: PersistedTrialCreditsDb | null = null;

function resolveStorePath(): string {
  if (customStorePath) return customStorePath;
  if (process.env.VERCEL) {
    return "/tmp/crackpilot-data/trial-credits.json";
  }
  return DEFAULT_STORE_PATH;
}

function normalizeEmail(email: string): string {
  return String(email || "").trim().toLowerCase();
}

export function formatTrialCountdownMMSS(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function buildTrialCooldownMessage(nextRefillAt: number, nowMs = Date.now()): string {
  const remainingMs = Math.max(0, nextRefillAt - nowMs);
  const mmss = formatTrialCountdownMMSS(remainingMs);
  return `Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in ${mmss} (or Upgrade in Billing & Credits for continuous hours).`;
}

export function createInitialFreeTrialRecord(
  email: string,
  nowMs = Date.now()
): UserTrialCreditRecord {
  return {
    email: normalizeEmail(email),
    planTier: "free_trial",
    remainingMinutes: FREE_TRIAL_MINUTES,
    remainingSeconds: FREE_TRIAL_SECONDS,
    usedQuestions: 0,
    maxQuestions: FREE_TRIAL_MAX_QUESTIONS,
    usedCaptures: 0,
    maxCaptures: FREE_TRIAL_MAX_CAPTURES,
    nextRefillAt: null,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

/**
 * Shared pure/mutable helper that evaluates and applies the 15-minute auto-refill
 * cycle for free_trial users while leaving pro users completely untouched.
 * Returns true if any field on the record was mutated.
 */
export function syncUserTrialCredits(
  user: UserTrialCreditRecord,
  nowMs = Date.now()
): boolean {
  let changed = false;

  if (user.planTier === "pro") {
    if (user.nextRefillAt !== null) {
      user.nextRefillAt = null;
      changed = true;
    }
    const computedMins = Math.max(0, Math.ceil(Math.max(0, user.remainingSeconds) / 60));
    if (user.remainingMinutes !== computedMins) {
      user.remainingMinutes = computedMins;
      changed = true;
    }
    if (changed) {
      user.updatedAt = new Date(nowMs).toISOString();
    }
    return changed;
  }

  // Ensure free_trial defaults & legacy 5-limit sessions auto-upgrade to at least 100/100
  if (user.maxQuestions < FREE_TRIAL_MAX_QUESTIONS) {
    user.maxQuestions = FREE_TRIAL_MAX_QUESTIONS;
    changed = true;
  }
  if (user.maxCaptures < FREE_TRIAL_MAX_CAPTURES) {
    user.maxCaptures = FREE_TRIAL_MAX_CAPTURES;
    changed = true;
  }
  if (
    typeof user.nextRefillAt === "number" &&
    user.remainingSeconds > 0 &&
    user.usedQuestions < user.maxQuestions &&
    user.usedCaptures < user.maxCaptures
  ) {
    user.nextRefillAt = null;
    changed = true;
  }

  // Case 1: Cooldown expired -> automatically refill fresh 5 mins, 0/5 questions, 0/5 captures
  if (typeof user.nextRefillAt === "number" && nowMs >= user.nextRefillAt) {
    user.remainingSeconds = FREE_TRIAL_SECONDS;
    user.remainingMinutes = FREE_TRIAL_MINUTES;
    user.usedQuestions = 0;
    user.maxQuestions = FREE_TRIAL_MAX_QUESTIONS;
    user.usedCaptures = 0;
    user.maxCaptures = FREE_TRIAL_MAX_CAPTURES;
    user.nextRefillAt = null;
    user.updatedAt = new Date(nowMs).toISOString();
    return true;
  }

  // Normalize remainingSeconds / remainingMinutes
  const clampedSec = Math.max(0, Math.round(user.remainingSeconds));
  if (clampedSec !== user.remainingSeconds) {
    user.remainingSeconds = clampedSec;
    changed = true;
  }
  const derivedMins = Math.max(0, Math.ceil(clampedSec / 60));
  if (derivedMins !== user.remainingMinutes) {
    user.remainingMinutes = derivedMins;
    changed = true;
  }

  // Case 2: Any free_trial cap hit -> trigger 15-minute refill countdown if not already running
  const quotaExhausted =
    user.remainingSeconds <= 0 ||
    user.usedQuestions >= user.maxQuestions ||
    user.usedCaptures >= user.maxCaptures;

  if (quotaExhausted && user.nextRefillAt === null) {
    user.nextRefillAt = nowMs + FREE_TRIAL_REFILL_COOLDOWN_MS;
    user.updatedAt = new Date(nowMs).toISOString();
    changed = true;
  }

  return changed;
}

function toSnapshot(
  record: UserTrialCreditRecord,
  nowMs = Date.now()
): UserTrialCreditSnapshot {
  const nextRefillRemainingSeconds =
    record.planTier === "free_trial" && typeof record.nextRefillAt === "number"
      ? Math.max(0, Math.ceil((record.nextRefillAt - nowMs) / 1000))
      : 0;
  return {
    ...record,
    nextRefillRemainingSeconds,
  };
}

function loadDb(): PersistedTrialCreditsDb {
  if (dbCache) return dbCache;
  const target = resolveStorePath();
  try {
    if (fs.existsSync(target)) {
      const raw = fs.readFileSync(target, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedTrialCreditsDb>;
      if (parsed && parsed.users && typeof parsed.users === "object") {
        dbCache = { users: parsed.users };
        return dbCache;
      }
    }
  } catch (err) {
    console.warn("[TrialCreditsStore] Could not read trial-credits.json, starting fresh:", err);
  }
  dbCache = { users: {} };
  return dbCache;
}

function persistDb(): void {
  if (!dbCache) return;
  const target = resolveStorePath();
  try {
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${target}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(dbCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, target);
  } catch (err) {
    if (!process.env.VERCEL) {
      console.warn("[TrialCreditsStore] Could not persist trial-credits.json:", err);
    }
  }
}

export function configureTrialCreditsStorePathForTest(filePath: string | null): void {
  customStorePath = filePath;
  dbCache = null;
}

export function resetTrialCreditsStoreForTest(): void {
  dbCache = { users: {} };
  const target = resolveStorePath();
  if (fs.existsSync(target)) {
    try {
      fs.unlinkSync(target);
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Retrieves (or initializes for a brand-new user) their credit state and runs
 * syncUserTrialCredits(user, nowMs) so expired 15-min cooldowns auto-refill immediately.
 * Existing paid accounts are preserved as "pro" and never downgraded.
 */
export function getOrInitUserTrialCredits(
  email: string,
  options?: {
    existingPaidAccount?: {
      remainingSeconds: number;
      promptsUsed: number;
      promptLimit: number;
      capturesUsed: number;
      captureLimit: number;
    } | null;
    nowMs?: number;
  }
): UserTrialCreditSnapshot {
  const key = normalizeEmail(email);
  const nowMs = options?.nowMs ?? Date.now();
  if (!key) {
    return toSnapshot(createInitialFreeTrialRecord("", nowMs), nowMs);
  }

  const db = loadDb();
  let record = db.users[key];
  let dirty = false;

  if (!record) {
    if (options?.existingPaidAccount) {
      const paid = options.existingPaidAccount;
      const sec = Math.max(0, Math.round(paid.remainingSeconds));
      record = {
        email: key,
        planTier: "pro",
        remainingSeconds: sec,
        remainingMinutes: Math.max(0, Math.ceil(sec / 60)),
        usedQuestions: Math.max(0, Math.round(paid.promptsUsed)),
        maxQuestions: Math.max(1, Math.round(paid.promptLimit)),
        usedCaptures: Math.max(0, Math.round(paid.capturesUsed)),
        maxCaptures: Math.max(1, Math.round(paid.captureLimit)),
        nextRefillAt: null,
        updatedAt: new Date(nowMs).toISOString(),
      };
    } else {
      record = createInitialFreeTrialRecord(key, nowMs);
    }
    db.users[key] = record;
    dirty = true;
  } else if (options?.existingPaidAccount && record.planTier !== "pro") {
    // Existing paid user must never be downgraded to free_trial
    const paid = options.existingPaidAccount;
    const sec = Math.max(0, Math.round(paid.remainingSeconds));
    record.planTier = "pro";
    record.remainingSeconds = Math.max(record.remainingSeconds, sec);
    record.remainingMinutes = Math.max(0, Math.ceil(record.remainingSeconds / 60));
    record.maxQuestions = Math.max(record.maxQuestions, paid.promptLimit);
    record.maxCaptures = Math.max(record.maxCaptures, paid.captureLimit);
    record.nextRefillAt = null;
    record.updatedAt = new Date(nowMs).toISOString();
    dirty = true;
  }

  if (syncUserTrialCredits(record, nowMs)) {
    dirty = true;
  }

  if (dirty) {
    persistDb();
  }

  return toSnapshot(record, nowMs);
}

export function syncUserCreditsFromAccountSnapshot(
  params: {
    email: string;
    planTier: PlanTier;
    remainingSeconds: number;
    usedQuestions: number;
    maxQuestions: number;
    usedCaptures: number;
    maxCaptures: number;
    nextRefillAt: number | null;
  },
  nowMs = Date.now()
): UserTrialCreditSnapshot | null {
  const key = normalizeEmail(params.email);
  if (!key) return null;

  const db = loadDb();
  const clampedSec = Math.max(0, Math.round(params.remainingSeconds));
  const record: UserTrialCreditRecord = {
    email: key,
    planTier: params.planTier,
    remainingSeconds: clampedSec,
    remainingMinutes: Math.max(0, Math.ceil(clampedSec / 60)),
    usedQuestions: Math.max(0, Math.round(params.usedQuestions)),
    maxQuestions: Math.max(1, Math.round(params.maxQuestions)),
    usedCaptures: Math.max(0, Math.round(params.usedCaptures)),
    maxCaptures: Math.max(1, Math.round(params.maxCaptures)),
    nextRefillAt: params.planTier === "pro" ? null : params.nextRefillAt,
    updatedAt: new Date(nowMs).toISOString(),
  };

  syncUserTrialCredits(record, nowMs);
  db.users[key] = record;
  persistDb();
  return toSnapshot(record, nowMs);
}

/**
 * Upgrades a user seamlessly from free_trial (or existing pro) to pro tier
 * after a verified Razorpay payment, clearing nextRefillAt and adding purchased credits.
 */
export function upgradeUserCreditsToPro(params: {
  email: string;
  addMinutes: number;
  addCaptures: number;
  nowMs?: number;
}): UserTrialCreditSnapshot {
  const key = normalizeEmail(params.email);
  const nowMs = params.nowMs ?? Date.now();
  const addMinutes = Math.max(1, Math.min(43200, Math.round(params.addMinutes)));
  const addCaptures = Math.max(1, Math.min(50000, Math.round(params.addCaptures)));

  const db = loadDb();
  const existing = db.users[key];
  const wasTrial = !existing || existing.planTier === "free_trial";

  const baseSeconds = existing ? Math.max(0, existing.remainingSeconds) : 0;
  const nextSeconds = baseSeconds + addMinutes * 60;
  const nextCaptures = (wasTrial ? 0 : Math.max(0, existing.maxCaptures)) + addCaptures;
  const nextQuestions = Math.max(
    nextCaptures,
    (wasTrial ? 0 : Math.max(0, existing.maxQuestions)) + addCaptures
  );

  const record: UserTrialCreditRecord = {
    email: key,
    planTier: "pro",
    remainingSeconds: nextSeconds,
    remainingMinutes: Math.max(0, Math.ceil(nextSeconds / 60)),
    usedQuestions: wasTrial ? 0 : existing.usedQuestions,
    maxQuestions: nextQuestions,
    usedCaptures: wasTrial ? 0 : existing.usedCaptures,
    maxCaptures: nextCaptures,
    nextRefillAt: null,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (key) {
    db.users[key] = record;
    persistDb();
  }
  return toSnapshot(record, nowMs);
}

export function consumeUserCreditsByEmail(
  email: string,
  usage: {
    elapsedSeconds?: number;
    addQuestions?: number;
    addCaptures?: number;
  },
  nowMs = Date.now()
): UserTrialCreditSnapshot | null {
  const key = normalizeEmail(email);
  if (!key) return null;

  const db = loadDb();
  const record = db.users[key] ?? createInitialFreeTrialRecord(key, nowMs);
  syncUserTrialCredits(record, nowMs);

  if (typeof usage.elapsedSeconds === "number" && usage.elapsedSeconds > 0) {
    record.remainingSeconds = Math.max(0, record.remainingSeconds - Math.round(usage.elapsedSeconds));
    record.remainingMinutes = Math.max(0, Math.ceil(record.remainingSeconds / 60));
  }
  if (typeof usage.addQuestions === "number" && usage.addQuestions > 0) {
    record.usedQuestions += Math.round(usage.addQuestions);
  }
  if (typeof usage.addCaptures === "number" && usage.addCaptures > 0) {
    record.usedCaptures += Math.round(usage.addCaptures);
  }

  syncUserTrialCredits(record, nowMs);
  record.updatedAt = new Date(nowMs).toISOString();
  db.users[key] = record;
  persistDb();
  return toSnapshot(record, nowMs);
}
