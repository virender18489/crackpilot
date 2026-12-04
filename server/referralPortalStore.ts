import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  MIN_WITHDRAWAL_INR,
  calculateFirstPurchaseCommission,
  calculateRenewalCommission,
  computeWithdrawableBalance,
  getCommissionSlabBucket,
  normalizeReferralPlanCode,
} from "../src/utils/referralCommission.ts";
import {
  appendFirestorePortalAuditLog,
  isFirebaseConfigured,
  loadFirestoreReferralPortalState,
  saveFirestoreReferralPortalState,
} from "../api/_firebase.ts";
import type {
  AssignedReferralRecord,
  EmailCheckLogRecord,
  EmailCheckOutcome,
  EmailEligibilityCheckResult,
  EmployeeBankDetails,
  LedgerTransactionRecord,
  MonthlyMetricPoint,
  PortalActivityLogRecord,
  ReferralPortalEmployee,
  WithdrawalRequestRecord,
  WithdrawalStatus,
} from "../src/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IS_VERCEL = Boolean(process.env.VERCEL);
const DATA_DIR = IS_VERCEL
  ? "/tmp/crackpilot-data"
  : path.resolve(__dirname, "data");
const DEFAULT_PORTAL_STORE_PATH = path.resolve(
  DATA_DIR,
  "referral-portal-store.json"
);

interface StoredEmployeeRecord {
  id: string;
  name: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  status: "Active" | "Suspended";
  walletBalance: number;
  totalCommissionEarned: number;
  firstPurchaseCommission: number;
  renewalCommission: number;
  approvedPayouts: number;
  bankDetails: EmployeeBankDetails;
  createdAt: string;
  updatedAt: string;
}

interface StoredEligibleCustomer {
  email: string;
  name: string;
  planCode: string;
  planBadge: string;
  durationMinutes: number;
  hasApprovedPurchase: boolean;
  updatedAt: string;
}

interface PersistedPortalDb {
  nextCommissionSeq: number;
  nextWithdrawalSeq: number;
  employees: StoredEmployeeRecord[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  ledger: LedgerTransactionRecord[];
  activityLogs: PortalActivityLogRecord[];
  emailChecks: EmailCheckLogRecord[];
  eligibleCustomers: StoredEligibleCustomer[];
}

export interface PortalSessionEntry {
  token: string;
  role: "employee" | "admin";
  actorId: string;
  email: string;
  name: string;
  createdAt: number;
  expiresAt: number;
}

export interface ExternalCustomerLookupResult {
  exists: boolean;
  hasApprovedPurchase: boolean;
  userName?: string;
  planLabel?: string;
  durationMinutes?: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const FIRESTORE_HYDRATE_TTL_MS = 2_500;

function getPortalSigningSecret(): string {
  return (
    process.env.PORTAL_SESSION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    "crackpilot-portal-hmac-signing-key-v2"
  );
}

let activeStorePath = DEFAULT_PORTAL_STORE_PATH;
let dbCache: PersistedPortalDb | null = null;
let lastFirestoreHydrateAt = 0;
let disableFirestoreForTests = false;
const portalSessions = new Map<string, PortalSessionEntry>();
const revokedTokens = new Set<string>();

export function configureReferralPortalStoreForTest(
  customPath: string | null
): void {
  activeStorePath = customPath || DEFAULT_PORTAL_STORE_PATH;
  disableFirestoreForTests = Boolean(customPath);
  dbCache = null;
  lastFirestoreHydrateAt = 0;
  portalSessions.clear();
  revokedTokens.clear();
}

export function resetReferralPortalStoreForTest(): void {
  dbCache = createEmptyDb();
  portalSessions.clear();
  revokedTokens.clear();
  persistStore();
}

function createEmptyDb(): PersistedPortalDb {
  return {
    nextCommissionSeq: 101,
    nextWithdrawalSeq: 11,
    employees: [],
    referrals: [],
    withdrawals: [],
    ledger: [],
    activityLogs: [],
    emailChecks: [],
    eligibleCustomers: [],
  };
}

function normalizeWithdrawalStatus(raw: string | undefined): WithdrawalStatus {
  const up = String(raw || "PENDING").trim().toUpperCase();
  if (up === "APPROVED") return "APPROVED";
  if (up === "DECLINED" || up === "REJECTED") return "DECLINED";
  if (up === "CANCELLED" || up === "CANCELED") return "CANCELLED";
  return "PENDING";
}

function normalizePersistedDb(
  parsed: Partial<PersistedPortalDb> | null | undefined
): PersistedPortalDb {
  if (!parsed || typeof parsed !== "object") return createEmptyDb();
  const withdrawals = Array.isArray(parsed.withdrawals)
    ? parsed.withdrawals.map((w) => ({
        ...w,
        status: normalizeWithdrawalStatus(w.status),
      }))
    : [];
  return {
    nextCommissionSeq:
      typeof parsed.nextCommissionSeq === "number"
        ? parsed.nextCommissionSeq
        : 101,
    nextWithdrawalSeq:
      typeof parsed.nextWithdrawalSeq === "number"
        ? parsed.nextWithdrawalSeq
        : 11,
    employees: Array.isArray(parsed.employees) ? parsed.employees : [],
    referrals: Array.isArray(parsed.referrals) ? parsed.referrals : [],
    withdrawals,
    ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
    activityLogs: Array.isArray(parsed.activityLogs) ? parsed.activityLogs : [],
    emailChecks: Array.isArray(parsed.emailChecks) ? parsed.emailChecks : [],
    eligibleCustomers: Array.isArray(parsed.eligibleCustomers)
      ? parsed.eligibleCustomers
      : [],
  };
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString("hex");
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function signStatelessPortalToken(payload: {
  role: "employee" | "admin";
  actorId: string;
  email: string;
  name: string;
  createdAt: number;
  expiresAt: number;
}): string {
  const prefix = payload.role === "admin" ? "padm_v2" : "pagt_v2";
  const bodyB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getPortalSigningSecret())
    .update(`${prefix}.${bodyB64}`)
    .digest("base64url");
  return `${prefix}.${bodyB64}.${sig}`;
}

function verifyStatelessPortalToken(token: string): PortalSessionEntry | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [prefix, bodyB64, sig] = parts;
  if (prefix !== "padm_v2" && prefix !== "pagt_v2") return null;
  const expectedSig = crypto
    .createHmac("sha256", getPortalSigningSecret())
    .update(`${prefix}.${bodyB64}`)
    .digest("base64url");
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, "base64url").toString("utf8")
    ) as {
      role?: "employee" | "admin";
      actorId?: string;
      email?: string;
      name?: string;
      createdAt?: number;
      expiresAt?: number;
    };
    if (
      (parsed.role !== "employee" && parsed.role !== "admin") ||
      !parsed.actorId ||
      !parsed.email ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    if (Date.now() > parsed.expiresAt) return null;
    return {
      token,
      role: parsed.role,
      actorId: parsed.actorId,
      email: parsed.email,
      name: parsed.name || (parsed.role === "admin" ? "Super Admin" : "Agent"),
      createdAt: parsed.createdAt || Date.now(),
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function ensureStoreLoaded(): PersistedPortalDb {
  if (dbCache) return dbCache;
  try {
    if (fs.existsSync(activeStorePath)) {
      const parsed = JSON.parse(
        fs.readFileSync(activeStorePath, "utf-8")
      ) as Partial<PersistedPortalDb>;
      dbCache = normalizePersistedDb(parsed);
      return dbCache;
    }
  } catch (err) {
    console.warn("[ReferralPortalStore] Failed to load store:", err);
  }
  dbCache = createEmptyDb();
  return dbCache;
}

function persistStore(): void {
  if (!dbCache) return;
  try {
    fs.mkdirSync(path.dirname(activeStorePath), { recursive: true });
    const tmp = `${activeStorePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(dbCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, activeStorePath);
  } catch (err) {
    console.warn("[ReferralPortalStore] Failed to persist store:", err);
  }
  if (!disableFirestoreForTests && isFirebaseConfigured()) {
    void saveFirestoreReferralPortalState(
      dbCache as unknown as Record<string, unknown>
    );
  }
}

/**
 * Hydrates the Referral Portal store from Firestore (used on Vercel Serverless cold starts
 * and before critical reads/mutations so multi-instance state stays consistent).
 */
export async function hydrateReferralPortalStore(
  force = false
): Promise<void> {
  if (disableFirestoreForTests || !isFirebaseConfigured()) {
    ensureStoreLoaded();
    return;
  }
  const now = Date.now();
  if (!force && dbCache && now - lastFirestoreHydrateAt < FIRESTORE_HYDRATE_TTL_MS) {
    return;
  }
  try {
    const remote = await loadFirestoreReferralPortalState();
    if (remote) {
      dbCache = normalizePersistedDb(remote as Partial<PersistedPortalDb>);
      lastFirestoreHydrateAt = now;
      try {
        fs.mkdirSync(path.dirname(activeStorePath), { recursive: true });
        fs.writeFileSync(activeStorePath, JSON.stringify(dbCache, null, 2), {
          mode: 0o600,
        });
      } catch {
        // Non-fatal local cache write
      }
      return;
    }
  } catch (err) {
    console.warn("[ReferralPortalStore] Firestore hydrate skipped:", err);
  }
  ensureStoreLoaded();
  lastFirestoreHydrateAt = now;
}

export async function flushReferralPortalStore(): Promise<void> {
  if (!dbCache || disableFirestoreForTests || !isFirebaseConfigured()) return;
  await saveFirestoreReferralPortalState(
    dbCache as unknown as Record<string, unknown>
  );
}

export function appendPortalActivityLog(params: {
  actorId: string;
  actorName?: string;
  actorEmail: string;
  actorRole: "employee" | "admin";
  action: string;
  details: string;
  ipAddress?: string;
  timestamp?: string;
}): PortalActivityLogRecord {
  const db = ensureStoreLoaded();
  const entry: PortalActivityLogRecord = {
    id: `act-${crypto.randomBytes(4).toString("hex")}`,
    actorId: params.actorId,
    actorName: params.actorName,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: params.action,
    details: params.details,
    ipAddress: (params.ipAddress || "127.0.0.1").trim(),
    timestamp: params.timestamp || new Date().toISOString(),
  };
  db.activityLogs.unshift(entry);
  if (db.activityLogs.length > 800) {
    db.activityLogs.length = 800;
  }
  persistStore();
  if (!disableFirestoreForTests && isFirebaseConfigured()) {
    void appendFirestorePortalAuditLog(entry);
  }
  return entry;
}

function appendEmailCheckLog(params: {
  agent: StoredEmployeeRecord;
  checkedEmail: string;
  existsInApp: boolean;
  hasApprovedPurchase: boolean;
  notAssignedToAnother: boolean;
  outcome: EmailCheckOutcome;
  planBadge: string | null;
  commissionPreview: number;
  ipAddress?: string;
  timestamp?: string;
}): EmailCheckLogRecord {
  const db = ensureStoreLoaded();
  const nowIso = params.timestamp || new Date().toISOString();
  const ipAddress = (params.ipAddress || "127.0.0.1").trim();

  const record: EmailCheckLogRecord = {
    id: `chk-${crypto.randomBytes(4).toString("hex")}`,
    agentId: params.agent.id,
    agentName: params.agent.name,
    agentEmail: params.agent.email,
    checkedEmail: params.checkedEmail,
    existsInApp: params.existsInApp,
    hasApprovedPurchase: params.hasApprovedPurchase,
    notAssignedToAnother: params.notAssignedToAnother,
    outcome: params.outcome,
    planBadge: params.planBadge,
    commissionPreview: params.commissionPreview,
    ipAddress,
    timestamp: nowIso,
  };

  db.emailChecks.unshift(record);
  if (db.emailChecks.length > 1500) {
    db.emailChecks.length = 1500;
  }

  const outcomeLabelMap: Record<EmailCheckOutcome, string> = {
    ELIGIBLE: `Eligible${params.planBadge ? ` (${params.planBadge}, ₹${params.commissionPreview})` : ""}`,
    ASSIGNED: `Verified & Assigned${params.planBadge ? ` (${params.planBadge}, ₹${params.commissionPreview})` : ""}`,
    ALREADY_ASSIGNED: "Already assigned to another agent",
    NOT_FOUND: "User not found in CrackPilot",
    UNPAID: "No approved purchase / active paid plan",
    INVALID: "Invalid email format",
  };

  appendPortalActivityLog({
    actorId: params.agent.id,
    actorName: params.agent.name,
    actorEmail: params.agent.email,
    actorRole: "employee",
    action: "Email Checked",
    details: `Checked ${params.checkedEmail} | Result: ${outcomeLabelMap[params.outcome]}`,
    ipAddress,
    timestamp: nowIso,
  });

  return record;
}

function appendLedgerEntry(params: {
  employee: StoredEmployeeRecord;
  type: "CREDIT" | "DEBIT";
  reference: string;
  amount: number;
  nowIso: string;
}): LedgerTransactionRecord {
  const db = ensureStoreLoaded();
  const beforeBalance = params.employee.walletBalance;
  const delta = Math.max(0, Math.round(params.amount));
  const afterBalance =
    params.type === "CREDIT"
      ? beforeBalance + delta
      : Math.max(0, beforeBalance - delta);

  params.employee.walletBalance = afterBalance;

  const tx: LedgerTransactionRecord = {
    id: `tx-${crypto.randomBytes(4).toString("hex")}`,
    employeeId: params.employee.id,
    type: params.type,
    reference: params.reference,
    beforeBalance,
    amount: delta,
    afterBalance,
    timestamp: params.nowIso,
  };
  db.ledger.unshift(tx);
  if (db.ledger.length > 1500) {
    db.ledger.length = 1500;
  }
  return tx;
}

function buildEmployeeDto(emp: StoredEmployeeRecord): ReferralPortalEmployee {
  const db = ensureStoreLoaded();
  const empReferrals = db.referrals.filter((r) => r.employeeId === emp.id);
  const empWithdrawals = db.withdrawals.filter((w) => w.employeeId === emp.id);
  const empLedger = db.ledger.filter((l) => l.employeeId === emp.id);
  const empChecks = db.emailChecks.filter((c) => c.agentId === emp.id);

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const monthPrefix = now.toISOString().slice(0, 7);

  const todayUsers = empReferrals.filter((r) =>
    r.assignedAt.startsWith(todayStr)
  ).length;

  const todayEarnings = empLedger
    .filter(
      (l) =>
        l.type === "CREDIT" &&
        l.reference.startsWith("COMMISSION") &&
        l.timestamp.startsWith(todayStr)
    )
    .reduce((sum, l) => sum + l.amount, 0);

  const monthEarnings = empLedger
    .filter(
      (l) =>
        l.type === "CREDIT" &&
        l.reference.startsWith("COMMISSION") &&
        l.timestamp.startsWith(monthPrefix)
    )
    .reduce((sum, l) => sum + l.amount, 0);

  const pendingWithdrawal = empWithdrawals
    .filter((w) => w.status === "PENDING")
    .reduce((sum, w) => sum + w.amount, 0);

  const planBreakdown = {
    halfHour: 0,
    standardHourly: 0,
    hours30: 0,
    hours40: 0,
  };
  let totalRenewals = 0;
  for (const r of empReferrals) {
    totalRenewals += r.renewalsCount;
    const norm = normalizeReferralPlanCode({ planCode: r.currentPlanCode });
    const bucket = getCommissionSlabBucket(norm.durationMinutes);
    if (bucket === "half_hour") planBreakdown.halfHour += 1;
    else if (bucket === "standard_hourly") planBreakdown.standardHourly += 1;
    else if (bucket === "hours_30") planBreakdown.hours30 += 1;
    else planBreakdown.hours40 += 1;
  }

  const withdrawCalc = computeWithdrawableBalance(emp.walletBalance);

  return {
    id: emp.id,
    name: emp.name,
    email: emp.email,
    status: emp.status,
    walletBalance: emp.walletBalance,
    withdrawableBalance: withdrawCalc.withdrawable,
    totalCommissionEarned: emp.totalCommissionEarned,
    firstPurchaseCommission: emp.firstPurchaseCommission,
    renewalCommission: emp.renewalCommission,
    pendingWithdrawal,
    approvedPayouts: emp.approvedPayouts,
    totalUsers: empReferrals.length,
    totalSales: empReferrals.length + totalRenewals,
    todayUsers,
    todayEarnings,
    monthEarnings,
    planBreakdown,
    totalRenewals,
    totalEmailChecks: empChecks.length,
    bankDetails: { ...emp.bankDetails },
    createdAt: emp.createdAt,
  };
}

// =========================================================================
// 1. Eligible Customer Sync (from CrackPilot Purchases / Admin Accounts)
// =========================================================================

export function registerEligibleCrackpilotCustomer(params: {
  email: string;
  name?: string;
  planCode?: string;
  planLabel?: string;
  durationMinutes?: number;
  hasApprovedPurchase: boolean;
}): void {
  const db = ensureStoreLoaded();
  const cleanEmail = (params.email || "").trim().toLowerCase();
  if (!cleanEmail) return;
  const norm = normalizeReferralPlanCode({
    planCode: params.planCode,
    planLabel: params.planLabel,
    durationMinutes: params.durationMinutes,
  });

  const existing = db.eligibleCustomers.find((c) => c.email === cleanEmail);
  if (existing) {
    if (params.name?.trim()) existing.name = params.name.trim();
    existing.planCode = norm.planCode;
    existing.planBadge = norm.planBadge;
    existing.durationMinutes = norm.durationMinutes;
    existing.hasApprovedPurchase =
      existing.hasApprovedPurchase || params.hasApprovedPurchase;
    existing.updatedAt = new Date().toISOString();
  } else {
    db.eligibleCustomers.unshift({
      email: cleanEmail,
      name:
        params.name?.trim() ||
        cleanEmail
          .split("@")[0]
          .replace(/[._-]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
      planCode: norm.planCode,
      planBadge: norm.planBadge,
      durationMinutes: norm.durationMinutes,
      hasApprovedPurchase: params.hasApprovedPurchase,
      updatedAt: new Date().toISOString(),
    });
  }
  persistStore();
}

// =========================================================================
// 2. Agent Accounts & Portal Auth
// =========================================================================

export function createPortalEmployee(params: {
  name: string;
  email: string;
  password: string;
  status?: "Active" | "Suspended";
  adminEmail?: string;
  ipAddress?: string;
}):
  | { ok: true; employee: ReferralPortalEmployee }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const cleanName = (params.name || "").trim().slice(0, 80);
  const cleanEmail = (params.email || "").trim().toLowerCase().slice(0, 120);
  const cleanPass = params.password || "";

  if (!cleanName || cleanName.length < 2) {
    return { ok: false, status: 400, error: "Full name must be at least 2 characters." };
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, status: 400, error: "Enter a valid email address." };
  }
  if (cleanPass.length < 6 || cleanPass.length > 128) {
    return { ok: false, status: 400, error: "Password must be at least 6 characters." };
  }
  if (db.employees.some((e) => e.email === cleanEmail)) {
    return { ok: false, status: 409, error: "An agent with this email already exists." };
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(cleanPass, salt);
  const nowIso = new Date().toISOString();

  const record: StoredEmployeeRecord = {
    id: `agt-${crypto.randomBytes(4).toString("hex")}`,
    name: cleanName,
    email: cleanEmail,
    passwordSalt: salt,
    passwordHash,
    status: params.status === "Suspended" ? "Suspended" : "Active",
    walletBalance: 0,
    totalCommissionEarned: 0,
    firstPurchaseCommission: 0,
    renewalCommission: 0,
    approvedPayouts: 0,
    bankDetails: {
      accountHolderName: "",
      accountNumber: "",
      ifscCode: "",
      bankName: "",
      upiId: "",
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.employees.unshift(record);
  appendPortalActivityLog({
    actorId: "admin",
    actorName: "Super Admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Agent Created",
    details: `Created referral agent ${cleanName} (${cleanEmail})`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(record) };
}

export function loginPortalEmployee(params: {
  email: string;
  password: string;
  ipAddress?: string;
}):
  | { ok: true; token: string; employee: ReferralPortalEmployee }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const cleanEmail = (params.email || "").trim().toLowerCase();
  const emp = db.employees.find((e) => e.email === cleanEmail);
  if (!emp) {
    return { ok: false, status: 401, error: "Invalid agent email or password." };
  }
  const computed = hashPasswordScrypt(params.password || "", emp.passwordSalt);
  if (!timingSafeEqualStr(computed, emp.passwordHash)) {
    return { ok: false, status: 401, error: "Invalid agent email or password." };
  }
  if (emp.status !== "Active") {
    return {
      ok: false,
      status: 403,
      error: "This agent account is suspended. Contact Super Admin.",
    };
  }

  const now = Date.now();
  const token = signStatelessPortalToken({
    role: "employee",
    actorId: emp.id,
    email: emp.email,
    name: emp.name,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });

  portalSessions.set(token, {
    token,
    role: "employee",
    actorId: emp.id,
    email: emp.email,
    name: emp.name,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Login",
    details: `Agent ${emp.name} (${emp.email}) signed into Agent Portal`,
    ipAddress: params.ipAddress,
  });

  return { ok: true, token, employee: buildEmployeeDto(emp) };
}

export function issuePortalAdminSession(params: {
  email: string;
  ipAddress?: string;
}): string {
  const now = Date.now();
  const token = signStatelessPortalToken({
    role: "admin",
    actorId: "admin",
    email: params.email,
    name: "Super Admin",
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  portalSessions.set(token, {
    token,
    role: "admin",
    actorId: "admin",
    email: params.email,
    name: "Super Admin",
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  appendPortalActivityLog({
    actorId: "admin",
    actorName: "Super Admin",
    actorEmail: params.email,
    actorRole: "admin",
    action: "Login",
    details: `Super Admin (${params.email}) signed into Commission Portal`,
    ipAddress: params.ipAddress,
  });
  return token;
}

export function verifyPortalSession(token: string): PortalSessionEntry | null {
  const clean = (token || "").trim();
  if (!clean || revokedTokens.has(clean)) return null;

  let entry = portalSessions.get(clean) || verifyStatelessPortalToken(clean);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    portalSessions.delete(clean);
    return null;
  }

  if (entry.role === "employee") {
    const db = ensureStoreLoaded();
    const emp = db.employees.find((e) => e.id === entry!.actorId);
    if (!emp || emp.status !== "Active") return null;
    entry = { ...entry, name: emp.name, email: emp.email };
  }

  return entry;
}

export function revokePortalSession(token: string): void {
  const clean = (token || "").trim();
  if (!clean) return;
  portalSessions.delete(clean);
  revokedTokens.add(clean);
  if (revokedTokens.size > 1000) {
    const first = revokedTokens.values().next().value;
    if (first) revokedTokens.delete(first);
  }
}

export function changeEmployeePassword(params: {
  employeeId: string;
  currentPassword: string;
  newPassword: string;
  ipAddress?: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent not found." };

  const computed = hashPasswordScrypt(params.currentPassword || "", emp.passwordSalt);
  if (!timingSafeEqualStr(computed, emp.passwordHash)) {
    return { ok: false, status: 400, error: "Current password is incorrect." };
  }
  if (!params.newPassword || params.newPassword.length < 6 || params.newPassword.length > 128) {
    return { ok: false, status: 400, error: "New password must be 6 to 128 characters." };
  }
  if (params.newPassword === params.currentPassword) {
    return {
      ok: false,
      status: 400,
      error: "New password must be different from your current password.",
    };
  }

  const nextSalt = crypto.randomBytes(16).toString("hex");
  emp.passwordSalt = nextSalt;
  emp.passwordHash = hashPasswordScrypt(params.newPassword, nextSalt);
  emp.updatedAt = new Date().toISOString();

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Password Changed",
    details: "Updated portal login password via self-service",
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true };
}

export function adminResetEmployeePassword(params: {
  employeeId: string;
  newPassword: string;
  adminEmail?: string;
  ipAddress?: string;
}):
  | { ok: true; employee: ReferralPortalEmployee }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent not found." };
  if (!params.newPassword || params.newPassword.length < 6 || params.newPassword.length > 128) {
    return { ok: false, status: 400, error: "New password must be 6 to 128 characters." };
  }

  const nextSalt = crypto.randomBytes(16).toString("hex");
  emp.passwordSalt = nextSalt;
  emp.passwordHash = hashPasswordScrypt(params.newPassword, nextSalt);
  emp.updatedAt = new Date().toISOString();

  appendPortalActivityLog({
    actorId: "admin",
    actorName: "Super Admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Password Reset",
    details: `Reset password for agent ${emp.name} (${emp.email})`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(emp) };
}

export function adminUpdateEmployeeStatus(params: {
  employeeId: string;
  status: "Active" | "Suspended";
  adminEmail?: string;
  ipAddress?: string;
}): ReferralPortalEmployee | null {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return null;
  emp.status = params.status;
  emp.updatedAt = new Date().toISOString();
  if (params.status === "Suspended") {
    for (const [k, s] of portalSessions.entries()) {
      if (s.actorId === emp.id) {
        portalSessions.delete(k);
        revokedTokens.add(k);
      }
    }
  }
  appendPortalActivityLog({
    actorId: "admin",
    actorName: "Super Admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Status Updated",
    details: `Set agent ${emp.email} status to ${params.status}`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return buildEmployeeDto(emp);
}

// =========================================================================
// 3. Live Email Eligibility Check (Audited) + Referral Assignment + Renewals
// =========================================================================

function evaluateCustomerEligibility(params: {
  db: PersistedPortalDb;
  cleanEmail: string;
  external?: ExternalCustomerLookupResult | null;
}): {
  validEmail: boolean;
  existsInApp: boolean;
  hasApprovedPurchase: boolean;
  notAssignedToAnother: boolean;
  existingAssignment: AssignedReferralRecord | undefined;
  resolvedUserName: string | null;
  calc: ReturnType<typeof calculateFirstPurchaseCommission> | null;
  outcome: EmailCheckOutcome;
  message: string;
} {
  const { db, cleanEmail, external } = params;
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return {
      validEmail: false,
      existsInApp: false,
      hasApprovedPurchase: false,
      notAssignedToAnother: true,
      existingAssignment: undefined,
      resolvedUserName: null,
      calc: null,
      outcome: "INVALID",
      message: "Enter a valid Gmail/email address.",
    };
  }

  const existingAssignment = db.referrals.find(
    (r) => r.userEmail.toLowerCase() === cleanEmail
  );
  const registered = db.eligibleCustomers.find((c) => c.email === cleanEmail);

  const existsInApp = Boolean(registered || external?.exists || existingAssignment);
  const hasApprovedPurchase = Boolean(
    registered?.hasApprovedPurchase ||
      external?.hasApprovedPurchase ||
      existingAssignment
  );
  const notAssignedToAnother = !existingAssignment;

  const resolvedUserName =
    registered?.name ||
    external?.userName ||
    existingAssignment?.userName ||
    (existsInApp
      ? cleanEmail
          .split("@")[0]
          .replace(/[._-]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase())
      : null);

  const calc = hasApprovedPurchase
    ? calculateFirstPurchaseCommission({
        planCode: registered?.planCode || existingAssignment?.currentPlanCode,
        planLabel: external?.planLabel || registered?.planBadge,
        durationMinutes:
          registered?.durationMinutes || external?.durationMinutes,
      })
    : null;

  let outcome: EmailCheckOutcome = "ELIGIBLE";
  let message = calc
    ? `Eligible! Active plan: ${calc.planBadge} · Commission: ₹${calc.commissionInr}.`
    : "Eligible for assignment.";

  if (!notAssignedToAnother) {
    outcome = "ALREADY_ASSIGNED";
    message = `${cleanEmail} is already assigned to another agent.`;
  } else if (!existsInApp) {
    outcome = "NOT_FOUND";
    message = `${cleanEmail} was not found in CrackPilot application.`;
  } else if (!hasApprovedPurchase) {
    outcome = "UNPAID";
    message = `${cleanEmail} does not have an approved purchase / active paid plan yet.`;
  }

  return {
    validEmail: true,
    existsInApp,
    hasApprovedPurchase,
    notAssignedToAnother,
    existingAssignment,
    resolvedUserName,
    calc,
    outcome,
    message,
  };
}

/**
 * Checks the 3 Required Checks for a customer email and ALWAYS records an
 * audited `Email Checked` entry so Super Admin can inspect every email an agent checked.
 */
export function checkReferralEmailEligibility(params: {
  employeeId: string;
  customerEmail: string;
  externalResult?: ExternalCustomerLookupResult | null;
  ipAddress?: string;
}):
  | { ok: true; check: EmailEligibilityCheckResult; log: EmailCheckLogRecord }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent account not found." };
  if (emp.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended agent cannot check referrals." };
  }

  const cleanEmail = (params.customerEmail || "").trim().toLowerCase().slice(0, 120);
  const evalRes = evaluateCustomerEligibility({
    db,
    cleanEmail,
    external: params.externalResult,
  });

  const log = appendEmailCheckLog({
    agent: emp,
    checkedEmail: cleanEmail || "(empty)",
    existsInApp: evalRes.existsInApp,
    hasApprovedPurchase: evalRes.hasApprovedPurchase,
    notAssignedToAnother: evalRes.notAssignedToAnother,
    outcome: evalRes.outcome,
    planBadge: evalRes.calc?.planBadge ?? null,
    commissionPreview: evalRes.outcome === "ELIGIBLE" ? (evalRes.calc?.commissionInr ?? 0) : 0,
    ipAddress: params.ipAddress,
  });

  return {
    ok: true,
    log,
    check: {
      email: cleanEmail,
      existsInApp: evalRes.existsInApp,
      hasApprovedPurchase: evalRes.hasApprovedPurchase,
      notAssignedToAnother: evalRes.notAssignedToAnother,
      eligible: evalRes.outcome === "ELIGIBLE",
      outcome: evalRes.outcome,
      userName: evalRes.resolvedUserName,
      planCode: evalRes.calc?.planCode ?? null,
      planBadge: evalRes.calc?.planBadge ?? null,
      commissionPreview: evalRes.outcome === "ELIGIBLE" ? (evalRes.calc?.commissionInr ?? 0) : 0,
      assignedToAgentEmail: evalRes.existingAssignment?.employeeEmail ?? null,
      message: evalRes.message,
    },
  };
}

export function assignReferralToEmployee(params: {
  employeeId: string;
  customerEmail: string;
  externalResult?: ExternalCustomerLookupResult | null;
  externalCustomerLookup?: (email: string) => ExternalCustomerLookupResult;
  ipAddress?: string;
}):
  | {
      ok: true;
      referral: AssignedReferralRecord;
      commissionInr: number;
      ledgerEntry: LedgerTransactionRecord;
      employee: ReferralPortalEmployee;
      check: EmailEligibilityCheckResult;
    }
  | {
      ok: false;
      status: number;
      error: string;
      check?: EmailEligibilityCheckResult;
    } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent account not found." };
  if (emp.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended agent cannot assign referrals." };
  }

  const cleanEmail = (params.customerEmail || "").trim().toLowerCase().slice(0, 120);
  const external =
    params.externalResult !== undefined
      ? params.externalResult
      : params.externalCustomerLookup
        ? params.externalCustomerLookup(cleanEmail)
        : null;

  const evalRes = evaluateCustomerEligibility({
    db,
    cleanEmail,
    external,
  });

  const buildCheckSnapshot = (outcomeOverride?: EmailCheckOutcome): EmailEligibilityCheckResult => ({
    email: cleanEmail,
    existsInApp: evalRes.existsInApp,
    hasApprovedPurchase: evalRes.hasApprovedPurchase,
    notAssignedToAnother: evalRes.notAssignedToAnother,
    eligible: (outcomeOverride || evalRes.outcome) === "ELIGIBLE" || outcomeOverride === "ASSIGNED",
    outcome: outcomeOverride || evalRes.outcome,
    userName: evalRes.resolvedUserName,
    planCode: evalRes.calc?.planCode ?? null,
    planBadge: evalRes.calc?.planBadge ?? null,
    commissionPreview: evalRes.calc?.commissionInr ?? 0,
    assignedToAgentEmail: evalRes.existingAssignment?.employeeEmail ?? null,
    message: evalRes.message,
  });

  // ALWAYS audit every email check/submission attempt!
  if (!evalRes.validEmail) {
    appendEmailCheckLog({
      agent: emp,
      checkedEmail: cleanEmail || "(empty)",
      existsInApp: false,
      hasApprovedPurchase: false,
      notAssignedToAnother: true,
      outcome: "INVALID",
      planBadge: null,
      commissionPreview: 0,
      ipAddress: params.ipAddress,
    });
    return {
      ok: false,
      status: 400,
      error: evalRes.message,
      check: buildCheckSnapshot("INVALID"),
    };
  }

  if (!evalRes.notAssignedToAnother) {
    appendEmailCheckLog({
      agent: emp,
      checkedEmail: cleanEmail,
      existsInApp: evalRes.existsInApp,
      hasApprovedPurchase: evalRes.hasApprovedPurchase,
      notAssignedToAnother: false,
      outcome: "ALREADY_ASSIGNED",
      planBadge: evalRes.calc?.planBadge ?? null,
      commissionPreview: 0,
      ipAddress: params.ipAddress,
    });
    return {
      ok: false,
      status: 409,
      error: `Check failed: Not already assigned to another agent (${cleanEmail} is already assigned).`,
      check: buildCheckSnapshot("ALREADY_ASSIGNED"),
    };
  }

  if (!evalRes.existsInApp) {
    appendEmailCheckLog({
      agent: emp,
      checkedEmail: cleanEmail,
      existsInApp: false,
      hasApprovedPurchase: false,
      notAssignedToAnother: true,
      outcome: "NOT_FOUND",
      planBadge: null,
      commissionPreview: 0,
      ipAddress: params.ipAddress,
    });
    return {
      ok: false,
      status: 404,
      error: `Check failed: User exists in CrackPilot application (${cleanEmail} was not found).`,
      check: buildCheckSnapshot("NOT_FOUND"),
    };
  }

  if (!evalRes.hasApprovedPurchase || !evalRes.calc) {
    appendEmailCheckLog({
      agent: emp,
      checkedEmail: cleanEmail,
      existsInApp: true,
      hasApprovedPurchase: false,
      notAssignedToAnother: true,
      outcome: "UNPAID",
      planBadge: null,
      commissionPreview: 0,
      ipAddress: params.ipAddress,
    });
    return {
      ok: false,
      status: 400,
      error: `Check failed: Has an approved purchase / active paid plan (${cleanEmail} has no active paid plan yet).`,
      check: buildCheckSnapshot("UNPAID"),
    };
  }

  const calc = evalRes.calc;
  const resolvedUserName =
    evalRes.resolvedUserName ||
    cleanEmail
      .split("@")[0]
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const nowIso = new Date().toISOString();
  const commissionSeq = db.nextCommissionSeq++;

  // Log the audited Email Checked entry as ASSIGNED
  appendEmailCheckLog({
    agent: emp,
    checkedEmail: cleanEmail,
    existsInApp: true,
    hasApprovedPurchase: true,
    notAssignedToAnother: true,
    outcome: "ASSIGNED",
    planBadge: calc.planBadge,
    commissionPreview: calc.commissionInr,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  emp.totalCommissionEarned += calc.commissionInr;
  emp.firstPurchaseCommission += calc.commissionInr;
  emp.updatedAt = nowIso;

  const ledgerEntry = appendLedgerEntry({
    employee: emp,
    type: "CREDIT",
    reference: `COMMISSION #${commissionSeq}`,
    amount: calc.commissionInr,
    nowIso,
  });

  const referral: AssignedReferralRecord = {
    id: `ref-${crypto.randomBytes(4).toString("hex")}`,
    employeeId: emp.id,
    employeeName: emp.name,
    employeeEmail: emp.email,
    userName: resolvedUserName,
    userEmail: cleanEmail,
    currentPlanCode: calc.planCode,
    currentPlanBadge: calc.planBadge,
    renewalsCount: 0,
    firstCommission: calc.commissionInr,
    renewalCommissionTotal: 0,
    assignedAt: nowIso,
    lastRenewalAt: null,
  };

  db.referrals.unshift(referral);

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "User Assigned",
    details: `Referred ${cleanEmail} | Plan: ${calc.planBadge} | Commission: ₹${calc.commissionInr}`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    referral,
    commissionInr: calc.commissionInr,
    ledgerEntry,
    employee: buildEmployeeDto(emp),
    check: buildCheckSnapshot("ASSIGNED"),
  };
}

/**
 * Triggered automatically whenever an already-assigned user renews/recharges in CrackPilot:
 * increments RENEWALS count, credits flat ₹100 to Renewal Commission & Wallet Balance,
 * and records a CREDIT transaction in Transaction Ledger.
 */
export function processRepeatRechargeRenewal(params: {
  customerEmail: string;
  planCode?: string;
  planLabel?: string;
  durationMinutes?: number;
  userName?: string;
  ipAddress?: string;
}): {
  credited: boolean;
  commissionInr: number;
  referral?: AssignedReferralRecord;
  ledgerEntry?: LedgerTransactionRecord;
} {
  const db = ensureStoreLoaded();
  const cleanEmail = (params.customerEmail || "").trim().toLowerCase();
  if (!cleanEmail) return { credited: false, commissionInr: 0 };

  registerEligibleCrackpilotCustomer({
    email: cleanEmail,
    name: params.userName,
    planCode: params.planCode,
    planLabel: params.planLabel,
    durationMinutes: params.durationMinutes,
    hasApprovedPurchase: true,
  });

  const referral = db.referrals.find(
    (r) => r.userEmail.toLowerCase() === cleanEmail
  );
  if (!referral) {
    return { credited: false, commissionInr: 0 };
  }

  const emp = db.employees.find((e) => e.id === referral.employeeId);
  if (!emp) {
    return { credited: false, commissionInr: 0 };
  }

  const renewalCalc = calculateRenewalCommission({
    planCode: params.planCode,
    planLabel: params.planLabel,
    durationMinutes: params.durationMinutes,
  });

  const nowIso = new Date().toISOString();
  const commissionSeq = db.nextCommissionSeq++;

  referral.currentPlanCode = renewalCalc.planCode;
  referral.currentPlanBadge = renewalCalc.planBadge;
  referral.renewalsCount += 1;
  referral.renewalCommissionTotal += renewalCalc.commissionInr;
  referral.lastRenewalAt = nowIso;

  emp.totalCommissionEarned += renewalCalc.commissionInr;
  emp.renewalCommission += renewalCalc.commissionInr;
  emp.updatedAt = nowIso;

  const ledgerEntry = appendLedgerEntry({
    employee: emp,
    type: "CREDIT",
    reference: `COMMISSION #${commissionSeq}`,
    amount: renewalCalc.commissionInr,
    nowIso,
  });

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Renewal Credited",
    details: `Renewal #${referral.renewalsCount} by ${cleanEmail} | Plan: ${renewalCalc.planBadge} | Commission: ₹${renewalCalc.commissionInr}`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    credited: true,
    commissionInr: renewalCalc.commissionInr,
    referral: { ...referral },
    ledgerEntry,
  };
}

// =========================================================================
// 4. Bank/UPI Details, Min ₹1000 Payout Lock & 4-Status Super Admin State Machine
// =========================================================================

export function updateEmployeeBankDetails(params: {
  employeeId: string;
  bankDetails: EmployeeBankDetails;
  ipAddress?: string;
}):
  | { ok: true; employee: ReferralPortalEmployee }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent not found." };

  emp.bankDetails = {
    accountHolderName: (params.bankDetails.accountHolderName || "").trim().slice(0, 100),
    accountNumber: (params.bankDetails.accountNumber || "").trim().slice(0, 40),
    ifscCode: (params.bankDetails.ifscCode || "").trim().toUpperCase().slice(0, 24),
    bankName: (params.bankDetails.bankName || "").trim().slice(0, 80),
    upiId: (params.bankDetails.upiId || "").trim().slice(0, 100),
  };
  emp.updatedAt = new Date().toISOString();

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Bank Details Updated",
    details: `Saved payout UPI: ${emp.bankDetails.upiId || "N/A"} | Bank: ${emp.bankDetails.bankName || "N/A"}`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(emp) };
}

export function requestEmployeeWithdrawal(params: {
  employeeId: string;
  upiId?: string;
  amount: number;
  ipAddress?: string;
}):
  | {
      ok: true;
      withdrawal: WithdrawalRequestRecord;
      ledgerEntry: LedgerTransactionRecord;
      employee: ReferralPortalEmployee;
    }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Agent not found." };
  if (emp.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended agent cannot request payouts." };
  }

  const rawAmount = Number(params.amount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return { ok: false, status: 400, error: "Enter a valid payout amount." };
  }
  const amount = Math.round(rawAmount);

  const withdrawCalc = computeWithdrawableBalance(emp.walletBalance);
  if (withdrawCalc.locked || emp.walletBalance < MIN_WITHDRAWAL_INR) {
    return {
      ok: false,
      status: 400,
      error: `Withdrawable balance is locked below minimum limit (₹${MIN_WITHDRAWAL_INR}). Current balance: ₹${emp.walletBalance}.`,
    };
  }
  if (amount < MIN_WITHDRAWAL_INR) {
    return {
      ok: false,
      status: 400,
      error: `Minimum withdrawal amount is ₹${MIN_WITHDRAWAL_INR}.`,
    };
  }
  if (amount > withdrawCalc.withdrawable) {
    return {
      ok: false,
      status: 400,
      error: `Requested amount (₹${amount}) exceeds Withdrawable Balance (₹${withdrawCalc.withdrawable}).`,
    };
  }

  const resolvedUpi = (params.upiId || emp.bankDetails.upiId || "").trim().slice(0, 100);
  if (!resolvedUpi) {
    return {
      ok: false,
      status: 400,
      error: "Provide a valid UPI ID or save your Bank & UPI details first.",
    };
  }

  const nowIso = new Date().toISOString();
  const withdrawalId = db.nextWithdrawalSeq++;

  const ledgerEntry = appendLedgerEntry({
    employee: emp,
    type: "DEBIT",
    reference: `PAYOUT #${withdrawalId}`,
    amount,
    nowIso,
  });

  const withdrawal: WithdrawalRequestRecord = {
    id: withdrawalId,
    employeeId: emp.id,
    employeeName: emp.name,
    employeeEmail: emp.email,
    upiId: resolvedUpi,
    bankDetails: { ...emp.bankDetails, upiId: resolvedUpi },
    amount,
    status: "PENDING",
    remarks: "",
    createdAt: nowIso,
    processedAt: null,
  };

  db.withdrawals.unshift(withdrawal);
  emp.updatedAt = nowIso;

  appendPortalActivityLog({
    actorId: emp.id,
    actorName: emp.name,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Payout Requested",
    details: `Requested ₹${amount} to ${resolvedUpi} (PAYOUT #${withdrawalId})`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    withdrawal,
    ledgerEntry,
    employee: buildEmployeeDto(emp),
  };
}

type AccountingBucket = "HELD" | "PAID" | "REFUNDED";

function statusToBucket(status: WithdrawalStatus): AccountingBucket {
  if (status === "PENDING") return "HELD";
  if (status === "APPROVED") return "PAID";
  return "REFUNDED"; // DECLINED or CANCELLED
}

/**
 * Super Admin 4-status payout state machine:
 * Supports transitioning cleanly between PENDING, APPROVED, DECLINED, and CANCELLED
 * with custom remarks and exact ledger refunds/debits without double-crediting or double-debiting.
 */
export function processWithdrawalDecision(params: {
  withdrawalId: number;
  decision: WithdrawalStatus | "REJECTED";
  remarks?: string;
  adminEmail?: string;
  ipAddress?: string;
}):
  | { ok: true; withdrawal: WithdrawalRequestRecord; employee: ReferralPortalEmployee }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const withdrawal = db.withdrawals.find((w) => w.id === Number(params.withdrawalId));
  if (!withdrawal) {
    return { ok: false, status: 404, error: "Withdrawal request not found." };
  }

  const emp = db.employees.find((e) => e.id === withdrawal.employeeId);
  if (!emp) {
    return { ok: false, status: 404, error: "Associated agent not found." };
  }

  const nextStatus = normalizeWithdrawalStatus(params.decision);
  const prevStatus = normalizeWithdrawalStatus(withdrawal.status);
  const prevBucket = statusToBucket(prevStatus);
  const nextBucket = statusToBucket(nextStatus);
  const nowIso = new Date().toISOString();
  const cleanRemarks = (params.remarks ?? withdrawal.remarks ?? "").trim().slice(0, 240);

  // Guard transitions that move money OUT of wallet again (REFUNDED -> HELD or PAID)
  if (prevBucket === "REFUNDED" && (nextBucket === "HELD" || nextBucket === "PAID")) {
    if (emp.walletBalance < withdrawal.amount) {
      return {
        ok: false,
        status: 400,
        error: `Cannot move refunded PAYOUT #${withdrawal.id} to ${nextStatus}: agent wallet balance (₹${emp.walletBalance}) is lower than ₹${withdrawal.amount}.`,
      };
    }
    appendLedgerEntry({
      employee: emp,
      type: "DEBIT",
      reference:
        nextBucket === "HELD"
          ? `REOPEN PAYOUT #${withdrawal.id}`
          : `PAYOUT #${withdrawal.id}`,
      amount: withdrawal.amount,
      nowIso,
    });
    if (nextBucket === "PAID") {
      emp.approvedPayouts += withdrawal.amount;
    }
  } else if (prevBucket === "HELD" && nextBucket === "PAID") {
    emp.approvedPayouts += withdrawal.amount;
  } else if (prevBucket === "HELD" && nextBucket === "REFUNDED") {
    appendLedgerEntry({
      employee: emp,
      type: "CREDIT",
      reference: `REFUND PAYOUT #${withdrawal.id}`,
      amount: withdrawal.amount,
      nowIso,
    });
  } else if (prevBucket === "PAID" && nextBucket === "HELD") {
    emp.approvedPayouts = Math.max(0, emp.approvedPayouts - withdrawal.amount);
  } else if (prevBucket === "PAID" && nextBucket === "REFUNDED") {
    emp.approvedPayouts = Math.max(0, emp.approvedPayouts - withdrawal.amount);
    appendLedgerEntry({
      employee: emp,
      type: "CREDIT",
      reference: `REFUND PAYOUT #${withdrawal.id}`,
      amount: withdrawal.amount,
      nowIso,
    });
  }
  // If prevBucket === nextBucket (e.g., DECLINED <-> CANCELLED or remarks update only), no balance mutation.

  withdrawal.status = nextStatus;
  withdrawal.remarks = cleanRemarks;
  withdrawal.processedAt = nextStatus === "PENDING" ? null : nowIso;
  emp.updatedAt = nowIso;

  const actionLabel =
    nextStatus === "APPROVED"
      ? "Payout Approved"
      : nextStatus === "DECLINED"
        ? "Payout Declined"
        : nextStatus === "CANCELLED"
          ? "Payout Cancelled"
          : "Payout Set Pending";

  appendPortalActivityLog({
    actorId: "admin",
    actorName: "Super Admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: actionLabel,
    details: `PAYOUT #${withdrawal.id} (₹${withdrawal.amount}) for ${emp.email} → ${nextStatus}${cleanRemarks ? ` | Remarks: ${cleanRemarks}` : ""}`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    withdrawal: { ...withdrawal },
    employee: buildEmployeeDto(emp),
  };
}

// =========================================================================
// 5. Dashboard Aggregations & Super Admin Agent Inspection
// =========================================================================

function buildMonthlySeriesForEmployee(employeeId: string): MonthlyMetricPoint[] {
  const db = ensureStoreLoaded();
  const months: MonthlyMetricPoint[] = [];
  const now = new Date();

  for (let offset = 5; offset >= 0; offset--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const ym = d.toISOString().slice(0, 7);
    const label = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });

    const earnings = db.ledger
      .filter(
        (l) =>
          l.employeeId === employeeId &&
          l.type === "CREDIT" &&
          l.reference.startsWith("COMMISSION") &&
          l.timestamp.startsWith(ym)
      )
      .reduce((sum, l) => sum + l.amount, 0);

    const registrations = db.referrals.filter(
      (r) => r.employeeId === employeeId && r.assignedAt.startsWith(ym)
    ).length;

    months.push({ month: label, earnings, registrations });
  }

  return months;
}

export function getEmployeePortalDashboard(employeeId: string): {
  employee: ReferralPortalEmployee;
  monthlySeries: MonthlyMetricPoint[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  ledger: LedgerTransactionRecord[];
  activityLogs: PortalActivityLogRecord[];
  emailChecks: EmailCheckLogRecord[];
} | null {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === employeeId);
  if (!emp) return null;

  return {
    employee: buildEmployeeDto(emp),
    monthlySeries: buildMonthlySeriesForEmployee(emp.id),
    referrals: db.referrals.filter((r) => r.employeeId === emp.id),
    withdrawals: db.withdrawals.filter((w) => w.employeeId === emp.id),
    ledger: db.ledger.filter((l) => l.employeeId === emp.id),
    activityLogs: db.activityLogs
      .filter((a) => a.actorId === emp.id)
      .slice(0, 80),
    emailChecks: db.emailChecks
      .filter((c) => c.agentId === emp.id)
      .slice(0, 100),
  };
}

export function getAdminPortalDashboard(): {
  employees: ReferralPortalEmployee[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  emailChecks: EmailCheckLogRecord[];
  activityLogs: PortalActivityLogRecord[];
} {
  const db = ensureStoreLoaded();
  return {
    employees: db.employees.map((e) => buildEmployeeDto(e)),
    referrals: [...db.referrals],
    withdrawals: [...db.withdrawals],
    emailChecks: db.emailChecks.slice(0, 300),
    activityLogs: db.activityLogs.slice(0, 180),
  };
}

export function getAdminAgentInspection(agentId: string): {
  agent: ReferralPortalEmployee;
  emailChecks: EmailCheckLogRecord[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  ledger: LedgerTransactionRecord[];
  activityLogs: PortalActivityLogRecord[];
} | null {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === agentId);
  if (!emp) return null;

  return {
    agent: buildEmployeeDto(emp),
    emailChecks: db.emailChecks.filter((c) => c.agentId === emp.id),
    referrals: db.referrals.filter((r) => r.employeeId === emp.id),
    withdrawals: db.withdrawals.filter((w) => w.employeeId === emp.id),
    ledger: db.ledger.filter((l) => l.employeeId === emp.id).slice(0, 100),
    activityLogs: db.activityLogs
      .filter((a) => a.actorId === emp.id)
      .slice(0, 100),
  };
}
