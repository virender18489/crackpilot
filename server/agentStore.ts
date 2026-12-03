import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  AGENT_DEMO_RULES,
  calculateCommission,
  calculateDiscountedOrder,
  findAgentCouponTier,
} from "../src/constants/agentTiers.ts";
import type {
  AccountQuotaSnapshot,
  AgentAccountSummary,
  AgentConsolePayload,
  AgentCouponRecord,
  AgentDemoKeySnapshot,
  AgentPayoutStatus,
  AgentSupportTicketRecord,
  MissingSaleReportRecord,
  UserReferralSummary,
  UserRole,
} from "../src/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, "data");
const DEFAULT_STORE_PATH = process.env.VERCEL
  ? "/tmp/crackpilot-data/agent-partner-store.json"
  : path.resolve(DATA_DIR, "agent-partner-store.json");

interface StoredAgentAccount {
  id: string;
  name: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  status: "Active" | "Suspended";
  installedAppVersion?: string | null;
  lastUpdatedAt?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface StoredAgentDemoKey {
  token: string;
  agentId: string;
  createdAt: string;
  firstLoginAt: number | null;
  expiresAt: number | null;
  lockedDeviceId: string | null;
  questionsUsed: number;
  questionWindowResetAt: number | null;
  capturesUsed: number;
  status: "Active" | "Expired" | "Revoked";
}

interface StoredFriendRewardCoupon {
  code: string;
  ownerEmail: string;
  discountPercent: number;
  status: "ACTIVE" | "USED";
  redeemedByEmail: string | null;
  createdAt: string;
  redeemedAt: string | null;
}

interface StoredUserReferralProfile {
  email: string;
  referralCode: string;
  referredEmails: string[];
  createdAt: string;
}

interface PersistedAgentDb {
  agents: StoredAgentAccount[];
  demoKeys: StoredAgentDemoKey[];
  coupons: AgentCouponRecord[];
  missingSaleReports: MissingSaleReportRecord[];
  supportTickets: AgentSupportTicketRecord[];
  userReferrals: StoredUserReferralProfile[];
  friendRewardCoupons: StoredFriendRewardCoupon[];
}

interface AgentSessionEntry {
  token: string;
  agentId: string;
  email: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

let activeStorePath = DEFAULT_STORE_PATH;
let dbCache: PersistedAgentDb | null = null;
const agentSessions = new Map<string, AgentSessionEntry>();

export function configureAgentStorePathForTest(customPath: string | null): void {
  activeStorePath = customPath || DEFAULT_STORE_PATH;
  dbCache = null;
  agentSessions.clear();
}

export function resetAgentStoreForTest(): void {
  dbCache = {
    agents: [],
    demoKeys: [],
    coupons: [],
    missingSaleReports: [],
    supportTickets: [],
    userReferrals: [],
    friendRewardCoupons: [],
  };
  agentSessions.clear();
  persistStore();
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString("hex");
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function ensureStoreLoaded(): PersistedAgentDb {
  if (dbCache) return dbCache;
  try {
    if (fs.existsSync(activeStorePath)) {
      const parsed = JSON.parse(
        fs.readFileSync(activeStorePath, "utf-8")
      ) as Partial<PersistedAgentDb>;
      dbCache = {
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        demoKeys: Array.isArray(parsed.demoKeys) ? parsed.demoKeys : [],
        coupons: Array.isArray(parsed.coupons) ? parsed.coupons : [],
        missingSaleReports: Array.isArray(parsed.missingSaleReports)
          ? parsed.missingSaleReports
          : [],
        supportTickets: Array.isArray(parsed.supportTickets)
          ? parsed.supportTickets
          : [],
        userReferrals: Array.isArray(parsed.userReferrals)
          ? parsed.userReferrals
          : [],
        friendRewardCoupons: Array.isArray(parsed.friendRewardCoupons)
          ? parsed.friendRewardCoupons
          : [],
      };
      return dbCache;
    }
  } catch (err) {
    console.warn("[AgentStore] Failed to read persisted store, starting fresh:", err);
  }
  dbCache = {
    agents: [],
    demoKeys: [],
    coupons: [],
    missingSaleReports: [],
    supportTickets: [],
    userReferrals: [],
    friendRewardCoupons: [],
  };
  return dbCache;
}

function persistStore(): void {
  if (!dbCache) return;
  try {
    const dir = path.dirname(activeStorePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${activeStorePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(dbCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, activeStorePath);
  } catch (err) {
    console.warn("[AgentStore] Failed to persist store:", err);
  }
}

// =========================================================================
// 1. Agent Accounts & Bearer Session Authentication
// =========================================================================

export function createAgentAccount(params: {
  name: string;
  email: string;
  password: string;
  status?: "Active" | "Suspended";
}):
  | { ok: true; agent: AgentAccountSummary }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const cleanName = params.name.trim().slice(0, 80);
  const cleanEmail = params.email.trim().toLowerCase().slice(0, 120);
  const cleanPass = params.password || "";

  if (!cleanName || cleanName.length < 2) {
    return { ok: false, status: 400, error: "Full name must be at least 2 characters." };
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, status: 400, error: "Enter a valid agent email address." };
  }
  if (cleanPass.length < 6 || cleanPass.length > 128) {
    return { ok: false, status: 400, error: "Password must be at least 6 characters." };
  }
  if (db.agents.some((a) => a.email === cleanEmail)) {
    return { ok: false, status: 409, error: "An agent with this email already exists." };
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(cleanPass, salt);
  const nowIso = new Date().toISOString();

  const record: StoredAgentAccount = {
    id: `agt-${crypto.randomBytes(4).toString("hex")}`,
    name: cleanName,
    email: cleanEmail,
    passwordSalt: salt,
    passwordHash,
    status: params.status === "Suspended" ? "Suspended" : "Active",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.agents.unshift(record);
  persistStore();
  return { ok: true, agent: buildAgentSummary(record) };
}

export function authenticateAgentCredentials(
  email: string,
  password: string
):
  | {
      ok: true;
      agent: { id: string; name: string; email: string; role: "agent"; status: "Active" };
      agentToken: string;
    }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const cleanEmail = (email || "").trim().toLowerCase();
  const agent = db.agents.find((a) => a.email === cleanEmail);
  if (!agent) {
    return { ok: false, status: 401, error: "Invalid email or password." };
  }
  const computed = hashPasswordScrypt(password || "", agent.passwordSalt);
  if (!timingSafeEqualStr(computed, agent.passwordHash)) {
    return { ok: false, status: 401, error: "Invalid email or password." };
  }
  if (agent.status !== "Active") {
    return {
      ok: false,
      status: 403,
      error: "This Agent Partner account is currently suspended. Contact the administrator.",
    };
  }

  const token = `agt_sess_${crypto.randomBytes(24).toString("hex")}`;
  const now = Date.now();
  agentSessions.set(token, {
    token,
    agentId: agent.id,
    email: agent.email,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });

  return {
    ok: true,
    agent: {
      id: agent.id,
      name: agent.name,
      email: agent.email,
      role: "agent",
      status: "Active",
    },
    agentToken: token,
  };
}

export function findAgentByEmail(email: string): StoredAgentAccount | null {
  const db = ensureStoreLoaded();
  const clean = (email || "").trim().toLowerCase();
  return db.agents.find((a) => a.email === clean) ?? null;
}

export function verifyAgentSessionToken(
  token: string
): StoredAgentAccount | null {
  const clean = (token || "").trim();
  if (!clean) return null;
  const sess = agentSessions.get(clean);
  if (!sess) return null;
  if (Date.now() > sess.expiresAt) {
    agentSessions.delete(clean);
    return null;
  }
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === sess.agentId);
  if (!agent || agent.status !== "Active") {
    return null;
  }
  return agent;
}

export function revokeAgentSessionToken(token: string): void {
  agentSessions.delete((token || "").trim());
}

export function updateAgentStatus(
  agentId: string,
  status: "Active" | "Suspended"
): AgentAccountSummary | null {
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) return null;
  agent.status = status;
  agent.updatedAt = new Date().toISOString();
  if (status === "Suspended") {
    for (const [k, s] of agentSessions.entries()) {
      if (s.agentId === agentId) agentSessions.delete(k);
    }
  }
  persistStore();
  return buildAgentSummary(agent);
}

export function updateAgentPassword(params: {
  agentId: string;
  currentPassword: string;
  newPassword: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === params.agentId);
  if (!agent) return { ok: false, status: 404, error: "Agent account not found." };

  const currentHash = hashPasswordScrypt(params.currentPassword || "", agent.passwordSalt);
  if (!timingSafeEqualStr(currentHash, agent.passwordHash)) {
    return { ok: false, status: 400, error: "Current password is incorrect." };
  }
  if (!params.newPassword || params.newPassword.length < 6) {
    return { ok: false, status: 400, error: "New password must be at least 6 characters." };
  }

  const nextSalt = crypto.randomBytes(16).toString("hex");
  agent.passwordSalt = nextSalt;
  agent.passwordHash = hashPasswordScrypt(params.newPassword, nextSalt);
  agent.updatedAt = new Date().toISOString();
  persistStore();
  return { ok: true };
}

function buildAgentSummary(agent: StoredAgentAccount): AgentAccountSummary {
  const db = ensureStoreLoaded();
  const demosCreated = db.demoKeys.filter((d) => d.agentId === agent.id).length;
  const agentCoupons = db.coupons.filter((c) => c.agentId === agent.id);
  const convertedSales = agentCoupons.filter((c) => c.status === "PASS").length;
  const totalCommissionEarned = agentCoupons.reduce(
    (sum, c) => sum + (c.status === "PASS" ? c.commissionEarned : 0),
    0
  );
  const pendingPayout = agentCoupons.reduce(
    (sum, c) => sum + (c.payoutStatus === "PENDING" ? c.commissionEarned : 0),
    0
  );
  const paidPayout = agentCoupons.reduce(
    (sum, c) => sum + (c.payoutStatus === "PAID" ? c.commissionEarned : 0),
    0
  );

  return {
    id: agent.id,
    name: agent.name,
    email: agent.email,
    status: agent.status,
    createdAt: agent.createdAt,
    demosCreated,
    convertedSales,
    totalCommissionEarned,
    pendingPayout,
    paidPayout,
  };
}

export function listAllAgentsForAdmin(): {
  agents: AgentAccountSummary[];
  coupons: AgentCouponRecord[];
  missingSaleReports: MissingSaleReportRecord[];
} {
  const db = ensureStoreLoaded();
  const agentMap = new Map(db.agents.map((a) => [a.id, a.email]));
  return {
    agents: db.agents.map(buildAgentSummary),
    coupons: db.coupons.map((c) => ({
      ...c,
      agentEmail: agentMap.get(c.agentId) || c.agentEmail,
    })),
    missingSaleReports: [...db.missingSaleReports],
  };
}

// =========================================================================
// 2. Controlled 15-Minute Demo Key Engine (Device Lock, 16-Q 60s Refill, 10-Cap Hard Cap)
// =========================================================================

function syncDemoKeyState(key: StoredAgentDemoKey, now: number): boolean {
  let dirty = false;
  if (key.status === "Active" && key.expiresAt !== null && now >= key.expiresAt) {
    key.status = "Expired";
    dirty = true;
  }
  if (key.questionWindowResetAt !== null && now >= key.questionWindowResetAt) {
    key.questionsUsed = 0;
    key.questionWindowResetAt = null;
    dirty = true;
  }
  return dirty;
}

export function buildDemoKeySnapshot(
  key: StoredAgentDemoKey,
  now = Date.now()
): AgentDemoKeySnapshot {
  if (syncDemoKeyState(key, now)) {
    persistStore();
  }
  const remainingSeconds =
    key.status !== "Active"
      ? 0
      : key.expiresAt !== null
        ? Math.max(0, Math.ceil((key.expiresAt - now) / 1000))
        : AGENT_DEMO_RULES.durationMinutes * 60;

  const questionRefillRemainingSeconds =
    key.questionWindowResetAt !== null && now < key.questionWindowResetAt
      ? Math.max(1, Math.ceil((key.questionWindowResetAt - now) / 1000))
      : 0;

  return {
    token: key.token,
    agentId: key.agentId,
    createdAt: key.createdAt,
    firstLoginAt: key.firstLoginAt,
    expiresAt: key.expiresAt,
    remainingSeconds,
    lockedDeviceId: key.lockedDeviceId,
    questionsUsed: key.questionsUsed,
    maxQuestions: AGENT_DEMO_RULES.maxQuestionsPerWindow,
    questionWindowResetAt: key.questionWindowResetAt,
    questionRefillRemainingSeconds,
    capturesUsed: key.capturesUsed,
    maxCaptures: AGENT_DEMO_RULES.maxCapturesHardCap,
    status: key.status,
  };
}

export function buildDemoQuotaSnapshot(
  key: StoredAgentDemoKey,
  now = Date.now()
): AccountQuotaSnapshot {
  const snap = buildDemoKeySnapshot(key, now);
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === key.agentId);

  let blockedReason: string | null = null;
  if (agent && agent.status === "Suspended") {
    blockedReason = "Agent partner account is suspended. Demo key disabled.";
  } else if (snap.status === "Revoked") {
    blockedReason = "This demo key has been revoked.";
  } else if (snap.status === "Expired" || snap.remainingSeconds <= 0) {
    blockedReason =
      "15-minute demo session has expired. Generate a new demo key in Agent Partner Console.";
  }

  return {
    token: snap.token,
    label: agent ? `${agent.name} (15-Min Demo)` : "Agent 15-Min Demo",
    email: agent?.email || "",
    accountType: "DEMO",
    planType: "Demo",
    paymentStatus: "Pending",
    status: snap.status === "Active" ? "Active" : "Expired",
    remainingSeconds: snap.remainingSeconds,
    remainingMinutes: Math.max(0, Math.ceil(snap.remainingSeconds / 60)),
    capturesUsed: snap.capturesUsed,
    captureLimit: snap.maxCaptures,
    promptsUsed: snap.questionsUsed,
    promptLimit: snap.maxQuestions,
    expiresAt: snap.expiresAt ? new Date(snap.expiresAt).toISOString() : null,
    blockedReason,
    isAgentDemo: true,
    lockedDeviceId: snap.lockedDeviceId,
    questionRefillRemainingSeconds: snap.questionRefillRemainingSeconds,
    questionWindowResetAt: snap.questionWindowResetAt,
  };
}

export function generateAgentDemoKey(
  agentId: string,
  now = Date.now()
):
  | { ok: true; demoKey: AgentDemoKeySnapshot }
  | { ok: false; status: number; error: string; activeDemoKey?: AgentDemoKeySnapshot } {
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) {
    return { ok: false, status: 404, error: "Agent not found." };
  }
  if (agent.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended agents cannot generate demo keys." };
  }

  // Sync existing keys for this agent
  let dirty = false;
  for (const k of db.demoKeys) {
    if (k.agentId === agentId && syncDemoKeyState(k, now)) {
      dirty = true;
    }
  }
  if (dirty) persistStore();

  const existingActive = db.demoKeys.find(
    (k) => k.agentId === agentId && k.status === "Active"
  );
  if (existingActive) {
    const snap = buildDemoKeySnapshot(existingActive, now);
    return {
      ok: false,
      status: 409,
      error: `1-Active Token Limit: You already have an active demo key (${snap.token}). Wait for it to expire or revoke it before generating another.`,
      activeDemoKey: snap,
    };
  }

  const seg1 = crypto.randomBytes(2).toString("hex").toUpperCase();
  const seg2 = crypto.randomBytes(2).toString("hex").toUpperCase();
  const token = `DEMO-${seg1}-${seg2}`;

  const created: StoredAgentDemoKey = {
    token,
    agentId,
    createdAt: new Date(now).toISOString(),
    firstLoginAt: null,
    expiresAt: null,
    lockedDeviceId: null,
    questionsUsed: 0,
    questionWindowResetAt: null,
    capturesUsed: 0,
    status: "Active",
  };

  db.demoKeys.unshift(created);
  persistStore();
  return { ok: true, demoKey: buildDemoKeySnapshot(created, now) };
}

export function findAgentDemoKey(token: string): StoredAgentDemoKey | null {
  const db = ensureStoreLoaded();
  const clean = (token || "").trim().toUpperCase();
  if (!clean.startsWith("DEMO-")) return null;
  return db.demoKeys.find((k) => k.token.toUpperCase() === clean) ?? null;
}

export function authenticateDemoKey(
  token: string,
  deviceId: string,
  now = Date.now()
):
  | { ok: true; demoKey: AgentDemoKeySnapshot; quota: AccountQuotaSnapshot }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const key = findAgentDemoKey(token);
  if (!key) {
    return { ok: false, status: 404, error: "Demo key not found." };
  }

  const agent = db.agents.find((a) => a.id === key.agentId);
  if (agent && agent.status === "Suspended") {
    return {
      ok: false,
      status: 403,
      error: "Agent account is suspended. This demo key cannot be used.",
    };
  }

  syncDemoKeyState(key, now);

  if (key.status === "Revoked") {
    return { ok: false, status: 403, error: "This demo key has been revoked." };
  }
  if (key.status === "Expired") {
    persistStore();
    return {
      ok: false,
      status: 403,
      error: "This 15-minute demo key has expired. Ask your agent to generate a new demo key.",
    };
  }

  const cleanDeviceId = (deviceId || "").trim().slice(0, 128);
  if (!cleanDeviceId) {
    return {
      ok: false,
      status: 400,
      error: "Missing device fingerprint for 1-Laptop Device Lock verification.",
    };
  }

  // Permanent 1-Laptop Device Lock
  if (key.lockedDeviceId && key.lockedDeviceId !== cleanDeviceId) {
    return {
      ok: false,
      status: 403,
      error:
        "Device/MAC mismatch: This demo key is permanently locked to the agent's first laptop and cannot be opened on another machine.",
    };
  }

  if (!key.lockedDeviceId) {
    key.lockedDeviceId = cleanDeviceId;
  }

  // 15-minute countdown starts on first login inside Crackpilot overlay
  if (key.firstLoginAt === null) {
    key.firstLoginAt = now;
    key.expiresAt = now + AGENT_DEMO_RULES.durationMs;
  }

  persistStore();
  return {
    ok: true,
    demoKey: buildDemoKeySnapshot(key, now),
    quota: buildDemoQuotaSnapshot(key, now),
  };
}

export function consumeDemoQuestion(
  token: string,
  now = Date.now()
):
  | {
      allowed: true;
      questionsUsed: number;
      maxQuestions: number;
      questionRefillRemainingSeconds: number;
      quota: AccountQuotaSnapshot;
    }
  | {
      allowed: false;
      reason: string;
      questionsUsed: number;
      maxQuestions: number;
      cooldownRemainingSec: number;
      quota: AccountQuotaSnapshot;
    } {
  const key = findAgentDemoKey(token);
  if (!key) {
    return {
      allowed: false,
      reason: "Demo key not found.",
      questionsUsed: 0,
      maxQuestions: AGENT_DEMO_RULES.maxQuestionsPerWindow,
      cooldownRemainingSec: 0,
      quota: {
        token,
        label: "Demo",
        email: "",
        accountType: "DEMO",
        planType: "Demo",
        paymentStatus: "Pending",
        status: "Expired",
        remainingSeconds: 0,
        remainingMinutes: 0,
        capturesUsed: 0,
        captureLimit: AGENT_DEMO_RULES.maxCapturesHardCap,
        promptsUsed: 0,
        promptLimit: AGENT_DEMO_RULES.maxQuestionsPerWindow,
        expiresAt: null,
        blockedReason: "Demo key not found.",
        isAgentDemo: true,
      },
    };
  }

  syncDemoKeyState(key, now);
  const preSnap = buildDemoQuotaSnapshot(key, now);
  if (preSnap.blockedReason) {
    persistStore();
    return {
      allowed: false,
      reason: preSnap.blockedReason,
      questionsUsed: key.questionsUsed,
      maxQuestions: AGENT_DEMO_RULES.maxQuestionsPerWindow,
      cooldownRemainingSec: 0,
      quota: preSnap,
    };
  }

  // If 16 questions used and cooldown has not elapsed yet, hold with live countdown
  if (key.questionsUsed >= AGENT_DEMO_RULES.maxQuestionsPerWindow) {
    if (key.questionWindowResetAt === null) {
      key.questionWindowResetAt = now + AGENT_DEMO_RULES.questionRefillWindowMs;
      persistStore();
    }
    const cooldownRemainingSec = Math.max(
      1,
      Math.ceil((key.questionWindowResetAt - now) / 1000)
    );
    return {
      allowed: false,
      reason: `Refilling 16 questions in ${cooldownRemainingSec}s...`,
      questionsUsed: key.questionsUsed,
      maxQuestions: AGENT_DEMO_RULES.maxQuestionsPerWindow,
      cooldownRemainingSec,
      quota: buildDemoQuotaSnapshot(key, now),
    };
  }

  key.questionsUsed += 1;
  if (key.questionsUsed >= AGENT_DEMO_RULES.maxQuestionsPerWindow) {
    key.questionWindowResetAt = now + AGENT_DEMO_RULES.questionRefillWindowMs;
  }

  persistStore();
  const snap = buildDemoQuotaSnapshot(key, now);
  return {
    allowed: true,
    questionsUsed: key.questionsUsed,
    maxQuestions: AGENT_DEMO_RULES.maxQuestionsPerWindow,
    questionRefillRemainingSeconds: snap.questionRefillRemainingSeconds || 0,
    quota: snap,
  };
}

export function consumeDemoCapture(
  token: string,
  now = Date.now()
):
  | {
      allowed: true;
      capturesUsed: number;
      maxCaptures: number;
      quota: AccountQuotaSnapshot;
    }
  | {
      allowed: false;
      reason: string;
      capturesUsed: number;
      maxCaptures: number;
      quota: AccountQuotaSnapshot;
    } {
  const key = findAgentDemoKey(token);
  if (!key) {
    return {
      allowed: false,
      reason: "Demo key not found.",
      capturesUsed: 0,
      maxCaptures: AGENT_DEMO_RULES.maxCapturesHardCap,
      quota: {
        token,
        label: "Demo",
        email: "",
        accountType: "DEMO",
        planType: "Demo",
        paymentStatus: "Pending",
        status: "Expired",
        remainingSeconds: 0,
        remainingMinutes: 0,
        capturesUsed: 0,
        captureLimit: AGENT_DEMO_RULES.maxCapturesHardCap,
        promptsUsed: 0,
        promptLimit: AGENT_DEMO_RULES.maxQuestionsPerWindow,
        expiresAt: null,
        blockedReason: "Demo key not found.",
        isAgentDemo: true,
      },
    };
  }

  syncDemoKeyState(key, now);
  const preSnap = buildDemoQuotaSnapshot(key, now);
  if (preSnap.blockedReason) {
    persistStore();
    return {
      allowed: false,
      reason: preSnap.blockedReason,
      capturesUsed: key.capturesUsed,
      maxCaptures: AGENT_DEMO_RULES.maxCapturesHardCap,
      quota: preSnap,
    };
  }

  // Hard cap 10 captures — NEVER refills after 1 minute!
  if (key.capturesUsed >= AGENT_DEMO_RULES.maxCapturesHardCap) {
    return {
      allowed: false,
      reason: `Demo capture limit (${AGENT_DEMO_RULES.maxCapturesHardCap}/${AGENT_DEMO_RULES.maxCapturesHardCap}) reached`,
      capturesUsed: key.capturesUsed,
      maxCaptures: AGENT_DEMO_RULES.maxCapturesHardCap,
      quota: preSnap,
    };
  }

  key.capturesUsed += 1;
  persistStore();
  return {
    allowed: true,
    capturesUsed: key.capturesUsed,
    maxCaptures: AGENT_DEMO_RULES.maxCapturesHardCap,
    quota: buildDemoQuotaSnapshot(key, now),
  };
}

// =========================================================================
// 3. Single-Use Agent Coupons + Friend Referral Codes & 10% OFF Reward Coupons
// =========================================================================

export function generateAgentCoupon(params: {
  agentId: string;
  discountPercent: number;
}):
  | { ok: true; coupon: AgentCouponRecord }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === params.agentId);
  if (!agent) {
    return { ok: false, status: 404, error: "Agent not found." };
  }
  if (agent.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended agents cannot generate coupons." };
  }

  const tier = findAgentCouponTier(params.discountPercent);
  if (!tier) {
    return {
      ok: false,
      status: 400,
      error: "Invalid discount tier. Allowed tiers: 5%, 10%, 15%, 20%, 25%, 30%, 35%.",
    };
  }

  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const code = `SAVE${tier.discountPercent}-${suffix}`;

  const coupon: AgentCouponRecord = {
    code,
    agentId: agent.id,
    agentEmail: agent.email,
    discountPercent: tier.discountPercent,
    commissionPercent: tier.commissionPercent,
    status: "ACTIVE",
    customerEmail: null,
    orderValue: null,
    commissionEarned: 0,
    payoutStatus: "NONE",
    razorpayOrderId: null,
    razorpayPaymentId: null,
    createdAt: new Date().toISOString(),
    redeemedAt: null,
  };

  db.coupons.unshift(coupon);
  persistStore();
  return { ok: true, coupon };
}

export function getOrCreateUserReferralProfile(email: string): UserReferralSummary {
  const db = ensureStoreLoaded();
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanEmail) {
    return {
      referralCode: "REF-GUEST000",
      referredCount: 0,
      availableCoupons: 0,
      rewardCoupons: [],
    };
  }

  let profile = db.userReferrals.find((u) => u.email === cleanEmail);
  if (!profile) {
    const prefix = cleanEmail
      .split("@")[0]
      .replace(/[^a-zA-Z0-9]/g, "")
      .toUpperCase()
      .slice(0, 4)
      .padEnd(4, "X");
    const hashDigits = String(
      parseInt(crypto.createHash("sha256").update(cleanEmail).digest("hex").slice(0, 6), 16) %
        9000 +
        1000
    );
    profile = {
      email: cleanEmail,
      referralCode: `REF-${prefix}${hashDigits}`,
      referredEmails: [],
      createdAt: new Date().toISOString(),
    };
    db.userReferrals.unshift(profile);
    persistStore();
  }

  const rewards = db.friendRewardCoupons.filter((c) => c.ownerEmail === cleanEmail);
  return {
    referralCode: profile.referralCode,
    referredCount: profile.referredEmails.length,
    availableCoupons: rewards.filter((r) => r.status === "ACTIVE").length,
    rewardCoupons: rewards.map((r) => ({
      code: r.code,
      discountPercent: r.discountPercent,
      status: r.status,
      createdAt: r.createdAt,
    })),
  };
}

export interface ValidatedCouponResult {
  valid: true;
  kind: "agent_coupon" | "friend_referral" | "friend_reward";
  code: string;
  discountPercent: number;
  commissionPercent: number;
  baseAmount: number;
  discountAmount: number;
  payableAmount: number;
  label: string;
}

export function validateCouponForCheckout(params: {
  code: string;
  baseAmount: number;
  customerEmail?: string;
}): ValidatedCouponResult | { valid: false; error: string } {
  const db = ensureStoreLoaded();
  const cleanCode = (params.code || "").trim().toUpperCase();
  if (!cleanCode) {
    return { valid: false, error: "Enter a coupon or referral code." };
  }
  const cleanCustomer = (params.customerEmail || "").trim().toLowerCase();

  // 1. Check Agent Partner Single-Use Coupons
  const agentCoupon = db.coupons.find((c) => c.code.toUpperCase() === cleanCode);
  if (agentCoupon) {
    if (agentCoupon.status !== "ACTIVE") {
      return {
        valid: false,
        error: "This single-use partner coupon has already been redeemed and cannot be reused.",
      };
    }
    const agent = db.agents.find((a) => a.id === agentCoupon.agentId);
    if (agent && agent.status === "Suspended") {
      return {
        valid: false,
        error: "This partner coupon is no longer active.",
      };
    }
    const calc = calculateDiscountedOrder(params.baseAmount, agentCoupon.discountPercent);
    return {
      valid: true,
      kind: "agent_coupon",
      code: agentCoupon.code,
      discountPercent: agentCoupon.discountPercent,
      commissionPercent: agentCoupon.commissionPercent,
      baseAmount: calc.baseAmount,
      discountAmount: calc.discountAmount,
      payableAmount: calc.payableAmount,
      label: `Partner Coupon (${agentCoupon.discountPercent}% OFF)`,
    };
  }

  // 2. Check Friend Reward 10% OFF Single-Use Coupons
  const rewardCoupon = db.friendRewardCoupons.find(
    (c) => c.code.toUpperCase() === cleanCode
  );
  if (rewardCoupon) {
    if (rewardCoupon.status !== "ACTIVE") {
      return {
        valid: false,
        error: "This 10% OFF reward coupon has already been used.",
      };
    }
    const calc = calculateDiscountedOrder(params.baseAmount, rewardCoupon.discountPercent);
    return {
      valid: true,
      kind: "friend_reward",
      code: rewardCoupon.code,
      discountPercent: rewardCoupon.discountPercent,
      commissionPercent: 0,
      baseAmount: calc.baseAmount,
      discountAmount: calc.discountAmount,
      payableAmount: calc.payableAmount,
      label: `Referral Reward (${rewardCoupon.discountPercent}% OFF)`,
    };
  }

  // 3. Check User Friend Referral Codes (REF-XXXX → 5% OFF for friend, 10% OFF reward for referrer)
  const refProfile = db.userReferrals.find(
    (u) => u.referralCode.toUpperCase() === cleanCode
  );
  if (refProfile) {
    if (cleanCustomer && refProfile.email === cleanCustomer) {
      return {
        valid: false,
        error: "You cannot apply your own referral code. Share it with a friend to earn a 10% OFF coupon!",
      };
    }
    const calc = calculateDiscountedOrder(params.baseAmount, 5);
    return {
      valid: true,
      kind: "friend_referral",
      code: refProfile.referralCode,
      discountPercent: 5,
      commissionPercent: 0,
      baseAmount: calc.baseAmount,
      discountAmount: calc.discountAmount,
      payableAmount: calc.payableAmount,
      label: "Friend Referral Code (5% OFF)",
    };
  }

  return {
    valid: false,
    error: "Invalid or expired coupon code.",
  };
}

export function redeemCouponOnPayment(params: {
  code: string;
  customerEmail: string;
  paidAmount: number;
  razorpayOrderId: string;
  razorpayPaymentId: string;
}):
  | {
      ok: true;
      kind: "agent_coupon" | "friend_referral" | "friend_reward";
      coupon?: AgentCouponRecord;
      grantedRewardCouponCode?: string;
    }
  | { ok: false; error: string } {
  const db = ensureStoreLoaded();
  const cleanCode = (params.code || "").trim().toUpperCase();
  const cleanEmail = (params.customerEmail || "customer@crackpilot.app")
    .trim()
    .toLowerCase();

  // 1. Agent Single-Use Coupon
  const agentCoupon = db.coupons.find((c) => c.code.toUpperCase() === cleanCode);
  if (agentCoupon) {
    if (agentCoupon.status !== "ACTIVE") {
      return { ok: false, error: "Coupon has already been redeemed." };
    }
    const paid = Math.max(0, Math.round(params.paidAmount));
    const commissionEarned = calculateCommission(paid, agentCoupon.commissionPercent);
    agentCoupon.status = "PASS";
    agentCoupon.customerEmail = cleanEmail;
    agentCoupon.orderValue = paid;
    agentCoupon.commissionEarned = commissionEarned;
    agentCoupon.payoutStatus = commissionEarned > 0 ? "PENDING" : "NONE";
    agentCoupon.razorpayOrderId = params.razorpayOrderId;
    agentCoupon.razorpayPaymentId = params.razorpayPaymentId;
    agentCoupon.redeemedAt = new Date().toISOString();
    persistStore();
    return { ok: true, kind: "agent_coupon", coupon: { ...agentCoupon } };
  }

  // 2. Friend Reward 10% OFF Coupon
  const rewardCoupon = db.friendRewardCoupons.find(
    (c) => c.code.toUpperCase() === cleanCode
  );
  if (rewardCoupon) {
    if (rewardCoupon.status !== "ACTIVE") {
      return { ok: false, error: "Reward coupon has already been used." };
    }
    rewardCoupon.status = "USED";
    rewardCoupon.redeemedByEmail = cleanEmail;
    rewardCoupon.redeemedAt = new Date().toISOString();
    persistStore();
    return { ok: true, kind: "friend_reward" };
  }

  // 3. Friend Referral Code → Grant referrer a 10% OFF coupon
  const refProfile = db.userReferrals.find(
    (u) => u.referralCode.toUpperCase() === cleanCode
  );
  if (refProfile) {
    if (!refProfile.referredEmails.includes(cleanEmail)) {
      refProfile.referredEmails.push(cleanEmail);
    }
    const rewardCode = `REWARD10-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    db.friendRewardCoupons.unshift({
      code: rewardCode,
      ownerEmail: refProfile.email,
      discountPercent: 10,
      status: "ACTIVE",
      redeemedByEmail: null,
      createdAt: new Date().toISOString(),
      redeemedAt: null,
    });
    persistStore();
    return {
      ok: true,
      kind: "friend_referral",
      grantedRewardCouponCode: rewardCode,
    };
  }

  return { ok: false, error: "Coupon not found." };
}

export function updateCouponPayoutStatus(
  code: string,
  payoutStatus: AgentPayoutStatus
): AgentCouponRecord | null {
  const db = ensureStoreLoaded();
  const cleanCode = (code || "").trim().toUpperCase();
  const coupon = db.coupons.find((c) => c.code.toUpperCase() === cleanCode);
  if (!coupon) return null;
  coupon.payoutStatus = payoutStatus;
  persistStore();
  return { ...coupon };
}

// =========================================================================
// 4. Missing Sale Reports, Support Tickets & Agent Console Snapshot
// =========================================================================

export function createMissingSaleReport(params: {
  agentId: string;
  agentEmail: string;
  customerEmail: string;
  orderAmount: number;
  paymentRef: string;
  notes?: string;
}):
  | { ok: true; report: MissingSaleReportRecord }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const cleanCustomer = params.customerEmail.trim().toLowerCase();
  if (!cleanCustomer || !cleanCustomer.includes("@")) {
    return { ok: false, status: 400, error: "Enter a valid customer email." };
  }
  const amount = Math.round(Number(params.orderAmount) || 0);
  if (amount <= 0) {
    return { ok: false, status: 400, error: "Enter a valid order amount." };
  }
  const cleanRef = (params.paymentRef || "").trim().slice(0, 120);
  if (!cleanRef) {
    return { ok: false, status: 400, error: "Enter Payment Screenshot link or UTR reference." };
  }

  const report: MissingSaleReportRecord = {
    id: `msr-${crypto.randomBytes(4).toString("hex")}`,
    agentId: params.agentId,
    agentEmail: params.agentEmail,
    customerEmail: cleanCustomer,
    orderAmount: amount,
    paymentRef: cleanRef,
    notes: (params.notes || "").trim().slice(0, 500),
    status: "Pending",
    createdAt: new Date().toISOString(),
  };

  db.missingSaleReports.unshift(report);
  persistStore();
  return { ok: true, report };
}

export function createSupportTicket(params: {
  userId: string;
  userEmail: string;
  userRole: UserRole;
  subject: string;
  message: string;
}):
  | { ok: true; ticket: AgentSupportTicketRecord }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const subject = (params.subject || "").trim().slice(0, 140);
  const message = (params.message || "").trim().slice(0, 2000);
  if (!subject || subject.length < 3) {
    return { ok: false, status: 400, error: "Enter a subject (at least 3 characters)." };
  }
  if (!message || message.length < 5) {
    return { ok: false, status: 400, error: "Enter ticket details (at least 5 characters)." };
  }

  const ticket: AgentSupportTicketRecord = {
    id: `tkt-${crypto.randomBytes(4).toString("hex")}`,
    userId: params.userId,
    userEmail: params.userEmail.trim().toLowerCase(),
    userRole: params.userRole,
    subject,
    message,
    status: "Open",
    createdAt: new Date().toISOString(),
  };

  db.supportTickets.unshift(ticket);
  persistStore();
  return { ok: true, ticket };
}

export function listSupportTicketsForUser(email: string): AgentSupportTicketRecord[] {
  const db = ensureStoreLoaded();
  const clean = (email || "").trim().toLowerCase();
  return db.supportTickets.filter((t) => t.userEmail === clean);
}

export function getAgentConsolePayload(
  agentId: string,
  now = Date.now()
): AgentConsolePayload | null {
  const db = ensureStoreLoaded();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) return null;

  let dirty = false;
  for (const k of db.demoKeys) {
    if (k.agentId === agentId && syncDemoKeyState(k, now)) {
      dirty = true;
    }
  }
  if (dirty) persistStore();

  const summary = buildAgentSummary(agent);
  const activeKey = db.demoKeys.find(
    (k) => k.agentId === agentId && k.status === "Active"
  );
  const coupons = db.coupons.filter((c) => c.agentId === agentId);
  const missingSaleReports = db.missingSaleReports.filter(
    (r) => r.agentId === agentId
  );
  const supportTickets = db.supportTickets.filter(
    (t) => t.userId === agentId || t.userEmail === agent.email
  );

  return {
    agent: {
      id: agent.id,
      name: agent.name,
      email: agent.email,
      status: agent.status,
      installedAppVersion: agent.installedAppVersion ?? null,
      lastUpdatedAt: agent.lastUpdatedAt ?? null,
      acknowledgedVersion: agent.acknowledgedVersion ?? null,
      pendingUpdateVersion: agent.pendingUpdateVersion ?? null,
    },
    kpis: {
      demosCreated: summary.demosCreated,
      convertedSales: summary.convertedSales,
      totalCommissionEarned: summary.totalCommissionEarned,
      pendingPayout: summary.pendingPayout,
      paidPayout: summary.paidPayout,
    },
    activeDemoKey: activeKey ? buildDemoKeySnapshot(activeKey, now) : null,
    coupons,
    missingSaleReports,
    supportTickets,
  };
}

export function recordLocalAgentAppVersion(params: {
  agentId?: string;
  email?: string;
  appVersion?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
}): {
  installedAppVersion: string | null;
  lastUpdatedAt: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
} | null {
  const db = ensureStoreLoaded();
  const cleanEmail = (params.email || "").trim().toLowerCase();
  const agent = db.agents.find(
    (a) =>
      (params.agentId && a.id === params.agentId) ||
      (cleanEmail && a.email === cleanEmail)
  );
  if (!agent) return null;

  const nowIso = new Date().toISOString();
  let changed = false;
  if (params.appVersion) {
    agent.installedAppVersion = params.appVersion;
    agent.lastUpdatedAt = nowIso;
    changed = true;
  }
  if (params.acknowledgedVersion !== undefined) {
    agent.acknowledgedVersion = params.acknowledgedVersion;
    changed = true;
  }
  if (params.pendingUpdateVersion !== undefined) {
    agent.pendingUpdateVersion = params.pendingUpdateVersion;
    changed = true;
  }
  if (changed) {
    agent.updatedAt = nowIso;
    persistStore();
  }
  return {
    installedAppVersion: agent.installedAppVersion ?? null,
    lastUpdatedAt: agent.lastUpdatedAt ?? null,
    acknowledgedVersion: agent.acknowledgedVersion ?? null,
    pendingUpdateVersion: agent.pendingUpdateVersion ?? null,
  };
}

export function getLocalAgentAppVersionInfo(agentIdOrEmail: string): {
  installedAppVersion: string | null;
  lastUpdatedAt: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
} | null {
  const db = ensureStoreLoaded();
  const key = (agentIdOrEmail || "").trim();
  const lower = key.toLowerCase();
  const agent = db.agents.find((a) => a.id === key || a.email === lower);
  if (!agent) return null;
  return {
    installedAppVersion: agent.installedAppVersion ?? null,
    lastUpdatedAt: agent.lastUpdatedAt ?? null,
    acknowledgedVersion: agent.acknowledgedVersion ?? null,
    pendingUpdateVersion: agent.pendingUpdateVersion ?? null,
  };
}
