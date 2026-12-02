import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  computePricingForStep,
  getPricingStepByIndex,
} from "../src/lib/pricingPlans.ts";
import type {
  BillingInvoiceRecord,
  InterviewSessionRecord,
  SessionTranscriptTurn,
} from "../src/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, "data");
const SESSIONS_PATH = path.resolve(DATA_DIR, "session-history.json");
const BILLING_PATH = path.resolve(DATA_DIR, "billing-store.json");

const MAX_STORED_SESSIONS = 150;
const MAX_TURNS_PER_SESSION = 500;
const MAX_STORED_INVOICES = 200;

// Ephemeral in-memory HMAC secret used ONLY when RAZORPAY_KEY_SECRET is unset (test mode)
const EPHEMERAL_TEST_HMAC_SECRET = crypto.randomBytes(32).toString("hex");

export interface PendingRazorpayOrder {
  orderId: string;
  mode: "live" | "test";
  stepIndex: number;
  planLabel: string;
  durationMinutes: number;
  captureQuota: number;
  currency: "INR" | "USD";
  amount: number;
  baseAmount?: number;
  discountAmount?: number;
  couponCode?: string | null;
  amountSubunits: number;
  token?: string;
  email?: string;
  createdAt: string;
  verified: boolean;
  verifiedPaymentId?: string;
}

interface PersistedBillingDb {
  orders: PendingRazorpayOrder[];
  invoices: BillingInvoiceRecord[];
}

let sessionsCache: InterviewSessionRecord[] | null = null;
let billingCache: PersistedBillingDb | null = null;

function readCleanEnv(name: string): string {
  const raw = (process.env[name] || "").trim().replace(/^['"]|['"]$/g, "");
  if (!raw || /your_|placeholder/i.test(raw)) return "";
  return raw;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const cleanA = (a || "").trim().toLowerCase();
  const cleanB = (b || "").trim().toLowerCase();
  if (!cleanA || !cleanB) return false;
  const hashA = crypto.createHash("sha256").update(cleanA).digest();
  const hashB = crypto.createHash("sha256").update(cleanB).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

// =========================================================================
// 1. Interview Session History Store
// =========================================================================

function sanitizeTurn(raw: Partial<SessionTranscriptTurn>): SessionTranscriptTurn | null {
  const interviewer_question =
    typeof raw.interviewer_question === "string"
      ? raw.interviewer_question.trim().slice(0, 6000)
      : "";
  const software_answer =
    typeof raw.software_answer === "string"
      ? raw.software_answer.trim().slice(0, 12000)
      : "";
  const candidate_response =
    typeof raw.candidate_response === "string"
      ? raw.candidate_response.trim().slice(0, 6000)
      : "";

  if (!interviewer_question && !software_answer && !candidate_response) {
    return null;
  }

  return {
    id:
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim().slice(0, 80)
        : `turn-${crypto.randomBytes(4).toString("hex")}`,
    timestamp:
      typeof raw.timestamp === "string" && raw.timestamp.trim()
        ? raw.timestamp.trim().slice(0, 64)
        : new Date().toISOString(),
    interviewer_question,
    software_answer,
    candidate_response,
    engine:
      typeof raw.engine === "string" && raw.engine.trim()
        ? raw.engine.trim().slice(0, 40)
        : undefined,
  };
}

function ensureSessionsLoaded(): InterviewSessionRecord[] {
  if (sessionsCache) return sessionsCache;
  try {
    if (fs.existsSync(SESSIONS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SESSIONS_PATH, "utf-8"));
      if (Array.isArray(parsed)) {
        sessionsCache = parsed.slice(0, MAX_STORED_SESSIONS);
        return sessionsCache;
      }
    }
  } catch (err) {
    console.warn("[SessionHistory] Could not load persisted store:", err);
  }
  sessionsCache = [];
  return sessionsCache;
}

function persistSessions(): void {
  if (!sessionsCache) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${SESSIONS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(sessionsCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SESSIONS_PATH);
  } catch (err) {
    console.warn("[SessionHistory] Could not persist store:", err);
  }
}

export function listInterviewSessions(): InterviewSessionRecord[] {
  const list = ensureSessionsLoaded();
  return [...list].sort(
    (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
  );
}

export function upsertInterviewSession(
  payload: Partial<InterviewSessionRecord>
): InterviewSessionRecord {
  const list = ensureSessionsLoaded();
  const id =
    typeof payload.id === "string" && payload.id.trim()
      ? payload.id.trim().slice(0, 80)
      : `sess-${crypto.randomBytes(5).toString("hex")}`;

  const rawTurns = Array.isArray(payload.turns) ? payload.turns : [];
  const cleanTurns = rawTurns
    .slice(0, MAX_TURNS_PER_SESSION)
    .map((t) => sanitizeTurn(t))
    .filter((t): t is SessionTranscriptTurn => Boolean(t));

  const nowIso = new Date().toISOString();
  const startedAt =
    typeof payload.startedAt === "string" && payload.startedAt.trim()
      ? payload.startedAt.trim().slice(0, 64)
      : nowIso;
  const endedAt =
    typeof payload.endedAt === "string" && payload.endedAt.trim()
      ? payload.endedAt.trim().slice(0, 64)
      : nowIso;

  const durationSeconds =
    typeof payload.durationSeconds === "number" &&
    Number.isFinite(payload.durationSeconds)
      ? Math.max(0, Math.min(86400, Math.round(payload.durationSeconds)))
      : Math.max(
          0,
          Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000) || 0
        );

  const record: InterviewSessionRecord = {
    id,
    startedAt,
    endedAt,
    durationSeconds,
    role:
      typeof payload.role === "string" && payload.role.trim()
        ? payload.role.trim().slice(0, 120)
        : "Interview Session",
    experience:
      typeof payload.experience === "string" && payload.experience.trim()
        ? payload.experience.trim().slice(0, 80)
        : undefined,
    tokenKey:
      typeof payload.tokenKey === "string" && payload.tokenKey.trim()
        ? payload.tokenKey.trim().slice(0, 64)
        : undefined,
    userEmail:
      typeof payload.userEmail === "string" && payload.userEmail.trim()
        ? payload.userEmail.trim().toLowerCase().slice(0, 120)
        : undefined,
    status: payload.status === "active" ? "active" : "completed",
    turns: cleanTurns,
  };

  const existingIdx = list.findIndex((s) => s.id === id);
  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.unshift(record);
    if (list.length > MAX_STORED_SESSIONS) {
      list.length = MAX_STORED_SESSIONS;
    }
  }
  persistSessions();
  return record;
}

export function deleteInterviewSession(id: string): boolean {
  const cleanId = (id || "").trim();
  if (!cleanId) return false;
  const list = ensureSessionsLoaded();
  const idx = list.findIndex((s) => s.id === cleanId);
  if (idx === -1) return false;
  list.splice(idx, 1);
  persistSessions();
  return true;
}

// =========================================================================
// 2. Razorpay Order Creation, Signature Verification & Invoice Store
// =========================================================================

function ensureBillingLoaded(): PersistedBillingDb {
  if (billingCache) return billingCache;
  try {
    if (fs.existsSync(BILLING_PATH)) {
      const parsed = JSON.parse(
        fs.readFileSync(BILLING_PATH, "utf-8")
      ) as Partial<PersistedBillingDb>;
      billingCache = {
        orders: Array.isArray(parsed.orders) ? parsed.orders.slice(0, 300) : [],
        invoices: Array.isArray(parsed.invoices)
          ? parsed.invoices.slice(0, MAX_STORED_INVOICES)
          : [],
      };
      return billingCache;
    }
  } catch (err) {
    console.warn("[BillingStore] Could not load persisted store:", err);
  }
  billingCache = { orders: [], invoices: [] };
  return billingCache;
}

function persistBilling(): void {
  if (!billingCache) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${BILLING_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(billingCache, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, BILLING_PATH);
  } catch (err) {
    console.warn("[BillingStore] Could not persist store:", err);
  }
}

export function listBillingInvoices(): BillingInvoiceRecord[] {
  const db = ensureBillingLoaded();
  return [...db.invoices].sort(
    (a, b) => Date.parse(b.createdAt || "") - Date.parse(a.createdAt || "")
  );
}

export function getRazorpayConfigStatus(): {
  configured: boolean;
  mode: "live" | "test";
  keyId: string | null;
} {
  const keyId = readCleanEnv("RAZORPAY_KEY_ID");
  const keySecret = readCleanEnv("RAZORPAY_KEY_SECRET");
  if (keyId && keySecret) {
    const isLive = keyId.startsWith("rzp_live_");
    return {
      configured: true,
      mode: isLive ? "live" : "test",
      keyId,
    };
  }
  return {
    configured: false,
    mode: "test",
    keyId: null,
  };
}

export async function createServerRazorpayOrder(params: {
  stepIndex: number;
  currency?: "INR" | "USD";
  token?: string;
  email?: string;
  couponCode?: string | null;
  overridePayableAmount?: number;
  discountAmount?: number;
}): Promise<{
  ok: true;
  order: PendingRazorpayOrder;
  keyId: string | null;
  checkoutProvider: "razorpay" | "test_checkout";
  testPaymentHint?: { paymentId: string; signature: string };
}> {
  const currency: "INR" | "USD" = params.currency === "USD" ? "USD" : "INR";
  const step = getPricingStepByIndex(params.stepIndex);
  const price = computePricingForStep(step, currency);
  const baseAmount = price.total;
  const finalAmount =
    typeof params.overridePayableAmount === "number" &&
    Number.isFinite(params.overridePayableAmount) &&
    params.overridePayableAmount > 0 &&
    params.overridePayableAmount <= baseAmount
      ? Math.round(params.overridePayableAmount)
      : baseAmount;
  const discountAmount =
    typeof params.discountAmount === "number" && Number.isFinite(params.discountAmount)
      ? Math.max(0, Math.round(params.discountAmount))
      : Math.max(0, baseAmount - finalAmount);
  const amountSubunits = Math.round(finalAmount * 100); // paise for INR, cents for USD

  const keyId = readCleanEnv("RAZORPAY_KEY_ID");
  const keySecret = readCleanEnv("RAZORPAY_KEY_SECRET");
  const receipt = `cp_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  let orderId = `order_test_${crypto.randomBytes(6).toString("hex")}`;
  let mode: "live" | "test" = "test";
  let checkoutProvider: "razorpay" | "test_checkout" = "test_checkout";

  if (keyId && keySecret) {
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const rzpResp = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: amountSubunits,
        currency,
        receipt,
        notes: {
          planLabel: step.planLabel,
          durationMinutes: String(step.durationMinutes),
          captureQuota: String(step.captureQuota),
          token: (params.token || "").slice(0, 64),
        },
      }),
    });

    if (rzpResp.ok) {
      const rzpJson = (await rzpResp.json()) as { id?: string };
      if (rzpJson.id) {
        orderId = rzpJson.id;
        mode = keyId.startsWith("rzp_live_") ? "live" : "test";
        checkoutProvider = "razorpay";
      }
    } else {
      const errText = await rzpResp.text().catch(() => "");
      console.warn(
        `[Razorpay] Order API returned ${rzpResp.status}; using server test checkout fallback:`,
        errText.slice(0, 160)
      );
    }
  }

  const order: PendingRazorpayOrder = {
    orderId,
    mode,
    stepIndex: step.index,
    planLabel: step.planLabel,
    durationMinutes: step.durationMinutes,
    captureQuota: step.captureQuota,
    currency,
    amount: finalAmount,
    baseAmount,
    discountAmount,
    couponCode: params.couponCode ? params.couponCode.trim().toUpperCase() : null,
    amountSubunits,
    token: params.token?.trim() || undefined,
    email: params.email?.trim() || undefined,
    createdAt: new Date().toISOString(),
    verified: false,
  };

  const db = ensureBillingLoaded();
  db.orders.unshift(order);
  if (db.orders.length > 300) {
    db.orders.length = 300;
  }
  persistBilling();

  if (checkoutProvider === "test_checkout") {
    const testPaymentId = `pay_test_${crypto.randomBytes(6).toString("hex")}`;
    const testSignature = crypto
      .createHmac("sha256", EPHEMERAL_TEST_HMAC_SECRET)
      .update(`${order.orderId}|${testPaymentId}`)
      .digest("hex");
    return {
      ok: true,
      order,
      keyId: null,
      checkoutProvider,
      testPaymentHint: {
        paymentId: testPaymentId,
        signature: testSignature,
      },
    };
  }

  return {
    ok: true,
    order,
    keyId,
    checkoutProvider,
  };
}

export function verifyServerRazorpayPayment(params: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  token?: string;
  email?: string;
}):
  | { ok: true; order: PendingRazorpayOrder; invoice: BillingInvoiceRecord }
  | { ok: false; status: number; error: string } {
  const orderId = (params.razorpay_order_id || "").trim();
  const paymentId = (params.razorpay_payment_id || "").trim();
  const signature = (params.razorpay_signature || "").trim();

  if (!orderId || !paymentId || !signature) {
    return {
      ok: false,
      status: 400,
      error: "Missing Razorpay order ID, payment ID, or signature.",
    };
  }

  const db = ensureBillingLoaded();
  const order = db.orders.find((o) => o.orderId === orderId);
  if (!order) {
    return {
      ok: false,
      status: 404,
      error: "Payment order not found or expired.",
    };
  }

  if (order.verified) {
    return {
      ok: false,
      status: 409,
      error: "This Razorpay payment has already been verified and credited.",
    };
  }

  const keySecret = readCleanEnv("RAZORPAY_KEY_SECRET");
  const isRealRazorpayOrder = !order.orderId.startsWith("order_test_");
  const signingKey =
    isRealRazorpayOrder && keySecret ? keySecret : EPHEMERAL_TEST_HMAC_SECRET;

  const expectedSignature = crypto
    .createHmac("sha256", signingKey)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  if (!timingSafeHexEqual(expectedSignature, signature)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid Razorpay payment signature. Credits were not allocated.",
    };
  }

  order.verified = true;
  order.verifiedPaymentId = paymentId;

  const invoice: BillingInvoiceRecord = {
    id: `inv-${crypto.randomBytes(4).toString("hex")}`,
    orderId,
    paymentId,
    planLabel: order.planLabel,
    durationMinutes: order.durationMinutes,
    captureQuota: order.captureQuota,
    currency: order.currency,
    amount: order.amount,
    baseAmount: order.baseAmount ?? order.amount,
    discountAmount: order.discountAmount ?? 0,
    couponCode: order.couponCode ?? null,
    status: "Paid",
    mode: order.mode,
    createdAt: new Date().toISOString(),
    token: params.token?.trim() || order.token,
    email: params.email?.trim() || order.email,
  };

  db.invoices.unshift(invoice);
  if (db.invoices.length > MAX_STORED_INVOICES) {
    db.invoices.length = MAX_STORED_INVOICES;
  }
  persistBilling();

  return { ok: true, order, invoice };
}

/**
 * Fetches authentic Razorpay payment details (`contact` phone, `vpa` UPI, `method`, `email`, `amount`)
 * when live `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` are configured. Never throws on failure.
 */
export async function fetchRazorpayPaymentDetails(paymentId: string): Promise<{
  contact?: string;
  vpa?: string;
  method?: string;
  email?: string;
  paidAmount?: number;
} | null> {
  const cleanId = (paymentId || "").trim();
  if (!cleanId || cleanId.startsWith("pay_test_")) return null;
  const keyId = readCleanEnv("RAZORPAY_KEY_ID");
  const keySecret = readCleanEnv("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) return null;

  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const resp = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(cleanId)}`,
      {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(2500),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      contact?: string;
      vpa?: string;
      method?: string;
      email?: string;
      amount?: number;
    };
    return {
      contact: typeof data.contact === "string" ? data.contact.trim() : undefined,
      vpa: typeof data.vpa === "string" ? data.vpa.trim() : undefined,
      method: typeof data.method === "string" ? data.method.trim() : undefined,
      email: typeof data.email === "string" ? data.email.trim().toLowerCase() : undefined,
      paidAmount: typeof data.amount === "number" ? Math.round(data.amount / 100) : undefined,
    };
  } catch {
    return null;
  }
}
