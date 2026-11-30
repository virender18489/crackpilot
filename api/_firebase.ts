import crypto from "crypto";
import { cert, getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import {
  FieldValue,
  getFirestore,
  type Firestore,
} from "firebase-admin/firestore";
import type {
  AccountQuotaSnapshot,
  AccountStatus,
  AccountType,
  AdminAccountRecord,
  PaymentStatus,
  PlanType,
} from "../server/adminStore.ts";
import type { TargetProfile } from "../src/types.ts";

export const USERS_COLLECTION = "users";
export const QA_LOGS_COLLECTION = "qa_logs";
export const HEALTH_COLLECTION = "_health";

export interface FirestoreUserDocument {
  id: string;
  token: string;
  userName: string;
  email: string;
  note: string;
  accountType: AccountType;
  planType: PlanType;
  paymentStatus: PaymentStatus;
  status: AccountStatus;
  isActive: boolean;
  promptLimit: number;
  promptsUsed: number;
  captureLimit: number;
  capturesUsed: number;
  remainingSeconds: number;
  totalMinutesGranted: number;
  targetProfile: TargetProfile | null;
  createdAt: string;
  expiresAt: string | null;
  lastActiveAt: string | null;
}

export interface FirestoreQaLogEntry {
  token: string;
  question: string;
  answer: string;
  latencyMs: number;
  engine?: string;
  timestamp: string;
}

export interface FirestoreHealthResult {
  configured: boolean;
  connected: boolean;
  firebase: "connected" | "fallback" | "error";
  projectId: string | null;
  error?: string;
}

function readCleanEnv(name: string): string {
  const raw = (process.env[name] || "")
    .trim()
    .replace(/,\s*$/, "")
    .replace(/^['"]|['"]$/g, "")
    .trim();
  if (!raw || /^your_|^placeholder/i.test(raw)) return "";
  return raw;
}

function normalizeFirebasePrivateKey(rawInput: string): string {
  let key = (rawInput || "").trim();
  if (!key) return "";

  // Case 1: Full service-account JSON pasted into FIREBASE_PRIVATE_KEY
  if (key.startsWith("{")) {
    try {
      const parsed = JSON.parse(key) as { private_key?: string };
      if (typeof parsed.private_key === "string" && parsed.private_key.trim()) {
        key = parsed.private_key.trim();
      }
    } catch {
      // Fall through to string cleanup
    }
  }

  // Strip trailing JSON comma and surrounding quotes
  key = key.replace(/,\s*$/, "").trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    try {
      if (key.startsWith('"')) {
        key = JSON.parse(key) as string;
      } else {
        key = key.slice(1, -1);
      }
    } catch {
      key = key.slice(1, -1);
    }
  }

  // Convert escaped newlines (both \\n and \n) and CRLF into real LF newlines
  key = key
    .replace(/\\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();

  // Case 2: Base64-encoded PEM key
  if (!key.includes("BEGIN") && /^[A-Za-z0-9+/=\s]+$/.test(key) && key.length > 200) {
    try {
      const decoded = Buffer.from(key.replace(/\s+/g, ""), "base64").toString("utf8");
      if (decoded.includes("BEGIN") && decoded.includes("PRIVATE KEY")) {
        key = decoded.replace(/\r\n/g, "\n").trim();
      }
    } catch {
      // Keep original
    }
  }

  // Case 3: PEM headers present, rebuild clean multi-line PEM block (fixes single-line space-flattened keys)
  const pemMatch = key.match(
    /-----\s*BEGIN ([A-Z ]*PRIVATE KEY)\s*-----([\s\S]*?)-----\s*END \1\s*-----/
  );
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const body = pemMatch[2].replace(/\s+/g, "");
    const lines = body.match(/.{1,64}/g) || [];
    return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
  }

  return key;
}

function getFirebaseCredentials(): {
  projectId: string;
  clientEmail: string;
  privateKey: string;
} | null {
  const projectId = readCleanEnv("FIREBASE_PROJECT_ID");
  const clientEmail = readCleanEnv("FIREBASE_CLIENT_EMAIL");
  const privateKey = normalizeFirebasePrivateKey(
    process.env.FIREBASE_PRIVATE_KEY || ""
  );

  if (!projectId || !clientEmail || !privateKey) {
    return null;
  }
  return { projectId, clientEmail, privateKey };
}

let firebaseApp: App | null = null;
let firestoreInstance: Firestore | null = null;
let initAttempted = false;
let initErrorMessage: string | null = null;

function initFirebaseAdminOnce(): Firestore | null {
  if (firestoreInstance) return firestoreInstance;
  if (initAttempted && !firestoreInstance) return null;
  initAttempted = true;

  const creds = getFirebaseCredentials();
  if (!creds) {
    return null;
  }

  try {
    firebaseApp = getApps().length
      ? getApp()
      : initializeApp({
          credential: cert({
            projectId: creds.projectId,
            clientEmail: creds.clientEmail,
            privateKey: creds.privateKey,
          }),
          projectId: creds.projectId,
        });

    firestoreInstance = getFirestore(firebaseApp);
    try {
      firestoreInstance.settings({ ignoreUndefinedProperties: true });
    } catch {
      // Ignore if Firestore settings were already locked on warm start
    }
    initErrorMessage = null;
    return firestoreInstance;
  } catch (err) {
    initErrorMessage =
      err instanceof Error ? err.message : "Failed to initialize Firebase Admin.";
    console.error("[Crackpilot Firebase] Initialization failed:", initErrorMessage);
    firestoreInstance = null;
    return null;
  }
}

export const db: Firestore | null = initFirebaseAdminOnce();
export { FieldValue };

export function getDb(): Firestore | null {
  return firestoreInstance || initFirebaseAdminOnce();
}

export function isFirebaseConfigured(): boolean {
  return Boolean(getDb());
}

export function getFirebaseInitError(): string | null {
  getDb();
  if (initErrorMessage) return initErrorMessage;
  const missing: string[] = [];
  if (!readCleanEnv("FIREBASE_PROJECT_ID")) missing.push("FIREBASE_PROJECT_ID");
  if (!readCleanEnv("FIREBASE_CLIENT_EMAIL")) missing.push("FIREBASE_CLIENT_EMAIL");
  if (!normalizeFirebasePrivateKey(process.env.FIREBASE_PRIVATE_KEY || "")) {
    missing.push("FIREBASE_PRIVATE_KEY");
  }
  if (missing.length > 0) {
    return `Missing Firebase environment variable(s): ${missing.join(", ")}`;
  }
  return null;
}

export function generateCrackpilotTokenId(): string {
  const seg1 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const seg2 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const seg3 = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `CP-${seg1}-${seg2}-${seg3}`;
}

function docToAdminAccount(docData: Partial<FirestoreUserDocument>, docId: string): AdminAccountRecord {
  const token = (docData.token || docId).trim();
  const remainingSeconds = Math.max(0, Math.floor(Number(docData.remainingSeconds ?? 14400)));
  const promptLimit = Math.max(1, Math.floor(Number(docData.promptLimit ?? 80)));
  const promptsUsed = Math.max(0, Math.floor(Number(docData.promptsUsed ?? 0)));
  const captureLimit = Math.max(1, Math.floor(Number(docData.captureLimit ?? promptLimit)));
  const capturesUsed = Math.max(0, Math.floor(Number(docData.capturesUsed ?? 0)));
  const isActive = docData.isActive !== false;
  const derivedStatus: AccountStatus =
    docData.status === "Expired"
      ? "Expired"
      : !isActive || docData.status === "Suspended"
        ? "Suspended"
        : "Active";

  return {
    id: docData.id || `usr-${crypto.createHash("sha256").update(token).digest("hex").slice(0, 8)}`,
    token,
    label: docData.userName || "Candidate Session",
    email: docData.email || "",
    accountType: docData.accountType === "DEMO" ? "DEMO" : "REGULAR",
    planType:
      docData.planType === "Demo" ||
      docData.planType === "Starter" ||
      docData.planType === "Pro Plan" ||
      docData.planType === "Unlimited"
        ? docData.planType
        : "Pro Plan",
    paymentStatus: docData.paymentStatus === "Paid" ? "Paid" : "Pending",
    status: derivedStatus,
    remainingSeconds,
    totalMinutesGranted: Math.max(
      1,
      Math.round(Number(docData.totalMinutesGranted ?? Math.ceil(remainingSeconds / 60)))
    ),
    capturesUsed,
    captureLimit,
    promptsUsed,
    promptLimit,
    createdAt: docData.createdAt || new Date().toISOString(),
    expiresAt: docData.expiresAt ?? null,
    lastActiveAt: docData.lastActiveAt ?? null,
    notes: docData.note || "",
  };
}

export function buildFirestoreQuotaSnapshot(
  acc: AdminAccountRecord,
  isActiveFlag?: boolean
): AccountQuotaSnapshot {
  const nowMs = Date.now();
  const isExpiredByDate = Boolean(
    acc.expiresAt && !Number.isNaN(Date.parse(acc.expiresAt)) && Date.parse(acc.expiresAt) <= nowMs
  );

  let effectiveStatus: AccountStatus = acc.status;
  let blockedReason: string | null = null;

  if (isActiveFlag === false || acc.status === "Suspended") {
    effectiveStatus = "Suspended";
    blockedReason =
      "This account has been blocked or suspended by the administrator.";
  } else if (isExpiredByDate || acc.status === "Expired") {
    effectiveStatus = "Expired";
    blockedReason =
      acc.accountType === "DEMO"
        ? "Your demo session has expired. Contact Crackpilot to upgrade to a full plan."
        : "This token has expired. Generate a new 48h token from Dashboard → Overview.";
  } else if (acc.remainingSeconds <= 0) {
    effectiveStatus = "Expired";
    blockedReason =
      "Your session time quota (00:00) is exhausted. Purchase more hours or contact Admin.";
  } else if (acc.promptsUsed >= acc.promptLimit) {
    blockedReason = `Your prompt limit (${acc.promptsUsed}/${acc.promptLimit}) has been reached. Upgrade or ask Admin to reset usage.`;
  }

  return {
    token: acc.token,
    label: acc.label,
    email: acc.email,
    accountType: acc.accountType,
    planType: acc.planType,
    paymentStatus: acc.paymentStatus,
    status: effectiveStatus,
    remainingSeconds: Math.max(0, Math.floor(acc.remainingSeconds)),
    remainingMinutes: Math.max(0, Math.ceil(acc.remainingSeconds / 60)),
    capturesUsed: acc.capturesUsed,
    captureLimit: acc.captureLimit,
    promptsUsed: acc.promptsUsed,
    promptLimit: acc.promptLimit,
    expiresAt: acc.expiresAt,
    blockedReason,
  };
}

/**
 * Live Firestore read/write health ping for /api/health.
 */
export async function pingFirestore(): Promise<FirestoreHealthResult> {
  const firestore = getDb();
  const projectId = readCleanEnv("FIREBASE_PROJECT_ID") || null;

  if (!firestore) {
    return {
      configured: false,
      connected: false,
      firebase: initErrorMessage ? "error" : "fallback",
      projectId,
      error: initErrorMessage || undefined,
    };
  }

  try {
    const pingRef = firestore.collection(HEALTH_COLLECTION).doc("ping");
    const nowMs = Date.now();
    const ts = new Date(nowMs).toISOString();
    await pingRef.set(
      {
        ts: nowMs,
        status: "ok",
        lastPingAt: ts,
        service: "crackpilot",
      },
      { merge: true }
    );
    const snap = await pingRef.get();
    if (!snap.exists) {
      return {
        configured: true,
        connected: false,
        firebase: "error",
        projectId,
        error: "Firestore ping write succeeded but read returned empty.",
      };
    }
    return {
      configured: true,
      connected: true,
      firebase: "connected",
      projectId,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      firebase: "error",
      projectId,
      error: err instanceof Error ? err.message : "Firestore ping failed.",
    };
  }
}

/**
 * Auto-initializes or updates a token document inside Firestore `users/{token}`.
 */
export async function upsertFirestoreUser(
  account: AdminAccountRecord,
  targetProfile?: TargetProfile | null
): Promise<boolean> {
  const firestore = getDb();
  if (!firestore || !account.token) return false;

  try {
    const ref = firestore.collection(USERS_COLLECTION).doc(account.token);
    const payload: Record<string, unknown> = {
      id: account.id,
      token: account.token,
      userName: account.label,
      email: account.email || "",
      note: account.notes || "",
      accountType: account.accountType,
      planType: account.planType,
      paymentStatus: account.paymentStatus,
      status: account.status,
      isActive: account.status === "Active",
      promptLimit: account.promptLimit,
      promptsUsed: account.promptsUsed,
      captureLimit: account.captureLimit,
      capturesUsed: account.capturesUsed,
      remainingSeconds: account.remainingSeconds,
      totalMinutesGranted: account.totalMinutesGranted,
      createdAt: account.createdAt,
      expiresAt: account.expiresAt,
      lastActiveAt: account.lastActiveAt || new Date().toISOString(),
    };
    if (targetProfile !== undefined) {
      payload.targetProfile = targetProfile;
    }
    await ref.set(payload, { merge: true });
    return true;
  } catch (err) {
    console.error("[Crackpilot Firebase] upsertFirestoreUser failed:", err);
    return false;
  }
}

export async function getFirestoreUserRecord(token: string): Promise<{
  account: AdminAccountRecord;
  isActive: boolean;
  targetProfile: TargetProfile | null;
} | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  try {
    const snap = await firestore.collection(USERS_COLLECTION).doc(clean).get();
    if (!snap.exists) return null;
    const data = snap.data() as Partial<FirestoreUserDocument>;
    return {
      account: docToAdminAccount(data, snap.id),
      isActive: data.isActive !== false,
      targetProfile: (data.targetProfile as TargetProfile | null) ?? null,
    };
  } catch (err) {
    console.error("[Crackpilot Firebase] getFirestoreUserRecord failed:", err);
    return null;
  }
}

/**
 * Verifies a CP-... token directly against Firestore `users/{token}`, rejecting
 * invalid, expired, blocked (`isActive === false`), or exhausted-limit tokens,
 * and returning synced `targetProfile` + exact `remainingSeconds` / `promptsUsed`.
 */
export async function verifyFirestoreToken(token: string): Promise<
  | {
      ok: true;
      account: AdminAccountRecord;
      quota: AccountQuotaSnapshot;
      targetProfile: TargetProfile | null;
    }
  | {
      ok: false;
      status: number;
      error: string;
      quota?: AccountQuotaSnapshot;
    }
> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore) {
    return { ok: false, status: 503, error: "Firebase Firestore is not configured." };
  }
  if (!clean) {
    return { ok: false, status: 400, error: "Please provide a valid CP-... token." };
  }

  const found = await getFirestoreUserRecord(clean);
  if (!found) {
    return {
      ok: false,
      status: 401,
      error: "Invalid token. This Crackpilot key was not found in Firebase.",
    };
  }

  const quota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
  if (quota.blockedReason) {
    return {
      ok: false,
      status: 403,
      error: quota.blockedReason,
      quota,
    };
  }

  const nowIso = new Date().toISOString();
  try {
    await firestore
      .collection(USERS_COLLECTION)
      .doc(clean)
      .set({ lastActiveAt: nowIso }, { merge: true });
    found.account.lastActiveAt = nowIso;
  } catch {
    // Non-fatal timestamp update
  }

  return {
    ok: true,
    account: found.account,
    quota,
    targetProfile: found.targetProfile,
  };
}

/**
 * Checks Firestore quota and atomically increments `promptsUsed` (and optional `capturesUsed`)
 * via `FieldValue.increment(1)` so usage persists permanently across restarts and devices.
 */
export async function checkAndIncrementFirestoreUsage(
  token: string,
  action: "answer" | "capture"
): Promise<
  | { allowed: true; quota: AccountQuotaSnapshot }
  | { allowed: false; status: number; reason: string; quota?: AccountQuotaSnapshot }
> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) {
    return {
      allowed: true,
      quota: {
        token: clean,
        label: "Session",
        email: "",
        accountType: "REGULAR",
        planType: "Starter",
        paymentStatus: "Pending",
        status: "Active",
        remainingSeconds: 14400,
        remainingMinutes: 240,
        capturesUsed: 0,
        captureLimit: 80,
        promptsUsed: 0,
        promptLimit: 80,
        expiresAt: null,
        blockedReason: null,
      },
    };
  }

  const found = await getFirestoreUserRecord(clean);
  if (!found) {
    return {
      allowed: false,
      status: 403,
      reason: "This token has been revoked or does not exist in Firebase.",
    };
  }

  const preQuota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
  if (preQuota.blockedReason) {
    return {
      allowed: false,
      status: 403,
      reason: preQuota.blockedReason,
      quota: preQuota,
    };
  }

  if (action === "capture" && found.account.capturesUsed >= found.account.captureLimit) {
    return {
      allowed: false,
      status: 403,
      reason: `Screen capture limit (${found.account.capturesUsed}/${found.account.captureLimit}) reached.`,
      quota: preQuota,
    };
  }

  const nowIso = new Date().toISOString();
  const updatePayload: Record<string, unknown> = {
    promptsUsed: FieldValue.increment(1),
    lastActiveAt: nowIso,
  };
  if (action === "capture") {
    updatePayload.capturesUsed = FieldValue.increment(1);
  }

  await firestore.collection(USERS_COLLECTION).doc(clean).update(updatePayload);

  const updatedAccount: AdminAccountRecord = {
    ...found.account,
    promptsUsed: found.account.promptsUsed + 1,
    capturesUsed:
      action === "capture"
        ? found.account.capturesUsed + 1
        : found.account.capturesUsed,
    lastActiveAt: nowIso,
  };

  return {
    allowed: true,
    quota: buildFirestoreQuotaSnapshot(updatedAccount, found.isActive),
  };
}

/**
 * Periodically syncs elapsed seconds by decrementing `remainingSeconds` transactionally in Firestore.
 */
export async function syncFirestoreRemainingSeconds(
  token: string,
  elapsedSeconds: number
): Promise<AccountQuotaSnapshot | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const delta = Math.max(0, Math.floor(Number(elapsedSeconds) || 0));
  const ref = firestore.collection(USERS_COLLECTION).doc(clean);

  try {
    const updatedAcc = await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const data = snap.data() as Partial<FirestoreUserDocument>;
      const acc = docToAdminAccount(data, snap.id);
      const nextRemaining = Math.max(0, acc.remainingSeconds - delta);
      const nextStatus: AccountStatus =
        nextRemaining <= 0 && acc.status === "Active" ? "Expired" : acc.status;
      const nowIso = new Date().toISOString();

      tx.update(ref, {
        remainingSeconds: nextRemaining,
        status: nextStatus,
        isActive: nextStatus === "Active" && data.isActive !== false,
        lastActiveAt: nowIso,
      });

      return {
        account: {
          ...acc,
          remainingSeconds: nextRemaining,
          status: nextStatus,
          lastActiveAt: nowIso,
        },
        isActive: nextStatus === "Active" && data.isActive !== false,
      };
    });

    if (!updatedAcc) return null;
    return buildFirestoreQuotaSnapshot(updatedAcc.account, updatedAcc.isActive);
  } catch (err) {
    console.error("[Crackpilot Firebase] syncFirestoreRemainingSeconds failed:", err);
    return null;
  }
}

export async function updateFirestoreTargetProfile(
  token: string,
  targetProfile: TargetProfile
): Promise<boolean> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return false;

  try {
    await firestore
      .collection(USERS_COLLECTION)
      .doc(clean)
      .set(
        {
          targetProfile,
          lastActiveAt: new Date().toISOString(),
        },
        { merge: true }
      );
    return true;
  } catch (err) {
    console.error("[Crackpilot Firebase] updateFirestoreTargetProfile failed:", err);
    return false;
  }
}

/**
 * Writes lightweight session Q&A history to Firestore `qa_logs` collection.
 */
export async function logFirestoreQa(entry: {
  token?: string;
  question: string;
  answer: string;
  latencyMs?: number;
  engine?: string;
}): Promise<void> {
  const firestore = getDb();
  if (!firestore) return;

  const cleanToken = (entry.token || "anonymous").trim();
  const cleanQuestion = (entry.question || "").trim().slice(0, 1200);
  const cleanAnswer = (entry.answer || "").trim().slice(0, 6000);
  if (!cleanQuestion || !cleanAnswer) return;

  try {
    const doc: FirestoreQaLogEntry = {
      token: cleanToken,
      question: cleanQuestion,
      answer: cleanAnswer,
      latencyMs: Math.max(0, Math.round(Number(entry.latencyMs || 0))),
      engine: entry.engine || "ai",
      timestamp: new Date().toISOString(),
    };
    await firestore.collection(QA_LOGS_COLLECTION).add(doc);
  } catch (err) {
    console.warn("[Crackpilot Firebase] logFirestoreQa failed:", err);
  }
}

// =========================================================================
// Full Live Firebase `/admin` User Management Helpers
// =========================================================================

export async function listFirestoreAdminUsers(opts?: {
  search?: string;
  filter?: "all" | "paid" | "pending" | "active" | "demo" | "expired";
}): Promise<{
  accounts: AdminAccountRecord[];
  stats: {
    totalUsers: number;
    activeDemoIds: number;
    totalPaidAccounts: number;
    totalMinutesAllocated: number;
  };
} | null> {
  const firestore = getDb();
  if (!firestore) return null;

  const snap = await firestore.collection(USERS_COLLECTION).get();
  const all: AdminAccountRecord[] = snap.docs
    .map((d) => docToAdminAccount(d.data() as Partial<FirestoreUserDocument>, d.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const stats = {
    totalUsers: all.length,
    activeDemoIds: all.filter(
      (a) => a.accountType === "DEMO" && a.status === "Active"
    ).length,
    totalPaidAccounts: all.filter((a) => a.paymentStatus === "Paid").length,
    totalMinutesAllocated: all.reduce(
      (sum, a) => sum + Math.round(a.remainingSeconds / 60),
      0
    ),
  };

  const q = (opts?.search || "").trim().toLowerCase();
  const f = opts?.filter || "all";

  const filtered = all.filter((acc) => {
    if (f === "paid" && acc.paymentStatus !== "Paid") return false;
    if (f === "pending" && acc.paymentStatus !== "Pending") return false;
    if (f === "active" && acc.status !== "Active") return false;
    if (f === "demo" && acc.accountType !== "DEMO") return false;
    if (f === "expired" && acc.status !== "Expired" && acc.status !== "Suspended") {
      return false;
    }
    if (q) {
      const hay =
        `${acc.token} ${acc.label} ${acc.email} ${acc.planType} ${acc.paymentStatus} ${acc.status} ${acc.notes || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return { accounts: filtered, stats };
}

export async function createFirestoreAdminUser(params: {
  token?: string;
  label: string;
  email?: string;
  accountType?: AccountType;
  planType?: PlanType;
  paymentStatus?: PaymentStatus;
  minutes?: number;
  captureLimit?: number;
  promptLimit?: number;
  expiryHours?: number | null;
  notes?: string;
  targetProfile?: TargetProfile | null;
}): Promise<AdminAccountRecord | null> {
  const firestore = getDb();
  if (!firestore) return null;

  const token = (params.token || generateCrackpilotTokenId()).trim();
  const minutes = Math.max(1, Math.floor(Number(params.minutes ?? 240)));
  const promptLimit = Math.max(1, Math.floor(Number(params.promptLimit ?? params.captureLimit ?? 80)));
  const captureLimit = Math.max(1, Math.floor(Number(params.captureLimit ?? promptLimit)));
  const nowIso = new Date().toISOString();
  const expiresAt =
    params.expiryHours === null
      ? null
      : new Date(
          Date.now() + Math.max(1, Number(params.expiryHours ?? 48)) * 3600 * 1000
        ).toISOString();

  const record: AdminAccountRecord = {
    id: `usr-${crypto.randomBytes(4).toString("hex")}`,
    token,
    label: params.label.trim() || "Candidate Session",
    email: (params.email || "").trim().toLowerCase(),
    accountType: params.accountType === "DEMO" ? "DEMO" : "REGULAR",
    planType: params.planType || (params.accountType === "DEMO" ? "Demo" : "Pro Plan"),
    paymentStatus: params.paymentStatus === "Paid" ? "Paid" : "Pending",
    status: "Active",
    remainingSeconds: minutes * 60,
    totalMinutesGranted: minutes,
    capturesUsed: 0,
    captureLimit,
    promptsUsed: 0,
    promptLimit,
    createdAt: nowIso,
    expiresAt,
    lastActiveAt: null,
    notes: (params.notes || "").trim(),
  };

  await upsertFirestoreUser(record, params.targetProfile ?? null);
  return record;
}

export async function updateFirestoreUserStatus(
  token: string,
  status: AccountStatus
): Promise<AdminAccountRecord | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  const snap = await ref.get();
  if (!snap.exists) return null;

  await ref.update({
    status,
    isActive: status === "Active",
    lastActiveAt: new Date().toISOString(),
  });
  const fresh = await ref.get();
  return docToAdminAccount(fresh.data() as Partial<FirestoreUserDocument>, fresh.id);
}

export async function updateFirestoreUserPayment(
  token: string,
  paymentStatus: PaymentStatus
): Promise<AdminAccountRecord | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  const snap = await ref.get();
  if (!snap.exists) return null;

  const current = docToAdminAccount(
    snap.data() as Partial<FirestoreUserDocument>,
    snap.id
  );
  const nextPlan: PlanType =
    paymentStatus === "Paid" && current.planType === "Starter"
      ? "Pro Plan"
      : current.planType;

  await ref.update({
    paymentStatus,
    planType: nextPlan,
    lastActiveAt: new Date().toISOString(),
  });
  const fresh = await ref.get();
  return docToAdminAccount(fresh.data() as Partial<FirestoreUserDocument>, fresh.id);
}

export async function adjustFirestoreUserQuotas(
  token: string,
  opts: {
    deltaMinutes?: number;
    deltaCaptures?: number;
    deltaPrompts?: number;
    resetUsed?: boolean;
    extendExpiryHours?: number;
  }
): Promise<AdminAccountRecord | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  return await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const acc = docToAdminAccount(
      snap.data() as Partial<FirestoreUserDocument>,
      snap.id
    );

    let remainingSeconds = acc.remainingSeconds;
    let totalMinutesGranted = acc.totalMinutesGranted;
    let captureLimit = acc.captureLimit;
    let promptLimit = acc.promptLimit;
    let capturesUsed = acc.capturesUsed;
    let promptsUsed = acc.promptsUsed;
    let status = acc.status;
    let expiresAt = acc.expiresAt;

    if (typeof opts.deltaMinutes === "number" && Number.isFinite(opts.deltaMinutes)) {
      remainingSeconds = Math.max(0, remainingSeconds + Math.round(opts.deltaMinutes * 60));
      totalMinutesGranted = Math.max(
        totalMinutesGranted,
        Math.ceil(remainingSeconds / 60)
      );
      if (remainingSeconds > 0 && status === "Expired") {
        status = "Active";
      }
    }
    if (typeof opts.deltaCaptures === "number" && Number.isFinite(opts.deltaCaptures)) {
      captureLimit = Math.max(1, captureLimit + Math.round(opts.deltaCaptures));
    }
    if (typeof opts.deltaPrompts === "number" && Number.isFinite(opts.deltaPrompts)) {
      promptLimit = Math.max(1, promptLimit + Math.round(opts.deltaPrompts));
    }
    if (opts.resetUsed) {
      capturesUsed = 0;
      promptsUsed = 0;
    }
    if (
      typeof opts.extendExpiryHours === "number" &&
      Number.isFinite(opts.extendExpiryHours) &&
      opts.extendExpiryHours > 0
    ) {
      const baseMs = Math.max(
        Date.now(),
        expiresAt ? Date.parse(expiresAt) || Date.now() : Date.now()
      );
      expiresAt = new Date(
        baseMs + opts.extendExpiryHours * 3600 * 1000
      ).toISOString();
      if (status === "Expired") status = "Active";
    }

    const nowIso = new Date().toISOString();
    tx.update(ref, {
      remainingSeconds,
      totalMinutesGranted,
      captureLimit,
      promptLimit,
      capturesUsed,
      promptsUsed,
      status,
      isActive: status === "Active",
      expiresAt,
      lastActiveAt: nowIso,
    });

    return {
      ...acc,
      remainingSeconds,
      totalMinutesGranted,
      captureLimit,
      promptLimit,
      capturesUsed,
      promptsUsed,
      status,
      expiresAt,
      lastActiveAt: nowIso,
    };
  });
}

export async function deleteFirestoreUser(token: string): Promise<boolean> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return false;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.delete();
  return true;
}
