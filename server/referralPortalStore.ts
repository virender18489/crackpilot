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
import type {
  AssignedReferralRecord,
  EmployeeBankDetails,
  LedgerTransactionRecord,
  MonthlyMetricPoint,
  PortalActivityLogRecord,
  ReferralPortalEmployee,
  WithdrawalRequestRecord,
} from "../src/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, "data");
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
  /** AES-256-GCM encrypted password so Administrator can inspect/copy when needed without storing plaintext on disk */
  encryptedPasswordVault: string;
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
  eligibleCustomers: StoredEligibleCustomer[];
}

interface PortalSessionEntry {
  token: string;
  role: "employee" | "admin";
  actorId: string;
  email: string;
  name: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const FALLBACK_VAULT_KEY = crypto
  .createHash("sha256")
  .update(
    process.env.ADMIN_SESSION_SECRET?.trim() ||
      "crackpilot-portal-vault-derived-key-v1"
  )
  .digest();

let activeStorePath = DEFAULT_PORTAL_STORE_PATH;
let dbCache: PersistedPortalDb | null = null;
const portalSessions = new Map<string, PortalSessionEntry>();

export function configureReferralPortalStoreForTest(
  customPath: string | null
): void {
  activeStorePath = customPath || DEFAULT_PORTAL_STORE_PATH;
  dbCache = null;
  portalSessions.clear();
}

export function resetReferralPortalStoreForTest(): void {
  dbCache = {
    nextCommissionSeq: 501,
    nextWithdrawalSeq: 41,
    employees: [],
    referrals: [],
    withdrawals: [],
    ledger: [],
    activityLogs: [],
    eligibleCustomers: [],
  };
  portalSessions.clear();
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

function encryptVaultPassword(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", FALLBACK_VAULT_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

function decryptVaultPassword(blob: string): string {
  try {
    const [ivHex, tagHex, encHex] = (blob || "").split(":");
    if (!ivHex || !tagHex || !encHex) return "";
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      FALLBACK_VAULT_KEY,
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(encHex, "hex")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    return "";
  }
}

function ensureStoreLoaded(): PersistedPortalDb {
  if (dbCache) return dbCache;
  try {
    if (fs.existsSync(activeStorePath)) {
      const parsed = JSON.parse(
        fs.readFileSync(activeStorePath, "utf-8")
      ) as Partial<PersistedPortalDb>;
      dbCache = {
        nextCommissionSeq:
          typeof parsed.nextCommissionSeq === "number"
            ? parsed.nextCommissionSeq
            : 501,
        nextWithdrawalSeq:
          typeof parsed.nextWithdrawalSeq === "number"
            ? parsed.nextWithdrawalSeq
            : 41,
        employees: Array.isArray(parsed.employees) ? parsed.employees : [],
        referrals: Array.isArray(parsed.referrals) ? parsed.referrals : [],
        withdrawals: Array.isArray(parsed.withdrawals) ? parsed.withdrawals : [],
        ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
        activityLogs: Array.isArray(parsed.activityLogs)
          ? parsed.activityLogs
          : [],
        eligibleCustomers: Array.isArray(parsed.eligibleCustomers)
          ? parsed.eligibleCustomers
          : [],
      };
      return dbCache;
    }
  } catch (err) {
    console.warn("[ReferralPortalStore] Failed to load store:", err);
  }
  dbCache = {
    nextCommissionSeq: 501,
    nextWithdrawalSeq: 41,
    employees: [],
    referrals: [],
    withdrawals: [],
    ledger: [],
    activityLogs: [],
    eligibleCustomers: [],
  };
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
}

export function appendPortalActivityLog(params: {
  actorId: string;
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
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: params.action,
    details: params.details,
    ipAddress: (params.ipAddress || "127.0.0.1").trim(),
    timestamp: params.timestamp || new Date().toISOString(),
  };
  db.activityLogs.unshift(entry);
  if (db.activityLogs.length > 500) {
    db.activityLogs.length = 500;
  }
  persistStore();
  return entry;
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
  if (db.ledger.length > 1000) {
    db.ledger.length = 1000;
  }
  return tx;
}

function buildEmployeeDto(
  emp: StoredEmployeeRecord,
  includeAdminPassword = false
): ReferralPortalEmployee {
  const db = ensureStoreLoaded();
  const empReferrals = db.referrals.filter((r) => r.employeeId === emp.id);
  const empWithdrawals = db.withdrawals.filter((w) => w.employeeId === emp.id);
  const empLedger = db.ledger.filter((l) => l.employeeId === emp.id);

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
    todayUsers,
    todayEarnings,
    monthEarnings,
    planBreakdown,
    totalRenewals,
    bankDetails: { ...emp.bankDetails },
    createdAt: emp.createdAt,
    ...(includeAdminPassword
      ? { adminVisiblePassword: decryptVaultPassword(emp.encryptedPasswordVault) }
      : {}),
  };
}

// =========================================================================
// 1. Eligible Customer Sync (from Crackpilot Purchases / Admin Accounts)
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
// 2. Employee Accounts & Portal Auth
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
    return { ok: false, status: 400, error: "Enter a valid Gmail address." };
  }
  if (cleanPass.length < 6 || cleanPass.length > 128) {
    return { ok: false, status: 400, error: "Password must be at least 6 characters." };
  }
  if (db.employees.some((e) => e.email === cleanEmail)) {
    return { ok: false, status: 409, error: "An employee with this Gmail already exists." };
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPasswordScrypt(cleanPass, salt);
  const nowIso = new Date().toISOString();

  const record: StoredEmployeeRecord = {
    id: `emp-${crypto.randomBytes(4).toString("hex")}`,
    name: cleanName,
    email: cleanEmail,
    passwordSalt: salt,
    passwordHash,
    encryptedPasswordVault: encryptVaultPassword(cleanPass),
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
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Employee Created",
    details: `Created child agent ${cleanName} (${cleanEmail})`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(record, true) };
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
    return { ok: false, status: 401, error: "Invalid Gmail address or password." };
  }
  const computed = hashPasswordScrypt(params.password || "", emp.passwordSalt);
  if (!timingSafeEqualStr(computed, emp.passwordHash)) {
    return { ok: false, status: 401, error: "Invalid Gmail address or password." };
  }
  if (emp.status !== "Active") {
    return {
      ok: false,
      status: 403,
      error: "This employee account is suspended. Contact your administrator.",
    };
  }

  const token = `emp_sess_${crypto.randomBytes(24).toString("hex")}`;
  const now = Date.now();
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
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Login",
    details: "Logged into Employee Portal",
    ipAddress: params.ipAddress,
  });

  return { ok: true, token, employee: buildEmployeeDto(emp, false) };
}

export function issuePortalAdminSession(params: {
  email: string;
  ipAddress?: string;
}): string {
  const token = `padm_sess_${crypto.randomBytes(24).toString("hex")}`;
  const now = Date.now();
  portalSessions.set(token, {
    token,
    role: "admin",
    actorId: "admin",
    email: params.email,
    name: "Administrator",
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  appendPortalActivityLog({
    actorId: "admin",
    actorEmail: params.email,
    actorRole: "admin",
    action: "Login",
    details: "Logged into Administrator Portal",
    ipAddress: params.ipAddress,
  });
  return token;
}

export function verifyPortalSession(token: string): PortalSessionEntry | null {
  const clean = (token || "").trim();
  if (!clean) return null;
  const entry = portalSessions.get(clean);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    portalSessions.delete(clean);
    return null;
  }
  if (entry.role === "employee") {
    const db = ensureStoreLoaded();
    const emp = db.employees.find((e) => e.id === entry.actorId);
    if (!emp || emp.status !== "Active") return null;
  }
  return entry;
}

export function revokePortalSession(token: string): void {
  portalSessions.delete((token || "").trim());
}

export function changeEmployeePassword(params: {
  employeeId: string;
  currentPassword: string;
  newPassword: string;
  ipAddress?: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Employee not found." };

  const computed = hashPasswordScrypt(params.currentPassword || "", emp.passwordSalt);
  if (!timingSafeEqualStr(computed, emp.passwordHash)) {
    return { ok: false, status: 400, error: "Current password is incorrect." };
  }
  if (!params.newPassword || params.newPassword.length < 6) {
    return { ok: false, status: 400, error: "New password must be at least 6 characters." };
  }

  const nextSalt = crypto.randomBytes(16).toString("hex");
  emp.passwordSalt = nextSalt;
  emp.passwordHash = hashPasswordScrypt(params.newPassword, nextSalt);
  emp.encryptedPasswordVault = encryptVaultPassword(params.newPassword);
  emp.updatedAt = new Date().toISOString();

  appendPortalActivityLog({
    actorId: emp.id,
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Password Changed",
    details: "Updated portal login password",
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
  if (!emp) return { ok: false, status: 404, error: "Employee not found." };
  if (!params.newPassword || params.newPassword.length < 6) {
    return { ok: false, status: 400, error: "New password must be at least 6 characters." };
  }

  const nextSalt = crypto.randomBytes(16).toString("hex");
  emp.passwordSalt = nextSalt;
  emp.passwordHash = hashPasswordScrypt(params.newPassword, nextSalt);
  emp.encryptedPasswordVault = encryptVaultPassword(params.newPassword);
  emp.updatedAt = new Date().toISOString();

  appendPortalActivityLog({
    actorId: "admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Password Reset",
    details: `Reset password for child agent ${emp.email}`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(emp, true) };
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
      if (s.actorId === emp.id) portalSessions.delete(k);
    }
  }
  appendPortalActivityLog({
    actorId: "admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action: "Status Updated",
    details: `Set ${emp.email} status to ${params.status}`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return buildEmployeeDto(emp, true);
}

// =========================================================================
// 3. Assign Referral & Automatic Lifetime Repeat Renewal Commission (₹100)
// =========================================================================

export function assignReferralToEmployee(params: {
  employeeId: string;
  customerEmail: string;
  externalCustomerLookup?: (email: string) => {
    exists: boolean;
    hasApprovedPurchase: boolean;
    userName?: string;
    planLabel?: string;
    durationMinutes?: number;
  };
  ipAddress?: string;
}):
  | {
      ok: true;
      referral: AssignedReferralRecord;
      commissionInr: number;
      ledgerEntry: LedgerTransactionRecord;
      employee: ReferralPortalEmployee;
    }
  | { ok: false; status: number; error: string } {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === params.employeeId);
  if (!emp) return { ok: false, status: 404, error: "Employee account not found." };
  if (emp.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended employee cannot assign referrals." };
  }

  const cleanEmail = (params.customerEmail || "").trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, status: 400, error: "Enter a valid Gmail address." };
  }

  // Required Check 3: Not already assigned to another employee (or self)
  const existingAssignment = db.referrals.find(
    (r) => r.userEmail.toLowerCase() === cleanEmail
  );
  if (existingAssignment) {
    return {
      ok: false,
      status: 409,
      error: `Check failed: Not already assigned to another employee (${cleanEmail} is already assigned).`,
    };
  }

  // Required Checks 1 & 2: User exists in Crackpilot & has approved purchase credit requests
  const registered = db.eligibleCustomers.find((c) => c.email === cleanEmail);
  const external = params.externalCustomerLookup
    ? params.externalCustomerLookup(cleanEmail)
    : null;

  const exists = Boolean(registered || external?.exists);
  if (!exists) {
    return {
      ok: false,
      status: 404,
      error: `Check failed: User exists in Crackpilot application (${cleanEmail} was not found).`,
    };
  }

  const hasApprovedPurchase = Boolean(
    registered?.hasApprovedPurchase || external?.hasApprovedPurchase
  );
  if (!hasApprovedPurchase) {
    return {
      ok: false,
      status: 400,
      error: `Check failed: Has approved purchase credit requests (${cleanEmail} has no paid/approved purchase yet).`,
    };
  }

  const resolvedUserName =
    registered?.name ||
    external?.userName ||
    cleanEmail
      .split("@")[0]
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const calc = calculateFirstPurchaseCommission({
    planCode: registered?.planCode,
    planLabel: external?.planLabel || registered?.planBadge,
    durationMinutes: registered?.durationMinutes || external?.durationMinutes,
  });

  const nowIso = new Date().toISOString();
  const commissionSeq = db.nextCommissionSeq++;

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
    actorEmail: emp.email,
    actorRole: "employee",
    action: "User Assigned",
    details: `Referred ${cleanEmail} | Plan: ${calc.planCode} | Commission: ₹${calc.commissionInr}`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    referral,
    commissionInr: calc.commissionInr,
    ledgerEntry,
    employee: buildEmployeeDto(emp, false),
  };
}

/**
 * Triggered automatically whenever an already-assigned customer completes a repeat recharge
 * on ANY plan (30 Mins, 1 Hr, 2 Hrs, 30 Hrs, 40 Hrs) -> credits flat ₹100 lifetime renewal commission!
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

  // Keep eligible customers table synced for future assignments too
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
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Renewal Commission",
    details: `Repeat recharge by ${cleanEmail} | Plan: ${renewalCalc.planCode} | Renewal Bonus: +₹${renewalCalc.commissionInr}`,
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
// 4. Bank Details, Min ₹1000 Withdrawal Lock & Admin Payout Approvals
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
  if (!emp) return { ok: false, status: 404, error: "Employee not found." };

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
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Bank Details Updated",
    details: `Saved payout UPI: ${emp.bankDetails.upiId || "N/A"} | Bank: ${emp.bankDetails.bankName || "N/A"}`,
    ipAddress: params.ipAddress,
  });
  persistStore();
  return { ok: true, employee: buildEmployeeDto(emp, false) };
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
  if (!emp) return { ok: false, status: 404, error: "Employee not found." };
  if (emp.status !== "Active") {
    return { ok: false, status: 403, error: "Suspended employee cannot withdraw funds." };
  }

  const amount = Math.round(Number(params.amount) || 0);
  if (emp.walletBalance < MIN_WITHDRAWAL_INR) {
    return {
      ok: false,
      status: 400,
      error: `Withdrawable balance is locked below minimum limit (₹${MIN_WITHDRAWAL_INR}). Current wallet: ₹${emp.walletBalance}.`,
    };
  }
  if (amount < MIN_WITHDRAWAL_INR) {
    return {
      ok: false,
      status: 400,
      error: `Minimum withdrawal amount is ₹${MIN_WITHDRAWAL_INR}.`,
    };
  }
  if (amount > emp.walletBalance) {
    return {
      ok: false,
      status: 400,
      error: `Requested amount (₹${amount}) exceeds available wallet balance (₹${emp.walletBalance}).`,
    };
  }

  const resolvedUpi = (params.upiId || emp.bankDetails.upiId || "").trim();
  if (!resolvedUpi) {
    return {
      ok: false,
      status: 400,
      error: "Provide a valid UPI ID or save your Bank/UPI details first.",
    };
  }

  const nowIso = new Date().toISOString();
  const withdrawalId = db.nextWithdrawalSeq++;

  const ledgerEntry = appendLedgerEntry({
    employee: emp,
    type: "DEBIT",
    reference: `WITHDRAWAL #${withdrawalId}`,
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
    actorEmail: emp.email,
    actorRole: "employee",
    action: "Withdrawal Requested",
    details: `Requested ₹${amount} to ${resolvedUpi} (WITHDRAWAL #${withdrawalId})`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    withdrawal,
    ledgerEntry,
    employee: buildEmployeeDto(emp, false),
  };
}

export function processWithdrawalDecision(params: {
  withdrawalId: number;
  decision: "APPROVED" | "REJECTED";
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
  if (withdrawal.status !== "PENDING") {
    return {
      ok: false,
      status: 409,
      error: `Withdrawal #${withdrawal.id} was already ${withdrawal.status.toLowerCase()}.`,
    };
  }

  const emp = db.employees.find((e) => e.id === withdrawal.employeeId);
  if (!emp) {
    return { ok: false, status: 404, error: "Associated employee not found." };
  }

  const nowIso = new Date().toISOString();
  withdrawal.status = params.decision;
  withdrawal.remarks = (params.remarks || "").trim().slice(0, 200);
  withdrawal.processedAt = nowIso;

  if (params.decision === "APPROVED") {
    emp.approvedPayouts += withdrawal.amount;
  } else {
    // Refund rejected amount back into employee's wallet & record CREDIT refund entry
    appendLedgerEntry({
      employee: emp,
      type: "CREDIT",
      reference: `REFUND WITHDRAWAL #${withdrawal.id}`,
      amount: withdrawal.amount,
      nowIso,
    });
  }

  emp.updatedAt = nowIso;

  appendPortalActivityLog({
    actorId: "admin",
    actorEmail: params.adminEmail || "admin@crackpilot.app",
    actorRole: "admin",
    action:
      params.decision === "APPROVED"
        ? "Withdrawal Approved"
        : "Withdrawal Rejected",
    details: `WITHDRAWAL #${withdrawal.id} (₹${withdrawal.amount}) for ${emp.email}${withdrawal.remarks ? ` | Remarks: ${withdrawal.remarks}` : ""}`,
    ipAddress: params.ipAddress,
    timestamp: nowIso,
  });

  persistStore();
  return {
    ok: true,
    withdrawal: { ...withdrawal },
    employee: buildEmployeeDto(emp, true),
  };
}

// =========================================================================
// 5. Dashboard Aggregations (Employee Portal & Administrator Portal)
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
} | null {
  const db = ensureStoreLoaded();
  const emp = db.employees.find((e) => e.id === employeeId);
  if (!emp) return null;

  return {
    employee: buildEmployeeDto(emp, false),
    monthlySeries: buildMonthlySeriesForEmployee(emp.id),
    referrals: db.referrals.filter((r) => r.employeeId === emp.id),
    withdrawals: db.withdrawals.filter((w) => w.employeeId === emp.id),
    ledger: db.ledger.filter((l) => l.employeeId === emp.id),
    activityLogs: db.activityLogs
      .filter((a) => a.actorId === emp.id)
      .slice(0, 50),
  };
}

export function getAdminPortalDashboard(): {
  employees: ReferralPortalEmployee[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  activityLogs: PortalActivityLogRecord[];
} {
  const db = ensureStoreLoaded();
  return {
    employees: db.employees.map((e) => buildEmployeeDto(e, true)),
    referrals: [...db.referrals],
    withdrawals: [...db.withdrawals],
    activityLogs: db.activityLogs.slice(0, 120),
  };
}
