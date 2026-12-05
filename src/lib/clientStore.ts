import type {
  AccountQuotaSnapshot,
  ActiveProblemContext,
  AppReleaseInfo,
  BillingInvoiceRecord,
  CheckoutPlanPayload,
  DsaAssessmentType,
  DsaTeleprompterData,
  InterviewSessionRecord,
  KnowledgeCategory,
  KnowledgeEntry,
  OaQuestionKind,
  SessionTokenState,
  TargetProfile,
  UserAccount,
  UserCreditSnapshot,
  UserReferralSummary,
} from "../types";
import {
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "../data/roleSkills";
import {
  PROMPT_VERSION,
  PROMPT_VERSION_STORAGE_KEY,
  USE_SAVED_ANSWERS_STORAGE_KEY,
} from "../../shared/answerPrompt";
import {
  apiUrl,
  getInstalledDesktopAppVersion,
  hasConfiguredBackend,
  isDesktopApp,
} from "./api";

function normalizeProfileRecord(
  raw: TargetProfile | null | undefined,
  fallback: TargetProfile
): TargetProfile {
  if (!raw || typeof raw !== "object") return fallback;
  return {
    ...fallback,
    ...raw,
    answerStyle: normalizeAnswerStyle(raw.answerStyle),
    dsaModeEnabled: Boolean(raw.dsaModeEnabled),
    preferredLanguage: normalizeProgrammingLanguage(raw.preferredLanguage),
  };
}

const STORAGE_KEYS = {
  user: "crackpilot_user_v1",
  token: "crackpilot_token_v1",
  profile: "crackpilot_profile_v1",
  knowledge: "crackpilot_knowledge_v1",
  pendingCheckout: "crackpilot_pending_checkout_v1",
  sessions: "crackpilot_session_history_v1",
  invoices: "crackpilot_billing_invoices_v1",
  deviceId: "crackpilot_device_fingerprint_v1",
  credits: "crackpilot_user_credits_v1",
} as const;

// Strictly in-memory session tokens (never persisted in localStorage)
let inMemoryAgentToken: string | null = null;
let inMemoryPortalToken: string | null = null;
let inMemoryPortalRole: "employee" | "admin" | null = null;

export function getAgentBearerToken(): string | null {
  return inMemoryAgentToken;
}

export function setAgentBearerToken(token: string | null): void {
  inMemoryAgentToken = token ? token.trim() : null;
}

export function getPortalBearerToken(): string | null {
  return inMemoryPortalToken;
}

export function getPortalSessionRole(): "employee" | "admin" | null {
  return inMemoryPortalRole;
}

export function setPortalSessionAuth(
  token: string | null,
  role: "employee" | "admin" | null
): void {
  inMemoryPortalToken = token ? token.trim() : null;
  inMemoryPortalRole = token ? role : null;
}

export function getUseSavedAnswersSetting(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(USE_SAVED_ANSWERS_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setUseSavedAnswersSetting(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      USE_SAVED_ANSWERS_STORAGE_KEY,
      enabled ? "true" : "false"
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredAnswersOnPromptVersionChange(): void {
  if (typeof window === "undefined") return;
  try {
    const stored = window.localStorage.getItem(PROMPT_VERSION_STORAGE_KEY);
    if (stored === PROMPT_VERSION) return;

    window.localStorage.removeItem(STORAGE_KEYS.knowledge);
    window.localStorage.removeItem(STORAGE_KEYS.sessions);
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key && /^crackpilot_.*(cache|answer)/i.test(key)) {
        window.localStorage.removeItem(key);
      }
    }
    window.localStorage.setItem(PROMPT_VERSION_STORAGE_KEY, PROMPT_VERSION);
    broadcastLocalSync({ type: "knowledge_updated", knowledgeEntries: [] });

    if (hasConfiguredBackend()) {
      void fetch(apiUrl("/api/diagnostics/clear-cache"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          promptVersion: PROMPT_VERSION,
          previousPromptVersion: stored,
        }),
      }).catch(() => {});
    }
  } catch {
    // Ignore storage access failures
  }
}

export function getOrCreateClientDeviceId(): string {
  if (typeof window === "undefined") return "server-device";
  try {
    const existing = window.localStorage.getItem(STORAGE_KEYS.deviceId);
    if (existing && existing.trim().length >= 8) return existing.trim();
    const generated = `DEV-${randomHex(8)}-${randomHex(8)}`;
    window.localStorage.setItem(STORAGE_KEYS.deviceId, generated);
    return generated;
  } catch {
    return `DEV-${randomHex(8)}-${randomHex(8)}`;
  }
}

export function isSessionTokenValid48h(tok: SessionTokenState | null | undefined): boolean {
  if (!tok || !tok.token || !tok.token.trim()) return false;
  const expMs = tok.expiresAt
    ? Date.parse(tok.expiresAt)
    : Date.parse(tok.createdAt) + 48 * 60 * 60 * 1000;
  if (Number.isFinite(expMs) && Date.now() >= expMs) {
    return false;
  }
  return true;
}

const SYNC_CHANNEL_NAME = "crackpilot_live_sync_v1";

export interface SyncPayload {
  type?: string;
  user?: UserAccount | null;
  token?: SessionTokenState | null;
  profile?: TargetProfile;
  knowledgeEntries?: KnowledgeEntry[];
  sessions?: InterviewSessionRecord[];
  credits?: UserCreditSnapshot | null;
  question?: string;
}

export type ApiJsonResult<T> =
  | { reachable: true; ok: boolean; status: number; data: T }
  | { reachable: false; reason: string; status?: number; contentType?: string };

let cachedBackendHealth: boolean | null = null;
let inflightHealthProbe: Promise<boolean> | null = null;
let cachedApiAvailable: boolean | null = null;
let inflightApiProbe: Promise<boolean> | null = null;

export function resetBackendHealthCache(): void {
  cachedBackendHealth = null;
  inflightHealthProbe = null;
  cachedApiAvailable = null;
  inflightApiProbe = null;
}

export const FREE_TRIAL_MINUTES_CLIENT = 5;
export const FREE_TRIAL_SECONDS_CLIENT = 5 * 60;
export const FREE_TRIAL_MAX_QUESTIONS_CLIENT = 100;
export const FREE_TRIAL_MAX_CAPTURES_CLIENT = 100;
export const FREE_TRIAL_REFILL_COOLDOWN_MS_CLIENT = 15 * 60 * 1000;

export function formatTrialCountdownMMSSClient(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function createInitialClientTrialCredits(email = ""): UserCreditSnapshot {
  const nowIso = new Date().toISOString();
  return {
    email: email.trim().toLowerCase(),
    planTier: "free_trial",
    remainingMinutes: FREE_TRIAL_MINUTES_CLIENT,
    remainingSeconds: FREE_TRIAL_SECONDS_CLIENT,
    usedQuestions: 0,
    maxQuestions: FREE_TRIAL_MAX_QUESTIONS_CLIENT,
    usedCaptures: 0,
    maxCaptures: FREE_TRIAL_MAX_CAPTURES_CLIENT,
    nextRefillAt: null,
    nextRefillRemainingSeconds: 0,
    updatedAt: nowIso,
  };
}

export function syncUserTrialCreditsClient(
  credits: UserCreditSnapshot,
  nowMs = Date.now()
): UserCreditSnapshot {
  if (credits.planTier === "pro") {
    return {
      ...credits,
      remainingSeconds: Math.max(0, Math.round(credits.remainingSeconds)),
      remainingMinutes: Math.max(0, Math.ceil(Math.max(0, credits.remainingSeconds) / 60)),
      nextRefillAt: null,
      nextRefillRemainingSeconds: 0,
    };
  }

  let next = { ...credits };
  if (next.maxQuestions < FREE_TRIAL_MAX_QUESTIONS_CLIENT) {
    next.maxQuestions = FREE_TRIAL_MAX_QUESTIONS_CLIENT;
  }
  if (next.maxCaptures < FREE_TRIAL_MAX_CAPTURES_CLIENT) {
    next.maxCaptures = FREE_TRIAL_MAX_CAPTURES_CLIENT;
  }
  if (
    typeof next.nextRefillAt === "number" &&
    next.remainingSeconds > 0 &&
    next.usedQuestions < next.maxQuestions &&
    next.usedCaptures < next.maxCaptures
  ) {
    next.nextRefillAt = null;
  }
  if (typeof next.nextRefillAt === "number" && nowMs >= next.nextRefillAt) {
    next = {
      ...next,
      planTier: "free_trial",
      remainingMinutes: FREE_TRIAL_MINUTES_CLIENT,
      remainingSeconds: FREE_TRIAL_SECONDS_CLIENT,
      usedQuestions: 0,
      maxQuestions: FREE_TRIAL_MAX_QUESTIONS_CLIENT,
      usedCaptures: 0,
      maxCaptures: FREE_TRIAL_MAX_CAPTURES_CLIENT,
      nextRefillAt: null,
      nextRefillRemainingSeconds: 0,
      updatedAt: new Date(nowMs).toISOString(),
    };
    return next;
  }

  const exhausted =
    next.remainingSeconds <= 0 ||
    next.usedQuestions >= next.maxQuestions ||
    next.usedCaptures >= next.maxCaptures;

  if (exhausted && next.nextRefillAt === null) {
    next.nextRefillAt = nowMs + FREE_TRIAL_REFILL_COOLDOWN_MS_CLIENT;
  }

  const refillRemaining =
    typeof next.nextRefillAt === "number" && next.nextRefillAt > nowMs
      ? Math.max(0, Math.ceil((next.nextRefillAt - nowMs) / 1000))
      : 0;

  return {
    ...next,
    remainingMinutes:
      refillRemaining > 0 && next.remainingSeconds <= 0
        ? 0
        : Math.max(0, Math.ceil(next.remainingSeconds / 60)),
    nextRefillRemainingSeconds: refillRemaining,
  };
}

export function getLocalUserCredits(): UserCreditSnapshot | null {
  const saved = readStorage<UserCreditSnapshot>(STORAGE_KEYS.credits);
  if (!saved) return null;
  return syncUserTrialCreditsClient(saved);
}

export function saveLocalUserCredits(credits: UserCreditSnapshot | null): void {
  writeStorage(STORAGE_KEYS.credits, credits);
  broadcastLocalSync({ type: "credits_updated", credits });
}

function readStorage<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[Crackpilot Store] Failed to parse localStorage key "${key}":`, err);
    return null;
  }
}

function writeStorage<T>(key: string, value: T | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch (err) {
    console.warn(`[Crackpilot Store] Failed to write localStorage key "${key}":`, err);
  }
}

// Strictly clear all persisted software overlay auth tokens so every fresh app/.exe launch
// or Disconnect forces the user through the "Authenticate Crackpilot" screen.
export function clearOverlayAuthStorage(): void {
  if (typeof window === "undefined") return;
  const authKeys = [
    STORAGE_KEYS.token,
    "crackpilot_session_token",
    "crackpilot_auth_token",
    "crackpilot_active_session",
  ];
  for (const key of authKeys) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage access errors
    }
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Ignore storage access errors
    }
  }
}

export function broadcastLocalSync(payload: SyncPayload): void {
  if (typeof window === "undefined") return;
  try {
    if ("BroadcastChannel" in window) {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch (err) {
    console.warn("[Crackpilot Sync] BroadcastChannel post failed:", err);
  }
}

export function subscribeLocalSync(
  handler: (payload: SyncPayload) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  let channel: BroadcastChannel | null = null;
  try {
    if ("BroadcastChannel" in window) {
      channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent<SyncPayload>) => {
        if (ev.data && typeof ev.data === "object") {
          handler(ev.data);
        }
      };
    }
  } catch (err) {
    console.warn("[Crackpilot Sync] BroadcastChannel unavailable:", err);
    channel = null;
  }

  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEYS.token) {
      handler({ token: readStorage<SessionTokenState>(STORAGE_KEYS.token) });
    } else if (ev.key === STORAGE_KEYS.profile) {
      const profile = readStorage<TargetProfile>(STORAGE_KEYS.profile);
      if (profile) handler({ profile });
    } else if (ev.key === STORAGE_KEYS.knowledge) {
      const knowledgeEntries = readStorage<KnowledgeEntry[]>(STORAGE_KEYS.knowledge);
      if (Array.isArray(knowledgeEntries)) {
        handler({ type: "knowledge_updated", knowledgeEntries });
      }
    }
  };
  window.addEventListener("storage", onStorage);

  return () => {
    channel?.close();
    window.removeEventListener("storage", onStorage);
  };
}

function randomHex(len: number): string {
  const chars = "0123456789ABCDEF";
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/**
 * Safely fetches JSON from the backend API with configurable timeout (10s default) and detailed debug logging.
 * Returns `{ reachable: true, ... }` ONLY when the server returns valid JSON, so HTML
 * pages (Vercel SPA rewrites, Google Login proxies) or plain-text 404 responses can NEVER
 * trigger "Unexpected token '<'" or "Unexpected token 'T'".
 */
export async function tryApiJson<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<ApiJsonResult<T>> {
  const targetUrl = apiUrl(path);
  const timeoutMs =
    typeof init?.timeoutMs === "number" && init.timeoutMs > 0
      ? init.timeoutMs
      : 10_000;
  const controller = new AbortController();
  const timer =
    typeof window !== "undefined"
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : setTimeout(() => controller.abort(), timeoutMs);

  const { timeoutMs: _ignoredTimeout, ...fetchInit } = init || {};
  const desktopVersion = getInstalledDesktopAppVersion();
  const mergedHeaders = new Headers(fetchInit.headers || {});
  if (desktopVersion && !mergedHeaders.has("X-Crackpilot-Version")) {
    mergedHeaders.set("X-Crackpilot-Version", desktopVersion);
  }

  try {
    const resp = await fetch(targetUrl, {
      ...fetchInit,
      headers: mergedHeaders,
      credentials: fetchInit.credentials ?? "include",
      signal: fetchInit.signal ?? controller.signal,
    });
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    const rawText = await resp.text();
    const snippet = rawText.trim().slice(0, 120).replace(/\s+/g, " ");

    if (!contentType.includes("application/json")) {
      console.warn(
        `[Crackpilot API] Non-JSON response from ${targetUrl} (status=${resp.status}, content-type="${contentType || "none"}", preview="${snippet}"). Switching to local workspace fallback.`
      );
      return {
        reachable: false,
        reason: "non-json-response",
        status: resp.status,
        contentType,
      };
    }

    if (!rawText.trim() || rawText.trim().startsWith("<")) {
      console.warn(
        `[Crackpilot API] Empty or HTML body from ${targetUrl} (status=${resp.status}, preview="${snippet}"). Switching to local workspace fallback.`
      );
      return {
        reachable: false,
        reason: "html-or-empty-body",
        status: resp.status,
        contentType,
      };
    }

    try {
      const data = JSON.parse(rawText) as T;
      return { reachable: true, ok: resp.ok, status: resp.status, data };
    } catch (parseErr) {
      console.error(
        `[Crackpilot API] JSON.parse failed for ${targetUrl} (status=${resp.status}, preview="${snippet}"):`,
        parseErr
      );
      return {
        reachable: false,
        reason: "invalid-json",
        status: resp.status,
        contentType,
      };
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isTimeout = err instanceof Error && err.name === "AbortError";
    console.warn(
      `[Crackpilot API] Request failed for ${targetUrl} (${isTimeout ? `timeout ${timeoutMs}ms` : errMsg}). Switching to local workspace fallback.`
    );
    return {
      reachable: false,
      reason: isTimeout ? "timeout" : "network-error",
    };
  } finally {
    if (typeof window !== "undefined") {
      window.clearTimeout(timer as number);
    } else {
      clearTimeout(timer);
    }
  }
}

/**
 * Probes GET /api/health ONCE (cached until reset or forced) before opening SSE streams.
 * Prevents EventSource MIME console errors on static Vercel deployments and standalone Electron.
 */
export async function probeBackendHealth(force = false): Promise<boolean> {
  if (!force && cachedBackendHealth !== null) {
    return cachedBackendHealth;
  }
  if (!force && inflightHealthProbe) {
    return inflightHealthProbe;
  }

  inflightHealthProbe = tryApiJson<{ ok?: boolean; sseSupported?: boolean }>(
    "/api/health",
    {
      cache: "no-store",
    }
  )
    .then((res) => {
      const healthy = Boolean(
        res.reachable &&
          res.ok &&
          res.data?.ok &&
          res.data?.sseSupported !== false
      );
      cachedBackendHealth = healthy;
      return healthy;
    })
    .finally(() => {
      inflightHealthProbe = null;
    });

  return inflightHealthProbe;
}

/**
 * Probes GET /api/health to verify HTTP API routes are reachable (works on both
 * Vercel Serverless Functions and local Express — does NOT require SSE support).
 */
export async function probeApiAvailable(force = false): Promise<boolean> {
  if (!force && cachedApiAvailable !== null) {
    return cachedApiAvailable;
  }
  if (!force && inflightApiProbe) {
    return inflightApiProbe;
  }

  inflightApiProbe = tryApiJson<{ ok?: boolean }>("/api/health", {
    cache: "no-store",
  })
    .then((res) => {
      const available = Boolean(res.reachable && res.ok && res.data?.ok);
      cachedApiAvailable = available;
      return available;
    })
    .finally(() => {
      inflightApiProbe = null;
    });

  return inflightApiProbe;
}

export async function fetchUserCredits(
  email?: string,
  token?: string
): Promise<UserCreditSnapshot> {
  const storedUser = readStorage<UserAccount>(STORAGE_KEYS.user);
  const resolvedEmail = (email ?? storedUser?.email ?? "").trim().toLowerCase();
  const params = new URLSearchParams();
  if (resolvedEmail) params.set("email", resolvedEmail);
  if (token?.trim()) params.set("token", token.trim());
  const qs = params.toString() ? `?${params.toString()}` : "";

  const res = await tryApiJson<{
    ok?: boolean;
    credits?: UserCreditSnapshot;
  }>(`/api/user/credits${qs}`, { cache: "no-store" });

  if (res.reachable && res.ok && res.data.credits) {
    const synced = syncUserTrialCreditsClient(res.data.credits);
    writeStorage(STORAGE_KEYS.credits, synced);
    return synced;
  }

  const local = getLocalUserCredits();
  if (local && (!resolvedEmail || !local.email || local.email === resolvedEmail)) {
    writeStorage(STORAGE_KEYS.credits, local);
    return local;
  }

  const initial = createInitialClientTrialCredits(resolvedEmail);
  writeStorage(STORAGE_KEYS.credits, initial);
  return initial;
}

export async function syncTokenToCloud(
  tokenState: SessionTokenState,
  user?: UserAccount | null,
  profile?: TargetProfile | null
): Promise<{
  ok: boolean;
  token?: SessionTokenState;
  quota?: AccountQuotaSnapshot;
  existed?: boolean;
  firestore?: boolean;
  error?: string;
}> {
  const cleanToken = tokenState?.token?.trim();
  if (!cleanToken) return { ok: false, error: "Missing token." };

  const storedUser = user ?? readStorage<UserAccount>(STORAGE_KEYS.user);
  const storedProfile = profile ?? readStorage<TargetProfile>(STORAGE_KEYS.profile);
  const localCredits = getLocalUserCredits();

  const planTier =
    tokenState.quota?.planTier ||
    (tokenState.quota?.paymentStatus === "Paid"
      ? "pro"
      : localCredits?.planTier || "free_trial");
  const isPro = planTier === "pro";

  const payload = {
    token: cleanToken,
    email: storedUser?.email || tokenState.quota?.email || "",
    phone: storedUser?.phone || tokenState.quota?.phone || "",
    userName: storedUser?.name || tokenState.quota?.label || "Candidate Session",
    plan: tokenState.quota?.planType || (isPro ? "Pro Plan" : "Free Trial"),
    planTier,
    remainingSeconds:
      tokenState.quota?.remainingSeconds ??
      localCredits?.remainingSeconds ??
      FREE_TRIAL_SECONDS_CLIENT,
    promptLimit:
      tokenState.quota?.promptLimit ??
      localCredits?.maxQuestions ??
      FREE_TRIAL_MAX_QUESTIONS_CLIENT,
    screenshotLimit:
      tokenState.quota?.captureLimit ??
      localCredits?.maxCaptures ??
      FREE_TRIAL_MAX_CAPTURES_CLIENT,
    targetProfile: storedProfile || null,
    appVersion: getInstalledDesktopAppVersion() || undefined,
  };

  const res = await tryApiJson<{
    ok?: boolean;
    existed?: boolean;
    firestore?: boolean;
    quota?: AccountQuotaSnapshot;
    token?: SessionTokenState;
    error?: string;
  }>("/api/token/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.reachable || !res.ok || !res.data.ok) {
    return {
      ok: false,
      error: res.reachable ? res.data.error || "Token sync failed." : "Offline",
    };
  }

  const liveQuota = res.data.quota ?? res.data.token?.quota ?? tokenState.quota;
  const mergedToken: SessionTokenState = {
    ...tokenState,
    ...(res.data.token || {}),
    token: cleanToken,
    ...(liveQuota ? { quota: liveQuota } : {}),
  };

  writeStorage(STORAGE_KEYS.token, mergedToken);
  broadcastLocalSync({ type: "quota_updated", token: mergedToken });

  if (liveQuota && storedUser?.email) {
    const syncedCredits = syncUserTrialCreditsClient({
      email: storedUser.email.trim().toLowerCase(),
      planTier:
        liveQuota.planTier || (liveQuota.paymentStatus === "Paid" ? "pro" : "free_trial"),
      remainingMinutes: liveQuota.remainingMinutes,
      remainingSeconds: liveQuota.remainingSeconds,
      usedQuestions: liveQuota.promptsUsed,
      maxQuestions: liveQuota.promptLimit,
      usedCaptures: liveQuota.capturesUsed,
      maxCaptures: liveQuota.captureLimit,
      nextRefillAt: liveQuota.nextRefillAt ?? null,
      nextRefillRemainingSeconds: liveQuota.nextRefillRemainingSeconds ?? 0,
      updatedAt: new Date().toISOString(),
    });
    writeStorage(STORAGE_KEYS.credits, syncedCredits);
  }

  return {
    ok: true,
    token: mergedToken,
    quota: liveQuota,
    existed: res.data.existed,
    firestore: res.data.firestore,
  };
}

export async function hydrateWorkspaceState(
  defaultProfile: TargetProfile,
  options?: { skipAuthToken?: boolean }
): Promise<{
  user: UserAccount | null;
  token: SessionTokenState | null;
  profile: TargetProfile;
  credits: UserCreditSnapshot | null;
  release: AppReleaseInfo | null;
}> {
  const skipAuthToken = Boolean(options?.skipAuthToken);
  const rawSavedLocalToken = skipAuthToken
    ? null
    : readStorage<SessionTokenState>(STORAGE_KEYS.token);
  const savedLocalToken =
    rawSavedLocalToken && isSessionTokenValid48h(rawSavedLocalToken)
      ? rawSavedLocalToken
      : null;
  if (rawSavedLocalToken && !savedLocalToken) {
    writeStorage(STORAGE_KEYS.token, null);
  }

  const res = await tryApiJson<{
    authenticated?: boolean;
    user?: UserAccount | null;
    token?: SessionTokenState | null;
    profile?: TargetProfile;
    credits?: UserCreditSnapshot | null;
    release?: AppReleaseInfo | null;
    pendingCredits?: {
      minutes: number;
      captures: number;
      planType: string;
      paymentStatus: string;
    } | null;
  }>("/api/auth/me");

  if (res.reachable && res.ok) {
    // Strictly require server-verified signed session cookie — NEVER trust unverified localStorage user state.
    const serverUser = res.data.authenticated === true && res.data.user ? res.data.user : null;
    if (!serverUser) {
      writeStorage(STORAGE_KEYS.user, null);
    } else {
      writeStorage(STORAGE_KEYS.user, serverUser);
    }
    const serverToken =
      res.data.token && isSessionTokenValid48h(res.data.token)
        ? res.data.token
        : null;
    const rawToken = skipAuthToken ? null : serverUser ? serverToken ?? savedLocalToken ?? null : null;
    // Never auto-authenticate the software overlay from stale storage/boot snapshots
    const token = rawToken
      ? { ...rawToken, authenticated: false, sessionActive: false }
      : null;
    const profile = normalizeProfileRecord(
      res.data.profile ?? readStorage<TargetProfile>(STORAGE_KEYS.profile),
      defaultProfile
    );
    if (res.data.profile) {
      writeStorage(STORAGE_KEYS.profile, profile);
    }
    const rawCredits = serverUser
      ? res.data.credits ??
        getLocalUserCredits() ??
        createInitialClientTrialCredits(serverUser.email)
      : null;
    const credits = rawCredits ? syncUserTrialCreditsClient(rawCredits) : null;
    if (credits) {
      writeStorage(STORAGE_KEYS.credits, credits);
    }
    return {
      user: serverUser,
      token,
      profile,
      credits,
      release: res.data.release ?? null,
    };
  }

  return {
    user: null,
    token: null,
    profile: normalizeProfileRecord(
      readStorage<TargetProfile>(STORAGE_KEYS.profile),
      defaultProfile
    ),
    credits: null,
    release: null,
  };
}

export async function fetchLatestSoftwareRelease(
  forceRefresh = false
): Promise<AppReleaseInfo | null> {
  const qs = forceRefresh ? "?refresh=1" : "";
  const res = await tryApiJson<{ ok?: boolean; release?: AppReleaseInfo }>(
    `/api/release/latest${qs}`,
    { cache: "no-store" }
  );
  if (res.reachable && res.ok && res.data.release) {
    return res.data.release;
  }
  return null;
}

export async function acknowledgeSoftwareUpdate(params: {
  acknowledgedVersion?: string;
  pendingUpdateVersion?: string;
  email?: string;
  token?: string;
}): Promise<{
  installedAppVersion: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
} | null> {
  const agentToken = getAgentBearerToken();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (agentToken) {
    headers.Authorization = `Bearer ${agentToken}`;
  }
  const desktopVersion = getInstalledDesktopAppVersion();
  const res = await tryApiJson<{
    ok?: boolean;
    telemetry?: {
      installedAppVersion: string | null;
      acknowledgedVersion: string | null;
      pendingUpdateVersion: string | null;
    } | null;
  }>("/api/app-version/ack", {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...params,
      ...(desktopVersion ? { appVersion: desktopVersion } : {}),
    }),
  });
  if (res.reachable && res.ok) {
    if (res.data.telemetry?.acknowledgedVersion) {
      const storedUser = readStorage<UserAccount>(STORAGE_KEYS.user);
      if (storedUser) {
        writeStorage(STORAGE_KEYS.user, {
          ...storedUser,
          acknowledgedVersion: res.data.telemetry.acknowledgedVersion,
        });
      }
    }
    return res.data.telemetry ?? null;
  }
  return null;
}

export async function loginAccount(params: {
  email: string;
  name?: string;
  phone?: string;
  password?: string;
  mode?: "signin" | "signup";
}): Promise<UserAccount> {
  const cleanEmail = params.email.trim();

  const requestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    timeoutMs: 15_000,
    body: JSON.stringify({
      email: cleanEmail,
      name: params.name?.trim(),
      phone: params.phone?.trim(),
      password: params.password,
      mode: params.mode || "signin",
    }),
  };

  let res = await tryApiJson<{
    ok?: boolean;
    user?: UserAccount;
    agentToken?: string;
    token?: SessionTokenState | null;
    credits?: UserCreditSnapshot | null;
    error?: string;
  }>("/api/auth/login", requestInit);

  if (!res.reachable && res.reason === "timeout") {
    res = await tryApiJson<{
      ok?: boolean;
      user?: UserAccount;
      agentToken?: string;
      token?: SessionTokenState | null;
      credits?: UserCreditSnapshot | null;
      error?: string;
    }>("/api/auth/login", requestInit);
  }

  if (!res.reachable) {
    throw new Error(
      res.reason === "timeout"
        ? "Authentication request timed out while waking up the server. Please click Sign In again."
        : "Authentication server is unreachable. Please check your connection and try again."
    );
  }

  if (!res.ok || !res.data.user) {
    const msg = res.data.error || "Sign in failed.";
    console.error("[Crackpilot Auth] /api/auth/login rejected:", res.status, msg);
    throw new Error(msg);
  }
  if (res.data.agentToken) {
    setAgentBearerToken(res.data.agentToken);
  } else {
    setAgentBearerToken(null);
  }
  writeStorage(STORAGE_KEYS.user, res.data.user);
  const credits = syncUserTrialCreditsClient(
    res.data.credits ?? createInitialClientTrialCredits(res.data.user.email)
  );
  saveLocalUserCredits(credits);
  if (res.data.token && isSessionTokenValid48h(res.data.token)) {
    writeStorage(STORAGE_KEYS.token, res.data.token);
    broadcastLocalSync({ type: "token_generated", token: res.data.token });
  }
  return res.data.user;
}

export async function requestPasswordReset(email: string): Promise<{ message: string }> {
  const cleanEmail = email.trim();
  const res = await tryApiJson<{ ok?: boolean; message?: string; error?: string }>(
    "/api/auth/forgot-password",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 15_000,
      body: JSON.stringify({ email: cleanEmail }),
    }
  );
  if (!res.reachable) {
    throw new Error(
      res.reason === "timeout"
        ? "Reset request timed out. Please try again."
        : "Authentication server is unreachable. Please check your connection and try again."
    );
  }
  if (!res.ok) {
    throw new Error(res.data.error || "Could not send password reset link.");
  }
  return {
    message:
      res.data.message ||
      "If an account exists for that email address, check your inbox for password reset instructions.",
  };
}

export async function confirmPasswordReset(params: {
  email: string;
  token: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ message: string }> {
  const res = await tryApiJson<{ ok?: boolean; message?: string; error?: string }>(
    "/api/auth/reset-password",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 15_000,
      body: JSON.stringify({
        email: params.email.trim(),
        token: params.token.trim(),
        newPassword: params.newPassword,
        confirmPassword: params.confirmPassword,
      }),
    }
  );
  if (!res.reachable) {
    throw new Error(
      res.reason === "timeout"
        ? "Password reset request timed out. Please try again."
        : "Authentication server is unreachable. Please check your connection and try again."
    );
  }
  if (!res.ok) {
    throw new Error(res.data.error || "Could not reset password.");
  }
  return {
    message: res.data.message || "Password has been reset successfully.",
  };
}

export async function logoutAccount(): Promise<void> {
  const agentToken = getAgentBearerToken();
  await tryApiJson("/api/auth/logout", {
    method: "POST",
    headers: agentToken ? { Authorization: `Bearer ${agentToken}` } : undefined,
  });
  setAgentBearerToken(null);
  writeStorage(STORAGE_KEYS.user, null);
  writeStorage(STORAGE_KEYS.credits, null);
}

export async function generateSessionToken(): Promise<SessionTokenState> {
  const currentUser = readStorage<UserAccount>(STORAGE_KEYS.user);
  const savedProfile = readStorage<TargetProfile>(STORAGE_KEYS.profile);
  const res = await tryApiJson<{
    token?: SessionTokenState;
    error?: string;
  }>("/api/token/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: currentUser?.name || "Candidate Session",
      email: currentUser?.email || "",
      targetProfile: savedProfile || null,
    }),
  });

  if (res.reachable) {
    if (!res.ok || !res.data.token) {
      const msg = res.data.error || "Could not generate token.";
      console.error("[Crackpilot Token] /api/token/generate failed:", res.status, msg);
      throw new Error(msg);
    }
    writeStorage(STORAGE_KEYS.token, res.data.token);
    broadcastLocalSync({ type: "token_generated", token: res.data.token });
    return res.data.token;
  }

  const localToken: SessionTokenState = {
    token: `CP-${randomHex(6)}-${randomHex(6)}-${randomHex(4)}`,
    createdAt: new Date().toISOString(),
    authenticated: false,
    sessionActive: false,
  };
  writeStorage(STORAGE_KEYS.token, localToken);
  broadcastLocalSync({ type: "token_generated", token: localToken });
  console.info("[Crackpilot Token] Generated local 48h token:", localToken.token);
  return localToken;
}

const STRICT_SESSION_TOKEN_REGEX =
  /^(CP|DEMO)-[A-Z0-9]{4,}(?:-[A-Z0-9]{3,}){1,3}$/i;
const TOKEN_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export async function verifySessionToken(submittedToken: string): Promise<{
  token: SessionTokenState;
  profile?: TargetProfile;
}> {
  const submitted = submittedToken.trim();
  if (!submitted) {
    throw new Error(
      "Please enter your Session Token Key from Dashboard → Overview."
    );
  }

  const validFormat = STRICT_SESSION_TOKEN_REGEX.test(submitted);

  const res = await tryApiJson<{
    token?: SessionTokenState;
    profile?: TargetProfile;
    error?: string;
  }>("/api/token/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: submitted,
      deviceId: getOrCreateClientDeviceId(),
      appVersion: getInstalledDesktopAppVersion() || undefined,
    }),
  });

  if (res.reachable) {
    if (!res.ok || !res.data.token) {
      const msg =
        res.data.error ||
        "Invalid, expired, or blocked session token. Please check Dashboard → Overview.";
      console.error("[Crackpilot Token] /api/token/verify rejected:", res.status, msg);
      throw new Error(msg);
    }
    if (res.data.token.quota?.blockedReason) {
      throw new Error(res.data.token.quota.blockedReason);
    }
    if (
      res.data.token.quota &&
      typeof res.data.token.quota.remainingSeconds === "number" &&
      res.data.token.quota.remainingSeconds <= 0 &&
      res.data.token.quota.promptsUsed >= res.data.token.quota.promptLimit &&
      res.data.token.quota.capturesUsed >= res.data.token.quota.captureLimit
    ) {
      throw new Error(
        "This session token has expired or has no remaining session time or credits."
      );
    }
    const readyToken: SessionTokenState = {
      ...res.data.token,
      authenticated: true,
      sessionActive: true,
    };
    // Keep profile synced silently, but NEVER persist authenticated session token in localStorage/sessionStorage
    if (res.data.profile) writeStorage(STORAGE_KEYS.profile, res.data.profile);
    return { token: readyToken, profile: res.data.profile };
  }

  // Fallback validation when serverless deployment does not host /api/token/verify
  if (!validFormat) {
    console.error("[Crackpilot Token] Token format validation failed:", submitted);
    throw new Error(
      "Invalid Session Token Key format. Enter a valid token (e.g. CP-XXXXXX-XXXXXX-XXXX) from Dashboard → Overview."
    );
  }

  const stored = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  if (stored && stored.token === submitted) {
    if (stored.quota?.blockedReason) {
      throw new Error(stored.quota.blockedReason);
    }
    if (
      stored.quota &&
      typeof stored.quota.remainingSeconds === "number" &&
      stored.quota.remainingSeconds <= 0 &&
      stored.quota.promptsUsed >= stored.quota.promptLimit &&
      stored.quota.capturesUsed >= stored.quota.captureLimit
    ) {
      throw new Error(
        "This session token has expired or has no remaining session time or credits."
      );
    }
    const createdAtMs = Date.parse(stored.createdAt);
    if (Number.isFinite(createdAtMs) && Date.now() - createdAtMs > TOKEN_MAX_AGE_MS) {
      throw new Error(
        "This 48-hour session token has expired. Generate a fresh token in Dashboard → Overview."
      );
    }
  } else if (!isDesktopApp() && stored && submitted !== stored.token) {
    console.error("[Crackpilot Token] Local web token mismatch.");
    throw new Error(
      "Invalid token. Copy the exact token from Dashboard → Overview."
    );
  }

  const verified: SessionTokenState = {
    token: submitted,
    createdAt: stored?.token === submitted ? stored.createdAt : new Date().toISOString(),
    authenticated: true,
    sessionActive: true,
    quota: stored?.token === submitted ? stored.quota : undefined,
  };
  const savedProfile = readStorage<TargetProfile>(STORAGE_KEYS.profile) ?? undefined;
  // Do NOT persist authenticated=true to localStorage so every fresh launch requires login
  console.info("[Crackpilot Token] Authenticated for active in-memory session:", submitted);
  return { token: verified, profile: savedProfile };
}

export async function startLiveSession(): Promise<{
  token: SessionTokenState;
  profile?: TargetProfile;
}> {
  const storedToken = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  const res = await tryApiJson<{
    token?: SessionTokenState;
    profile?: TargetProfile;
    error?: string;
  }>("/api/session/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: storedToken?.token || undefined,
      appVersion: getInstalledDesktopAppVersion() || undefined,
    }),
  });

  if (res.reachable) {
    if (!res.ok || !res.data.token) {
      const msg = res.data.error || "Could not start session.";
      console.error("[Crackpilot Session] /api/session/start rejected:", res.status, msg);
      throw new Error(msg);
    }
    return { token: res.data.token, profile: res.data.profile };
  }

  const savedProfile = readStorage<TargetProfile>(STORAGE_KEYS.profile) ?? undefined;
  const fallback: SessionTokenState = {
    token: "",
    createdAt: new Date().toISOString(),
    authenticated: true,
    sessionActive: true,
  };
  return { token: fallback, profile: savedProfile };
}

export async function stopLiveSession(): Promise<void> {
  clearOverlayAuthStorage();
  await tryApiJson("/api/session/stop", { method: "POST" });
  broadcastLocalSync({ type: "session_stopped", token: null });
}

export async function saveTargetProfile(
  profile: TargetProfile
): Promise<TargetProfile> {
  writeStorage(STORAGE_KEYS.profile, profile);
  const storedToken = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  const res = await tryApiJson<{
    profile?: TargetProfile;
    error?: string;
  }>("/api/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...profile,
      token: storedToken?.token || undefined,
    }),
  });

  if (res.reachable && res.ok && res.data.profile) {
    writeStorage(STORAGE_KEYS.profile, res.data.profile);
    broadcastLocalSync({ type: "profile_updated", profile: res.data.profile });
    return res.data.profile;
  }

  broadcastLocalSync({ type: "profile_updated", profile });
  return profile;
}

export async function extractDocumentText(params: {
  file: File;
  base64: string;
  kind: "resume" | "jd";
}): Promise<string> {
  const res = await tryApiJson<{ text?: string; error?: string }>(
    "/api/profile/extract",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: params.file.name,
        mimeType: params.file.type || "text/plain",
        fileBase64: params.base64,
        kind: params.kind,
      }),
    }
  );

  if (res.reachable && res.ok && typeof res.data.text === "string") {
    return res.data.text;
  }

  // Fallback for static hosting: read plain-text files directly in browser
  if (
    params.file.type.startsWith("text/") ||
    /\.(txt|md|json|csv)$/i.test(params.file.name)
  ) {
    return (await params.file.text()).trim();
  }

  return `[Uploaded ${params.file.name} — paste key bullet points here if running without a backend server]`;
}

function mergeQuotaIntoStoredToken(
  tokenValue: string,
  quota: AccountQuotaSnapshot
): SessionTokenState | null {
  const stored = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  if (!stored) return null;
  if (stored.token && tokenValue && stored.token !== tokenValue) return stored;
  const updated: SessionTokenState = {
    ...stored,
    quota,
  };
  writeStorage(STORAGE_KEYS.token, updated);
  broadcastLocalSync({ type: "quota_updated", token: updated });
  return updated;
}

function buildDefaultQuotaSnapshot(
  tokenValue: string,
  remainingSeconds = FREE_TRIAL_SECONDS_CLIENT
): AccountQuotaSnapshot {
  const clamped = Math.max(0, Math.round(remainingSeconds));
  const storedUser = readStorage<UserAccount>(STORAGE_KEYS.user);
  const storedCredits = getLocalUserCredits();
  const isPro = storedCredits?.planTier === "pro";
  return {
    token: tokenValue,
    label: storedUser?.name || "Candidate",
    email: storedUser?.email || "",
    accountType: "REGULAR",
    planTier: isPro ? "pro" : "free_trial",
    planType: isPro ? "Pro Plan" : "Free Trial",
    paymentStatus: isPro ? "Paid" : "Pending",
    status: clamped <= 0 && isPro ? "Expired" : "Active",
    remainingSeconds: clamped,
    remainingMinutes: Math.ceil(clamped / 60),
    capturesUsed: storedCredits?.usedCaptures ?? 0,
    captureLimit: isPro ? storedCredits?.maxCaptures ?? 100 : FREE_TRIAL_MAX_CAPTURES_CLIENT,
    promptsUsed: storedCredits?.usedQuestions ?? 0,
    promptLimit: isPro ? storedCredits?.maxQuestions ?? 100 : FREE_TRIAL_MAX_QUESTIONS_CLIENT,
    expiresAt: null,
    nextRefillAt: isPro ? null : storedCredits?.nextRefillAt ?? null,
    nextRefillRemainingSeconds: isPro ? 0 : storedCredits?.nextRefillRemainingSeconds ?? 0,
    blockedReason:
      clamped <= 0
        ? isPro
          ? "Remaining time is 0 minutes. Ask the admin to add extra time, then click Reconnect."
          : "Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in 15:00 (or Upgrade in Billing & Credits for continuous hours)."
        : null,
  };
}

export function deductLocalRemainingSeconds(
  tokenValue: string,
  elapsedSeconds: number
): AccountQuotaSnapshot | null {
  const delta = Math.max(0, Math.round(elapsedSeconds));
  if (delta <= 0) return null;
  const stored = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  if (!stored) return null;
  if (stored.token && tokenValue && stored.token.toUpperCase() !== tokenValue.toUpperCase()) {
    return null;
  }
  const baseQuota =
    stored.quota ?? buildDefaultQuotaSnapshot(stored.token, FREE_TRIAL_SECONDS_CLIENT);
  const nextRemaining = Math.max(0, baseQuota.remainingSeconds - delta);
  const isTrial =
    baseQuota.planTier === "free_trial" ||
    (!baseQuota.planTier && baseQuota.paymentStatus !== "Paid");
  const nowMs = Date.now();
  const nextRefillAt =
    isTrial && nextRemaining <= 0
      ? baseQuota.nextRefillAt ?? nowMs + FREE_TRIAL_REFILL_COOLDOWN_MS_CLIENT
      : baseQuota.nextRefillAt ?? null;
  const nextRefillRemainingSeconds =
    typeof nextRefillAt === "number" && nextRefillAt > nowMs
      ? Math.max(0, Math.ceil((nextRefillAt - nowMs) / 1000))
      : 0;

  const nextQuota: AccountQuotaSnapshot = {
    ...baseQuota,
    planTier: isTrial ? "free_trial" : "pro",
    remainingSeconds: nextRemaining,
    remainingMinutes: Math.ceil(nextRemaining / 60),
    status: nextRemaining <= 0 && !isTrial ? "Expired" : baseQuota.status,
    nextRefillAt,
    nextRefillRemainingSeconds,
    blockedReason:
      nextRemaining <= 0
        ? isTrial
          ? `Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in ${formatTrialCountdownMMSSClient(nextRefillRemainingSeconds || 900)} (or Upgrade in Billing & Credits for continuous hours).`
          : "Remaining time is 0 minutes. Ask the admin to add extra time, then click Reconnect."
        : baseQuota.blockedReason,
  };
  mergeQuotaIntoStoredToken(stored.token, nextQuota);
  return nextQuota;
}

export async function fetchTokenQuota(token: string): Promise<
  | { ok: true; quota: AccountQuotaSnapshot }
  | { ok: false; revoked?: boolean; error?: string; offline?: boolean }
> {
  const clean = token.trim();
  if (!clean) return { ok: false, error: "Missing token." };
  const res = await tryApiJson<{
    ok?: boolean;
    quota?: AccountQuotaSnapshot;
    revoked?: boolean;
    error?: string;
  }>(`/api/token/quota?token=${encodeURIComponent(clean)}`, {
    cache: "no-store",
  });
  if (!res.reachable) {
    const stored = readStorage<SessionTokenState>(STORAGE_KEYS.token);
    if (stored?.token === clean && stored.quota) {
      return { ok: true, quota: stored.quota };
    }
    return { ok: false, offline: true };
  }
  if (!res.ok || !res.data.quota) {
    return {
      ok: false,
      revoked: Boolean(res.data.revoked || res.status === 404),
      error: res.data.error || "Could not sync quota.",
    };
  }
  mergeQuotaIntoStoredToken(clean, res.data.quota);
  return { ok: true, quota: res.data.quota };
}

export async function syncTokenElapsedSeconds(
  token: string,
  elapsedSeconds: number
): Promise<
  | { ok: true; quota: AccountQuotaSnapshot }
  | { ok: false; revoked?: boolean; error?: string; offline?: boolean }
> {
  const clean = token.trim();
  const delta = Math.max(0, Math.round(elapsedSeconds));
  if (!clean || delta <= 0) return { ok: false, offline: true };
  const res = await tryApiJson<{
    ok?: boolean;
    quota?: AccountQuotaSnapshot;
    revoked?: boolean;
    error?: string;
  }>("/api/token/consume", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: clean, elapsedSeconds: delta }),
  });
  if (!res.reachable) {
    const localQuota = deductLocalRemainingSeconds(clean, delta);
    if (localQuota) {
      return { ok: true, quota: localQuota };
    }
    return { ok: false, offline: true };
  }
  if (!res.ok || !res.data.quota) {
    return {
      ok: false,
      revoked: Boolean(res.data.revoked || res.status === 404),
      error: res.data.error || "Usage sync failed.",
    };
  }
  mergeQuotaIntoStoredToken(clean, res.data.quota);
  return { ok: true, quota: res.data.quota };
}

export async function clearActiveProblemContextClient(): Promise<void> {
  await tryApiJson<{ ok?: boolean }>("/api/dsa/context/clear", {
    method: "POST",
  });
}

export async function analyzeDsaProblemClient(params: {
  problemText?: string;
  images?: Array<{ data: string; mimeType: string }>;
  preferredLanguage?: string;
  answerLanguage?: string;
  role?: string;
  experience?: string;
  source?: ActiveProblemContext["source"];
  assessmentTypeOverride?: DsaAssessmentType;
  oaQuestionKindOverride?: OaQuestionKind;
}): Promise<{
  dsaData: DsaTeleprompterData;
  activeProblemContext: ActiveProblemContext;
  summaryMarkdown: string;
}> {
  const resp = await fetch(apiUrl("/api/dsa/analyze"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = (await resp.json()) as {
    ok?: boolean;
    dsaData?: DsaTeleprompterData;
    activeProblemContext?: ActiveProblemContext;
    summaryMarkdown?: string;
    error?: string;
  };
  if (!resp.ok || !data.dsaData || !data.activeProblemContext) {
    throw new Error(data.error || "DSA problem analysis failed.");
  }
  return {
    dsaData: data.dsaData,
    activeProblemContext: data.activeProblemContext,
    summaryMarkdown: data.summaryMarkdown || "",
  };
}

// =========================================================================
// Knowledge Engine CRUD + Local/Backend Real-Time Sync
// =========================================================================

const VALID_KNOWLEDGE_CATEGORIES = new Set<KnowledgeCategory>([
  "Technical",
  "Project / Architecture",
  "Coding / DSA",
  "Behavioral / HR",
]);

function normalizeKnowledgeCategory(raw?: string): KnowledgeCategory {
  if (raw && VALID_KNOWLEDGE_CATEGORIES.has(raw as KnowledgeCategory)) {
    return raw as KnowledgeCategory;
  }
  return "Technical";
}

export const MAX_KNOWLEDGE_QUESTIONS = 300;

export function getLocalKnowledgeEntries(): KnowledgeEntry[] {
  const saved = readStorage<KnowledgeEntry[]>(STORAGE_KEYS.knowledge);
  return Array.isArray(saved) ? saved.slice(0, MAX_KNOWLEDGE_QUESTIONS) : [];
}

function persistLocalKnowledgeEntries(entries: KnowledgeEntry[]): void {
  const bounded = entries.slice(0, MAX_KNOWLEDGE_QUESTIONS);
  writeStorage(STORAGE_KEYS.knowledge, bounded);
  broadcastLocalSync({ type: "knowledge_updated", knowledgeEntries: bounded });
}

export async function loadKnowledgeEntries(
  tokenKey?: string
): Promise<KnowledgeEntry[]> {
  const query = tokenKey?.trim()
    ? `?token=${encodeURIComponent(tokenKey.trim())}`
    : "";
  const res = await tryApiJson<{ ok?: boolean; entries?: KnowledgeEntry[] }>(
    `/api/knowledge${query}`,
    { cache: "no-store" }
  );

  if (res.reachable && res.ok && Array.isArray(res.data.entries)) {
    const bounded = res.data.entries.slice(0, MAX_KNOWLEDGE_QUESTIONS);
    writeStorage(STORAGE_KEYS.knowledge, bounded);
    return bounded;
  }

  return getLocalKnowledgeEntries();
}

export async function saveAllKnowledgeEntries(
  items: Array<{ id?: string; question: string; answer: string }>,
  tokenKey?: string
): Promise<{ savedCount: number; entries: KnowledgeEntry[] }> {
  const cleaned = items
    .map((item) => ({
      id: item.id,
      question: item.question.trim(),
      answer: item.answer.trim(),
    }))
    .filter((item) => item.question.length > 0 && item.answer.length > 0)
    .slice(0, MAX_KNOWLEDGE_QUESTIONS);

  const res = await tryApiJson<{
    ok?: boolean;
    savedCount?: number;
    entries?: KnowledgeEntry[];
    error?: string;
  }>("/api/knowledge", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: cleaned,
      tokenKey,
    }),
  });

  if (res.reachable) {
    if (!res.ok || !Array.isArray(res.data.entries)) {
      throw new Error(res.data.error || "Could not save Knowledge Engine entries.");
    }
    persistLocalKnowledgeEntries(res.data.entries);
    return {
      savedCount: res.data.savedCount ?? res.data.entries.length,
      entries: res.data.entries,
    };
  }

  // Local storage fallback when running statically without Express
  const now = new Date().toISOString();
  const existingMap = new Map<string, KnowledgeEntry>(
    getLocalKnowledgeEntries().map((e) => [e.id, e])
  );
  const nextEntries: KnowledgeEntry[] = cleaned.map((item) => {
    const prev = item.id ? existingMap.get(item.id) : undefined;
    return {
      id: prev?.id || `ke-${randomHex(8).toLowerCase()}`,
      question: item.question,
      answer: item.answer,
      category: prev?.category || "Technical",
      active: true,
      tokenKey: tokenKey ?? prev?.tokenKey,
      promptVersion: PROMPT_VERSION,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    };
  });
  persistLocalKnowledgeEntries(nextEntries);
  return { savedCount: nextEntries.length, entries: nextEntries };
}

export async function createKnowledgeEntry(input: {
  question: string;
  answer: string;
  category: KnowledgeCategory;
  tokenKey?: string;
}): Promise<{ entry: KnowledgeEntry; entries: KnowledgeEntry[] }> {
  const cleanQuestion = input.question.trim();
  const cleanAnswer = input.answer.trim();
  const category = normalizeKnowledgeCategory(input.category);

  const res = await tryApiJson<{
    ok?: boolean;
    entry?: KnowledgeEntry;
    entries?: KnowledgeEntry[];
    error?: string;
  }>("/api/knowledge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question: cleanQuestion,
      answer: cleanAnswer,
      category,
      active: true,
      tokenKey: input.tokenKey,
    }),
  });

  if (res.reachable && res.ok && res.data.entry && Array.isArray(res.data.entries)) {
    persistLocalKnowledgeEntries(res.data.entries);
    return { entry: res.data.entry, entries: res.data.entries };
  }

  const now = new Date().toISOString();
  const localEntry: KnowledgeEntry = {
    id: `ke-${randomHex(8).toLowerCase()}`,
    question: cleanQuestion,
    answer: cleanAnswer,
    category,
    active: true,
    tokenKey: input.tokenKey,
    promptVersion: PROMPT_VERSION,
    createdAt: now,
    updatedAt: now,
  };
  const next = [localEntry, ...getLocalKnowledgeEntries()];
  persistLocalKnowledgeEntries(next);
  return { entry: localEntry, entries: next };
}

export async function bulkImportKnowledgeEntries(
  items: Array<{ question: string; answer: string; category?: KnowledgeCategory }>,
  defaultCategory: KnowledgeCategory = "Technical",
  tokenKey?: string
): Promise<{ importedCount: number; entries: KnowledgeEntry[] }> {
  const cleaned = items
    .map((item) => ({
      question: item.question.trim(),
      answer: item.answer.trim(),
      category: normalizeKnowledgeCategory(item.category || defaultCategory),
    }))
    .filter((item) => item.question.length > 0 && item.answer.length > 0);

  if (cleaned.length === 0) {
    return { importedCount: 0, entries: getLocalKnowledgeEntries() };
  }

  const res = await tryApiJson<{
    ok?: boolean;
    importedCount?: number;
    entries?: KnowledgeEntry[];
    error?: string;
  }>("/api/knowledge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: cleaned,
      category: defaultCategory,
      tokenKey,
    }),
  });

  if (res.reachable && res.ok && Array.isArray(res.data.entries)) {
    persistLocalKnowledgeEntries(res.data.entries);
    return {
      importedCount: res.data.importedCount ?? cleaned.length,
      entries: res.data.entries,
    };
  }

  const now = new Date().toISOString();
  const created: KnowledgeEntry[] = cleaned.map((item) => ({
    id: `ke-${randomHex(8).toLowerCase()}`,
    question: item.question,
    answer: item.answer,
    category: item.category,
    active: true,
    tokenKey,
    promptVersion: PROMPT_VERSION,
    createdAt: now,
    updatedAt: now,
  }));
  const next = [...created, ...getLocalKnowledgeEntries()];
  persistLocalKnowledgeEntries(next);
  return { importedCount: created.length, entries: next };
}

export async function updateKnowledgeEntry(
  id: string,
  patch: Partial<Pick<KnowledgeEntry, "question" | "answer" | "category" | "active">>
): Promise<KnowledgeEntry[]> {
  const res = await tryApiJson<{
    ok?: boolean;
    entries?: KnowledgeEntry[];
    error?: string;
  }>(`/api/knowledge/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });

  if (res.reachable && res.ok && Array.isArray(res.data.entries)) {
    persistLocalKnowledgeEntries(res.data.entries);
    return res.data.entries;
  }

  const now = new Date().toISOString();
  const next = getLocalKnowledgeEntries().map((item) =>
    item.id === id
      ? {
          ...item,
          ...(patch.question !== undefined ? { question: patch.question.trim() } : {}),
          ...(patch.answer !== undefined ? { answer: patch.answer.trim() } : {}),
          ...(patch.category !== undefined
            ? { category: normalizeKnowledgeCategory(patch.category) }
            : {}),
          ...(typeof patch.active === "boolean" ? { active: patch.active } : {}),
          updatedAt: now,
        }
      : item
  );
  persistLocalKnowledgeEntries(next);
  return next;
}

export async function deleteKnowledgeEntry(id: string): Promise<KnowledgeEntry[]> {
  const res = await tryApiJson<{
    ok?: boolean;
    entries?: KnowledgeEntry[];
    error?: string;
  }>(`/api/knowledge/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  if (res.reachable && res.ok && Array.isArray(res.data.entries)) {
    persistLocalKnowledgeEntries(res.data.entries);
    return res.data.entries;
  }

  const next = getLocalKnowledgeEntries().filter((item) => item.id !== id);
  persistLocalKnowledgeEntries(next);
  return next;
}

// =========================================================================
// Pricing Checkout Pack Persistence & Credit Allocation
// =========================================================================

export function getPendingCheckoutPlan(): CheckoutPlanPayload | null {
  return readStorage<CheckoutPlanPayload>(STORAGE_KEYS.pendingCheckout);
}

export function savePendingCheckoutPlan(plan: CheckoutPlanPayload | null): void {
  writeStorage(STORAGE_KEYS.pendingCheckout, plan);
}

export async function applyCheckoutPlanToSession(
  plan: CheckoutPlanPayload,
  currentToken: SessionTokenState | null
): Promise<SessionTokenState> {
  const res = await tryApiJson<{
    ok?: boolean;
    token?: SessionTokenState;
    error?: string;
  }>("/api/checkout/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...plan,
      token: currentToken?.token,
    }),
  });

  if (res.reachable && res.ok && res.data.token) {
    writeStorage(STORAGE_KEYS.token, res.data.token);
    savePendingCheckoutPlan(null);
    broadcastLocalSync({ type: "quota_updated", token: res.data.token });
    return res.data.token;
  }

  // Local fallback allocation
  const baseToken: SessionTokenState = currentToken ?? {
    token: `CP-${randomHex(6)}-${randomHex(6)}-${randomHex(4)}`,
    createdAt: new Date().toISOString(),
    authenticated: false,
    sessionActive: false,
  };
  const nextQuota = buildDefaultQuotaSnapshot(
    baseToken.token,
    plan.durationMinutes * 60
  );
  nextQuota.planType = plan.durationMinutes <= 30 ? "Starter" : "Pro Plan";
  nextQuota.paymentStatus = "Paid";
  nextQuota.captureLimit = plan.captureQuota;
  nextQuota.promptLimit = plan.captureQuota;

  const updated: SessionTokenState = {
    ...baseToken,
    quota: nextQuota,
  };
  writeStorage(STORAGE_KEYS.token, updated);
  savePendingCheckoutPlan(null);
  broadcastLocalSync({ type: "quota_updated", token: updated });
  return updated;
}

// =========================================================================
// Session History Persistence (Interviewer + Crackpilot AI + Candidate)
// =========================================================================

export function getLocalSessionHistory(): InterviewSessionRecord[] {
  const saved = readStorage<InterviewSessionRecord[]>(STORAGE_KEYS.sessions);
  return Array.isArray(saved) ? saved : [];
}

function persistLocalSessionHistory(sessions: InterviewSessionRecord[]): void {
  const sorted = [...sessions]
    .sort((a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || ""))
    .slice(0, 150);
  writeStorage(STORAGE_KEYS.sessions, sorted);
  broadcastLocalSync({ type: "session_history_updated", sessions: sorted });
}

export async function loadSessionHistory(opts?: {
  token?: string;
  email?: string;
}): Promise<InterviewSessionRecord[]> {
  const storedUser = readStorage<UserAccount>(STORAGE_KEYS.user);
  const storedToken = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  const resolvedEmail = (opts?.email || storedUser?.email || "").trim().toLowerCase();
  const resolvedToken = (opts?.token || storedToken?.token || "").trim().toUpperCase();
  const params = new URLSearchParams();
  if (resolvedEmail) params.set("email", resolvedEmail);
  if (resolvedToken) params.set("token", resolvedToken);
  const qs = params.toString() ? `?${params.toString()}` : "";

  const res = await tryApiJson<{
    ok?: boolean;
    sessions?: InterviewSessionRecord[];
  }>(`/api/sessions${qs}`, { cache: "no-store" });

  if (res.reachable && res.ok && Array.isArray(res.data.sessions)) {
    // Merge any unsynced local sessions with server sessions by id
    const byId = new Map<string, InterviewSessionRecord>();
    for (const s of getLocalSessionHistory()) {
      byId.set(s.id, s);
    }
    for (const s of res.data.sessions) {
      byId.set(s.id, s);
    }
    const merged = Array.from(byId.values()).sort(
      (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
    );
    writeStorage(STORAGE_KEYS.sessions, merged);
    return merged;
  }

  return getLocalSessionHistory();
}

export async function saveSessionRecord(
  session: InterviewSessionRecord
): Promise<InterviewSessionRecord[]> {
  const storedUser = readStorage<UserAccount>(STORAGE_KEYS.user);
  const storedToken = readStorage<SessionTokenState>(STORAGE_KEYS.token);
  const enrichedSession: InterviewSessionRecord = {
    ...session,
    tokenKey: session.tokenKey || storedToken?.token || "",
    userEmail: session.userEmail || storedUser?.email || "",
    status: session.status === "active" ? "active" : "completed",
  };

  // Always persist locally immediately so zero data is ever lost on refresh
  const existing = getLocalSessionHistory();
  const nextLocal = [
    enrichedSession,
    ...existing.filter((item) => item.id !== enrichedSession.id),
  ];
  persistLocalSessionHistory(nextLocal);

  const res = await tryApiJson<{
    ok?: boolean;
    sessions?: InterviewSessionRecord[];
  }>("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: enrichedSession.status === "completed",
    body: JSON.stringify({
      ...enrichedSession,
      appVersion: getInstalledDesktopAppVersion() || undefined,
    }),
  });

  if (res.reachable && res.ok && Array.isArray(res.data.sessions)) {
    persistLocalSessionHistory(res.data.sessions);
    return res.data.sessions;
  }

  return nextLocal;
}

export async function deleteSessionRecord(
  id: string
): Promise<InterviewSessionRecord[]> {
  const res = await tryApiJson<{
    ok?: boolean;
    sessions?: InterviewSessionRecord[];
  }>(`/api/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

  if (res.reachable && res.ok && Array.isArray(res.data.sessions)) {
    persistLocalSessionHistory(res.data.sessions);
    return res.data.sessions;
  }

  const nextLocal = getLocalSessionHistory().filter((s) => s.id !== id);
  persistLocalSessionHistory(nextLocal);
  return nextLocal;
}

// =========================================================================
// Billing & Payments (Razorpay Order, Verification & Invoice History)
// =========================================================================

export interface CreateRazorpayOrderResponse {
  ok: boolean;
  checkoutProvider: "razorpay" | "test_checkout";
  keyId: string | null;
  orderId: string;
  mode: "live" | "test";
  amount: number;
  baseAmount?: number;
  discountAmount?: number;
  couponCode?: string | null;
  amountSubunits: number;
  currency: "INR" | "USD";
  planLabel: string;
  durationMinutes: number;
  captureQuota: number;
  testPaymentHint?: { paymentId: string; signature: string };
  error?: string;
}

export interface VerifyRazorpayPaymentResponse {
  ok: boolean;
  verified?: boolean;
  token?: SessionTokenState;
  quota?: AccountQuotaSnapshot;
  credits?: UserCreditSnapshot;
  pendingCredits?: {
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null;
  invoice?: BillingInvoiceRecord;
  invoices?: BillingInvoiceRecord[];
  error?: string;
}

export interface CouponValidationResponse {
  ok: boolean;
  valid: boolean;
  kind?: "agent_coupon" | "friend_referral" | "friend_reward";
  code?: string;
  discountPercent?: number;
  commissionPercent?: number;
  baseAmount?: number;
  discountAmount?: number;
  payableAmount?: number;
  label?: string;
  error?: string;
}

export function getLocalBillingInvoices(): BillingInvoiceRecord[] {
  const saved = readStorage<BillingInvoiceRecord[]>(STORAGE_KEYS.invoices);
  return Array.isArray(saved) ? saved : [];
}

export async function loadBillingInvoices(): Promise<{
  invoices: BillingInvoiceRecord[];
  razorpayMode: "live" | "test";
  razorpayConfigured: boolean;
}> {
  const res = await tryApiJson<{
    ok?: boolean;
    invoices?: BillingInvoiceRecord[];
    razorpay?: { configured?: boolean; mode?: "live" | "test" };
  }>("/api/billing/invoices", { cache: "no-store" });

  if (res.reachable && res.ok && Array.isArray(res.data.invoices)) {
    writeStorage(STORAGE_KEYS.invoices, res.data.invoices);
    return {
      invoices: res.data.invoices,
      razorpayMode: res.data.razorpay?.mode === "live" ? "live" : "test",
      razorpayConfigured: Boolean(res.data.razorpay?.configured),
    };
  }

  return {
    invoices: getLocalBillingInvoices(),
    razorpayMode: "test",
    razorpayConfigured: false,
  };
}

export async function loadUserReferralSummary(
  email?: string
): Promise<UserReferralSummary> {
  const query = email ? `?email=${encodeURIComponent(email)}` : "";
  const res = await tryApiJson<{ ok?: boolean; summary?: UserReferralSummary }>(
    `/api/user/referrals${query}`,
    { cache: "no-store" }
  );
  if (res.reachable && res.ok && res.data.summary) {
    return res.data.summary;
  }
  const clean = (email || "USER").split("@")[0].replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 4).padEnd(4, "X");
  return {
    referralCode: `REF-${clean}6832`,
    referredCount: 0,
    availableCoupons: 0,
    rewardCoupons: [],
  };
}

export async function validateCheckoutCoupon(params: {
  code: string;
  stepIndex: number;
  currency: "INR" | "USD";
  email?: string;
}): Promise<CouponValidationResponse> {
  const res = await tryApiJson<CouponValidationResponse>("/api/coupons/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.reachable) {
    return {
      ok: false,
      valid: false,
      error: "Could not reach coupon validation server.",
    };
  }
  return res.data;
}

export async function createRazorpayOrder(params: {
  stepIndex: number;
  currency: "INR" | "USD";
  token?: string;
  email?: string;
  couponCode?: string;
}): Promise<CreateRazorpayOrderResponse> {
  const res = await tryApiJson<CreateRazorpayOrderResponse>(
    "/api/razorpay/create-order",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );

  if (!res.reachable) {
    throw new Error("Could not reach payment server. Please check your connection.");
  }
  if (!res.ok || !res.data.ok) {
    throw new Error(res.data.error || "Could not create Razorpay order.");
  }
  return res.data;
}

export async function verifyRazorpayPayment(params: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  token?: string;
  email?: string;
  contactPhone?: string;
}): Promise<VerifyRazorpayPaymentResponse> {
  const res = await tryApiJson<VerifyRazorpayPaymentResponse>(
    "/api/razorpay/verify-payment",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );

  if (!res.reachable) {
    throw new Error("Could not reach payment verification server.");
  }
  if (!res.ok || !res.data.ok) {
    throw new Error(res.data.error || "Payment verification failed.");
  }

  if (res.data.token) {
    writeStorage(STORAGE_KEYS.token, res.data.token);
    broadcastLocalSync({ type: "quota_updated", token: res.data.token });
  }
  if (res.data.credits) {
    saveLocalUserCredits(syncUserTrialCreditsClient(res.data.credits));
  }
  if (Array.isArray(res.data.invoices)) {
    writeStorage(STORAGE_KEYS.invoices, res.data.invoices);
  } else if (res.data.invoice) {
    const merged = [
      res.data.invoice,
      ...getLocalBillingInvoices().filter((i) => i.id !== res.data.invoice!.id),
    ];
    writeStorage(STORAGE_KEYS.invoices, merged);
  }
  savePendingCheckoutPlan(null);
  return res.data;
}


