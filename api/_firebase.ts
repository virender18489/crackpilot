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
  PlanTier,
  PlanType,
} from "../server/adminStore.ts";
import type {
  InterviewSessionRecord,
  TargetProfile,
} from "../src/types.ts";
import { TtlLruCache, type CacheStats } from "./utils/hotPathCache.ts";

export const USERS_COLLECTION = "users";
export const QA_LOGS_COLLECTION = "qa_logs";
export const INTERVIEW_SESSIONS_COLLECTION = "interview_sessions";
export const HEALTH_COLLECTION = "_health";

export interface FirestoreUserDocument {
  id: string;
  token: string;
  tokenUpper?: string;
  userName: string;
  email: string;
  phone?: string;
  payerPhone?: string;
  paymentMethod?: string;
  razorpayPaymentId?: string;
  paidAmount?: number;
  paidAt?: string | null;
  note: string;
  accountType: AccountType;
  planTier?: PlanTier;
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
  customQuotaSet?: boolean;
  nextRefillAt?: number | null;
  targetProfile: TargetProfile | null;
  createdAt: string;
  updatedAt?: string;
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

export function normalizeFirebasePrivateKey(rawInput: string): string {
  let key = (rawInput || "").replace(/^\uFEFF/, "").trim();
  if (!key) return "";

  // Reject obvious placeholder values early without attempting crypto parsing
  if (/^your_|^placeholder|REPLACE_WITH|PRIVATE_KEY_HERE/i.test(key)) {
    return "";
  }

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

  // Strip trailing JSON comma, smart quotes, and surrounding quotes (possibly double-wrapped)
  key = key
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*$/, "")
    .trim();

  for (let i = 0; i < 2; i++) {
    if (
      (key.startsWith('"') && key.endsWith('"')) ||
      (key.startsWith("'") && key.endsWith("'"))
    ) {
      try {
        if (key.startsWith('"')) {
          const unquoted = JSON.parse(key);
          if (typeof unquoted === "string") {
            key = unquoted.trim();
            continue;
          }
        }
      } catch {
        // Fall through to slice
      }
      key = key.slice(1, -1).trim();
    }
  }

  // Handle URL-encoded keys if pasted from an encoded source
  if (key.includes("%0A") || key.includes("%20")) {
    try {
      const decoded = decodeURIComponent(key);
      if (decoded.includes("PRIVATE KEY")) {
        key = decoded.trim();
      }
    } catch {
      // Keep original
    }
  }

  // Convert escaped newlines (\\\\n, \\n, \n) and CRLF into real LF newlines
  key = key
    .replace(/\\\\r\\\\n/g, "\n")
    .replace(/\\\\n/g, "\n")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();

  // Case 2: Base64-encoded PEM key (standard or URL-safe base64)
  if (!key.includes("BEGIN") && /^[A-Za-z0-9+/=_\-\s]+$/.test(key) && key.length > 200) {
    const compact = key.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    try {
      const decoded = Buffer.from(compact, "base64").toString("utf8");
      if (decoded.includes("BEGIN") && decoded.includes("PRIVATE KEY")) {
        key = decoded.replace(/\r\n/g, "\n").trim();
      } else {
        // Raw DER base64 body without PEM headers -> wrap as PKCS#8 PEM
        const wrappedLines = compact.match(/.{1,64}/g) || [];
        key = `-----BEGIN PRIVATE KEY-----\n${wrappedLines.join("\n")}\n-----END PRIVATE KEY-----\n`;
      }
    } catch {
      // Keep original
    }
  }

  // Case 3: PEM headers present -> rebuild clean 64-char-wrapped PEM block
  const pemMatch = key.match(
    /-----\s*BEGIN ([A-Z0-9 ]*PRIVATE KEY)\s*-----([\s\S]*?)-----\s*END \1\s*-----/
  );
  if (pemMatch) {
    const label = pemMatch[1].trim();
    // Strip whitespace and stray literal "\n" or quotes inside the base64 body
    const body = pemMatch[2]
      .replace(/\\n/g, "")
      .replace(/[^A-Za-z0-9+/=]/g, "");
    if (!body || body.length < 64) {
      return "";
    }
    const lines = body.match(/.{1,64}/g) || [];
    key = `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
  }

  // Pre-validate with Node crypto so firebase-admin never crashes on a malformed key
  try {
    const parsedKey = crypto.createPrivateKey({ key, format: "pem" });
    return parsedKey.export({ type: "pkcs8", format: "pem" }).toString();
  } catch {
    return "";
  }
}

function getFirebaseCredentials(): {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  keyError?: string;
} | null {
  const projectId = readCleanEnv("FIREBASE_PROJECT_ID");
  const clientEmail = readCleanEnv("FIREBASE_CLIENT_EMAIL");
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY || "";
  const privateKey = normalizeFirebasePrivateKey(rawPrivateKey);

  if (!projectId || !clientEmail || !privateKey) {
    if (projectId && clientEmail && rawPrivateKey.trim() && !privateKey) {
      initErrorMessage =
        "FIREBASE_PRIVATE_KEY is present but is not a valid PEM private key. Paste the full service-account private_key (including BEGIN/END PRIVATE KEY lines) or base64-encoded PEM.";
    }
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
    if (initErrorMessage) {
      console.warn("[Crackpilot Firebase] Running with local fallback store:", initErrorMessage);
    }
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
      // Use HTTP/REST instead of gRPC so Vercel Serverless cold starts avoid ~1.5s-2.5s gRPC channel init delay.
      firestoreInstance.settings({ ignoreUndefinedProperties: true, preferRest: true });
    } catch {
      // Ignore if Firestore settings were already locked on warm start
    }
    initErrorMessage = null;
    return firestoreInstance;
  } catch (err) {
    initErrorMessage =
      err instanceof Error ? err.message : "Failed to initialize Firebase Admin.";
    console.warn("[Crackpilot Firebase] Falling back to local store:", initErrorMessage);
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

const MIN_TESTING_QUOTA_LIMIT = 100;

function normalizePhoneClean(raw?: string): string {
  return (raw || "").trim().slice(0, 40);
}

function stripPhoneDigits(raw?: string): string {
  return (raw || "").replace(/[^0-9]/g, "");
}

function docToAdminAccount(docData: Partial<FirestoreUserDocument>, docId: string): AdminAccountRecord {
  const token = (docData.token || docId).trim();
  const remainingSeconds = Math.max(0, Math.floor(Number(docData.remainingSeconds ?? 14400)));
  const hasExplicitPrompt =
    typeof docData.promptLimit === "number" && Number.isFinite(docData.promptLimit) && docData.promptLimit >= 0;
  const hasExplicitCapture =
    typeof docData.captureLimit === "number" && Number.isFinite(docData.captureLimit) && docData.captureLimit >= 0;
  const isCustom =
    Boolean(docData.customQuotaSet) ||
    (hasExplicitPrompt && docData.promptLimit === 0) ||
    (hasExplicitCapture && docData.captureLimit === 0);

  const promptLimit = isCustom && hasExplicitPrompt
    ? Math.max(0, Math.floor(Number(docData.promptLimit)))
    : Math.max(MIN_TESTING_QUOTA_LIMIT, Math.floor(Number(docData.promptLimit ?? MIN_TESTING_QUOTA_LIMIT)));
  const promptsUsed = Math.max(0, Math.floor(Number(docData.promptsUsed ?? 0)));
  const captureLimit = isCustom && hasExplicitCapture
    ? Math.max(0, Math.floor(Number(docData.captureLimit)))
    : Math.max(MIN_TESTING_QUOTA_LIMIT, Math.floor(Number(docData.captureLimit ?? promptLimit)));
  const capturesUsed = Math.max(0, Math.floor(Number(docData.capturesUsed ?? 0)));
  const isActive = docData.isActive !== false;
  const derivedStatus: AccountStatus =
    docData.status === "Expired"
      ? "Expired"
      : !isActive || docData.status === "Suspended"
        ? "Suspended"
        : "Active";

  const planType: PlanType =
    docData.planType === "Free Trial" ||
    docData.planType === "Demo" ||
    docData.planType === "Starter" ||
    docData.planType === "Pro Plan" ||
    docData.planType === "Unlimited"
      ? docData.planType
      : "Pro Plan";

  const paymentStatus: PaymentStatus =
    docData.paymentStatus === "Paid" ? "Paid" : "Pending";

  const planTier: PlanTier =
    docData.planTier === "free_trial" || docData.planTier === "pro"
      ? docData.planTier
      : planType === "Free Trial"
        ? "free_trial"
        : paymentStatus === "Paid" || planType === "Pro Plan" || planType === "Unlimited"
          ? "pro"
          : "free_trial";

  return {
    id: docData.id || `usr-${crypto.createHash("sha256").update(token).digest("hex").slice(0, 8)}`,
    token,
    label: docData.userName || "Candidate Session",
    email: docData.email || "",
    phone: docData.phone || "",
    payerPhone: docData.payerPhone || "",
    paymentMethod: docData.paymentMethod || "",
    razorpayPaymentId: docData.razorpayPaymentId || "",
    paidAmount: typeof docData.paidAmount === "number" ? docData.paidAmount : undefined,
    paidAt: docData.paidAt ?? null,
    accountType: docData.accountType === "DEMO" ? "DEMO" : "REGULAR",
    planTier,
    planType,
    paymentStatus,
    status: derivedStatus,
    remainingSeconds,
    totalMinutesGranted: Math.max(
      0,
      Math.round(Number(docData.totalMinutesGranted ?? Math.ceil(remainingSeconds / 60)))
    ),
    capturesUsed,
    captureLimit,
    promptsUsed,
    promptLimit,
    customQuotaSet: isCustom,
    createdAt: docData.createdAt || new Date().toISOString(),
    expiresAt: docData.expiresAt ?? null,
    nextRefillAt: planTier === "pro" ? null : (docData.nextRefillAt ?? null),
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

  const hasPromptHeadroom = acc.promptLimit > 0 && acc.promptsUsed < acc.promptLimit;
  const hasCaptureHeadroom = acc.captureLimit > 0 && acc.capturesUsed < acc.captureLimit;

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
  } else if (acc.remainingSeconds <= 0 && !hasPromptHeadroom && !hasCaptureHeadroom) {
    effectiveStatus = "Expired";
    blockedReason =
      "Your session time, question prompts, and screenshot credits are exhausted. Contact Admin to add credits.";
  }

  const nextRefillAt = acc.planTier === "pro" ? null : (acc.nextRefillAt ?? null);
  const nextRefillRemainingSeconds =
    acc.planTier === "free_trial" && typeof nextRefillAt === "number"
      ? Math.max(0, Math.ceil((nextRefillAt - nowMs) / 1000))
      : 0;

  return {
    token: acc.token,
    label: acc.label,
    email: acc.email,
    phone: acc.phone || "",
    payerPhone: acc.payerPhone || "",
    accountType: acc.accountType,
    planTier: acc.planTier,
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
    nextRefillAt,
    nextRefillRemainingSeconds,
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

  const cleanToken = account.token.trim().toUpperCase();
  const nowIso = new Date().toISOString();
  try {
    const ref = firestore.collection(USERS_COLLECTION).doc(cleanToken);
    const payload: Record<string, unknown> = {
      id: account.id,
      token: cleanToken,
      tokenUpper: cleanToken,
      userName: account.label,
      email: account.email || "",
      phone: account.phone || "",
      payerPhone: account.payerPhone || "",
      paymentMethod: account.paymentMethod || "",
      razorpayPaymentId: account.razorpayPaymentId || "",
      ...(typeof account.paidAmount === "number" ? { paidAmount: account.paidAmount } : {}),
      paidAt: account.paidAt ?? null,
      note: account.notes || "",
      accountType: account.accountType,
      planTier: account.planTier,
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
      customQuotaSet: Boolean(account.customQuotaSet),
      nextRefillAt: account.planTier === "pro" ? null : (account.nextRefillAt ?? null),
      createdAt: account.createdAt,
      updatedAt: nowIso,
      expiresAt: account.expiresAt,
      lastActiveAt: account.lastActiveAt || nowIso,
    };
    if (targetProfile !== undefined) {
      payload.targetProfile = targetProfile;
    }
    await ref.set(payload, { merge: true });
    VERIFIED_QUOTA_CACHE.delete(cleanToken);
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] upsertFirestoreUser failed:", err);
    return false;
  }
}

/**
 * Case-insensitive trimmed lookup in Firestore `users` collection.
 */
export async function getFirestoreUserRecord(token: string): Promise<{
  docId: string;
  account: AdminAccountRecord;
  isActive: boolean;
  targetProfile: TargetProfile | null;
} | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const maybeUpgradeLegacyLimits = async (
    snapId: string,
    data: Partial<FirestoreUserDocument>,
    account: AdminAccountRecord
  ) => {
    if (data.customQuotaSet || data.promptLimit === 0 || data.captureLimit === 0) {
      return;
    }
    const rawPrompt = Number(data.promptLimit ?? 0);
    const rawCapture = Number(data.captureLimit ?? 0);
    if (rawPrompt < MIN_TESTING_QUOTA_LIMIT || rawCapture < MIN_TESTING_QUOTA_LIMIT) {
      const upgradePatch: Record<string, unknown> = {
        promptLimit: account.promptLimit,
        captureLimit: account.captureLimit,
        updatedAt: new Date().toISOString(),
      };
      if (account.remainingSeconds > 0 && account.promptsUsed < account.promptLimit && account.nextRefillAt) {
        account.nextRefillAt = null;
        upgradePatch.nextRefillAt = null;
      }
      VERIFIED_QUOTA_CACHE.delete(account.token.trim().toUpperCase());
      try {
        await firestore.collection(USERS_COLLECTION).doc(snapId).set(upgradePatch, { merge: true });
      } catch {
        // Non-fatal persistence of auto-upgrade
      }
    }
  };

  const upper = clean.toUpperCase();
  try {
    // 1. Direct lookup by exact trimmed token
    const exactSnap = await firestore.collection(USERS_COLLECTION).doc(clean).get();
    if (exactSnap.exists) {
      const data = exactSnap.data() as Partial<FirestoreUserDocument>;
      const account = docToAdminAccount(data, exactSnap.id);
      await maybeUpgradeLegacyLimits(exactSnap.id, data, account);
      return {
        docId: exactSnap.id,
        account,
        isActive: data.isActive !== false,
        targetProfile: (data.targetProfile as TargetProfile | null) ?? null,
      };
    }

    // 2. Uppercase canonical lookup (e.g. user pasted lowercase cp-...)
    if (upper !== clean) {
      const upperSnap = await firestore.collection(USERS_COLLECTION).doc(upper).get();
      if (upperSnap.exists) {
        const data = upperSnap.data() as Partial<FirestoreUserDocument>;
        const account = docToAdminAccount(data, upperSnap.id);
        await maybeUpgradeLegacyLimits(upperSnap.id, data, account);
        return {
          docId: upperSnap.id,
          account,
          isActive: data.isActive !== false,
          targetProfile: (data.targetProfile as TargetProfile | null) ?? null,
        };
      }
    }

    // 3. Indexed tokenUpper query fallback
    const querySnap = await firestore
      .collection(USERS_COLLECTION)
      .where("tokenUpper", "==", upper)
      .limit(1)
      .get();
    if (!querySnap.empty) {
      const matched = querySnap.docs[0];
      const data = matched.data() as Partial<FirestoreUserDocument>;
      const account = docToAdminAccount(data, matched.id);
      await maybeUpgradeLegacyLimits(matched.id, data, account);
      return {
        docId: matched.id,
        account,
        isActive: data.isActive !== false,
        targetProfile: (data.targetProfile as TargetProfile | null) ?? null,
      };
    }

    // 4. Legacy document ID case-insensitive scan fallback
    const allSnap = await firestore.collection(USERS_COLLECTION).get();
    for (const d of allSnap.docs) {
      const data = d.data() as Partial<FirestoreUserDocument>;
      const candidateId = d.id.trim().toUpperCase();
      const candidateTok = String(data.token || "").trim().toUpperCase();
      if (candidateId === upper || candidateTok === upper) {
        const account = docToAdminAccount(data, d.id);
        await maybeUpgradeLegacyLimits(d.id, data, account);
        return {
          docId: d.id,
          account,
          isActive: data.isActive !== false,
          targetProfile: (data.targetProfile as TargetProfile | null) ?? null,
        };
      }
    }

    return null;
  } catch (err) {
    console.warn("[Crackpilot Firebase] getFirestoreUserRecord failed:", err);
    return null;
  }
}

/**
 * Upserts a CP-... token into Firestore `users/{token}` for `/api/token/sync`.
 * If the token ALREADY exists, returns live usage/status WITHOUT resetting usage.
 */
export async function syncFirestoreUserToken(params: {
  token: string;
  email?: string;
  phone?: string;
  userName?: string;
  plan?: string;
  planTier?: PlanTier;
  remainingSeconds?: number;
  promptLimit?: number;
  screenshotLimit?: number;
  targetProfile?: TargetProfile | null;
}): Promise<{
  existed: boolean;
  account: AdminAccountRecord;
  quota: AccountQuotaSnapshot;
  isActive: boolean;
} | null> {
  const firestore = getDb();
  const clean = (params.token || "").trim().toUpperCase();
  if (!firestore || !clean) return null;

  const existing = await getFirestoreUserRecord(clean);
  const nowIso = new Date().toISOString();

  if (existing) {
    // Never reset promptsUsed, capturesUsed, or remainingSeconds on existing token!
    const patch: Record<string, unknown> = {
      tokenUpper: existing.account.token.trim().toUpperCase(),
      updatedAt: nowIso,
    };
    if (params.email && !existing.account.email) {
      patch.email = params.email.trim().toLowerCase();
      existing.account.email = params.email.trim().toLowerCase();
    }
    if (params.phone && !existing.account.phone) {
      patch.phone = normalizePhoneClean(params.phone);
      existing.account.phone = normalizePhoneClean(params.phone);
    }
    if (
      params.userName &&
      (!existing.account.label || existing.account.label === "Candidate Session")
    ) {
      patch.userName = params.userName.trim();
      existing.account.label = params.userName.trim();
    }
    if (params.targetProfile && !existing.targetProfile) {
      patch.targetProfile = params.targetProfile;
    }
    try {
      await firestore
        .collection(USERS_COLLECTION)
        .doc(existing.docId)
        .set(patch, { merge: true });
    } catch {
      // Non-fatal metadata refresh
    }

    return {
      existed: true,
      account: existing.account,
      quota: buildFirestoreQuotaSnapshot(existing.account, existing.isActive),
      isActive: existing.isActive,
    };
  }

  // Brand-new token -> upsert into Firestore `users/{token}`
  const rawPlan = String(params.plan || "").trim();
  const normalizedPlanType: PlanType =
    rawPlan === "Pro Plan" || rawPlan === "Unlimited" || rawPlan === "Starter" || rawPlan === "Demo" || rawPlan === "Free Trial"
      ? rawPlan
      : rawPlan.toLowerCase().includes("pro")
        ? "Pro Plan"
        : rawPlan.toLowerCase().includes("demo")
          ? "Demo"
          : "Free Trial";

  const resolvedTier: PlanTier =
    params.planTier === "pro" || params.planTier === "free_trial"
      ? params.planTier
      : normalizedPlanType === "Pro Plan" || normalizedPlanType === "Unlimited"
        ? "pro"
        : "free_trial";

  const remainingSeconds = Math.max(
    0,
    Math.floor(
      Number(
        params.remainingSeconds ??
          (resolvedTier === "free_trial" ? 300 : 14400)
      )
    )
  );
  const promptLimit = Math.max(
    MIN_TESTING_QUOTA_LIMIT,
    Math.floor(
      Number(params.promptLimit ?? MIN_TESTING_QUOTA_LIMIT)
    )
  );
  const captureLimit = Math.max(
    MIN_TESTING_QUOTA_LIMIT,
    Math.floor(
      Number(
        params.screenshotLimit ??
          params.promptLimit ??
          MIN_TESTING_QUOTA_LIMIT
      )
    )
  );

  const newAccount: AdminAccountRecord = {
    id: `usr-${crypto.randomBytes(4).toString("hex")}`,
    token: clean,
    label: (params.userName || "Candidate Session").trim().slice(0, 80),
    email: (params.email || "").trim().toLowerCase().slice(0, 120),
    phone: normalizePhoneClean(params.phone),
    payerPhone: "",
    accountType: normalizedPlanType === "Demo" ? "DEMO" : "REGULAR",
    planTier: resolvedTier,
    planType: normalizedPlanType,
    paymentStatus: resolvedTier === "pro" ? "Paid" : "Pending",
    status: "Active",
    remainingSeconds,
    totalMinutesGranted: Math.max(1, Math.ceil(remainingSeconds / 60)),
    capturesUsed: 0,
    captureLimit,
    promptsUsed: 0,
    promptLimit,
    createdAt: nowIso,
    expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
    nextRefillAt: null,
    lastActiveAt: nowIso,
    notes: "",
  };

  await upsertFirestoreUser(newAccount, params.targetProfile ?? null);
  return {
    existed: false,
    account: newAccount,
    quota: buildFirestoreQuotaSnapshot(newAccount, true),
    isActive: true,
  };
}

/**
 * Verifies a CP-... token directly against Firestore `users/{token}` (case-insensitive trimmed match),
 * rejecting invalid, expired, blocked (`isActive === false`), or exhausted-limit tokens,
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
      .doc(found.docId)
      .set({ lastActiveAt: nowIso, updatedAt: nowIso }, { merge: true });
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

interface CachedFirestoreUserEntry {
  fetchedAt: number;
  docId: string;
  account: AdminAccountRecord;
  isActive: boolean;
  targetProfile?: TargetProfile | null;
}

const VERIFIED_QUOTA_CACHE_TTL_MS = 60_000;
const VERIFIED_QUOTA_CACHE = new TtlLruCache<string, CachedFirestoreUserEntry>({
  maxEntries: 15_000,
  ttlMs: VERIFIED_QUOTA_CACHE_TTL_MS,
});

/**
 * Immediately invalidates the 60s hot-path Profile & Credit cache for a user token
 * (called automatically on Save Target Profile, credit updates, or status changes).
 */
export function invalidateFirestoreUserCache(token: string): void {
  const clean = (token || "").trim().toUpperCase();
  if (!clean) return;
  VERIFIED_QUOTA_CACHE.delete(clean);
}

export function getFirestoreUserCacheStats(): CacheStats {
  return VERIFIED_QUOTA_CACHE.stats();
}

export function getCachedFirestoreTargetProfile(token: string): TargetProfile | null | undefined {
  const clean = (token || "").trim().toUpperCase();
  if (!clean) return undefined;
  const cached = VERIFIED_QUOTA_CACHE.get(clean);
  if (!cached) return undefined;
  return cached.targetProfile ?? null;
}

/**
 * Verifies live Firestore quota in a single read (or 60s bounded LRU healthy-headroom cache)
 * and returns a deferred `commitIncrement` writer so `/api/incoming-question` can stream
 * immediately and persist usage asynchronously without blocking TTFW.
 */
export async function prepareFirestoreUsageGate(
  token: string,
  action: "answer" | "capture"
): Promise<
  | {
      allowed: true;
      quota: AccountQuotaSnapshot;
      commitIncrement: () => Promise<void>;
    }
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
        planTier: "free_trial",
        planType: "Free Trial",
        paymentStatus: "Pending",
        status: "Active",
        remainingSeconds: 300,
        remainingMinutes: 5,
        capturesUsed: 0,
        captureLimit: MIN_TESTING_QUOTA_LIMIT,
        promptsUsed: 0,
        promptLimit: MIN_TESTING_QUOTA_LIMIT,
        expiresAt: null,
        nextRefillAt: null,
        nextRefillRemainingSeconds: 0,
        blockedReason: null,
      },
      commitIncrement: async () => {},
    };
  }

  const nowMs = Date.now();
  const cacheKey = clean.toUpperCase();
  const cached = action === "answer" ? VERIFIED_QUOTA_CACHE.get(cacheKey, nowMs) : undefined;
  let found:
    | {
        docId: string;
        account: AdminAccountRecord;
        isActive: boolean;
        targetProfile?: TargetProfile | null;
      }
    | null = null;

  if (
    cached &&
    nowMs - cached.fetchedAt < VERIFIED_QUOTA_CACHE_TTL_MS &&
    cached.isActive &&
    cached.account.promptLimit - cached.account.promptsUsed > 3 &&
    cached.account.remainingSeconds > 90
  ) {
    found = {
      docId: cached.docId,
      account: { ...cached.account },
      isActive: cached.isActive,
      targetProfile: cached.targetProfile ?? null,
    };
  } else {
    found = await getFirestoreUserRecord(clean);
  }

  if (!found) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason: "This token has been revoked or does not exist in Firebase.",
    };
  }

  const preQuota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
  if (preQuota.blockedReason) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason: preQuota.blockedReason,
      quota: preQuota,
    };
  }

  if (action === "answer" && found.account.promptLimit <= 0) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason:
        "Question generation is disabled (0 question quota) on your plan. Contact Admin to add questions.",
      quota: preQuota,
    };
  }

  if (action === "answer" && found.account.promptsUsed >= found.account.promptLimit) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason: `Your prompt limit (${found.account.promptsUsed}/${found.account.promptLimit}) has been reached. Upgrade or ask Admin to reset usage.`,
      quota: preQuota,
    };
  }

  if (action === "capture" && found.account.captureLimit <= 0) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason:
        "Screen capture is disabled (0 capture quota) on your plan. Contact Admin to add captures.",
      quota: preQuota,
    };
  }

  if (action === "capture" && found.account.capturesUsed >= found.account.captureLimit) {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
    return {
      allowed: false,
      status: 403,
      reason: `Screen capture limit (${found.account.capturesUsed}/${found.account.captureLimit}) reached.`,
      quota: preQuota,
    };
  }

  const nowIso = new Date().toISOString();
  const updatePayload: Record<string, unknown> = {
    lastActiveAt: nowIso,
  };
  if (action === "capture") {
    updatePayload.capturesUsed = FieldValue.increment(1);
  } else {
    updatePayload.promptsUsed = FieldValue.increment(1);
  }

  const targetDocId = found.docId || clean;
  const commitIncrement = async () => {
    try {
      await firestore.collection(USERS_COLLECTION).doc(targetDocId).update(updatePayload);
    } catch (err) {
      VERIFIED_QUOTA_CACHE.delete(cacheKey);
      console.warn("[Crackpilot Firebase] Deferred usage increment failed:", err);
    }
  };

  const updatedAccount: AdminAccountRecord = {
    ...found.account,
    promptsUsed:
      action === "answer"
        ? found.account.promptsUsed + 1
        : found.account.promptsUsed,
    capturesUsed:
      action === "capture"
        ? found.account.capturesUsed + 1
        : found.account.capturesUsed,
    lastActiveAt: nowIso,
  };

  if (updatedAccount.promptLimit - updatedAccount.promptsUsed > 3 && updatedAccount.remainingSeconds > 90) {
    VERIFIED_QUOTA_CACHE.set(
      cacheKey,
      {
        fetchedAt: nowMs,
        docId: targetDocId,
        account: updatedAccount,
        isActive: found.isActive,
        targetProfile: found.targetProfile ?? null,
      },
      VERIFIED_QUOTA_CACHE_TTL_MS,
      nowMs
    );
  } else {
    VERIFIED_QUOTA_CACHE.delete(cacheKey);
  }

  return {
    allowed: true,
    quota: buildFirestoreQuotaSnapshot(updatedAccount, found.isActive),
    commitIncrement,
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
  const gate = await prepareFirestoreUsageGate(token, action);
  if (!gate.allowed) return gate;
  await gate.commitIncrement();
  return {
    allowed: true,
    quota: gate.quota,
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
    invalidateFirestoreUserCache(clean);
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

  // Immediately invalidate the 60s profile & credit cache before/after persistence
  invalidateFirestoreUserCache(clean);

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
    invalidateFirestoreUserCache(clean);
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

/**
 * Checks `_health/prompt_version` in Firestore. When the stored promptVersion
 * differs from `currentPromptVersion` (or `force` is true), clears stored Q&A
 * answer documents in `qa_logs` and `answer_cache` and records the new version.
 */
export async function clearFirestoreStoredAnswersIfPromptChanged(
  currentPromptVersion: string,
  force = false
): Promise<{ cleared: boolean; deletedDocs: number; previousVersion: string | null }> {
  const firestore = getDb();
  if (!firestore) {
    return { cleared: false, deletedDocs: 0, previousVersion: null };
  }

  const markerRef = firestore.collection(HEALTH_COLLECTION).doc("prompt_version");
  try {
    const snap = await markerRef.get();
    const prevVersion =
      snap.exists && typeof snap.data()?.promptVersion === "string"
        ? String(snap.data()?.promptVersion)
        : null;

    if (!force && prevVersion === currentPromptVersion) {
      return { cleared: false, deletedDocs: 0, previousVersion: prevVersion };
    }

    let deletedDocs = 0;
    for (const collName of [QA_LOGS_COLLECTION, "answer_cache"]) {
      try {
        const docsSnap = await firestore.collection(collName).limit(400).get();
        if (!docsSnap.empty) {
          const batch = firestore.batch();
          docsSnap.forEach((docSnap) => {
            batch.delete(docSnap.ref);
            deletedDocs += 1;
          });
          await batch.commit();
        }
      } catch (collErr) {
        console.warn(`[Crackpilot Firebase] Could not clear ${collName}:`, collErr);
      }
    }

    await markerRef.set(
      {
        promptVersion: currentPromptVersion,
        previousPromptVersion: prevVersion,
        clearedAt: new Date().toISOString(),
        deletedDocs,
      },
      { merge: true }
    );

    return { cleared: true, deletedDocs, previousVersion: prevVersion };
  } catch (err) {
    console.warn(
      "[Crackpilot Firebase] clearFirestoreStoredAnswersIfPromptChanged failed:",
      err
    );
    return { cleared: false, deletedDocs: 0, previousVersion: null };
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
      const qDigits = stripPhoneDigits(q);
      const hay =
        `${acc.token} ${acc.label} ${acc.email} ${acc.phone || ""} ${acc.payerPhone || ""} ${acc.paymentMethod || ""} ${acc.razorpayPaymentId || ""} ${acc.planType} ${acc.paymentStatus} ${acc.status} ${acc.notes || ""}`.toLowerCase();
      const hayDigits = `${stripPhoneDigits(acc.phone)} ${stripPhoneDigits(acc.payerPhone)}`;
      if (!hay.includes(q) && (!qDigits || !hayDigits.includes(qDigits))) return false;
    }
    return true;
  });

  return { accounts: filtered, stats };
}

export async function createFirestoreAdminUser(params: {
  token?: string;
  label: string;
  email?: string;
  phone?: string;
  payerPhone?: string;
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
  const rawMins = Number(params.minutes);
  const minutes = Number.isFinite(rawMins) ? Math.max(0, Math.floor(rawMins)) : 240;
  const rawPrompts = params.promptLimit === undefined
    ? Number(params.captureLimit ?? 80)
    : Number(params.promptLimit);
  const promptLimit = Number.isFinite(rawPrompts) ? Math.max(0, Math.floor(rawPrompts)) : 80;
  const rawCaps = Number(params.captureLimit ?? promptLimit);
  const captureLimit = Number.isFinite(rawCaps) ? Math.max(0, Math.floor(rawCaps)) : promptLimit;
  const nowIso = new Date().toISOString();
  const expiresAt =
    params.expiryHours === null
      ? null
      : new Date(
          Date.now() + Math.max(1, Number(params.expiryHours ?? 48)) * 3600 * 1000
        ).toISOString();

  const resolvedPlanType: PlanType =
    params.planType || (params.accountType === "DEMO" ? "Demo" : "Pro Plan");
  const resolvedPayment: PaymentStatus =
    params.paymentStatus === "Paid" ? "Paid" : "Pending";
  const resolvedTier: PlanTier =
    resolvedPlanType === "Free Trial"
      ? "free_trial"
      : resolvedPayment === "Paid" || resolvedPlanType === "Pro Plan" || resolvedPlanType === "Unlimited"
        ? "pro"
        : "pro";

  const cleanPhone = normalizePhoneClean(params.phone);
  const cleanPayerPhone =
    normalizePhoneClean(params.payerPhone) ||
    (resolvedPayment === "Paid" ? cleanPhone : "");

  const record: AdminAccountRecord = {
    id: `usr-${crypto.randomBytes(4).toString("hex")}`,
    token: token.toUpperCase(),
    label: params.label.trim() || "Candidate Session",
    email: (params.email || "").trim().toLowerCase(),
    phone: cleanPhone,
    payerPhone: cleanPayerPhone,
    paymentMethod: resolvedPayment === "Paid" ? "Admin Confirmed" : "",
    paidAt: resolvedPayment === "Paid" ? nowIso : null,
    accountType: params.accountType === "DEMO" ? "DEMO" : "REGULAR",
    planTier: resolvedTier,
    planType: resolvedPlanType,
    paymentStatus: resolvedPayment,
    status: "Active",
    remainingSeconds: minutes * 60,
    totalMinutesGranted: minutes,
    capturesUsed: 0,
    captureLimit,
    promptsUsed: 0,
    promptLimit,
    customQuotaSet: true,
    createdAt: nowIso,
    expiresAt,
    nextRefillAt: null,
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
  VERIFIED_QUOTA_CACHE.delete(clean.toUpperCase());
  const fresh = await ref.get();
  return docToAdminAccount(fresh.data() as Partial<FirestoreUserDocument>, fresh.id);
}

export async function updateFirestoreUserPayment(
  token: string,
  paymentStatus: PaymentStatus,
  meta?: {
    payerPhone?: string;
    phone?: string;
    paymentMethod?: string;
    razorpayPaymentId?: string;
    paidAmount?: number;
  }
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
    paymentStatus === "Paid" && (current.planType === "Starter" || current.planType === "Demo" || current.planType === "Free Trial")
      ? "Pro Plan"
      : current.planType;

  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = {
    paymentStatus,
    planType: nextPlan,
    planTier: paymentStatus === "Paid" ? "pro" : current.planTier,
    lastActiveAt: nowIso,
    updatedAt: nowIso,
  };
  if (meta?.phone !== undefined && meta.phone.trim()) {
    patch.phone = normalizePhoneClean(meta.phone);
  }
  if (meta?.payerPhone !== undefined) {
    patch.payerPhone = normalizePhoneClean(meta.payerPhone);
  } else if (paymentStatus === "Paid" && !current.payerPhone && current.phone) {
    patch.payerPhone = current.phone;
  }
  if (meta?.paymentMethod !== undefined) {
    patch.paymentMethod = meta.paymentMethod.trim().slice(0, 60);
  } else if (paymentStatus === "Paid" && !current.paymentMethod) {
    patch.paymentMethod = "Admin Confirmed";
  }
  if (meta?.razorpayPaymentId !== undefined) {
    patch.razorpayPaymentId = meta.razorpayPaymentId.trim().slice(0, 80);
  }
  if (typeof meta?.paidAmount === "number" && Number.isFinite(meta.paidAmount)) {
    patch.paidAmount = meta.paidAmount;
  }
  patch.paidAt = paymentStatus === "Paid" ? (current.paidAt || nowIso) : null;

  await ref.update(patch);
  VERIFIED_QUOTA_CACHE.delete(clean.toUpperCase());
  const fresh = await ref.get();
  return docToAdminAccount(fresh.data() as Partial<FirestoreUserDocument>, fresh.id);
}

export async function adjustFirestoreUserQuotas(
  token: string,
  opts: {
    deltaMinutes?: number;
    setMinutes?: number;
    deltaCaptures?: number;
    setCaptures?: number;
    deltaPrompts?: number;
    setPrompts?: number;
    resetUsed?: boolean;
    extendExpiryHours?: number;
  }
): Promise<AdminAccountRecord | null> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return null;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  const updated = await firestore.runTransaction(async (tx) => {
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

    if (typeof opts.setMinutes === "number" && Number.isFinite(opts.setMinutes)) {
      const mins = Math.max(0, Math.min(43200, Math.round(opts.setMinutes)));
      remainingSeconds = mins * 60;
      totalMinutesGranted = Math.max(totalMinutesGranted, mins);
      if (mins > 0 && status === "Expired") status = "Active";
    } else if (typeof opts.deltaMinutes === "number" && Number.isFinite(opts.deltaMinutes)) {
      remainingSeconds = Math.max(0, remainingSeconds + Math.round(opts.deltaMinutes * 60));
      totalMinutesGranted = Math.max(
        totalMinutesGranted,
        Math.ceil(remainingSeconds / 60)
      );
      if (remainingSeconds > 0 && status === "Expired") {
        status = "Active";
      }
    }
    if (typeof opts.setCaptures === "number" && Number.isFinite(opts.setCaptures)) {
      captureLimit = Math.max(0, Math.min(50000, Math.round(opts.setCaptures)));
    } else if (typeof opts.deltaCaptures === "number" && Number.isFinite(opts.deltaCaptures)) {
      captureLimit = Math.max(0, Math.min(50000, captureLimit + Math.round(opts.deltaCaptures)));
    }
    if (typeof opts.setPrompts === "number" && Number.isFinite(opts.setPrompts)) {
      promptLimit = Math.max(0, Math.min(50000, Math.round(opts.setPrompts)));
    } else if (typeof opts.deltaPrompts === "number" && Number.isFinite(opts.deltaPrompts)) {
      promptLimit = Math.max(0, Math.min(50000, promptLimit + Math.round(opts.deltaPrompts)));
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
      customQuotaSet: true,
      status,
      isActive: status === "Active",
      expiresAt,
      lastActiveAt: nowIso,
      updatedAt: nowIso,
    });

    return {
      ...acc,
      remainingSeconds,
      totalMinutesGranted,
      captureLimit,
      promptLimit,
      capturesUsed,
      promptsUsed,
      customQuotaSet: true,
      status,
      expiresAt,
      lastActiveAt: nowIso,
    };
  });
  VERIFIED_QUOTA_CACHE.delete(clean.toUpperCase());
  return updated;
}

export async function deleteFirestoreUser(token: string): Promise<boolean> {
  const firestore = getDb();
  const clean = (token || "").trim();
  if (!firestore || !clean) return false;

  const ref = firestore.collection(USERS_COLLECTION).doc(clean);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.delete();
  VERIFIED_QUOTA_CACHE.delete(clean.toUpperCase());
  return true;
}

const WORKSPACE_USERS_COLLECTION = "workspace_users";

let cachedFirebaseWebApiKey: string | null = null;

function readExplicitFirebaseWebApiKey(): string | null {
  const candidates = [
    process.env.FIREBASE_WEB_API_KEY,
    process.env.FIREBASE_API_KEY,
    process.env.VITE_FIREBASE_API_KEY,
  ];
  for (const val of candidates) {
    const clean = (val || "").trim();
    if (clean) return clean;
  }
  return null;
}

async function getFirebaseAdminAccessToken(app: App): Promise<string | null> {
  try {
    const cred = app.options.credential;
    if (!cred) return null;
    const tok = await cred.getAccessToken();
    return tok?.access_token || null;
  } catch {
    return null;
  }
}

interface IdentityToolkitUserRecord {
  localId?: string;
  email?: string;
  displayName?: string;
  validSince?: string;
}

async function lookupFirebaseAuthUserByEmail(
  app: App,
  email: string
): Promise<IdentityToolkitUserRecord | null> {
  const projectId = (
    readCleanEnv("FIREBASE_PROJECT_ID") ||
    (app.options.projectId || "")
  ).trim();
  const accessToken = await getFirebaseAdminAccessToken(app);
  if (!projectId || !accessToken) return null;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: [email] }),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { users?: IdentityToolkitUserRecord[] };
    return json.users?.[0] || null;
  } catch {
    return null;
  }
}

async function ensureFirebaseAuthInitializedAndEmailEnabled(
  projectId: string,
  accessToken: string
): Promise<{ ok: boolean; detail?: string }> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  let lastDetail = "";
  try {
    const initRes = await fetch(
      `https://identitytoolkit.googleapis.com/v2/projects/${encodeURIComponent(projectId)}/identityPlatform:initializeAuth`,
      {
        method: "POST",
        headers,
        body: "{}",
      }
    );
    if (!initRes.ok) {
      lastDetail = await initRes.text().catch(() => `HTTP ${initRes.status}`);
    }
  } catch (err) {
    lastDetail = err instanceof Error ? err.message : String(err);
  }

  try {
    const patchRes = await fetch(
      `https://identitytoolkit.googleapis.com/admin/v2/projects/${encodeURIComponent(projectId)}/config?updateMask=signIn.email.enabled,signIn.email.passwordRequired`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          signIn: {
            email: {
              enabled: true,
              passwordRequired: true,
            },
          },
        }),
      }
    );
    if (patchRes.ok) {
      return { ok: true };
    }
    const patchErr = await patchRes.text().catch(() => `HTTP ${patchRes.status}`);
    return { ok: false, detail: patchErr || lastDetail };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err) || lastDetail,
    };
  }
}

async function createFirebaseAuthUserRecord(
  app: App,
  params: { email: string; password?: string; displayName?: string }
): Promise<{ ok: true; localId?: string } | { ok: false; error: string }> {
  const projectId = (
    readCleanEnv("FIREBASE_PROJECT_ID") ||
    (app.options.projectId || "")
  ).trim();
  const accessToken = await getFirebaseAdminAccessToken(app);
  if (!projectId || !accessToken) {
    return { ok: false, error: "Firebase project credentials unavailable." };
  }

  const assignedPassword =
    typeof params.password === "string" && params.password.length >= 6
      ? params.password
      : crypto.randomBytes(16).toString("hex");

  const doCreate = async () =>
    fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: params.email,
          password: assignedPassword,
          displayName: params.displayName?.trim() || params.email.split("@")[0],
          emailVerified: false,
        }),
      }
    );

  try {
    let res = await doCreate();
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      if (errText.includes("EMAIL_EXISTS")) {
        return { ok: true };
      }
      if (errText.includes("CONFIGURATION_NOT_FOUND")) {
        const initRes = await ensureFirebaseAuthInitializedAndEmailEnabled(
          projectId,
          accessToken
        );
        if (initRes.ok) {
          res = await doCreate();
        } else {
          return {
            ok: false,
            error: `CONFIGURATION_NOT_FOUND (auto-init: ${initRes.detail || "failed"})`,
          };
        }
      } else {
        return { ok: false, error: errText || `HTTP ${res.status}` };
      }
    }
    if (!res.ok) {
      const retryErr = await res.text().catch(() => "");
      if (retryErr.includes("EMAIL_EXISTS")) {
        return { ok: true };
      }
      return { ok: false, error: retryErr || `HTTP ${res.status}` };
    }
    const json = (await res.json()) as { localId?: string };
    return { ok: true, localId: json.localId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function resolveFirebaseWebApiKey(app: App): Promise<string | null> {
  const explicit = readExplicitFirebaseWebApiKey();
  if (explicit) return explicit;
  if (cachedFirebaseWebApiKey) return cachedFirebaseWebApiKey;

  const projectId = (
    readCleanEnv("FIREBASE_PROJECT_ID") ||
    (app.options.projectId || "")
  ).trim();
  const accessToken = await getFirebaseAdminAccessToken(app);
  if (!projectId || !accessToken) return null;

  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  // 1. Try Firebase Management API Web App Config
  try {
    const appsRes = await fetch(
      `https://firebase.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/webApps`,
      { headers: authHeaders }
    );
    if (appsRes.ok) {
      const appsJson = (await appsRes.json()) as {
        apps?: Array<{ name?: string }>;
      };
      const firstAppName = appsJson.apps?.[0]?.name;
      if (firstAppName) {
        const cfgRes = await fetch(
          `https://firebase.googleapis.com/v1beta1/${firstAppName}/config`,
          { headers: authHeaders }
        );
        if (cfgRes.ok) {
          const cfg = (await cfgRes.json()) as { apiKey?: string };
          if (cfg.apiKey && cfg.apiKey.trim()) {
            cachedFirebaseWebApiKey = cfg.apiKey.trim();
            return cachedFirebaseWebApiKey;
          }
        }
      }
    }
  } catch {
    // Continue to API Keys API fallback
  }

  // 2. Try Google Cloud API Keys v2 list + keyString
  try {
    const keysRes = await fetch(
      `https://apikeys.googleapis.com/v2/projects/${encodeURIComponent(projectId)}/locations/global/keys`,
      { headers: authHeaders }
    );
    if (keysRes.ok) {
      const keysJson = (await keysRes.json()) as {
        keys?: Array<{ name?: string; displayName?: string }>;
      };
      const ordered = [...(keysJson.keys || [])].sort((a, b) => {
        const aScore = (a.displayName || "").toLowerCase().includes("firebase") || (a.displayName || "").toLowerCase().includes("browser") ? 0 : 1;
        const bScore = (b.displayName || "").toLowerCase().includes("firebase") || (b.displayName || "").toLowerCase().includes("browser") ? 0 : 1;
        return aScore - bScore;
      });
      for (const item of ordered) {
        if (!item.name) continue;
        const ksRes = await fetch(
          `https://apikeys.googleapis.com/v2/${item.name}/keyString`,
          { headers: authHeaders }
        );
        if (ksRes.ok) {
          const ks = (await ksRes.json()) as { keyString?: string };
          if (ks.keyString && ks.keyString.trim()) {
            cachedFirebaseWebApiKey = ks.keyString.trim();
            return cachedFirebaseWebApiKey;
          }
        }
      }
    }
  } catch {
    // Web API key auto-discovery unavailable
  }

  return null;
}

export async function verifyFirebaseAuthPassword(
  email: string,
  password: string
): Promise<boolean> {
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanEmail || !password) return false;
  getDb();
  if (!firebaseApp) return false;

  const webApiKey = await resolveFirebaseWebApiKey(firebaseApp);
  if (!webApiKey) return false;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(webApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanEmail,
          password,
          returnSecureToken: true,
        }),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

function hashWorkspacePass(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyWorkspacePass(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export async function authenticateOrRegisterFirestoreWorkspaceUser(params: {
  email: string;
  name?: string;
  phone?: string;
  password?: string;
  mode?: "signin" | "signup";
}): Promise<
  | {
      handled: true;
      ok: true;
      user: { id: string; email: string; name: string; role: "user"; phone?: string };
    }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore) return { handled: false };
  const key = (params.email || "").trim().toLowerCase();
  if (!key || !key.includes("@")) {
    return { handled: true, ok: false, status: 400, error: "Valid email address is required." };
  }

  const rawPassword = typeof params.password === "string" ? params.password : "";
  const ref = firestore.collection(WORKSPACE_USERS_COLLECTION).doc(key);
  try {
    const snap = await ref.get();
    if (snap.exists) {
      const data = snap.data() as {
        id?: string;
        email?: string;
        name?: string;
        passwordHash?: string;
        firebasePasswordResetPendingAt?: number;
      };
      if (params.mode === "signup") {
        return {
          handled: true,
          ok: false,
          status: 409,
          error: "An account with this email already exists. Please sign in.",
        };
      }

      let passwordVerified = Boolean(
        rawPassword && data.passwordHash && verifyWorkspacePass(rawPassword, data.passwordHash)
      );

      // If user recently requested a Firebase password reset and completed it in Firebase Auth,
      // prevent the stale local scrypt password from overriding Firebase Auth's new password.
      if (
        passwordVerified &&
        typeof data.firebasePasswordResetPendingAt === "number" &&
        firebaseApp
      ) {
        try {
          const authUser = await lookupFirebaseAuthUserByEmail(firebaseApp, key);
          const validSinceSec = Number(authUser?.validSince || 0);
          const validAfterMs = Number.isFinite(validSinceSec) && validSinceSec > 0
            ? validSinceSec * 1000
            : 0;
          if (validAfterMs > data.firebasePasswordResetPendingAt) {
            passwordVerified = false;
          }
        } catch {
          // Ignore Firebase Auth metadata lookup error
        }
      }

      // Sync password from Firebase Auth if user reset via Firebase's password reset link
      if (!passwordVerified && rawPassword) {
        const fbVerified = await verifyFirebaseAuthPassword(key, rawPassword);
        if (fbVerified) {
          passwordVerified = true;
          try {
            await ref.update({
              passwordHash: hashWorkspacePass(rawPassword),
              firebasePasswordResetPendingAt: FieldValue.delete(),
              updatedAt: new Date().toISOString(),
            });
          } catch {
            // Still allow login even if Firestore sync write fails transiently
          }
        }
      }

      if (!passwordVerified) {
        return {
          handled: true,
          ok: false,
          status: 401,
          error: "Invalid email or password.",
        };
      }
      const resolvedName =
        (params.name && params.name.trim()) ||
        data.name ||
        key.split("@")[0] ||
        "Candidate";
      const dataPhone = (data as { phone?: string }).phone || "";
      const cleanPhone = normalizePhoneClean(params.phone) || dataPhone;
      if (params.phone && normalizePhoneClean(params.phone) && !dataPhone) {
        try {
          await ref.set({ phone: normalizePhoneClean(params.phone), updatedAt: new Date().toISOString() }, { merge: true });
        } catch {
          // Non-fatal
        }
      }
      return {
        handled: true,
        ok: true,
        user: {
          id: data.id || `usr-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 8)}`,
          email: key,
          name: resolvedName.charAt(0).toUpperCase() + resolvedName.slice(1),
          role: "user",
          ...(cleanPhone ? { phone: cleanPhone } : {}),
        },
      };
    }

    if (params.mode === "signin") {
      if (rawPassword) {
        const fbVerified = await verifyFirebaseAuthPassword(key, rawPassword);
        if (fbVerified) {
          let fbName = key.split("@")[0] || "Candidate";
          if (firebaseApp) {
            try {
              const authUser = await lookupFirebaseAuthUserByEmail(firebaseApp, key);
              if (authUser?.displayName?.trim()) {
                fbName = authUser.displayName.trim();
              }
            } catch {
              // Use email prefix fallback
            }
          }
          const now = new Date().toISOString();
          const id = `usr-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
          const formattedName = fbName.charAt(0).toUpperCase() + fbName.slice(1);
          await ref.set({
            id,
            email: key,
            name: formattedName,
            passwordHash: hashWorkspacePass(rawPassword),
            createdAt: now,
            updatedAt: now,
          });
          return {
            handled: true,
            ok: true,
            user: {
              id,
              email: key,
              name: formattedName,
              role: "user",
            },
          };
        }
      }
      return {
        handled: true,
        ok: false,
        status: 401,
        error: "Invalid email or password. Please sign up if you don't have an account.",
      };
    }

    if (!rawPassword || rawPassword.length < 6) {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "Password of at least 6 characters is required.",
      };
    }

    const now = new Date().toISOString();
    const id = `usr-${crypto.randomBytes(4).toString("hex")}`;
    const cleanName = (params.name && params.name.trim()) || key.split("@")[0] || "Candidate";
    const formattedName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
    const cleanPhone = normalizePhoneClean(params.phone);
    await ref.set({
      id,
      email: key,
      name: formattedName,
      phone: cleanPhone,
      passwordHash: hashWorkspacePass(rawPassword),
      createdAt: now,
      updatedAt: now,
    });

    // Auto-sync new signup user to Firebase Authentication so password reset works out of the box
    if (firebaseApp) {
      try {
        const existingAuth = await lookupFirebaseAuthUserByEmail(firebaseApp, key);
        if (!existingAuth) {
          const authCreateRes = await createFirebaseAuthUserRecord(firebaseApp, {
            email: key,
            password: rawPassword,
            displayName: formattedName,
          });
          if (!authCreateRes.ok) {
            console.warn(
              "[Crackpilot Firebase] Signup Firebase Auth sync warning:",
              authCreateRes.error
            );
          }
        }
      } catch (authSyncErr) {
        console.warn("[Crackpilot Firebase] Signup Firebase Auth sync failed:", authSyncErr);
      }
    }

    return {
      handled: true,
      ok: true,
      user: {
        id,
        email: key,
        name: formattedName,
        role: "user",
        ...(cleanPhone ? { phone: cleanPhone } : {}),
      },
    };
  } catch (err) {
    console.warn("[Crackpilot Firebase] Workspace auth failed:", err);
    return { handled: false };
  }
}

export async function updateFirestoreWorkspacePassword(params: {
  email: string;
  oldPassword: string;
  newPassword: string;
  confirmNewPassword: string;
}): Promise<
  | { handled: true; ok: true; message: string }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore) return { handled: false };
  const key = (params.email || "").trim().toLowerCase();
  if (!key) {
    return { handled: true, ok: false, status: 401, error: "Please sign in to update your password." };
  }
  if (!params.oldPassword || !params.newPassword || !params.confirmNewPassword) {
    return {
      handled: true,
      ok: false,
      status: 400,
      error: "Please fill in Old Password, New Password, and Confirm New Password.",
    };
  }
  if (params.newPassword.length < 6 || params.newPassword === params.oldPassword) {
    return {
      handled: true,
      ok: false,
      status: 400,
      error: "New password must be at least 6 characters and different from your old password.",
    };
  }
  if (params.newPassword !== params.confirmNewPassword) {
    return {
      handled: true,
      ok: false,
      status: 400,
      error: "New password and confirm password do not match.",
    };
  }

  try {
    const ref = firestore.collection(WORKSPACE_USERS_COLLECTION).doc(key);
    const snap = await ref.get();
    if (!snap.exists) {
      return { handled: false };
    }
    const data = snap.data() as { passwordHash?: string };
    if (!data.passwordHash || !verifyWorkspacePass(params.oldPassword, data.passwordHash)) {
      return { handled: true, ok: false, status: 400, error: "Current password is incorrect." };
    }
    await ref.update({
      passwordHash: hashWorkspacePass(params.newPassword),
      updatedAt: new Date().toISOString(),
    });
    return { handled: true, ok: true, message: "Password updated successfully!" };
  } catch (err) {
    console.warn("[Crackpilot Firebase] Password update failed:", err);
    return { handled: false };
  }
}

const FIRESTORE_PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

function hashResetTokenHex(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function timingSafeHexMatch(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export async function createFirestorePasswordResetToken(email: string): Promise<
  | { handled: true; found: true; rawToken: string; expiresAt: number; name?: string }
  | { handled: true; found: false }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore) return { handled: false };

  const key = (email || "").trim().toLowerCase();
  if (!key || !key.includes("@")) {
    return { handled: true, found: false };
  }

  try {
    const workspaceRef = firestore.collection(WORKSPACE_USERS_COLLECTION).doc(key);
    const workspaceSnap = await workspaceRef.get();

    let targetRef = workspaceRef;
    let userName: string | undefined;

    if (workspaceSnap.exists) {
      const data = workspaceSnap.data() as { name?: string };
      userName = data.name;
    } else {
      // Fallback check in `users` collection in case user doc exists there
      const legacySnap = await firestore
        .collection(USERS_COLLECTION)
        .where("email", "==", key)
        .limit(1)
        .get();
      if (legacySnap.empty) {
        return { handled: true, found: false };
      }
      targetRef = legacySnap.docs[0].ref;
      const legacyData = legacySnap.docs[0].data() as { userName?: string; name?: string };
      userName = legacyData.userName || legacyData.name;
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const resetTokenHash = hashResetTokenHex(rawToken);
    const resetTokenExpiresAt = Date.now() + FIRESTORE_PASSWORD_RESET_TTL_MS;

    await targetRef.set(
      {
        resetTokenHash,
        resetTokenExpiresAt,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    return {
      handled: true,
      found: true,
      rawToken,
      expiresAt: resetTokenExpiresAt,
      name: userName,
    };
  } catch (err) {
    console.warn("[Crackpilot Firebase] Password reset token creation failed:", err);
    return { handled: false };
  }
}

export async function verifyAndResetFirestorePassword(params: {
  email: string;
  token: string;
  newPassword: string;
}): Promise<
  | { handled: true; ok: true; message: string }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore) return { handled: false };

  const key = (params.email || "").trim().toLowerCase();
  const rawToken = typeof params.token === "string" ? params.token.trim() : "";
  const newPassword = typeof params.newPassword === "string" ? params.newPassword : "";

  if (!key || !key.includes("@") || !rawToken) {
    return {
      handled: true,
      ok: false,
      status: 400,
      error: "Reset token and valid email address are required.",
    };
  }
  if (newPassword.length < 6) {
    return {
      handled: true,
      ok: false,
      status: 400,
      error: "New password must be at least 6 characters.",
    };
  }

  try {
    type ResetDocShape = {
      id?: string;
      name?: string;
      userName?: string;
      resetTokenHash?: string;
      resetTokenExpiresAt?: number;
    };
    const workspaceRef = firestore.collection(WORKSPACE_USERS_COLLECTION).doc(key);
    const workspaceSnap = await workspaceRef.get();
    let targetRef = workspaceRef;
    let data: ResetDocShape | null = null;
    let isLegacyUsersDoc = false;

    if (workspaceSnap.exists) {
      data = (workspaceSnap.data() as ResetDocShape | undefined) || null;
    } else {
      const legacySnap = await firestore
        .collection(USERS_COLLECTION)
        .where("email", "==", key)
        .limit(1)
        .get();
      if (!legacySnap.empty) {
        targetRef = legacySnap.docs[0].ref;
        data = (legacySnap.docs[0].data() as ResetDocShape | undefined) || null;
        isLegacyUsersDoc = true;
      }
    }

    if (!data || !data.resetTokenHash || typeof data.resetTokenExpiresAt !== "number") {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "Invalid or expired password reset link.",
      };
    }

    if (data.resetTokenExpiresAt <= Date.now()) {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "This password reset link has expired. Please request a new one.",
      };
    }

    const candidateHash = hashResetTokenHex(rawToken);
    if (!timingSafeHexMatch(candidateHash, data.resetTokenHash)) {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "Invalid or expired password reset link.",
      };
    }

    const nowIso = new Date().toISOString();
    const nextPasswordHash = hashWorkspacePass(newPassword);

    await targetRef.update({
      passwordHash: nextPasswordHash,
      resetTokenHash: FieldValue.delete(),
      resetTokenExpiresAt: FieldValue.delete(),
      updatedAt: nowIso,
    });

    // Ensure workspace_users doc exists & has the updated passwordHash if token was stored on legacy `users` doc
    if (isLegacyUsersDoc) {
      const cleanName = (data.userName || data.name || key.split("@")[0] || "Candidate").trim();
      await workspaceRef.set(
        {
          id: data.id || `usr-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 8)}`,
          email: key,
          name: cleanName.charAt(0).toUpperCase() + cleanName.slice(1),
          passwordHash: nextPasswordHash,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    return {
      handled: true,
      ok: true,
      message: "Password has been reset successfully. You can now sign in.",
    };
  } catch (err) {
    console.warn("[Crackpilot Firebase] Password reset verification failed:", err);
    return { handled: false };
  }
}

/**
 * Triggers Firebase Auth's built-in password reset email delivery without custom SMTP/Resend keys.
 */
export async function triggerFirebasePasswordResetEmail(email: string): Promise<
  | { handled: true; ok: true; message: string }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore || !firebaseApp) return { handled: false };

  const key = (email || "").trim().toLowerCase();
  if (!key || !key.includes("@")) {
    return { handled: true, ok: false, status: 400, error: "Valid email address is required." };
  }

  try {
    let foundInFirestore = false;
    let hasWorkspaceDoc = false;
    let displayName: string | undefined;

    const workspaceRef = firestore.collection(WORKSPACE_USERS_COLLECTION).doc(key);
    const workspaceSnap = await workspaceRef.get();
    if (workspaceSnap.exists) {
      foundInFirestore = true;
      hasWorkspaceDoc = true;
      displayName = (workspaceSnap.data() as { name?: string })?.name;
    } else {
      const legacyExact = await firestore
        .collection(USERS_COLLECTION)
        .where("email", "==", key)
        .limit(1)
        .get();
      if (!legacyExact.empty) {
        foundInFirestore = true;
        const d = legacyExact.docs[0].data() as { userName?: string; name?: string };
        displayName = d.userName || d.name;
      } else {
        const allUsers = await firestore.collection(USERS_COLLECTION).get();
        for (const doc of allUsers.docs) {
          const d = doc.data() as { email?: string; userName?: string; name?: string };
          if (String(d.email || "").trim().toLowerCase() === key) {
            foundInFirestore = true;
            displayName = d.userName || d.name;
            break;
          }
        }
      }
    }

    const existingAuthUser = await lookupFirebaseAuthUserByEmail(firebaseApp, key);
    const authUserExists = Boolean(existingAuthUser);

    if (!foundInFirestore && !authUserExists) {
      return {
        handled: true,
        ok: false,
        status: 404,
        error: "No account found with this email address.",
      };
    }

    if (hasWorkspaceDoc) {
      await workspaceRef.set(
        { firebasePasswordResetPendingAt: Date.now() },
        { merge: true }
      );
    }

    return await dispatchFirebaseResetOobEmail(key, displayName, authUserExists);
  } catch (err) {
    console.error("[AUTH_RESET_EMAIL_ERROR]", err);
    return {
      handled: true,
      ok: false,
      status: 502,
      error: "Failed to trigger password reset email via Firebase Authentication.",
    };
  }
}

export async function dispatchFirebaseResetOobEmail(
  email: string,
  displayName?: string,
  knownAuthUserExists?: boolean
): Promise<
  | { handled: true; ok: true; message: string }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore || !firebaseApp) return { handled: false };
  const key = (email || "").trim().toLowerCase();

  try {
    let authUserExists = Boolean(knownAuthUserExists);
    if (!authUserExists) {
      const existing = await lookupFirebaseAuthUserByEmail(firebaseApp, key);
      authUserExists = Boolean(existing);
    }

    if (!authUserExists) {
      const created = await createFirebaseAuthUserRecord(firebaseApp, {
        email: key,
        password: crypto.randomBytes(16).toString("hex"),
        displayName,
      });
      if (!created.ok) {
        console.error("[AUTH_RESET_EMAIL_ERROR]", new Error(created.error));
        return {
          handled: true,
          ok: false,
          status: 502,
          error: created.error.includes("CONFIGURATION_NOT_FOUND")
            ? "Firebase Authentication is not enabled for this Firebase project yet. Enable Authentication -> Sign-in method -> Email/Password in Firebase Console, or add SMTP_USER/SMTP_PASS or RESEND_API_KEY in Vercel."
            : "Could not initialize Firebase Authentication user for password reset.",
        };
      }
    }

    const projectId = (
      readCleanEnv("FIREBASE_PROJECT_ID") ||
      (firebaseApp.options.projectId || "")
    ).trim();
    const webApiKey = await resolveFirebaseWebApiKey(firebaseApp);

    let sendRes: Response | null = null;
    if (webApiKey) {
      sendRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(webApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestType: "PASSWORD_RESET",
            email: key,
          }),
        }
      );
    } else if (projectId) {
      const accessToken = await getFirebaseAdminAccessToken(firebaseApp);
      if (accessToken) {
        sendRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:sendOobCode`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              requestType: "PASSWORD_RESET",
              email: key,
            }),
          }
        );
      }
    }

    if (!sendRes) {
      const noEndpointErr = new Error(
        "Firebase Web API key unavailable and Identity Toolkit endpoint failed to resolve."
      );
      console.error("[AUTH_RESET_EMAIL_ERROR]", noEndpointErr);
      return {
        handled: true,
        ok: false,
        status: 503,
        error:
          "Firebase reset service could not resolve an email dispatch endpoint. Set FIREBASE_WEB_API_KEY, RESEND_API_KEY, or SMTP_USER/SMTP_PASS in Vercel.",
      };
    }

    if (!sendRes.ok) {
      const errText = await sendRes.text().catch(() => "");
      console.error(
        "[AUTH_RESET_EMAIL_ERROR]",
        new Error(`Firebase sendOobCode failed (${sendRes.status}): ${errText.slice(0, 300)}`)
      );
      return {
        handled: true,
        ok: false,
        status: 502,
        error:
          "Firebase Authentication could not send the password reset email. Ensure Email/Password sign-in is enabled in Firebase Authentication.",
      };
    }

    return {
      handled: true,
      ok: true,
      message:
        "Password reset link sent to your email. Please check your inbox and spam folder.",
    };
  } catch (err) {
    console.error("[AUTH_RESET_EMAIL_ERROR]", err);
    return {
      handled: true,
      ok: false,
      status: 502,
      error: "Failed to trigger password reset email via Firebase Authentication.",
    };
  }
}

export async function saveFirestoreInterviewSession(
  session: InterviewSessionRecord
): Promise<InterviewSessionRecord | null> {
  const firestore = getDb();
  const cleanId = (session.id || "").trim().slice(0, 80);
  if (!firestore || !cleanId) return null;

  let resolvedEmail = (session.userEmail || "").trim().toLowerCase();
  const cleanToken = (session.tokenKey || "").trim().toUpperCase();
  if (!resolvedEmail && cleanToken) {
    const rec = await getFirestoreUserRecord(cleanToken).catch(() => null);
    if (rec?.account.email) {
      resolvedEmail = rec.account.email.trim().toLowerCase();
    }
  }

  const normalized: InterviewSessionRecord = {
    id: cleanId,
    startedAt: (session.startedAt || new Date().toISOString()).slice(0, 64),
    endedAt: (session.endedAt || new Date().toISOString()).slice(0, 64),
    durationSeconds: Math.max(
      0,
      Math.min(86400, Math.round(Number(session.durationSeconds || 0)))
    ),
    role: (session.role || "Interview Session").trim().slice(0, 120),
    experience: session.experience ? session.experience.trim().slice(0, 80) : "",
    tokenKey: cleanToken,
    userEmail: resolvedEmail,
    status: session.status === "active" ? "active" : "completed",
    turns: Array.isArray(session.turns) ? session.turns.slice(0, 500) : [],
  };

  try {
    await firestore
      .collection(INTERVIEW_SESSIONS_COLLECTION)
      .doc(cleanId)
      .set(
        {
          ...normalized,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    return normalized;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreInterviewSession failed:", err);
    return null;
  }
}

export async function listFirestoreInterviewSessions(filters?: {
  tokenKey?: string;
  email?: string;
  limit?: number;
}): Promise<InterviewSessionRecord[]> {
  const firestore = getDb();
  if (!firestore) return [];

  const cleanEmail = (filters?.email || "").trim().toLowerCase();
  const cleanToken = (filters?.tokenKey || "").trim().toUpperCase();
  const maxItems = Math.max(1, Math.min(200, filters?.limit ?? 100));

  try {
    const map = new Map<string, InterviewSessionRecord>();
    const ingestDocs = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => {
      for (const docSnap of docs) {
        const d = docSnap.data() as Partial<InterviewSessionRecord>;
        const id = (d.id || docSnap.id).trim();
        if (!id) continue;
        map.set(id, {
          id,
          startedAt: d.startedAt || new Date().toISOString(),
          endedAt: d.endedAt || d.startedAt || new Date().toISOString(),
          durationSeconds: Math.max(0, Math.round(Number(d.durationSeconds || 0))),
          role: d.role || "Interview Session",
          experience: d.experience || "",
          tokenKey: d.tokenKey || "",
          userEmail: d.userEmail || "",
          status: d.status === "active" ? "active" : "completed",
          turns: Array.isArray(d.turns) ? d.turns : [],
        });
      }
    };

    if (cleanEmail) {
      const emailSnap = await firestore
        .collection(INTERVIEW_SESSIONS_COLLECTION)
        .where("userEmail", "==", cleanEmail)
        .limit(maxItems)
        .get();
      ingestDocs(emailSnap.docs);
    }

    if (cleanToken) {
      const tokSnap = await firestore
        .collection(INTERVIEW_SESSIONS_COLLECTION)
        .where("tokenKey", "==", cleanToken)
        .limit(maxItems)
        .get();
      ingestDocs(tokSnap.docs);
    }

    if (!cleanEmail && !cleanToken) {
      const snap = await firestore
        .collection(INTERVIEW_SESSIONS_COLLECTION)
        .limit(maxItems)
        .get();
      ingestDocs(snap.docs);
    }

    return Array.from(map.values()).sort(
      (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
    );
  } catch (err) {
    console.warn("[Crackpilot Firebase] listFirestoreInterviewSessions failed:", err);
    return [];
  }
}

export async function deleteFirestoreInterviewSession(id: string): Promise<boolean> {
  const firestore = getDb();
  const cleanId = (id || "").trim();
  if (!firestore || !cleanId) return false;
  try {
    await firestore.collection(INTERVIEW_SESSIONS_COLLECTION).doc(cleanId).delete();
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] deleteFirestoreInterviewSession failed:", err);
    return false;
  }
}

const CONFIG_COLLECTION = "config";
const SUPER_ADMIN_DOC_ID = "super_admin";

export interface FirestoreSuperAdminConfig {
  email?: string;
  passwordHash?: string;
  resetTokenHash?: string;
  resetTokenExpiresAt?: number;
  updatedAt?: string;
}

export async function getFirestoreSuperAdminConfig(): Promise<FirestoreSuperAdminConfig | null> {
  const firestore = getDb();
  if (!firestore) return null;
  try {
    const snap = await firestore
      .collection(CONFIG_COLLECTION)
      .doc(SUPER_ADMIN_DOC_ID)
      .get();
    if (!snap.exists) return null;
    return (snap.data() as FirestoreSuperAdminConfig | undefined) || null;
  } catch (err) {
    console.warn("[Crackpilot Firebase] getFirestoreSuperAdminConfig failed:", err);
    return null;
  }
}

export async function saveFirestoreSuperAdminResetToken(params: {
  email: string;
  resetTokenHash: string;
  resetTokenExpiresAt: number;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  const cleanEmail = (params.email || "").trim().toLowerCase();
  try {
    await firestore
      .collection(CONFIG_COLLECTION)
      .doc(SUPER_ADMIN_DOC_ID)
      .set(
        {
          email: cleanEmail,
          resetTokenHash: params.resetTokenHash,
          resetTokenExpiresAt: params.resetTokenExpiresAt,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreSuperAdminResetToken failed:", err);
    return false;
  }
}

export async function verifyAndSaveFirestoreSuperAdminPassword(params: {
  email: string;
  token: string;
  newPassword: string;
}): Promise<
  | { handled: true; ok: true; email: string }
  | { handled: true; ok: false; status: number; error: string }
  | { handled: false }
> {
  const firestore = getDb();
  if (!firestore) return { handled: false };

  const cleanEmail = (params.email || "").trim().toLowerCase();
  const rawToken = (params.token || "").trim();
  const ref = firestore.collection(CONFIG_COLLECTION).doc(SUPER_ADMIN_DOC_ID);

  try {
    const snap = await ref.get();
    if (!snap.exists) return { handled: false };
    const doc = (snap.data() as FirestoreSuperAdminConfig | undefined) || null;
    if (!doc || !doc.resetTokenHash || typeof doc.resetTokenExpiresAt !== "number") {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "Invalid or expired admin password reset link.",
      };
    }

    if (doc.email && doc.email.trim().toLowerCase() !== cleanEmail) {
      return {
        handled: true,
        ok: false,
        status: 403,
        error: "Unauthorized: This email does not match the Super Admin reset request.",
      };
    }

    if (doc.resetTokenExpiresAt <= Date.now()) {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "This admin password reset link has expired. Please request a new one.",
      };
    }

    const candidateHash = hashResetTokenHex(rawToken);
    if (!timingSafeHexMatch(candidateHash, doc.resetTokenHash)) {
      return {
        handled: true,
        ok: false,
        status: 400,
        error: "Invalid or expired admin password reset link.",
      };
    }

    await ref.set(
      {
        email: cleanEmail,
        passwordHash: hashWorkspacePass(params.newPassword),
        resetTokenHash: FieldValue.delete(),
        resetTokenExpiresAt: FieldValue.delete(),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    return {
      handled: true,
      ok: true,
      email: cleanEmail,
    };
  } catch (err) {
    console.warn("[Crackpilot Firebase] verifyAndSaveFirestoreSuperAdminPassword failed:", err);
    return { handled: false };
  }
}

export async function verifyFirestoreSuperAdminPassword(params: {
  identifier: string;
  password: string;
  allowedIdentifiers: string[];
}): Promise<{ hasCustomHash: boolean; valid: boolean; subject: string }> {
  const doc = await getFirestoreSuperAdminConfig();
  if (!doc?.passwordHash) {
    return { hasCustomHash: false, valid: false, subject: "" };
  }

  const submittedId = (params.identifier || "").trim().toLowerCase();
  const submittedPass = params.password || "";
  if (!submittedId || !submittedPass) {
    return { hasCustomHash: true, valid: false, subject: "" };
  }

  const allowedSet = new Set(
    params.allowedIdentifiers.map((v) => v.trim().toLowerCase()).filter(Boolean)
  );
  if (doc.email) {
    allowedSet.add(doc.email.trim().toLowerCase());
  }

  const idMatches = allowedSet.has(submittedId);
  const passMatches = verifyWorkspacePass(submittedPass, doc.passwordHash);
  const subject = (doc.email || submittedId).trim().toLowerCase();

  return {
    hasCustomHash: true,
    valid: idMatches && passMatches,
    subject,
  };
}

// =========================================================================
// Firestore Agent Partner Persistence (Vercel + Express Parity)
// =========================================================================
const ADMIN_AGENTS_COLLECTION = "admin_agents";

export async function listFirestoreAdminAgents(): Promise<
  Array<{
    id: string;
    name: string;
    email: string;
    status: "Active" | "Suspended";
    passwordSalt?: string;
    passwordHash?: string;
    createdAt: string;
    updatedAt: string;
  }>
> {
  const firestore = getDb();
  if (!firestore) return [];
  try {
    const snap = await firestore.collection(ADMIN_AGENTS_COLLECTION).get();
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        id: String(data.id || d.id),
        name: String(data.name || "Agent"),
        email: String(data.email || "").toLowerCase(),
        status: data.status === "Suspended" ? "Suspended" : "Active",
        passwordSalt: typeof data.passwordSalt === "string" ? data.passwordSalt : undefined,
        passwordHash: typeof data.passwordHash === "string" ? data.passwordHash : undefined,
        createdAt: String(data.createdAt || new Date().toISOString()),
        updatedAt: String(data.updatedAt || new Date().toISOString()),
      };
    });
  } catch (err) {
    console.warn("[Crackpilot Firebase] listFirestoreAdminAgents failed:", err);
    return [];
  }
}

export async function saveFirestoreAdminAgent(agent: {
  id: string;
  name: string;
  email: string;
  status: "Active" | "Suspended";
  passwordSalt?: string;
  passwordHash?: string;
  createdAt: string;
  updatedAt: string;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore || !agent.id) return false;
  try {
    await firestore
      .collection(ADMIN_AGENTS_COLLECTION)
      .doc(agent.id)
      .set(agent, { merge: true });
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreAdminAgent failed:", err);
    return false;
  }
}

export async function updateFirestoreAdminAgentStatus(
  id: string,
  status: "Active" | "Suspended"
): Promise<boolean> {
  const firestore = getDb();
  if (!firestore || !id) return false;
  try {
    const ref = firestore.collection(ADMIN_AGENTS_COLLECTION).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.update({ status, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] updateFirestoreAdminAgentStatus failed:", err);
    return false;
  }
}

// =========================================================================
// App Release Tracking (`config/app_release`) & Client Version Telemetry
// =========================================================================
const APP_RELEASE_DOC_ID = "app_release";

export interface FirestoreAppReleaseDoc {
  latestVersion: string;
  releaseNotes: string;
  windowsUrl: string;
  macUrl: string;
  updatedAt: string;
  updatedBy?: string;
  adminOverride?: boolean;
}

export async function getFirestoreAppRelease(): Promise<FirestoreAppReleaseDoc | null> {
  const firestore = getDb();
  if (!firestore) return null;
  try {
    const snap = await firestore
      .collection(CONFIG_COLLECTION)
      .doc(APP_RELEASE_DOC_ID)
      .get();
    if (!snap.exists) return null;
    const data = snap.data() as Record<string, unknown>;
    if (typeof data.latestVersion !== "string" || !data.latestVersion.trim()) {
      return null;
    }
    return {
      latestVersion: data.latestVersion.trim(),
      releaseNotes:
        typeof data.releaseNotes === "string" ? data.releaseNotes : "",
      windowsUrl: typeof data.windowsUrl === "string" ? data.windowsUrl : "",
      macUrl: typeof data.macUrl === "string" ? data.macUrl : "",
      updatedAt:
        typeof data.updatedAt === "string"
          ? data.updatedAt
          : new Date().toISOString(),
      updatedBy:
        typeof data.updatedBy === "string" ? data.updatedBy : undefined,
      adminOverride: Boolean(data.adminOverride),
    };
  } catch (err) {
    console.warn("[Crackpilot Firebase] getFirestoreAppRelease failed:", err);
    return null;
  }
}

export async function saveFirestoreAppRelease(
  release: FirestoreAppReleaseDoc
): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  try {
    await firestore
      .collection(CONFIG_COLLECTION)
      .doc(APP_RELEASE_DOC_ID)
      .set(release, { merge: true });
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreAppRelease failed:", err);
    return false;
  }
}

export async function recordFirestoreUserAppVersion(params: {
  email?: string;
  token?: string;
  appVersion?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: nowIso };
  if (params.appVersion) {
    patch.installedAppVersion = params.appVersion;
    patch.lastUpdatedAt = nowIso;
  }
  if (params.acknowledgedVersion !== undefined) {
    patch.acknowledgedVersion = params.acknowledgedVersion;
  }
  if (params.pendingUpdateVersion !== undefined) {
    patch.pendingUpdateVersion = params.pendingUpdateVersion;
  }
  if (Object.keys(patch).length <= 1) return false;

  try {
    const cleanEmail = (params.email || "").trim().toLowerCase();
    const cleanToken = (params.token || "").trim().toUpperCase();
    let updated = false;

    if (cleanEmail) {
      await firestore
        .collection(WORKSPACE_USERS_COLLECTION)
        .doc(cleanEmail)
        .set({ email: cleanEmail, ...patch }, { merge: true });
      updated = true;

      // Also sync any matching token documents owned by this user email
      const byEmailSnap = await firestore
        .collection(USERS_COLLECTION)
        .where("email", "==", cleanEmail)
        .get()
        .catch(() => null);
      if (byEmailSnap && !byEmailSnap.empty) {
        await Promise.all(
          byEmailSnap.docs.map((doc) => doc.ref.set(patch, { merge: true }))
        );
      }
    }

    if (cleanToken) {
      const tokenRef = firestore.collection(USERS_COLLECTION).doc(cleanToken);
      const tokenSnap = await tokenRef.get();
      if (tokenSnap.exists) {
        await tokenRef.set(patch, { merge: true });
        updated = true;
      }
    }

    return updated;
  } catch (err) {
    console.warn("[Crackpilot Firebase] recordFirestoreUserAppVersion failed:", err);
    return false;
  }
}

export async function getFirestoreUserAppVersionInfo(params: {
  email?: string;
  token?: string;
}): Promise<{
  installedAppVersion: string | null;
  lastUpdatedAt: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
} | null> {
  const firestore = getDb();
  if (!firestore) return null;
  try {
    const cleanEmail = (params.email || "").trim().toLowerCase();
    const cleanToken = (params.token || "").trim().toUpperCase();
    let data: Record<string, unknown> | null = null;

    if (cleanEmail) {
      const wsSnap = await firestore
        .collection(WORKSPACE_USERS_COLLECTION)
        .doc(cleanEmail)
        .get();
      if (wsSnap.exists) {
        data = wsSnap.data() as Record<string, unknown>;
      }
    }
    if ((!data || !data.installedAppVersion) && cleanToken) {
      const tSnap = await firestore
        .collection(USERS_COLLECTION)
        .doc(cleanToken)
        .get();
      if (tSnap.exists) {
        data = { ...(data || {}), ...(tSnap.data() as Record<string, unknown>) };
      }
    }
    if (!data) return null;
    return {
      installedAppVersion:
        typeof data.installedAppVersion === "string"
          ? data.installedAppVersion
          : null,
      lastUpdatedAt:
        typeof data.lastUpdatedAt === "string" ? data.lastUpdatedAt : null,
      acknowledgedVersion:
        typeof data.acknowledgedVersion === "string"
          ? data.acknowledgedVersion
          : null,
      pendingUpdateVersion:
        typeof data.pendingUpdateVersion === "string"
          ? data.pendingUpdateVersion
          : null,
    };
  } catch {
    return null;
  }
}

export async function recordFirestoreAgentAppVersion(params: {
  agentId?: string;
  email?: string;
  appVersion?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: nowIso };
  if (params.appVersion) {
    patch.installedAppVersion = params.appVersion;
    patch.lastUpdatedAt = nowIso;
  }
  if (params.acknowledgedVersion !== undefined) {
    patch.acknowledgedVersion = params.acknowledgedVersion;
  }
  if (params.pendingUpdateVersion !== undefined) {
    patch.pendingUpdateVersion = params.pendingUpdateVersion;
  }
  if (Object.keys(patch).length <= 1) return false;

  try {
    if (params.agentId) {
      await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .doc(params.agentId)
        .set(
          {
            id: params.agentId,
            ...(params.email ? { email: params.email.toLowerCase() } : {}),
            ...patch,
          },
          { merge: true }
        );
      return true;
    }
    if (params.email) {
      const snap = await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .where("email", "==", params.email.trim().toLowerCase())
        .limit(1)
        .get();
      if (!snap.empty) {
        await snap.docs[0].ref.set(patch, { merge: true });
        return true;
      }
    }
    return false;
  } catch (err) {
    console.warn("[Crackpilot Firebase] recordFirestoreAgentAppVersion failed:", err);
    return false;
  }
}

export async function getFirestoreAgentAppVersionInfo(params: {
  agentId?: string;
  email?: string;
}): Promise<{
  installedAppVersion: string | null;
  lastUpdatedAt: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
} | null> {
  const firestore = getDb();
  if (!firestore) return null;
  try {
    let data: Record<string, unknown> | null = null;
    if (params.agentId) {
      const snap = await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .doc(params.agentId)
        .get();
      if (snap.exists) data = snap.data() as Record<string, unknown>;
    }
    if (!data && params.email) {
      const snap = await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .where("email", "==", params.email.trim().toLowerCase())
        .limit(1)
        .get();
      if (!snap.empty) data = snap.docs[0].data() as Record<string, unknown>;
    }
    if (!data) return null;
    return {
      installedAppVersion:
        typeof data.installedAppVersion === "string"
          ? data.installedAppVersion
          : null,
      lastUpdatedAt:
        typeof data.lastUpdatedAt === "string" ? data.lastUpdatedAt : null,
      acknowledgedVersion:
        typeof data.acknowledgedVersion === "string"
          ? data.acknowledgedVersion
          : null,
      pendingUpdateVersion:
        typeof data.pendingUpdateVersion === "string"
          ? data.pendingUpdateVersion
          : null,
    };
  } catch {
    return null;
  }
}

// =========================================================================
// Account Brute-Force Login Lockout Persistence (users, agents, super_admin)
// =========================================================================
export interface FirestoreAccountLockoutState {
  failedLoginAttempts: number;
  lastFailedLoginAt: number;
  lockedUntil: number;
  unlockTokenHash: string | null;
  unlockTokenExpiresAt: number;
}

const ACCOUNT_LOCKOUTS_COLLECTION = "account_lockouts";

function lockoutDocKey(scope: "user" | "agent" | "admin", identifier: string): string {
  const clean = String(identifier || "").trim().toLowerCase();
  const safeId = clean.replace(/[^a-z0-9@._-]/g, "_").slice(0, 120) || "unknown";
  return `${scope}_${safeId}`;
}

export async function getFirestoreAccountLockoutState(
  scope: "user" | "agent" | "admin",
  identifier: string
): Promise<FirestoreAccountLockoutState | null> {
  const firestore = getDb();
  if (!firestore) return null;
  const cleanId = String(identifier || "").trim().toLowerCase();
  if (!cleanId) return null;

  try {
    let data: Record<string, unknown> | null = null;
    if (scope === "admin") {
      const snap = await firestore
        .collection(CONFIG_COLLECTION)
        .doc(SUPER_ADMIN_DOC_ID)
        .get();
      if (snap.exists) data = snap.data() as Record<string, unknown>;
    } else if (scope === "agent") {
      const snap = await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .where("email", "==", cleanId)
        .limit(1)
        .get();
      if (!snap.empty) {
        data = snap.docs[0].data() as Record<string, unknown>;
      }
    } else {
      const wsSnap = await firestore
        .collection(WORKSPACE_USERS_COLLECTION)
        .doc(cleanId)
        .get();
      if (wsSnap.exists) {
        data = wsSnap.data() as Record<string, unknown>;
      }
    }

    if (!data || typeof data.failedLoginAttempts !== "number") {
      const fallbackSnap = await firestore
        .collection(ACCOUNT_LOCKOUTS_COLLECTION)
        .doc(lockoutDocKey(scope, cleanId))
        .get();
      if (fallbackSnap.exists) {
        data = fallbackSnap.data() as Record<string, unknown>;
      }
    }

    if (!data) return null;
    return {
      failedLoginAttempts:
        typeof data.failedLoginAttempts === "number" ? data.failedLoginAttempts : 0,
      lastFailedLoginAt:
        typeof data.lastFailedLoginAt === "number" ? data.lastFailedLoginAt : 0,
      lockedUntil:
        typeof data.lockedUntil === "number" ? data.lockedUntil : 0,
      unlockTokenHash:
        typeof data.unlockTokenHash === "string" ? data.unlockTokenHash : null,
      unlockTokenExpiresAt:
        typeof data.unlockTokenExpiresAt === "number" ? data.unlockTokenExpiresAt : 0,
    };
  } catch {
    return null;
  }
}

export async function saveFirestoreAccountLockoutState(params: {
  scope: "user" | "agent" | "admin";
  identifier: string;
  failedLoginAttempts: number;
  lastFailedLoginAt: number;
  lockedUntil: number;
  unlockTokenHash: string | null;
  unlockTokenExpiresAt: number;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  const cleanId = String(params.identifier || "").trim().toLowerCase();
  if (!cleanId) return false;

  const patch: Record<string, unknown> = {
    failedLoginAttempts: params.failedLoginAttempts,
    lastFailedLoginAt: params.lastFailedLoginAt,
    lockedUntil: params.lockedUntil,
    unlockTokenHash: params.unlockTokenHash,
    unlockTokenExpiresAt: params.unlockTokenExpiresAt,
    lockoutUpdatedAt: new Date().toISOString(),
  };

  try {
    await firestore
      .collection(ACCOUNT_LOCKOUTS_COLLECTION)
      .doc(lockoutDocKey(params.scope, cleanId))
      .set({ scope: params.scope, identifier: cleanId, ...patch }, { merge: true });

    if (params.scope === "admin") {
      await firestore
        .collection(CONFIG_COLLECTION)
        .doc(SUPER_ADMIN_DOC_ID)
        .set(patch, { merge: true });
    } else if (params.scope === "agent") {
      const snap = await firestore
        .collection(ADMIN_AGENTS_COLLECTION)
        .where("email", "==", cleanId)
        .limit(1)
        .get();
      if (!snap.empty) {
        await snap.docs[0].ref.set(patch, { merge: true });
      }
    } else {
      await firestore
        .collection(WORKSPACE_USERS_COLLECTION)
        .doc(cleanId)
        .set(patch, { merge: true });
    }
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreAccountLockoutState failed:", err);
    return false;
  }
}

export async function clearFirestoreAccountLockout(
  scope: "user" | "agent" | "admin",
  identifier: string
): Promise<boolean> {
  return saveFirestoreAccountLockoutState({
    scope,
    identifier,
    failedLoginAttempts: 0,
    lastFailedLoginAt: 0,
    lockedUntil: 0,
    unlockTokenHash: null,
    unlockTokenExpiresAt: 0,
  });
}

// =========================================================================
// Referral & Commission Portal Firestore Persistence & Audit Logs
// =========================================================================
const REFERRAL_PORTAL_COLLECTION = "referral_portal";
const REFERRAL_PORTAL_STATE_DOC = "state_v1";
const PORTAL_AUDIT_LOGS_COLLECTION = "portal_audit_logs";

export async function loadFirestoreReferralPortalState(): Promise<Record<string, unknown> | null> {
  const firestore = getDb();
  if (!firestore) return null;
  try {
    const snap = await firestore
      .collection(REFERRAL_PORTAL_COLLECTION)
      .doc(REFERRAL_PORTAL_STATE_DOC)
      .get();
    if (!snap.exists) return null;
    const data = snap.data() as { payloadJson?: string } | undefined;
    if (data && typeof data.payloadJson === "string" && data.payloadJson.trim()) {
      return JSON.parse(data.payloadJson) as Record<string, unknown>;
    }
    return null;
  } catch (err) {
    console.warn("[Crackpilot Firebase] loadFirestoreReferralPortalState failed:", err);
    return null;
  }
}

export async function saveFirestoreReferralPortalState(
  stateObj: Record<string, unknown>
): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  try {
    await firestore
      .collection(REFERRAL_PORTAL_COLLECTION)
      .doc(REFERRAL_PORTAL_STATE_DOC)
      .set(
        {
          payloadJson: JSON.stringify(stateObj),
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] saveFirestoreReferralPortalState failed:", err);
    return false;
  }
}

export async function appendFirestorePortalAuditLog(entry: {
  id: string;
  actorId: string;
  actorName?: string;
  actorEmail: string;
  actorRole: "employee" | "admin";
  action: string;
  details: string;
  ipAddress: string;
  timestamp: string;
}): Promise<boolean> {
  const firestore = getDb();
  if (!firestore) return false;
  try {
    await firestore
      .collection(PORTAL_AUDIT_LOGS_COLLECTION)
      .doc(entry.id)
      .set(entry, { merge: true });
    return true;
  } catch (err) {
    console.warn("[Crackpilot Firebase] appendFirestorePortalAuditLog failed:", err);
    return false;
  }
}

export async function lookupFirestoreCustomerByEmail(email: string): Promise<{
  exists: boolean;
  hasApprovedPurchase: boolean;
  userName?: string;
  planLabel?: string;
  durationMinutes?: number;
}> {
  const firestore = getDb();
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!firestore || !cleanEmail) {
    return { exists: false, hasApprovedPurchase: false };
  }

  try {
    // 1. Check `users` collection (CP tokens / paid licenses)
    const usersSnap = await firestore
      .collection(USERS_COLLECTION)
      .where("email", "==", cleanEmail)
      .limit(10)
      .get();

    if (!usersSnap.empty) {
      let bestPaid: Partial<FirestoreUserDocument> | null = null;
      let anyDoc: Partial<FirestoreUserDocument> | null = null;
      for (const docSnap of usersSnap.docs) {
        const d = docSnap.data() as Partial<FirestoreUserDocument>;
        if (!anyDoc) anyDoc = d;
        const isPaid =
          d.paymentStatus === "Paid" ||
          d.planTier === "pro" ||
          (typeof d.paidAmount === "number" && d.paidAmount > 0);
        if (isPaid) {
          if (
            !bestPaid ||
            String(d.paidAt || d.updatedAt || "").localeCompare(
              String(bestPaid.paidAt || bestPaid.updatedAt || "")
            ) > 0
          ) {
            bestPaid = d;
          }
        }
      }
      const chosen = bestPaid || anyDoc;
      if (chosen) {
        const grantedMins = Number(chosen.totalMinutesGranted || 0);
        const remMins = Math.ceil(Number(chosen.remainingSeconds || 0) / 60);
        return {
          exists: true,
          hasApprovedPurchase: Boolean(bestPaid),
          userName: chosen.userName || undefined,
          planLabel: chosen.planType || undefined,
          durationMinutes: grantedMins > 0 ? grantedMins : remMins > 0 ? remMins : 60,
        };
      }
    }

    // 2. Fallback check `workspace_users` collection (registered accounts without paid plan yet)
    const wsSnap = await firestore
      .collection(WORKSPACE_USERS_COLLECTION)
      .doc(cleanEmail)
      .get();
    if (wsSnap.exists) {
      const wsData = wsSnap.data() as { name?: string } | undefined;
      return {
        exists: true,
        hasApprovedPurchase: false,
        userName: wsData?.name || undefined,
      };
    }

    return { exists: false, hasApprovedPurchase: false };
  } catch (err) {
    console.warn("[Crackpilot Firebase] lookupFirestoreCustomerByEmail failed:", err);
    return { exists: false, hasApprovedPurchase: false };
  }
}


