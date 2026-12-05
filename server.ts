import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  attachLiveQaWebSocketServer,
  getLiveQaServerStatus,
} from "./server/liveQaBridge.ts";
import {
  DEFAULT_ANSWER_STYLE,
  analyzeDsaProblem,
  buildDsaAnalysisSummaryMarkdown,
  buildDsaFollowUpSystemPrompt,
  buildHumanInterviewSystemPrompt,
  detectExplicitRequestedLanguage,
  generateContentStreamResilient,
  isCodeCreationRequest,
  isComparisonQuestion,
  isThreeWayComparisonQuestion,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "./server/dsaEngine.ts";
import {
  ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS,
  streamAnthropicChatCompletion,
} from "./server/anthropicHelper.ts";
import {
  createQuoteStripEmitter,
  streamGroqChatCompletion,
  warmGroqConnection,
} from "./server/groqHelper.ts";
import { streamScreenVisionSSE } from "./server/visionHelper.ts";
import {
  MAX_KNOWLEDGE_ENTRIES,
  type MatchableKnowledgeEntry,
  matchKnowledgeEntry,
} from "./server/knowledgeMatcher.ts";
import { sanitizePhoneticQuestion } from "./server/phoneticSanitizer.ts";
import {
  HUMAN_STYLE_MAX_TOKENS,
  HUMAN_STYLE_TEMPERATURE,
  OUT_OF_SCOPE_FALLBACK_MESSAGE,
  createHumanResponseStreamCleaner,
} from "./src/lib/humanStyle.ts";
import {
  buildDeepgramLiveWsUrl,
  buildDynamicWhisperPrompt,
  extractDynamicTechKeyterms,
  requestDeepgramShortLivedToken,
  transcribeWithDeepgramEnglish,
  transcribeWithGroqWhisperEnglish,
  type SttProfileContext,
} from "./server/sttConfig.ts";
import {
  createServerRazorpayOrder,
  deleteInterviewSession,
  fetchRazorpayPaymentDetails,
  getRazorpayConfigStatus,
  listBillingInvoices,
  listInterviewSessions,
  upsertInterviewSession,
  verifyServerRazorpayPayment,
} from "./server/workspaceDataStore.ts";
import {
  recordUserAuthActivity,
  buildWorkspaceClearCookieHeader,
  buildWorkspaceSetCookieHeader,
  getWorkspaceCookieName,
  parseWorkspaceCookieHeader,
  registerOrVerifyUserLogin,
  updateWorkspaceUserPassword,
  verifyWorkspaceSessionToken,
} from "./server/userAuthStore.ts";
import {
  handleForgotPasswordRequest,
  handleResetPasswordRequest,
} from "./server/passwordResetService.ts";
import {
  handleAdminForgotPasswordRequest,
  handleAdminResetPasswordRequest,
  verifyAdminCredentialsWithFirestore,
} from "./server/adminPasswordResetService.ts";
import {
  isOffTopicHouseholdQuestion,
  shouldBackendIgnoreTranscript,
} from "./src/lib/questionFilter.ts";
import type {
  ActiveProblemContext,
  AnswerStyle,
  DsaAssessmentType,
  KnowledgeCategory,
  KnowledgeEntry,
  OaQuestionKind,
  ProgrammingLanguage,
} from "./src/types.ts";
import {
  type AccountStatus,
  type AccountType,
  type PaymentStatus,
  type PlanTier,
  type PlanType,
  adjustAccountQuotas,
  buildAdminClearCookieHeader,
  buildAdminSetCookieHeader,
  buildQuotaSnapshot,
  checkQuotaForAction,
  claimFirstRunAdmin,
  computeAdminStats,
  consumeAccountUsage,
  createManagedAccount,
  creditPurchasedPlan,
  deleteAccountByToken,
  findAccountByEmail,
  findAccountByToken,
  getAdminAuthConfigStatus,
  getAdminCookieName,
  listAllAccounts,
  parseCookieHeader,
  registerRegularToken,
  signAdminSessionToken,
  updateAccountPaymentStatus,
  updateAccountStatus,
  verifyAdminCredentials,
  verifyAdminSessionToken,
} from "./server/adminStore.ts";
import {
  FREE_TRIAL_MAX_CAPTURES,
  FREE_TRIAL_MAX_QUESTIONS,
  FREE_TRIAL_MINUTES,
  FREE_TRIAL_SECONDS,
  getOrInitUserTrialCredits,
  upgradeUserCreditsToPro,
} from "./server/trialCreditsStore.ts";
import {
  extractAppVersionFromRequest,
  getClientAppVersionState,
  getLatestSoftwareRelease,
  recordClientAppVersionState,
  saveAdminSoftwareRelease,
} from "./server/releaseService.ts";
import { normalizeSemver } from "./src/lib/appRelease.ts";
import {
  cascadeDeleteUserAccount,
  createDemoBooking,
  createSessionReview,
  deleteReviewAdmin,
  listAllDemoBookingsForAdmin,
  listAllReviewsForAdmin,
  listPublicHomepageReviews,
  listUserDemoBookings,
  listUserReviews,
  resolveAuthenticatedCaller,
  updateDemoBookingAdmin,
  updateReviewModerationAdmin,
} from "./server/engagementStore.ts";
import {
  authenticateAgentCredentials,
  authenticateDemoKey,
  buildDemoQuotaSnapshot,
  consumeDemoCapture,
  consumeDemoQuestion,
  createAgentAccount,
  createMissingSaleReport,
  createSupportTicket,
  findAgentByEmail,
  findAgentDemoKey,
  generateAgentCoupon,
  generateAgentDemoKey,
  getAgentConsolePayload,
  getOrCreateUserReferralProfile,
  listAllAgentsForAdmin,
  listSupportTicketsForUser,
  redeemCouponOnPayment,
  revokeAgentSessionToken,
  updateAgentPassword,
  updateAgentStatus,
  updateCouponPayoutStatus,
  validateCouponForCheckout,
  verifyAgentSessionToken,
} from "./server/agentStore.ts";
import {
  adminResetEmployeePassword,
  adminUpdateEmployeeStatus,
  assignReferralToEmployee,
  changeEmployeePassword,
  checkReferralEmailEligibility,
  createPortalEmployee,
  flushReferralPortalStore,
  getAdminAgentInspection,
  getAdminPortalDashboard,
  getEmployeePortalDashboard,
  hydrateReferralPortalStore,
  issuePortalAdminSession,
  loginPortalEmployee,
  processRepeatRechargeRenewal,
  processWithdrawalDecision,
  registerEligibleCrackpilotCustomer,
  requestEmployeeWithdrawal,
  revokePortalSession,
  updateEmployeeBankDetails,
  verifyPortalSession,
  type ExternalCustomerLookupResult,
} from "./server/referralPortalStore.ts";
import { getPlanPricing } from "./src/utils/pricing.ts";
import {
  appLog,
  applySecurityHeaders,
  checkRateLimit,
  getLatencySummary,
  getRecentLogs,
  isTrustedAdminOrigin,
} from "./server/securityOps.ts";
import {
  adjustFirestoreUserQuotas,
  buildFirestoreQuotaSnapshot,
  checkAndIncrementFirestoreUsage,
  createFirestoreAdminUser,
  deleteFirestoreInterviewSession,
  deleteFirestoreUser,
  getFirestoreSuperAdminConfig,
  getFirestoreUserRecord,
  isFirebaseConfigured,
  listFirestoreAdminUsers,
  listFirestoreInterviewSessions,
  logFirestoreQa,
  lookupFirestoreCustomerByEmail,
  pingFirestore,
  prepareFirestoreUsageGate,
  saveFirestoreInterviewSession,
  syncFirestoreRemainingSeconds,
  syncFirestoreUserToken,
  updateFirestoreTargetProfile,
  updateFirestoreUserPayment,
  updateFirestoreUserStatus,
  updateFirestoreWorkspacePassword,
  upsertFirestoreUser,
  verifyFirestoreToken,
  authenticateOrRegisterFirestoreWorkspaceUser,
} from "./api/_firebase.ts";
import {
  answerStreamCoalescer,
  buildSemanticAnswerCacheKey,
  checkSessionThrottle,
  ensureKeepAliveHttpPool,
  getCachedInterviewAnswer,
  isPersonalOrUncacheableQuestion,
  replayCachedAnswerAsSse,
  runInBackground,
  setCachedInterviewAnswer,
} from "./api/utils/hotPathCache.ts";
import {
  getAnthropicKeyPool,
  getDeepgramKeyPool,
  getGeminiKeyPool,
  getGroqKeyPool,
  getOpenAIKeyPool,
  isRetryableUpstreamError,
} from "./api/utils/keyPool.ts";
import { runLivePipelineSmokeDiagnostics } from "./server/diagnosticsRunner.ts";

ensureKeepAliveHttpPool();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";

interface StoredProfile {
  role: string;
  experience: string;
  skills: string;
  resumeFileName: string;
  resumeText: string;
  jdFileName: string;
  jdText: string;
  answerLanguage: "English" | "Hinglish" | "Hindi";
  answerStyle: AnswerStyle;
  dsaModeEnabled: boolean;
  preferredLanguage: ProgrammingLanguage;
  updatedAt: string;
}

interface StoredToken {
  token: string;
  createdAt: string;
  expiresAt?: string | null;
  authenticated: boolean;
  sessionActive: boolean;
}

interface StoredUser {
  id: string;
  name: string;
  email: string;
  role?: "user" | "admin" | "agent" | "employee";
}

let currentUser: StoredUser | null = null;

// Strictly null until user explicitly clicks "Generate 48h Token"
let activeToken: StoredToken | null = null;
const userPendingCredits = new Map<
  string,
  { minutes: number; captures: number; planType: PlanType; paymentStatus: PaymentStatus }
>();

let activeProblemContext: ActiveProblemContext | null = null;

let activeProfile: StoredProfile = {
  role: "Frontend Development (React, Next.js, Vue, Web)",
  experience: "Junior (1-3 Years)",
  skills: "",
  resumeFileName: "",
  resumeText: "",
  jdFileName: "",
  jdText: "",
  answerLanguage: "English",
  answerStyle: DEFAULT_ANSWER_STYLE,
  dsaModeEnabled: false,
  preferredLanguage: "Python",
  updatedAt: new Date().toISOString(),
};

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

const KNOWLEDGE_STORE_DIR = path.resolve(__dirname, "data");
const KNOWLEDGE_STORE_FILE = path.join(KNOWLEDGE_STORE_DIR, "knowledge-engine.json");

function loadKnowledgeStoreFromDisk(): KnowledgeEntry[] {
  try {
    if (!fs.existsSync(KNOWLEDGE_STORE_FILE)) return [];
    const raw = fs.readFileSync(KNOWLEDGE_STORE_FILE, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is KnowledgeEntry =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as KnowledgeEntry).id === "string" &&
            typeof (item as KnowledgeEntry).question === "string" &&
            typeof (item as KnowledgeEntry).answer === "string"
        )
    );
  } catch (err) {
    console.warn("[Knowledge Engine] Could not load persisted store:", err);
    return [];
  }
}

let knowledgeEntries: KnowledgeEntry[] = loadKnowledgeStoreFromDisk();

function saveKnowledgeStoreToDisk(): void {
  try {
    if (!fs.existsSync(KNOWLEDGE_STORE_DIR)) {
      fs.mkdirSync(KNOWLEDGE_STORE_DIR, { recursive: true });
    }
    fs.writeFileSync(
      KNOWLEDGE_STORE_FILE,
      JSON.stringify(knowledgeEntries, null, 2),
      "utf8"
    );
  } catch (err) {
    console.warn("[Knowledge Engine] Could not write persisted store:", err);
  }
}

function getScopedKnowledgeEntries(tokenKey?: string): KnowledgeEntry[] {
  const cleanTok = (tokenKey || "").trim();
  if (!cleanTok) return knowledgeEntries;
  return knowledgeEntries.filter(
    (entry) => !entry.tokenKey || entry.tokenKey === cleanTok
  );
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function hasOpenAIKey(): boolean {
  const key = process.env.OPENAI_API_KEY?.trim();
  return Boolean(key && key !== "MY_OPENAI_API_KEY" && key.startsWith("sk-"));
}

function buildInterviewSystemPrompt(params: {
  role?: string;
  experience?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
  answerLanguage?: string;
  answerStyle?: string;
  fastMode?: boolean;
  question?: string;
}): string {
  return buildHumanInterviewSystemPrompt({
    role: params.role || activeProfile.role,
    experience: params.experience || activeProfile.experience,
    skills: params.skills ?? activeProfile.skills,
    resumeText: params.resumeText ?? activeProfile.resumeText,
    jdText: params.jdText ?? activeProfile.jdText,
    answerLanguage: params.answerLanguage || activeProfile.answerLanguage,
    answerStyle: params.answerStyle || activeProfile.answerStyle,
    fastMode: params.fastMode,
    question: params.question,
  });
}

interface TranscribeProfileContext extends SttProfileContext {
  experience?: string;
}

async function transcribeWithOpenAI(
  audioBase64: string,
  mimeType: string,
  language?: string,
  profileCtx?: TranscribeProfileContext
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY!;
  const buffer = Buffer.from(audioBase64, "base64");
  const ext = mimeType.includes("wav")
    ? "wav"
    : mimeType.includes("mp4") || mimeType.includes("m4a")
      ? "m4a"
      : mimeType.includes("ogg")
        ? "ogg"
        : "webm";

  const formData = new FormData();
  const blob = new Blob([buffer], { type: mimeType || "audio/webm" });
  formData.append("file", blob, `chunk.${ext}`);
  formData.append("model", "whisper-1");
  if (language && language !== "auto") {
    formData.append("language", language);
  }
  formData.append("prompt", buildDynamicWhisperPrompt(profileCtx).slice(0, 800));

  const resp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: formData,
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`OpenAI Whisper error (${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as { text?: string };
  return (data.text || "").trim();
}

async function transcribeWithGemini(
  audioBase64: string,
  mimeType: string,
  language?: string,
  profileCtx?: TranscribeProfileContext
): Promise<string> {
  const ai = getGeminiClient();
  const cleanMime = (mimeType || "audio/webm").split(";")[0].trim();
  const role = (profileCtx?.role || activeProfile.role || "").trim();
  const skills = (profileCtx?.skills || activeProfile.skills || "").trim();
  const jdSnippet = (profileCtx?.jdText || activeProfile.jdText || "").trim().slice(0, 600);

  const profileHint = [
    role ? `Target Role: ${role}` : "",
    skills ? `Domain Core Skills & Tech Terms: ${skills}` : "",
    jdSnippet ? `JD Context: ${jdSnippet}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const hint = [
    language === "hi"
      ? "Transcribe the remote interviewer's spoken question from this laptop/meeting system audio accurately in Hindi/Hinglish (keep technical/domain terms in English)."
      : "Transcribe the remote interviewer's spoken question from this laptop/meeting system audio accurately.",
    "PRONUNCIATION AUTO-ADJUSTMENT: The speaker may have a regional accent or slightly mispronounce technical/domain terms. Using the Target Profile below, automatically correct any phonetically similar or slightly mispronounced words into the exact intended domain terminology (for example: 'eye dock' -> 'IDoc', 'bappy' -> 'BAPI', 'cube netties' -> 'Kubernetes', 'red ducks' -> 'Redux', 'pie spark' -> 'PySpark', 's four hana' -> 'S/4HANA').",
    profileHint ? `TARGET PROFILE CONTEXT:\n${profileHint}` : "",
    "Output ONLY the clean, adjusted spoken question text with no timestamps, labels, or commentary. If silent or only background noise, return an empty string.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const models = ["gemini-2.5-flash", "gemini-2.0-flash"] as const;
  let lastErr: unknown;
  for (const model of models) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: {
          parts: [
            { inlineData: { mimeType: cleanMime, data: audioBase64 } },
            { text: hint },
          ],
        },
      });
      return (response.text || "").trim();
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Gemini transcription unavailable.");
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    applySecurityHeaders(req, res);
    next();
  });
  app.use(express.json({ limit: "20mb" }));

  // Allow the packaged Electron Desktop (.exe) app to call non-admin backend APIs & SSE.
  // Never emit wildcard CORS on authenticated /api/admin/* routes, and never reflect untrusted origins.
  app.use("/api", (req, res, next) => {
    if (req.path.startsWith("/admin") || req.path.startsWith("/logs")) {
      const origin = req.get("origin");
      if (origin) {
        if (!isTrustedAdminOrigin(req, origin)) {
          res.status(403).json({ error: "Cross-origin admin access blocked." });
          return;
        }
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
      }
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type,Authorization,X-Requested-With,X-Crackpilot-Version"
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Crackpilot-Version");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Strict CSRF protection for cookie-authenticated admin state mutations
  const verifyAdminCsrf = (req: express.Request, res: express.Response): boolean => {
    const requestedWith = req.get("x-requested-with");
    if (requestedWith !== "CrackpilotAdmin") {
      res.status(403).json({ error: "Missing required admin request header." });
      return false;
    }
    const origin = req.get("origin");
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        const forwardedHost = (req.get("x-forwarded-host") || req.get("host") || "")
          .split(",")[0]
          .trim()
          .toLowerCase();
        if (forwardedHost && parsedOrigin.host.toLowerCase() !== forwardedHost) {
          res.status(403).json({ error: "Cross-origin admin mutation blocked." });
          return false;
        }
      } catch {
        res.status(403).json({ error: "Invalid Origin header." });
        return false;
      }
    }
    return true;
  };

  // Read & verify super-admin signed JWT from HttpOnly cookie
  const getAuthenticatedAdmin = (req: express.Request): { subject: string; exp: number } | null => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieJwt = cookies[getAdminCookieName()];
    if (!cookieJwt) return null;
    const verified = verifyAdminSessionToken(cookieJwt);
    if (!verified.valid) return null;
    return { subject: verified.subject, exp: verified.exp };
  };

  const requireAdminAuth: express.RequestHandler = (req, res, next) => {
    const admin = getAuthenticatedAdmin(req);
    if (!admin) {
      res.status(401).json({ error: "Unauthorized. Super-Admin sign-in required." });
      return;
    }
    (req as express.Request & { adminSubject?: string }).adminSubject = admin.subject;
    next();
  };

  const sseClients = new Set<express.Response>();

  const broadcastEvent = (payload: Record<string, unknown>) => {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      client.write(data);
    }
  };

  // Health & Config (runs live Firestore ping + non-blocking pre-warms Groq active model cache)
  app.get("/api/health", async (_req, res) => {
    const readCleanEnv = (k: string) => {
      const v = (process.env[k] || "").trim().replace(/^['"]|['"]$/g, "");
      return v && !/your_|placeholder/i.test(v) ? v : "";
    };
    const groqKey = readCleanEnv("GROQ_API_KEY");
    const groq = Boolean(groqKey);
    const deepgram = Boolean(readCleanEnv("DEEPGRAM_API_KEY"));
    const openai = hasOpenAIKey();
    const gemini = Boolean(readCleanEnv("GEMINI_API_KEY"));
    if (groqKey) {
      void warmGroqConnection(groqKey);
    }
    const fb = await pingFirestore();
    res.json({
      ok: true,
      status: "ok",
      firebase: fb.firebase,
      firebaseConfigured: fb.configured,
      projectId: fb.projectId,
      ...(fb.error ? { firebaseError: fb.error } : {}),
      sseSupported: true,
      ts: Date.now(),
      engines: {
        groq,
        deepgram,
        openai,
        gemini,
        sttReady: deepgram || groq || openai || gemini,
        llmReady: groq || openai || gemini,
      },
    });
  });

  app.get("/api/config", (_req, res) => {
    const openaiReady = hasOpenAIKey();
    const geminiReady = Boolean(process.env.GEMINI_API_KEY);
    res.json({
      activeEngine: openaiReady ? "openai" : "gemini",
      hasOpenAI: openaiReady,
      hasGemini: geminiReady,
    });
  });

  app.get("/api/live-qa/status", (_req, res) => {
    res.json(getLiveQaServerStatus());
  });

  const extractBearerToken = (req: express.Request): string => {
    const authHeader = String(req.headers.authorization || "");
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      return authHeader.slice(7).trim();
    }
    return "";
  };

  const getClientIp = (req: express.Request): string => {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0]?.trim();
    return fwd || req.socket.remoteAddress || "127.0.0.1";
  };

  const isTokenExpired48h = (tok: StoredToken | null): boolean => {
    if (!tok) return true;
    const expMs = tok.expiresAt
      ? Date.parse(tok.expiresAt)
      : Date.parse(tok.createdAt) + 48 * 60 * 60 * 1000;
    return Number.isFinite(expMs) && Date.now() >= expMs;
  };

  // Auth routes (strict signed HttpOnly cookie verification; no cross-browser state leak)
  const getVerifiedCookieUser = (req: express.Request) => {
    const cookies = parseWorkspaceCookieHeader(req.headers.cookie);
    return verifyWorkspaceSessionToken(cookies[getWorkspaceCookieName()]);
  };

  app.get(["/api/release/latest", "/api/app-release"], async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const forceRefresh = req.query.refresh === "1";
    const release = await getLatestSoftwareRelease(forceRefresh);
    res.json({ ok: true, release });
  });

  app.post(["/api/app-version/ack", "/api/release/ack"], async (req, res) => {
    const body = (req.body || {}) as {
      appVersion?: string;
      acknowledgedVersion?: string;
      pendingUpdateVersion?: string;
      token?: string;
      email?: string;
    };
    const cookieSession = getVerifiedCookieUser(req);
    const bearer = extractBearerToken(req);
    const agentFromBearer = bearer ? verifyAgentSessionToken(bearer) : null;
    const headerVersion = extractAppVersionFromRequest(
      req,
      body as Record<string, unknown>
    );
    const cleanAck =
      typeof body.acknowledgedVersion === "string"
        ? normalizeSemver(body.acknowledgedVersion)
        : undefined;
    const cleanPending =
      typeof body.pendingUpdateVersion === "string"
        ? normalizeSemver(body.pendingUpdateVersion)
        : undefined;

    let telemetry = null;
    if (agentFromBearer || cookieSession.user?.role === "agent") {
      telemetry = await recordClientAppVersionState({
        role: "agent",
        userId: agentFromBearer?.id || cookieSession.user?.id,
        email: agentFromBearer?.email || cookieSession.user?.email || body.email,
        appVersion: headerVersion,
        acknowledgedVersion: cleanAck,
        pendingUpdateVersion: cleanPending,
      });
    } else if (cookieSession.valid && cookieSession.user) {
      telemetry = await recordClientAppVersionState({
        role: "user",
        userId: cookieSession.user.id,
        email: cookieSession.user.email,
        token: typeof body.token === "string" ? body.token : undefined,
        appVersion: headerVersion,
        acknowledgedVersion: cleanAck,
        pendingUpdateVersion: cleanPending,
      });
    } else if (body.token || body.email) {
      telemetry = await recordClientAppVersionState({
        role: "user",
        email: typeof body.email === "string" ? body.email : undefined,
        token: typeof body.token === "string" ? body.token : undefined,
        appVersion: headerVersion,
        acknowledgedVersion: cleanAck,
        pendingUpdateVersion: cleanPending,
      });
    } else {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    const release = await getLatestSoftwareRelease(false);
    res.json({ ok: true, telemetry, release });
  });

  app.get("/api/auth/me", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const release = await getLatestSoftwareRelease(false);
    const cookieSession = getVerifiedCookieUser(req);
    if (!cookieSession.valid || !cookieSession.user) {
      res.json({
        ok: true,
        authenticated: false,
        user: null,
        token: null,
        credits: null,
        pendingCredits: null,
        profile: null,
        release,
      });
      return;
    }

    const sessionUser = cookieSession.user;
    const appVersion = extractAppVersionFromRequest(req);
    const telemetry = appVersion
      ? await recordClientAppVersionState({
          role: sessionUser.role,
          userId: sessionUser.id,
          email: sessionUser.email,
          appVersion,
        })
      : await getClientAppVersionState({
          role: sessionUser.role,
          userId: sessionUser.id,
          email: sessionUser.email,
        });
    if (activeToken && isTokenExpired48h(activeToken)) {
      activeToken = null;
    }
    const emailKey = sessionUser.email.trim().toLowerCase();
    const pendingCredits = emailKey ? userPendingCredits.get(emailKey) ?? null : null;
    const acc = activeToken ? findAccountByToken(activeToken.token) : null;
    const managedByEmail = emailKey ? findAccountByEmail(emailKey) : null;
    const existingPaid =
      managedByEmail && managedByEmail.paymentStatus === "Paid"
        ? managedByEmail
        : acc && acc.paymentStatus === "Paid"
          ? acc
          : null;
    const credits = emailKey
      ? getOrInitUserTrialCredits(emailKey, {
          existingPaidAccount: existingPaid
            ? {
                remainingSeconds: existingPaid.remainingSeconds,
                promptsUsed: existingPaid.promptsUsed,
                promptLimit: existingPaid.promptLimit,
                capturesUsed: existingPaid.capturesUsed,
                captureLimit: existingPaid.captureLimit,
              }
            : null,
        })
      : null;

    res.json({
      ok: true,
      authenticated: true,
      user: {
        ...sessionUser,
        installedAppVersion: telemetry.installedAppVersion,
        lastUpdatedAt: telemetry.lastUpdatedAt,
        acknowledgedVersion: telemetry.acknowledgedVersion,
        pendingUpdateVersion: telemetry.pendingUpdateVersion,
      },
      token: activeToken
        ? { ...activeToken, quota: acc ? buildQuotaSnapshot(acc) : undefined }
        : null,
      credits,
      pendingCredits,
      profile: activeProfile,
      release,
    });
  });

  app.get("/api/user/credits", (req, res) => {
    const emailKey = String(req.query.email || currentUser?.email || "")
      .trim()
      .toLowerCase();
    const tokenParam = String(req.query.token || activeToken?.token || "").trim();
    const acc = tokenParam ? findAccountByToken(tokenParam) : null;
    const managedByEmail = emailKey ? findAccountByEmail(emailKey) : null;
    const existingPaid =
      managedByEmail && managedByEmail.paymentStatus === "Paid"
        ? managedByEmail
        : acc && acc.paymentStatus === "Paid"
          ? acc
          : null;

    const credits = emailKey
      ? getOrInitUserTrialCredits(emailKey, {
          existingPaidAccount: existingPaid
            ? {
                remainingSeconds: existingPaid.remainingSeconds,
                promptsUsed: existingPaid.promptsUsed,
                promptLimit: existingPaid.promptLimit,
                capturesUsed: existingPaid.capturesUsed,
                captureLimit: existingPaid.captureLimit,
              }
            : null,
        })
      : null;

    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      credits,
      quota: acc ? buildQuotaSnapshot(acc) : null,
      serverNow: Date.now(),
    });
  });

  const handleWorkspaceAuthRequest =
    (forcedMode?: "signin" | "signup") =>
    async (req: express.Request, res: express.Response) => {
      const ip = getClientIp(req);
      const rl = checkRateLimit({ key: `auth-login:${ip}`, limit: 25, windowMs: 5 * 60_000 });
      if (!rl.allowed) {
        appLog("warn", "security", "User login rate limit exceeded", { ip });
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        res.status(429).json({ ok: false, error: "Too many login attempts. Please try again later." });
        return;
      }
      const { email, name, phone, password, mode } = req.body as {
        email?: string;
        name?: string;
        phone?: string;
        password?: string;
        mode?: "signin" | "signup";
      };
      const cleanEmail = (email || "").trim().toLowerCase();
      const cleanPhone = typeof phone === "string" ? phone.trim().slice(0, 40) : "";
      if (!cleanEmail || !cleanEmail.includes("@")) {
        res.status(400).json({ ok: false, error: "Valid email address is required." });
        return;
      }
      const authMode = forcedMode || (mode === "signup" ? "signup" : "signin");
    const isHttps =
      req.secure ||
      String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");

    // Check if this email belongs to an Agent Partner account
    const existingAgent = findAgentByEmail(cleanEmail);
    if (existingAgent && authMode === "signin") {
      const auth = authenticateAgentCredentials(cleanEmail, password || "");
      if (!auth.ok) {
        res.status(auth.status).json({ ok: false, error: auth.error });
        return;
      }
      currentUser = {
        id: auth.agent.id,
        name: auth.agent.name,
        email: auth.agent.email,
        role: "agent",
      };
      const agentAppVersion = extractAppVersionFromRequest(
        req,
        (req.body || {}) as Record<string, unknown>
      );
      const agentTelemetry = agentAppVersion
        ? await recordClientAppVersionState({
            role: "agent",
            userId: auth.agent.id,
            email: auth.agent.email,
            appVersion: agentAppVersion,
          })
        : await getClientAppVersionState({
            role: "agent",
            userId: auth.agent.id,
            email: auth.agent.email,
          });
      const release = await getLatestSoftwareRelease(false);
      res.setHeader(
        "Set-Cookie",
        buildWorkspaceSetCookieHeader(
          {
            id: auth.agent.id,
            name: auth.agent.name,
            email: auth.agent.email,
            role: "agent",
          },
          isHttps
        )
      );
      // Never auto-generate a CP auth token on login
      res.json({
        ok: true,
        authenticated: true,
        user: {
          ...currentUser,
          installedAppVersion: agentTelemetry.installedAppVersion,
          lastUpdatedAt: agentTelemetry.lastUpdatedAt,
          acknowledgedVersion: agentTelemetry.acknowledgedVersion,
          pendingUpdateVersion: agentTelemetry.pendingUpdateVersion,
        },
        agentToken: auth.agentToken,
        token: null,
        release,
      });
      return;
    }

    const managed = findAccountByEmail(cleanEmail);
    const cleanName = (
      name ||
      managed?.label ||
      cleanEmail.split("@")[0] ||
      "Candidate"
    ).trim();

    let verifiedSessionUser: { id: string; name: string; email: string; role: "user"; phone?: string } | null = null;
    if (isFirebaseConfigured()) {
      const fbCheck = await authenticateOrRegisterFirestoreWorkspaceUser({
        email: cleanEmail,
        name: cleanName,
        phone: cleanPhone || undefined,
        password,
        mode: authMode,
      });
      if (fbCheck.handled) {
        if (!fbCheck.ok) {
          res.status(fbCheck.status).json({ ok: false, error: fbCheck.error });
          return;
        }
        verifiedSessionUser = fbCheck.user;
      }
    }

    if (!verifiedSessionUser) {
      const credCheck = registerOrVerifyUserLogin({
        email: cleanEmail,
        name: cleanName,
        phone: cleanPhone || undefined,
        password,
        mode: authMode,
      });
      if (!credCheck.ok) {
        res.status(credCheck.status).json({ ok: false, error: credCheck.error });
        return;
      }
      verifiedSessionUser = {
        id: managed?.id || "usr-" + crypto.randomBytes(4).toString("hex"),
        name: credCheck.user.name,
        email: cleanEmail,
        role: "user",
        ...(credCheck.user.phone || cleanPhone ? { phone: credCheck.user.phone || cleanPhone } : {}),
      };
    }

    currentUser = verifiedSessionUser;
    res.setHeader(
      "Set-Cookie",
      buildWorkspaceSetCookieHeader(verifiedSessionUser, isHttps)
    );

    // Initialize or sync recurring 5-min free trial (never downgrading existing paid users)
    const credits = getOrInitUserTrialCredits(cleanEmail, {
      existingPaidAccount:
        managed && managed.paymentStatus === "Paid"
          ? {
              remainingSeconds: managed.remainingSeconds,
              promptsUsed: managed.promptsUsed,
              promptLimit: managed.promptLimit,
              capturesUsed: managed.capturesUsed,
              captureLimit: managed.captureLimit,
            }
          : null,
    });

    // IMPORTANT: Never auto-generate or auto-populate an auth token on login.
    // Only return activeToken if the user explicitly generated one and it is still valid (<48h).
    if (activeToken && isTokenExpired48h(activeToken)) {
      activeToken = null;
    }
    const validExistingToken =
      activeToken &&
      (!managed || activeToken.token.toUpperCase() === managed.token.toUpperCase())
        ? {
            ...activeToken,
            quota: findAccountByToken(activeToken.token)
              ? buildQuotaSnapshot(findAccountByToken(activeToken.token)!)
              : undefined,
          }
        : null;

    const appVersion = extractAppVersionFromRequest(req, (req.body || {}) as Record<string, unknown>);
    const telemetry = appVersion
      ? await recordClientAppVersionState({
          role: "user",
          userId: verifiedSessionUser.id,
          email: verifiedSessionUser.email,
          appVersion,
        })
      : await getClientAppVersionState({
          role: "user",
          userId: verifiedSessionUser.id,
          email: verifiedSessionUser.email,
        });
    const release = await getLatestSoftwareRelease(false);

    res.json({
      ok: true,
      authenticated: true,
      user: {
        ...currentUser,
        installedAppVersion: telemetry.installedAppVersion,
        lastUpdatedAt: telemetry.lastUpdatedAt,
        acknowledgedVersion: telemetry.acknowledgedVersion,
        pendingUpdateVersion: telemetry.pendingUpdateVersion,
      },
      credits,
      token: validExistingToken,
      release,
    });
  };

  app.post("/api/auth/login", handleWorkspaceAuthRequest());
  app.post("/api/auth/signup", handleWorkspaceAuthRequest("signup"));

  app.post("/api/auth/logout", (req, res) => {
    const bearer = extractBearerToken(req);
    if (bearer) {
      revokeAgentSessionToken(bearer);
    }
    const isHttps =
      req.secure ||
      String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
    res.setHeader("Set-Cookie", buildWorkspaceClearCookieHeader(isHttps));
    currentUser = null;
    res.json({ ok: true });
  });

  // Token Generation & Software Authentication Flow (strictly on-demand, integrated with Firestore, AdminStore & Trial Credits)
  app.get("/api/token/current", (_req, res) => {
    if (!activeToken || isTokenExpired48h(activeToken)) {
      activeToken = null;
      res.json({ token: null });
      return;
    }
    const acc = findAccountByToken(activeToken.token);
    res.json({
      token: {
        ...activeToken,
        quota: acc ? buildQuotaSnapshot(acc) : undefined,
      },
    });
  });

  // POST /api/token/sync — Upsert CP-... token into Firestore `users/{token}` without resetting usage
  app.post("/api/token/sync", async (req, res) => {
    const body = (req.body || {}) as {
      token?: string;
      email?: string;
      userName?: string;
      name?: string;
      plan?: string;
      planTier?: PlanTier;
      remainingSeconds?: number;
      promptLimit?: number;
      screenshotLimit?: number;
      captureLimit?: number;
      targetProfile?: StoredProfile | null;
    };

    const cleanToken = (body.token || "").trim().toUpperCase();
    if (!cleanToken) {
      res.status(400).json({ ok: false, error: "Missing token." });
      return;
    }

    const email = (body.email || currentUser?.email || "").trim().toLowerCase();
    const userName = (
      body.userName ||
      body.name ||
      currentUser?.name ||
      "Candidate Session"
    ).trim();
    const syncAppVersion = extractAppVersionFromRequest(
      req,
      body as Record<string, unknown>
    );
    if (syncAppVersion) {
      await recordClientAppVersionState({
        role: "user",
        email: email || undefined,
        token: cleanToken,
        appVersion: syncAppVersion,
      });
    }

    if (isFirebaseConfigured()) {
      const existingFb = await getFirestoreUserRecord(cleanToken);
      const userCredits = email ? getOrInitUserTrialCredits(email) : null;
      // Never trust client-supplied planTier or quota overrides when creating unverified tokens
      const synced = await syncFirestoreUserToken({
        token: cleanToken,
        email,
        userName,
        plan: existingFb?.account.planType || "Free Trial",
        planTier:
          existingFb?.account.planTier ||
          (userCredits?.planTier === "pro" ? "pro" : "free_trial"),
        remainingSeconds:
          existingFb?.account.remainingSeconds ??
          Math.min(FREE_TRIAL_SECONDS, userCredits?.remainingSeconds ?? FREE_TRIAL_SECONDS),
        promptLimit:
          existingFb?.account.promptLimit ??
          Math.min(FREE_TRIAL_MAX_QUESTIONS, userCredits?.maxQuestions ?? FREE_TRIAL_MAX_QUESTIONS),
        screenshotLimit:
          existingFb?.account.captureLimit ??
          Math.min(FREE_TRIAL_MAX_CAPTURES, userCredits?.maxCaptures ?? FREE_TRIAL_MAX_CAPTURES),
        targetProfile: body.targetProfile ?? activeProfile,
      });
      if (synced) {
        activeToken = {
          token: synced.account.token,
          createdAt: synced.account.createdAt,
          expiresAt: synced.account.expiresAt,
          authenticated: Boolean(
            activeToken?.token.toUpperCase() === synced.account.token.toUpperCase() &&
              activeToken.authenticated
          ),
          sessionActive: Boolean(
            activeToken?.token.toUpperCase() === synced.account.token.toUpperCase() &&
              activeToken.sessionActive
          ),
        };
        res.json({
          ok: true,
          existed: synced.existed,
          source: "firebase",
          token: { ...activeToken, quota: synced.quota },
          remainingSeconds: synced.quota.remainingSeconds,
          promptsUsed: synced.quota.promptsUsed,
          promptLimit: synced.quota.promptLimit,
          capturesUsed: synced.quota.capturesUsed,
          captureLimit: synced.quota.captureLimit,
          isActive: synced.isActive,
          quota: synced.quota,
        });
        return;
      }
    }

    // Local fallback (never resets existing usage if token already exists)
    const existing = findAccountByToken(cleanToken);
    if (existing) {
      const quota = buildQuotaSnapshot(existing);
      activeToken = {
        token: existing.token,
        createdAt: existing.createdAt,
        expiresAt: existing.expiresAt,
        authenticated: Boolean(
          activeToken?.token.toUpperCase() === existing.token.toUpperCase() &&
            activeToken.authenticated
        ),
        sessionActive: Boolean(
          activeToken?.token.toUpperCase() === existing.token.toUpperCase() &&
            activeToken.sessionActive
        ),
      };
      res.json({
        ok: true,
        existed: true,
        source: "local",
        token: { ...activeToken, quota },
        remainingSeconds: quota.remainingSeconds,
        promptsUsed: quota.promptsUsed,
        promptLimit: quota.promptLimit,
        capturesUsed: quota.capturesUsed,
        captureLimit: quota.captureLimit,
        isActive: existing.status === "Active",
        quota,
      });
      return;
    }

    const userCredits = email ? getOrInitUserTrialCredits(email) : null;
    // Enforce server-side Free Trial bounds on unverified sync (paid plans require Razorpay or Admin)
    const resolvedTier: PlanTier = userCredits?.planTier === "pro" ? "pro" : "free_trial";

    const created = registerRegularToken({
      token: cleanToken,
      label: userName,
      email,
      planTier: resolvedTier,
      planType: resolvedTier === "pro" ? "Pro Plan" : "Free Trial",
      paymentStatus: resolvedTier === "pro" ? "Paid" : "Pending",
      remainingSeconds: userCredits?.remainingSeconds ?? 300,
      promptLimit: userCredits?.maxQuestions ?? FREE_TRIAL_MAX_QUESTIONS,
      promptsUsed: userCredits?.usedQuestions ?? 0,
      captureLimit: userCredits?.maxCaptures ?? FREE_TRIAL_MAX_CAPTURES,
      capturesUsed: userCredits?.usedCaptures ?? 0,
      nextRefillAt: userCredits?.nextRefillAt ?? null,
    });
    const quota = buildQuotaSnapshot(created);
    activeToken = {
      token: created.token,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
      authenticated: false,
      sessionActive: false,
    };
    res.json({
      ok: true,
      existed: false,
      source: "local",
      token: { ...activeToken, quota },
      remainingSeconds: quota.remainingSeconds,
      promptsUsed: quota.promptsUsed,
      promptLimit: quota.promptLimit,
      capturesUsed: quota.capturesUsed,
      captureLimit: quota.captureLimit,
      isActive: created.status === "Active",
      quota,
    });
  });

  app.post("/api/token/generate", async (req, res) => {
    const reqBody = (req.body || {}) as {
      name?: string;
      email?: string;
    };
    const raw = `CP-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const emailKey = (reqBody.email || currentUser?.email || "").trim().toLowerCase();
    const label = (reqBody.name || currentUser?.name || "Candidate Session").trim();
    const pending = emailKey ? userPendingCredits.get(emailKey) : undefined;
    const userCredits = emailKey ? getOrInitUserTrialCredits(emailKey) : null;
    const isPro = Boolean(pending?.paymentStatus === "Paid" || userCredits?.planTier === "pro");

    const acc = registerRegularToken({
      token: raw,
      label,
      email: emailKey,
      planTier: isPro ? "pro" : "free_trial",
      planType: pending
        ? pending.planType
        : isPro
          ? "Pro Plan"
          : "Free Trial",
      paymentStatus: pending
        ? pending.paymentStatus
        : isPro
          ? "Paid"
          : "Pending",
      remainingSeconds: pending
        ? pending.minutes * 60
        : userCredits
          ? userCredits.remainingSeconds
          : FREE_TRIAL_MINUTES * 60,
      minutes: pending
        ? pending.minutes
        : userCredits
          ? userCredits.remainingMinutes
          : FREE_TRIAL_MINUTES,
      captureLimit: pending
        ? pending.captures
        : userCredits
          ? userCredits.maxCaptures
          : FREE_TRIAL_MAX_CAPTURES,
      capturesUsed: pending ? 0 : userCredits?.usedCaptures ?? 0,
      promptLimit: pending
        ? pending.captures
        : userCredits
          ? userCredits.maxQuestions
          : FREE_TRIAL_MAX_QUESTIONS,
      promptsUsed: pending ? 0 : userCredits?.usedQuestions ?? 0,
      nextRefillAt: isPro ? null : (userCredits?.nextRefillAt ?? null),
    });
    if (pending && emailKey) {
      userPendingCredits.delete(emailKey);
    }
    if (isFirebaseConfigured()) {
      await upsertFirestoreUser(acc, activeProfile);
    }
    const quota = buildQuotaSnapshot(acc);
    activeToken = {
      token: raw,
      createdAt: acc.createdAt,
      expiresAt: acc.expiresAt,
      authenticated: false,
      sessionActive: false,
    };
    const tokenPayload = { ...activeToken, quota };
    broadcastEvent({ type: "token_generated", token: tokenPayload });
    res.json({ ok: true, token: tokenPayload, quota });
  });

  app.post("/api/token/verify", async (req, res) => {
    const bodyObj = (req.body || {}) as { token?: string; deviceId?: string; appVersion?: string };
    const { token, deviceId } = bodyObj;
    const submitted = (token || "").trim();
    if (!submitted) {
      res.status(400).json({ error: "Please paste your generated token or Demo ID." });
      return;
    }
    const appVersion = extractAppVersionFromRequest(req, bodyObj as Record<string, unknown>);

    // 1. Check Agent Partner Controlled 15-Minute Demo Key (DEMO-XXXX-XXXX)
    if (submitted.toUpperCase().startsWith("DEMO-") && findAgentDemoKey(submitted)) {
      const effectiveDeviceId =
        (deviceId || "").trim() ||
        `ip-${crypto.createHash("sha256").update(getClientIp(req)).digest("hex").slice(0, 16)}`;
      const authDemo = authenticateDemoKey(submitted, effectiveDeviceId);
      if (!authDemo.ok) {
        res.status(authDemo.status).json({ error: authDemo.error });
        return;
      }
      activeToken = {
        token: authDemo.demoKey.token,
        createdAt: authDemo.demoKey.createdAt,
        expiresAt: authDemo.quota.expiresAt,
        authenticated: true,
        sessionActive: true,
      };
      const tokenPayload = { ...activeToken, quota: authDemo.quota };
      broadcastEvent({ type: "token_authenticated", token: tokenPayload });
      res.json({
        ok: true,
        token: tokenPayload,
        profile: activeProfile,
        quota: authDemo.quota,
      });
      return;
    }

    // 2. Live Firebase Firestore token verification when configured
    if (isFirebaseConfigured()) {
      const verified = await verifyFirestoreToken(submitted);
      if (!verified.ok) {
        res.status(verified.status).json({
          error: verified.error,
          ...(verified.quota ? { quota: verified.quota } : {}),
        });
        return;
      }
      if (verified.targetProfile) {
        activeProfile = {
          ...activeProfile,
          ...verified.targetProfile,
          answerStyle: normalizeAnswerStyle(verified.targetProfile.answerStyle),
          preferredLanguage: normalizeProgrammingLanguage(
            verified.targetProfile.preferredLanguage
          ),
          updatedAt: verified.targetProfile.updatedAt || activeProfile.updatedAt,
        };
      }
      activeToken = {
        token: verified.account.token,
        createdAt: verified.account.createdAt,
        expiresAt: verified.account.expiresAt,
        authenticated: true,
        sessionActive:
          verified.account.accountType === "DEMO"
            ? true
            : Boolean(activeToken?.sessionActive),
      };
      const tokenPayload = { ...activeToken, quota: verified.quota };
      if (appVersion) {
        await recordClientAppVersionState({
          role: "user",
          email: verified.account.email,
          token: verified.account.token,
          appVersion,
        });
      }
      const release = await getLatestSoftwareRelease(false);
      broadcastEvent({ type: "token_authenticated", token: tokenPayload });
      res.json({
        ok: true,
        token: tokenPayload,
        profile: activeProfile,
        quota: verified.quota,
        release,
        installedAppVersion: appVersion ?? undefined,
        source: "firebase",
      });
      return;
    }

    const managedAccount = findAccountByToken(submitted);
    const matchesActive = Boolean(
      activeToken && submitted.toUpperCase() === activeToken.token.toUpperCase()
    );

    if (!managedAccount && !matchesActive) {
      res.status(401).json({
        error: "Invalid token or Demo ID. Copy the exact token from Dashboard → Overview or Admin Panel.",
      });
      return;
    }

    const account =
      managedAccount ||
      registerRegularToken({
        token: submitted.toUpperCase(),
        label: currentUser?.name || "Candidate Session",
        email: currentUser?.email || "",
      });

    const quota = buildQuotaSnapshot(account);
    if (quota.blockedReason) {
      res.status(403).json({
        error: quota.blockedReason,
        quota,
        isActive: account.status === "Active",
        remainingSeconds: quota.remainingSeconds,
        promptsUsed: quota.promptsUsed,
        promptLimit: quota.promptLimit,
      });
      return;
    }

    activeToken = {
      token: account.token,
      createdAt: account.createdAt,
      expiresAt: account.expiresAt,
      authenticated: true,
      // Demo IDs created by Admin activate straight into live overlay ready state
      sessionActive: account.accountType === "DEMO" ? true : Boolean(activeToken?.sessionActive),
    };
    const tokenPayload = { ...activeToken, quota };
    if (appVersion) {
      await recordClientAppVersionState({
        role: "user",
        email: account.email,
        token: account.token,
        appVersion,
      });
    }
    const release = await getLatestSoftwareRelease(false);
    broadcastEvent({ type: "token_authenticated", token: tokenPayload });
    res.json({
      ok: true,
      token: tokenPayload,
      profile: activeProfile,
      quota,
      release,
      installedAppVersion: appVersion ?? undefined,
      isActive: true,
      remainingSeconds: quota.remainingSeconds,
      promptsUsed: quota.promptsUsed,
      promptLimit: quota.promptLimit,
    });
  });

  // Live Quota Sync for Desktop Overlay (on Reconnect + periodic background sync)
  app.get("/api/token/quota", async (req, res) => {
    const requestedToken = String(req.query.token || activeToken?.token || "").trim();
    if (!requestedToken) {
      res.status(404).json({ error: "No active token provided." });
      return;
    }
    if (requestedToken.toUpperCase().startsWith("DEMO-")) {
      const demoKey = findAgentDemoKey(requestedToken);
      if (demoKey) {
        const quota = buildDemoQuotaSnapshot(demoKey);
        res.json({ ok: true, quota });
        return;
      }
    }
    if (isFirebaseConfigured()) {
      const found = await getFirestoreUserRecord(requestedToken);
      if (!found) {
        res.status(404).json({
          error: "This token has been revoked or deleted by the administrator.",
          revoked: true,
        });
        return;
      }
      const quota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
      res.json({ ok: true, quota, source: "firebase" });
      return;
    }
    const acc = findAccountByToken(requestedToken);
    if (!acc) {
      res.status(404).json({
        error: "This token has been revoked or deleted by the administrator.",
        revoked: true,
      });
      return;
    }
    const quota = buildQuotaSnapshot(acc);
    res.json({ ok: true, quota });
  });

  // Sync elapsed active session seconds from desktop overlay
  app.post("/api/token/consume", async (req, res) => {
    const { token, elapsedSeconds } = req.body as {
      token?: string;
      elapsedSeconds?: number;
    };
    const targetToken = (token || activeToken?.token || "").trim();
    if (!targetToken) {
      res.status(400).json({ error: "Missing token." });
      return;
    }
    if (!targetToken.toUpperCase().startsWith("DEMO-") && isFirebaseConfigured()) {
      const updated = await syncFirestoreRemainingSeconds(
        targetToken,
        typeof elapsedSeconds === "number" ? elapsedSeconds : 0
      );
      if (!updated) {
        res.status(404).json({
          error: "This token has been revoked or deleted by the administrator.",
          revoked: true,
        });
        return;
      }
      res.json({ ok: true, quota: updated, source: "firebase" });
      return;
    }
    const updated = consumeAccountUsage(targetToken, {
      elapsedSeconds: typeof elapsedSeconds === "number" ? elapsedSeconds : 0,
    });
    if (!updated) {
      res.status(404).json({
        error: "This token has been revoked or deleted by the administrator.",
        revoked: true,
      });
      return;
    }
    res.json({ ok: true, quota: updated });
  });

  app.post("/api/session/start", async (req, res) => {
    const startAppVersion = extractAppVersionFromRequest(
      req,
      (req.body || {}) as Record<string, unknown>
    );
    if (!activeToken || !activeToken.authenticated) {
      res.status(401).json({
        error: "Authenticate your Crackpilot software token first.",
      });
      return;
    }
    if (startAppVersion) {
      const accForVer = findAccountByToken(activeToken.token);
      await recordClientAppVersionState({
        role: "user",
        email: accForVer?.email || currentUser?.email,
        token: activeToken.token,
        appVersion: startAppVersion,
      });
    }
    let resolvedQuota: ReturnType<typeof buildQuotaSnapshot> | undefined;
    if (
      !activeToken.token.toUpperCase().startsWith("DEMO-") &&
      isFirebaseConfigured()
    ) {
      const found = await getFirestoreUserRecord(activeToken.token);
      if (found) {
        const quota = buildFirestoreQuotaSnapshot(found.account, found.isActive);
        if (quota.blockedReason) {
          res.status(403).json({ error: quota.blockedReason, quota });
          return;
        }
        resolvedQuota = quota;
      }
    } else {
      const acc = findAccountByToken(activeToken.token);
      if (acc) {
        const quota = buildQuotaSnapshot(acc);
        if (quota.blockedReason) {
          res.status(403).json({ error: quota.blockedReason, quota });
          return;
        }
        resolvedQuota = quota;
      }
    }
    activeToken = { ...activeToken, sessionActive: true };
    const tokenPayload = {
      ...activeToken,
      quota: resolvedQuota,
    };
    broadcastEvent({
      type: "session_started",
      token: tokenPayload,
      profile: activeProfile,
    });
    res.json({ ok: true, token: tokenPayload, profile: activeProfile });
  });

  app.post("/api/session/stop", (_req, res) => {
    if (activeToken) {
      activeToken = { ...activeToken, sessionActive: false };
    }
    broadcastEvent({ type: "session_stopped" });
    res.json({ ok: true });
  });

  // =========================================================================
  // Hidden Owner-Only Super-Admin API (/api/admin/*)
  // =========================================================================
  app.get("/api/admin/auth/status", async (req, res) => {
    const config = getAdminAuthConfigStatus();
    const admin = getAuthenticatedAdmin(req);
    let setupRequired = config.setupRequired;
    let claimedConfigured = config.claimedConfigured;
    if (setupRequired && isFirebaseConfigured()) {
      const fsCfg = await getFirestoreSuperAdminConfig();
      if (fsCfg?.passwordHash) {
        setupRequired = false;
        claimedConfigured = true;
      }
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      authenticated: Boolean(admin),
      subject: admin?.subject ?? null,
      ...config,
      claimedConfigured,
      setupRequired,
    });
  });

  app.post("/api/admin/auth/setup", (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `admin-setup:${ip}`, limit: 10, windowMs: 10 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "Too many setup attempts." });
      return;
    }
    const { identifier, password } = req.body as {
      identifier?: string;
      password?: string;
    };
    const claim = claimFirstRunAdmin({
      identifier: String(identifier || ""),
      password: String(password || ""),
    });
    if (!claim.ok) {
      appLog("warn", "security", "Admin setup attempt rejected", { ip, status: claim.status });
      res.status(claim.status).json({ error: claim.error });
      return;
    }
    const jwt = signAdminSessionToken(claim.email);
    res.setHeader("Set-Cookie", buildAdminSetCookieHeader(jwt));
    res.setHeader("Cache-Control", "no-store");
    appLog("info", "auth", "Admin first-run setup claimed", { ip });
    res.json({ ok: true, authenticated: true, subject: claim.email });
  });

  app.post("/api/admin/auth/login", async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `admin-login:${ip}`, limit: 15, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      appLog("warn", "security", "Admin login rate limit exceeded", { ip });
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "Too many login attempts. Try again later." });
      return;
    }
    const { identifier, password } = req.body as {
      identifier?: string;
      password?: string;
    };
    const result = await verifyAdminCredentialsWithFirestore(
      String(identifier || ""),
      String(password || "")
    );
    if (!result.valid) {
      appLog("warn", "security", "Invalid admin login attempt", { ip });
      res.status(401).json({ error: "Invalid Super-Admin email/username or password." });
      return;
    }
    const jwt = signAdminSessionToken(result.subject);
    res.setHeader("Set-Cookie", buildAdminSetCookieHeader(jwt));
    res.setHeader("Cache-Control", "no-store");
    appLog("info", "auth", "Admin login succeeded", { ip });
    res.json({ ok: true, authenticated: true, subject: result.subject });
  });

  const handleAdminForgotRoute = async (req: express.Request, res: express.Response) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `admin-forgot:${ip}`, limit: 10, windowMs: 10 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "Too many reset requests. Please try again later." });
      return;
    }
    const body = (req.body || {}) as { email?: string };
    const result = await handleAdminForgotPasswordRequest({ email: body.email });
    res.status(result.status).json(result.payload);
  };

  const handleAdminResetRoute = async (req: express.Request, res: express.Response) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `admin-reset:${ip}`, limit: 15, windowMs: 10 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "Too many reset attempts. Please try again later." });
      return;
    }
    const body = (req.body || {}) as {
      email?: string;
      token?: string;
      newPassword?: string;
      confirmPassword?: string;
    };
    const result = await handleAdminResetPasswordRequest({
      email: body.email,
      token: body.token,
      newPassword: body.newPassword,
      confirmPassword: body.confirmPassword,
    });
    if (result.status === 200 && result.resetEmail) {
      const sessionToken = signAdminSessionToken(result.resetEmail);
      res.setHeader("Set-Cookie", buildAdminSetCookieHeader(sessionToken));
    }
    res.status(result.status).json(result.payload);
  };

  app.post("/api/admin/forgot-password", handleAdminForgotRoute);
  app.post("/api/admin/auth/forgot-password", handleAdminForgotRoute);
  app.post("/api/admin/reset-password", handleAdminResetRoute);
  app.post("/api/admin/auth/reset-password", handleAdminResetRoute);

  app.post("/api/admin/auth/logout", (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    res.setHeader("Set-Cookie", buildAdminClearCookieHeader());
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  });

  app.get("/api/admin/accounts", requireAdminAuth, async (req, res) => {
    const search = String(req.query.search || "");
    const rawFilter = String(req.query.filter || "all");
    const allowedFilters = ["all", "paid", "pending", "active", "demo", "expired"] as const;
    const filter = (allowedFilters as readonly string[]).includes(rawFilter)
      ? (rawFilter as (typeof allowedFilters)[number])
      : "all";

    res.setHeader("Cache-Control", "no-store");
    if (isFirebaseConfigured()) {
      const fbResult = await listFirestoreAdminUsers({ search, filter });
      if (fbResult) {
        res.json({
          ok: true,
          accounts: fbResult.accounts,
          stats: fbResult.stats,
          source: "firebase",
        });
        return;
      }
    }

    const filtered = listAllAccounts({ search, filter });
    const stats = computeAdminStats();

    res.json({
      ok: true,
      accounts: filtered,
      stats,
      source: "fallback",
    });
  });

  // Create New User ID (with Full Name, Email, Password, Plan Type, Minutes, Quota, Payment Status)
  app.post("/api/admin/accounts", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const {
      label,
      email,
      phone,
      payerPhone,
      password,
      planType,
      paymentStatus,
      minutes,
      captureLimit,
      promptLimit,
      expiryHours,
      notes,
    } = req.body as {
      label?: string;
      email?: string;
      phone?: string;
      payerPhone?: string;
      password?: string;
      planType?: PlanType;
      paymentStatus?: PaymentStatus;
      minutes?: number;
      captureLimit?: number;
      promptLimit?: number;
      expiryHours?: number | null;
      notes?: string;
    };

    const cleanLabel = String(label || "").trim();
    if (!cleanLabel) {
      res.status(400).json({ error: "Full Name is required." });
      return;
    }

    const validPlan: PlanType =
      planType === "Demo" ||
      planType === "Starter" ||
      planType === "Pro Plan" ||
      planType === "Unlimited"
        ? planType
        : "Pro Plan";
    const validPayment: PaymentStatus = paymentStatus === "Paid" ? "Paid" : "Pending";
    const isDemo = validPlan === "Demo";
    const resolvedMinutes =
      typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0
        ? Math.floor(minutes)
        : isDemo
          ? 30
          : 240;
    const resolvedCaptureLimit =
      typeof captureLimit === "number" && Number.isFinite(captureLimit) && captureLimit >= 0
        ? Math.floor(captureLimit)
        : isDemo
          ? 15
          : 80;
    const resolvedPromptLimit =
      typeof promptLimit === "number" && Number.isFinite(promptLimit) && promptLimit >= 0
        ? Math.floor(promptLimit)
        : resolvedCaptureLimit;
    const resolvedExpiryHours =
      expiryHours === null ? 48 : Number(expiryHours) > 0 ? Number(expiryHours) : 48;
    const resolvedPassword =
      typeof password === "string" && password.trim()
        ? password.trim()
        : `CP-${crypto.randomBytes(4).toString("hex")}`;

    if (isFirebaseConfigured()) {
      const fbAccount = await createFirestoreAdminUser({
        label: cleanLabel,
        email: typeof email === "string" ? email : "",
        phone: typeof phone === "string" ? phone : "",
        payerPhone: typeof payerPhone === "string" ? payerPhone : "",
        accountType: isDemo ? "DEMO" : "REGULAR",
        planType: validPlan,
        paymentStatus: validPayment,
        minutes: resolvedMinutes,
        captureLimit: resolvedCaptureLimit,
        promptLimit: resolvedPromptLimit,
        expiryHours: resolvedExpiryHours,
        notes: typeof notes === "string" ? notes : "",
      });
      if (fbAccount) {
        res.status(201).json({
          ok: true,
          account: fbAccount,
          generatedPassword: resolvedPassword,
          quota: buildFirestoreQuotaSnapshot(fbAccount, true),
          source: "firebase",
        });
        return;
      }
    }

    const { account, generatedPassword } = createManagedAccount({
      label: cleanLabel,
      email: typeof email === "string" ? email : "",
      phone: typeof phone === "string" ? phone : "",
      payerPhone: typeof payerPhone === "string" ? payerPhone : "",
      password: resolvedPassword,
      accountType: isDemo ? "DEMO" : "REGULAR",
      planType: validPlan,
      paymentStatus: validPayment,
      minutes: resolvedMinutes,
      captureLimit: resolvedCaptureLimit,
      promptLimit: resolvedPromptLimit,
      expiryHours: resolvedExpiryHours,
      notes: typeof notes === "string" ? notes : undefined,
    });

    res.status(201).json({
      ok: true,
      account,
      generatedPassword,
      quota: buildQuotaSnapshot(account),
    });
  });

  // 1-Click Dummy / Demo ID Generator
  app.post("/api/admin/accounts/demo", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const {
      label,
      email,
      phone,
      accountType,
      minutes,
      captureLimit,
      promptLimit,
      expiryHours,
      notes,
    } = req.body as {
      label?: string;
      email?: string;
      phone?: string;
      accountType?: AccountType;
      minutes?: number;
      captureLimit?: number;
      promptLimit?: number;
      expiryHours?: number | null;
      notes?: string;
    };

    const type: AccountType = accountType === "REGULAR" ? "REGULAR" : "DEMO";
    const cleanLabel =
      String(label || "").trim() ||
      (type === "DEMO"
        ? `Live Demo #${crypto.randomBytes(2).toString("hex").toUpperCase()}`
        : "New User");
    const resolvedMinutes =
      typeof minutes === "number" && Number.isFinite(minutes) && minutes >= 0
        ? Math.floor(minutes)
        : 30;
    const resolvedCaptureLimit =
      typeof captureLimit === "number" && Number.isFinite(captureLimit) && captureLimit >= 0
        ? Math.floor(captureLimit)
        : 15;
    const resolvedPromptLimit =
      typeof promptLimit === "number" && Number.isFinite(promptLimit) && promptLimit >= 0
        ? Math.floor(promptLimit)
        : resolvedCaptureLimit;
    const resolvedExpiryHours =
      expiryHours === null ? 48 : Number(expiryHours) > 0 ? Number(expiryHours) : 24;
    const generatedPassword = `CP-${crypto.randomBytes(4).toString("hex")}`;

    if (isFirebaseConfigured()) {
      const fbAccount = await createFirestoreAdminUser({
        label: cleanLabel,
        email: typeof email === "string" ? email : "",
        phone: typeof phone === "string" ? phone : "",
        accountType: type,
        planType: type === "DEMO" ? "Demo" : "Starter",
        paymentStatus: "Pending",
        minutes: resolvedMinutes,
        captureLimit: resolvedCaptureLimit,
        promptLimit: resolvedPromptLimit,
        expiryHours: resolvedExpiryHours,
        notes: typeof notes === "string" ? notes : "",
      });
      if (fbAccount) {
        res.status(201).json({
          ok: true,
          account: fbAccount,
          generatedPassword,
          quota: buildFirestoreQuotaSnapshot(fbAccount, true),
          source: "firebase",
        });
        return;
      }
    }

    const created = createManagedAccount({
      label: cleanLabel,
      email: typeof email === "string" ? email : "",
      phone: typeof phone === "string" ? phone : "",
      password: generatedPassword,
      accountType: type,
      planType: type === "DEMO" ? "Demo" : "Starter",
      paymentStatus: "Pending",
      minutes: resolvedMinutes,
      captureLimit: resolvedCaptureLimit,
      promptLimit: resolvedPromptLimit,
      expiryHours: resolvedExpiryHours,
      notes: typeof notes === "string" ? notes : undefined,
    });

    res.status(201).json({
      ok: true,
      account: created.account,
      generatedPassword: created.generatedPassword,
      quota: buildQuotaSnapshot(created.account),
    });
  });

  app.patch("/api/admin/accounts/:token/status", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const { status } = req.body as { status?: AccountStatus };
    if (status !== "Active" && status !== "Suspended" && status !== "Expired") {
      res.status(400).json({ error: "Status must be Active, Suspended, or Expired." });
      return;
    }
    if (isFirebaseConfigured()) {
      const updated = await updateFirestoreUserStatus(req.params.token, status);
      if (!updated) {
        res.status(404).json({ error: "Account token not found." });
        return;
      }
      const quota = buildFirestoreQuotaSnapshot(updated, updated.status === "Active");
      broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
      res.json({ ok: true, account: updated, quota, source: "firebase" });
      return;
    }
    const updated = updateAccountStatus(req.params.token, status);
    if (!updated) {
      res.status(404).json({ error: "Account token not found." });
      return;
    }
    const quota = buildQuotaSnapshot(updated);
    broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
    res.json({ ok: true, account: updated, quota });
  });

  app.patch("/api/admin/accounts/:token/payment", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const {
      paymentStatus,
      payerPhone,
      phone,
      paymentMethod,
      razorpayPaymentId,
      paidAmount,
    } = req.body as {
      paymentStatus?: PaymentStatus;
      payerPhone?: string;
      phone?: string;
      paymentMethod?: string;
      razorpayPaymentId?: string;
      paidAmount?: number;
    };
    if (paymentStatus !== "Paid" && paymentStatus !== "Pending") {
      res.status(400).json({ error: "paymentStatus must be Paid or Pending." });
      return;
    }
    const paymentMeta = {
      payerPhone: typeof payerPhone === "string" ? payerPhone : undefined,
      phone: typeof phone === "string" ? phone : undefined,
      paymentMethod: typeof paymentMethod === "string" ? paymentMethod : undefined,
      razorpayPaymentId: typeof razorpayPaymentId === "string" ? razorpayPaymentId : undefined,
      paidAmount: typeof paidAmount === "number" ? paidAmount : undefined,
    };
    if (isFirebaseConfigured()) {
      const updated = await updateFirestoreUserPayment(
        req.params.token,
        paymentStatus,
        paymentMeta
      );
      if (!updated) {
        res.status(404).json({ error: "Account token not found." });
        return;
      }
      if (paymentStatus === "Paid" && updated.email) {
        await hydrateReferralPortalStore();
        registerEligibleCrackpilotCustomer({
          email: updated.email,
          name: updated.label,
          planLabel: updated.planType,
          durationMinutes: updated.totalMinutesGranted,
          hasApprovedPurchase: true,
        });
        processRepeatRechargeRenewal({
          customerEmail: updated.email,
          planLabel: updated.planType,
          durationMinutes: updated.totalMinutesGranted,
          userName: updated.label,
          ipAddress: getClientIp(req),
        });
        await flushReferralPortalStore();
      }
      const quota = buildFirestoreQuotaSnapshot(updated, updated.status === "Active");
      broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
      res.json({ ok: true, account: updated, quota, source: "firebase" });
      return;
    }
    const updated = updateAccountPaymentStatus(req.params.token, paymentStatus, paymentMeta);
    if (!updated) {
      res.status(404).json({ error: "Account token not found." });
      return;
    }
    if (paymentStatus === "Paid" && updated.email) {
      await hydrateReferralPortalStore();
      registerEligibleCrackpilotCustomer({
        email: updated.email,
        name: updated.label,
        planLabel: updated.planType,
        durationMinutes: updated.totalMinutesGranted,
        hasApprovedPurchase: true,
      });
      processRepeatRechargeRenewal({
        customerEmail: updated.email,
        planLabel: updated.planType,
        durationMinutes: updated.totalMinutesGranted,
        userName: updated.label,
        ipAddress: getClientIp(req),
      });
      await flushReferralPortalStore();
    }
    const quota = buildQuotaSnapshot(updated);
    broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
    res.json({ ok: true, account: updated, quota });
  });

  app.post("/api/admin/accounts/:token/quotas", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const {
      deltaMinutes,
      setMinutes,
      deltaCaptures,
      setCaptures,
      deltaPrompts,
      setPrompts,
      resetUsed,
      extendExpiryHours,
    } = req.body as {
      deltaMinutes?: number;
      setMinutes?: number;
      deltaCaptures?: number;
      setCaptures?: number;
      deltaPrompts?: number;
      setPrompts?: number;
      resetUsed?: boolean;
      extendExpiryHours?: number;
    };

    const opts = {
      deltaMinutes: typeof deltaMinutes === "number" ? deltaMinutes : undefined,
      setMinutes: typeof setMinutes === "number" ? setMinutes : undefined,
      deltaCaptures: typeof deltaCaptures === "number" ? deltaCaptures : undefined,
      setCaptures: typeof setCaptures === "number" ? setCaptures : undefined,
      deltaPrompts: typeof deltaPrompts === "number" ? deltaPrompts : undefined,
      setPrompts: typeof setPrompts === "number" ? setPrompts : undefined,
      resetUsed: Boolean(resetUsed),
      extendExpiryHours:
        typeof extendExpiryHours === "number" ? extendExpiryHours : undefined,
    };

    if (isFirebaseConfigured()) {
      const updated = await adjustFirestoreUserQuotas(req.params.token, opts);
      if (!updated) {
        res.status(404).json({ error: "Account token not found." });
        return;
      }
      const quota = buildFirestoreQuotaSnapshot(updated, updated.status === "Active");
      broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
      res.json({ ok: true, account: updated, quota, source: "firebase" });
      return;
    }

    const updated = adjustAccountQuotas(req.params.token, opts);

    if (!updated) {
      res.status(404).json({ error: "Account token not found." });
      return;
    }

    const quota = buildQuotaSnapshot(updated);
    broadcastEvent({ type: "quota_updated", tokenValue: updated.token, quota });
    res.json({ ok: true, account: updated, quota });
  });

  app.delete("/api/admin/accounts/:token", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const targetToken = req.params.token.trim();
    if (isFirebaseConfigured()) {
      const deleted = await deleteFirestoreUser(targetToken);
      if (!deleted) {
        res.status(404).json({ error: "Account token not found." });
        return;
      }
      if (activeToken && activeToken.token === targetToken) {
        activeToken = null;
      }
      broadcastEvent({ type: "account_revoked", tokenValue: targetToken });
      res.json({ ok: true, source: "firebase" });
      return;
    }
    const deleted = deleteAccountByToken(targetToken);
    if (!deleted) {
      res.status(404).json({ error: "Account token not found." });
      return;
    }
    if (activeToken && activeToken.token === targetToken) {
      activeToken = null;
    }
    broadcastEvent({ type: "account_revoked", tokenValue: targetToken });
    res.json({ ok: true });
  });

  // =========================================================================
  // Admin → Software Release Version Control (/api/admin/release)
  // =========================================================================
  app.get("/api/admin/release", requireAdminAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const forceRefresh = req.query.refresh === "1";
    const release = await getLatestSoftwareRelease(forceRefresh);
    res.json({ ok: true, release });
  });

  app.post("/api/admin/release", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const body = (req.body || {}) as {
      latestVersion?: string;
      releaseNotes?: string;
      windowsUrl?: string;
      macUrl?: string;
    };
    const admin = getAuthenticatedAdmin(req);
    const saved = await saveAdminSoftwareRelease({
      latestVersion: String(body.latestVersion || ""),
      releaseNotes:
        typeof body.releaseNotes === "string" ? body.releaseNotes : undefined,
      windowsUrl:
        typeof body.windowsUrl === "string" ? body.windowsUrl : undefined,
      macUrl: typeof body.macUrl === "string" ? body.macUrl : undefined,
      updatedBy: admin?.subject || "Super Admin",
    });
    if (!saved.ok) {
      res.status(saved.status).json({ ok: false, error: saved.error });
      return;
    }
    res.json({ ok: true, release: saved.release });
  });

  // =========================================================================
  // Admin → Manage Agent Partners Routes (/api/admin/agents*)
  // =========================================================================
  app.get("/api/admin/agents", requireAdminAuth, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...listAllAgentsForAdmin() });
  });

  app.post("/api/admin/agents", requireAdminAuth, (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const { name, email, password, status } = (req.body || {}) as {
      name?: string;
      email?: string;
      password?: string;
      status?: "Active" | "Suspended";
    };
    const result = createAgentAccount({
      name: String(name || ""),
      email: String(email || ""),
      password: String(password || ""),
      status: status === "Suspended" ? "Suspended" : "Active",
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, agent: result.agent });
  });

  app.patch("/api/admin/agents/:id/status", requireAdminAuth, (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const { status } = (req.body || {}) as { status?: "Active" | "Suspended" };
    if (status !== "Active" && status !== "Suspended") {
      res.status(400).json({ ok: false, error: "Invalid agent status." });
      return;
    }
    const updated = updateAgentStatus(req.params.id, status);
    if (!updated) {
      res.status(404).json({ ok: false, error: "Agent not found." });
      return;
    }
    res.json({ ok: true, agent: updated });
  });

  app.patch("/api/admin/coupons/:code/payout", requireAdminAuth, (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const { payoutStatus } = (req.body || {}) as {
      payoutStatus?: "NONE" | "PENDING" | "PAID";
    };
    if (
      payoutStatus !== "NONE" &&
      payoutStatus !== "PENDING" &&
      payoutStatus !== "PAID"
    ) {
      res.status(400).json({ ok: false, error: "Invalid payout status." });
      return;
    }
    const updated = updateCouponPayoutStatus(req.params.code, payoutStatus);
    if (!updated) {
      res.status(404).json({ ok: false, error: "Coupon not found." });
      return;
    }
    res.json({ ok: true, coupon: updated });
  });

  // =========================================================================
  // Agent Partner Console Authenticated Routes (/api/agent/*)
  // =========================================================================
  const requireAgentAuth = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    const token = extractBearerToken(req);
    const agent = verifyAgentSessionToken(token);
    if (!agent) {
      res.status(401).json({
        ok: false,
        error: "Agent partner authentication required. Please log in again.",
      });
      return;
    }
    (req as express.Request & { agent?: typeof agent }).agent = agent;
    next();
  };

  app.post("/api/agent/login", async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `agent-login:${ip}`, limit: 20, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ ok: false, error: "Too many login attempts. Please wait." });
      return;
    }
    const { email, password } = (req.body || {}) as {
      email?: string;
      password?: string;
    };
    const auth = authenticateAgentCredentials(
      String(email || ""),
      String(password || "")
    );
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const appVersion = extractAppVersionFromRequest(req, (req.body || {}) as Record<string, unknown>);
    const telemetry = appVersion
      ? await recordClientAppVersionState({
          role: "agent",
          userId: auth.agent.id,
          email: auth.agent.email,
          appVersion,
        })
      : await getClientAppVersionState({
          role: "agent",
          userId: auth.agent.id,
          email: auth.agent.email,
        });
    const release = await getLatestSoftwareRelease(false);
    currentUser = {
      id: auth.agent.id,
      name: auth.agent.name,
      email: auth.agent.email,
      role: "agent",
    };
    res.json({
      ok: true,
      user: {
        ...currentUser,
        installedAppVersion: telemetry.installedAppVersion,
        lastUpdatedAt: telemetry.lastUpdatedAt,
        acknowledgedVersion: telemetry.acknowledgedVersion,
        pendingUpdateVersion: telemetry.pendingUpdateVersion,
      },
      agentToken: auth.agentToken,
      release,
    });
  });

  app.get("/api/agent/console", requireAgentAuth, async (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const appVersion = extractAppVersionFromRequest(req);
    const telemetry = appVersion
      ? await recordClientAppVersionState({
          role: "agent",
          userId: agent.id,
          email: agent.email,
          appVersion,
        })
      : await getClientAppVersionState({
          role: "agent",
          userId: agent.id,
          email: agent.email,
        });
    const release = await getLatestSoftwareRelease(false);
    const payload = getAgentConsolePayload(agent.id);
    if (!payload) {
      res.status(404).json({ ok: false, error: "Agent console data not found." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      ...payload,
      agent: {
        ...payload.agent,
        installedAppVersion:
          telemetry.installedAppVersion ?? payload.agent.installedAppVersion ?? null,
        lastUpdatedAt:
          telemetry.lastUpdatedAt ?? payload.agent.lastUpdatedAt ?? null,
        acknowledgedVersion:
          telemetry.acknowledgedVersion ?? payload.agent.acknowledgedVersion ?? null,
        pendingUpdateVersion:
          telemetry.pendingUpdateVersion ?? payload.agent.pendingUpdateVersion ?? null,
      },
      release,
    });
  });

  app.post("/api/agent/demo-key", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const result = generateAgentDemoKey(agent.id);
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error,
        activeDemoKey: result.activeDemoKey,
      });
      return;
    }
    res.json({ ok: true, demoKey: result.demoKey });
  });

  app.post("/api/agent/coupons", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const { discountPercent } = (req.body || {}) as { discountPercent?: number };
    const result = generateAgentCoupon({
      agentId: agent.id,
      discountPercent: Number(discountPercent),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, coupon: result.coupon });
  });

  app.post("/api/agent/missing-sale", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const { customerEmail, orderAmount, paymentRef, notes } = (req.body || {}) as {
      customerEmail?: string;
      orderAmount?: number;
      paymentRef?: string;
      notes?: string;
    };
    const result = createMissingSaleReport({
      agentId: agent.id,
      agentEmail: agent.email,
      customerEmail: String(customerEmail || ""),
      orderAmount: Number(orderAmount || 0),
      paymentRef: String(paymentRef || ""),
      notes: String(notes || ""),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, report: result.report });
  });

  app.post("/api/agent/password", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const { currentPassword, newPassword } = (req.body || {}) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const result = updateAgentPassword({
      agentId: agent.id,
      currentPassword: String(currentPassword || ""),
      newPassword: String(newPassword || ""),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.get("/api/agent/support", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    res.json({ ok: true, tickets: listSupportTicketsForUser(agent.email) });
  });

  app.post("/api/agent/support", requireAgentAuth, (req, res) => {
    const agent = (req as express.Request & { agent: NonNullable<ReturnType<typeof verifyAgentSessionToken>> }).agent;
    const { subject, message } = (req.body || {}) as {
      subject?: string;
      message?: string;
    };
    const result = createSupportTicket({
      userId: agent.id,
      userEmail: agent.email,
      userRole: "agent",
      subject: String(subject || ""),
      message: String(message || ""),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, ticket: result.ticket });
  });

  // User referrals, password update & support tickets
  app.get("/api/user/referrals", (req, res) => {
    const email = String(req.query.email || currentUser?.email || "").trim();
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, summary: getOrCreateUserReferralProfile(email) });
  });

  app.get("/api/user/support", (req, res) => {
    const email = String(req.query.email || currentUser?.email || "").trim();
    res.json({ ok: true, tickets: listSupportTicketsForUser(email) });
  });

  app.post("/api/user/support", (req, res) => {
    const { subject, message, email } = (req.body || {}) as {
      subject?: string;
      message?: string;
      email?: string;
    };
    const resolvedEmail = String(email || currentUser?.email || "user@crackpilot.app");
    const result = createSupportTicket({
      userId: currentUser?.id || "user",
      userEmail: resolvedEmail,
      userRole: currentUser?.role || "user",
      subject: String(subject || ""),
      message: String(message || ""),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, ticket: result.ticket });
  });

  const handleWorkspaceUpdatePassword = async (
    req: express.Request,
    res: express.Response
  ) => {
    const body = (req.body || {}) as {
      oldPassword?: string;
      currentPassword?: string;
      newPassword?: string;
      confirmNewPassword?: string;
      email?: string;
    };
    const oldPassword = String(body.oldPassword ?? body.currentPassword ?? "");
    const newPassword = String(body.newPassword ?? "");
    const confirmNewPassword = String(body.confirmNewPassword ?? "");

    if (!oldPassword || !newPassword || !confirmNewPassword) {
      res.status(400).json({
        ok: false,
        error:
          "Please fill in Old Password, New Password, and Confirm New Password.",
      });
      return;
    }

    // Support Agent Partner accounts authenticated via Bearer token or currentUser.role === "agent"
    const agentFromBearer = verifyAgentSessionToken(extractBearerToken(req));
    const agentAccount =
      agentFromBearer ||
      (currentUser?.role === "agent"
        ? findAgentByEmail(currentUser.email)
        : null);

    if (agentAccount) {
      if (newPassword.length < 6 || newPassword === oldPassword) {
        res.status(400).json({
          ok: false,
          error:
            "New password must be at least 6 characters and different from your old password.",
        });
        return;
      }
      if (newPassword !== confirmNewPassword) {
        res.status(400).json({
          ok: false,
          error: "New password and confirm password do not match.",
        });
        return;
      }
      const agentRes = updateAgentPassword({
        agentId: agentAccount.id,
        currentPassword: oldPassword,
        newPassword,
      });
      if (!agentRes.ok) {
        res.status(400).json({
          ok: false,
          error:
            agentRes.error === "Current password is incorrect."
              ? "Current password is incorrect."
              : agentRes.error,
        });
        return;
      }
      recordUserAuthActivity(agentAccount.email, "Password Updated");
      res.json({ ok: true, message: "Password updated successfully!" });
      return;
    }

    const cookieSession = getVerifiedCookieUser(req);
    const activeEmail = String(
      (cookieSession.valid && cookieSession.user?.email) || ""
    ).trim();
    if (!activeEmail) {
      res.status(401).json({
        ok: false,
        error: "Please sign in to update your password.",
      });
      return;
    }

    if (isFirebaseConfigured()) {
      const fbPass = await updateFirestoreWorkspacePassword({
        email: activeEmail,
        oldPassword,
        newPassword,
        confirmNewPassword,
      });
      if (fbPass.handled) {
        if (!fbPass.ok) {
          res.status(fbPass.status).json({ ok: false, error: fbPass.error });
          return;
        }
        recordUserAuthActivity(activeEmail, "Password Updated");
        res.json({ ok: true, message: fbPass.message });
        return;
      }
    }

    const result = updateWorkspaceUserPassword({
      email: activeEmail,
      oldPassword,
      newPassword,
      confirmNewPassword,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, message: result.message });
  };

  app.post("/api/auth/forgot-password", async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `auth-forgot:${ip}`, limit: 15, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ ok: false, error: "Too many reset requests. Please try again later." });
      return;
    }
    const body = (req.body || {}) as { email?: string };
    const result = await handleForgotPasswordRequest({ email: body.email });
    res.status(result.status).json(result.payload);
  });

  app.post("/api/auth/reset-password", async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `auth-reset:${ip}`, limit: 20, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ ok: false, error: "Too many attempts. Please try again later." });
      return;
    }
    const body = (req.body || {}) as {
      email?: string;
      token?: string;
      newPassword?: string;
      confirmPassword?: string;
    };
    const result = await handleResetPasswordRequest({
      email: body.email,
      token: body.token,
      newPassword: body.newPassword,
      confirmPassword: body.confirmPassword,
    });
    res.status(result.status).json(result.payload);
  });

  app.post("/api/auth/update-password", handleWorkspaceUpdatePassword);
  app.post("/api/user/password", handleWorkspaceUpdatePassword);

  // =========================================================================
  // Referral & Commission Management Portal API (/api/portal/*)
  // =========================================================================
  const resolvePortalExternalCustomer = async (
    cleanEmail: string
  ): Promise<ExternalCustomerLookupResult> => {
    const invoices = listBillingInvoices().filter(
      (inv) => (inv.email || "").trim().toLowerCase() === cleanEmail
    );
    const managedAcc = findAccountByEmail(cleanEmail);
    if (invoices.length > 0) {
      const latest = invoices[0];
      return {
        exists: true,
        hasApprovedPurchase: true,
        userName: managedAcc?.label,
        planLabel: latest.planLabel,
        durationMinutes: latest.durationMinutes,
      };
    }
    if (managedAcc) {
      return {
        exists: true,
        hasApprovedPurchase: managedAcc.paymentStatus === "Paid",
        userName: managedAcc.label,
        planLabel: managedAcc.planType,
        durationMinutes: managedAcc.totalMinutesGranted,
      };
    }
    if (isFirebaseConfigured()) {
      return lookupFirestoreCustomerByEmail(cleanEmail);
    }
    return { exists: false, hasApprovedPurchase: false };
  };

  const requirePortalEmployee = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    await hydrateReferralPortalStore();
    const session = verifyPortalSession(extractBearerToken(req));
    if (!session || session.role !== "employee") {
      res.status(401).json({ ok: false, error: "Agent portal authentication required." });
      return;
    }
    (req as express.Request & { portalSession?: typeof session }).portalSession = session;
    next();
  };

  const requirePortalAdmin = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    await hydrateReferralPortalStore();
    const session = verifyPortalSession(extractBearerToken(req));
    if (session && session.role === "admin") {
      (req as express.Request & { portalSession?: typeof session }).portalSession = session;
      next();
      return;
    }
    const adminCookie = getAuthenticatedAdmin(req);
    if (adminCookie) {
      (req as express.Request & { portalSession?: { actorId: string; email: string; role: "admin" } }).portalSession = {
        actorId: "admin",
        email: adminCookie.subject,
        role: "admin",
      };
      next();
      return;
    }
    res.status(401).json({ ok: false, error: "Super Admin authentication required." });
  };

  app.post("/api/portal/login", async (req, res) => {
    await hydrateReferralPortalStore();
    const ipAddress = getClientIp(req);
    const rl = checkRateLimit({ key: `portal-login:${ipAddress}`, limit: 20, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ ok: false, error: "Too many login attempts. Please wait." });
      return;
    }
    const { role, email, password } = (req.body || {}) as {
      role?: "employee" | "agent" | "admin" | "super_admin";
      email?: string;
      password?: string;
    };
    const isAdminLogin = role === "admin" || role === "super_admin";
    if (isAdminLogin) {
      const check = await verifyAdminCredentialsWithFirestore(
        String(email || ""),
        String(password || "")
      );
      if (!check.valid) {
        res.status(401).json({ ok: false, error: "Invalid Super Admin email or password." });
        return;
      }
      const portalToken = issuePortalAdminSession({
        email: check.subject,
        ipAddress,
      });
      await flushReferralPortalStore();
      res.json({
        ok: true,
        role: "admin",
        portalToken,
        user: { id: "admin", name: "Super Admin", email: check.subject, role: "admin" },
      });
      return;
    }

    const result = loginPortalEmployee({
      email: String(email || ""),
      password: String(password || ""),
      ipAddress,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({
      ok: true,
      role: "employee",
      portalToken: result.token,
      employee: result.employee,
      user: {
        id: result.employee.id,
        name: result.employee.name,
        email: result.employee.email,
        role: "agent",
      },
    });
  });

  app.post("/api/portal/logout", (req, res) => {
    const token = extractBearerToken(req);
    if (token) revokePortalSession(token);
    res.json({ ok: true });
  });

  const handlePortalAgentDashboard = (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const data = getEmployeePortalDashboard(sess.actorId);
    if (!data) {
      res.status(404).json({ ok: false, error: "Agent account not found." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...data });
  };
  app.get("/api/portal/employee/dashboard", requirePortalEmployee, handlePortalAgentDashboard);
  app.get("/api/portal/agent/dashboard", requirePortalEmployee, handlePortalAgentDashboard);

  const handlePortalCheckEmail = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const { email } = (req.body || {}) as { email?: string };
    const cleanEmail = String(email || "").trim().toLowerCase();
    const externalResult = cleanEmail
      ? await resolvePortalExternalCustomer(cleanEmail)
      : null;
    const result = checkReferralEmailEligibility({
      employeeId: sess.actorId,
      customerEmail: cleanEmail,
      externalResult,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, check: result.check, log: result.log });
  };
  app.post("/api/portal/employee/check-email", requirePortalEmployee, handlePortalCheckEmail);
  app.post("/api/portal/agent/check-email", requirePortalEmployee, handlePortalCheckEmail);

  const handlePortalAssignReferral = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const { email } = (req.body || {}) as { email?: string };
    const cleanEmail = String(email || "").trim().toLowerCase();
    const externalResult = cleanEmail
      ? await resolvePortalExternalCustomer(cleanEmail)
      : null;
    const result = assignReferralToEmployee({
      employeeId: sess.actorId,
      customerEmail: cleanEmail,
      externalResult,
      ipAddress: getClientIp(req),
    });
    await flushReferralPortalStore();
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error,
        check: result.check,
      });
      return;
    }
    res.json({
      ok: true,
      referral: result.referral,
      commissionInr: result.commissionInr,
      ledgerEntry: result.ledgerEntry,
      employee: result.employee,
      check: result.check,
    });
  };
  app.post("/api/portal/employee/referrals", requirePortalEmployee, handlePortalAssignReferral);
  app.post("/api/portal/agent/referrals", requirePortalEmployee, handlePortalAssignReferral);

  const handlePortalBankDetails = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const body = (req.body || {}) as {
      accountHolderName?: string;
      accountNumber?: string;
      ifscCode?: string;
      bankName?: string;
      upiId?: string;
    };
    const result = updateEmployeeBankDetails({
      employeeId: sess.actorId,
      bankDetails: {
        accountHolderName: String(body.accountHolderName || ""),
        accountNumber: String(body.accountNumber || ""),
        ifscCode: String(body.ifscCode || ""),
        bankName: String(body.bankName || ""),
        upiId: String(body.upiId || ""),
      },
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, employee: result.employee });
  };
  app.post("/api/portal/employee/bank-details", requirePortalEmployee, handlePortalBankDetails);
  app.post("/api/portal/agent/bank-details", requirePortalEmployee, handlePortalBankDetails);

  const handlePortalWithdrawals = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const { upiId, amount } = (req.body || {}) as { upiId?: string; amount?: number };
    const result = requestEmployeeWithdrawal({
      employeeId: sess.actorId,
      upiId: String(upiId || ""),
      amount: Number(amount || 0),
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({
      ok: true,
      withdrawal: result.withdrawal,
      ledgerEntry: result.ledgerEntry,
      employee: result.employee,
    });
  };
  app.post("/api/portal/employee/withdrawals", requirePortalEmployee, handlePortalWithdrawals);
  app.post("/api/portal/agent/withdrawals", requirePortalEmployee, handlePortalWithdrawals);

  const handlePortalChangePassword = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: NonNullable<ReturnType<typeof verifyPortalSession>> }).portalSession;
    const { currentPassword, newPassword } = (req.body || {}) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const result = changeEmployeePassword({
      employeeId: sess.actorId,
      currentPassword: String(currentPassword || ""),
      newPassword: String(newPassword || ""),
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true });
  };
  app.post("/api/portal/employee/password", requirePortalEmployee, handlePortalChangePassword);
  app.post("/api/portal/agent/password", requirePortalEmployee, handlePortalChangePassword);

  app.get("/api/portal/admin/dashboard", requirePortalAdmin, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...getAdminPortalDashboard() });
  });

  const handlePortalAdminCreateAgent = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: { email: string } }).portalSession;
    const { name, email, password, status } = (req.body || {}) as {
      name?: string;
      email?: string;
      password?: string;
      status?: "Active" | "Suspended";
    };
    const result = createPortalEmployee({
      name: String(name || ""),
      email: String(email || ""),
      password: String(password || ""),
      status: status === "Suspended" ? "Suspended" : "Active",
      adminEmail: sess.email,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, employee: result.employee });
  };
  app.post("/api/portal/admin/employees", requirePortalAdmin, handlePortalAdminCreateAgent);
  app.post("/api/portal/admin/agents", requirePortalAdmin, handlePortalAdminCreateAgent);

  const handlePortalAdminInspectAgent = (req: express.Request, res: express.Response) => {
    const detail = getAdminAgentInspection(req.params.id);
    if (!detail) {
      res.status(404).json({ ok: false, error: "Agent not found." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...detail });
  };
  app.get("/api/portal/admin/employees/:id/inspect", requirePortalAdmin, handlePortalAdminInspectAgent);
  app.get("/api/portal/admin/agents/:id/inspect", requirePortalAdmin, handlePortalAdminInspectAgent);

  const handlePortalAdminAgentStatus = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: { email: string } }).portalSession;
    const { status } = (req.body || {}) as { status?: "Active" | "Suspended" };
    if (status !== "Active" && status !== "Suspended") {
      res.status(400).json({ ok: false, error: "Invalid agent status." });
      return;
    }
    const updated = adminUpdateEmployeeStatus({
      employeeId: req.params.id,
      status,
      adminEmail: sess.email,
      ipAddress: getClientIp(req),
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: "Agent not found." });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, employee: updated });
  };
  app.patch("/api/portal/admin/employees/:id/status", requirePortalAdmin, handlePortalAdminAgentStatus);
  app.patch("/api/portal/admin/agents/:id/status", requirePortalAdmin, handlePortalAdminAgentStatus);

  const handlePortalAdminResetPassword = async (req: express.Request, res: express.Response) => {
    const sess = (req as express.Request & { portalSession: { email: string } }).portalSession;
    const { newPassword } = (req.body || {}) as { newPassword?: string };
    const result = adminResetEmployeePassword({
      employeeId: req.params.id,
      newPassword: String(newPassword || ""),
      adminEmail: sess.email,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, employee: result.employee });
  };
  app.post("/api/portal/admin/employees/:id/reset-password", requirePortalAdmin, handlePortalAdminResetPassword);
  app.post("/api/portal/admin/agents/:id/reset-password", requirePortalAdmin, handlePortalAdminResetPassword);

  const handlePortalAdminWithdrawalDecision = async (
    req: express.Request,
    res: express.Response
  ) => {
    const sess = (req as express.Request & { portalSession: { email: string } }).portalSession;
    const body = (req.body || {}) as {
      decision?: "PENDING" | "APPROVED" | "DECLINED" | "CANCELLED" | "REJECTED";
      status?: "PENDING" | "APPROVED" | "DECLINED" | "CANCELLED" | "REJECTED";
      remarks?: string;
    };
    const rawDecision = String(body.decision || body.status || "")
      .trim()
      .toUpperCase();
    const allowed = new Set([
      "PENDING",
      "APPROVED",
      "DECLINED",
      "CANCELLED",
      "REJECTED",
    ]);
    if (!allowed.has(rawDecision)) {
      res.status(400).json({
        ok: false,
        error: "Status must be PENDING, APPROVED, DECLINED, or CANCELLED.",
      });
      return;
    }
    const result = processWithdrawalDecision({
      withdrawalId: Number(req.params.id),
      decision: rawDecision as "PENDING" | "APPROVED" | "DECLINED" | "CANCELLED" | "REJECTED",
      remarks: typeof body.remarks === "string" ? body.remarks : undefined,
      adminEmail: sess.email,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    res.json({ ok: true, withdrawal: result.withdrawal, employee: result.employee });
  };
  app.post("/api/portal/admin/withdrawals/:id/decision", requirePortalAdmin, handlePortalAdminWithdrawalDecision);
  app.patch("/api/portal/admin/withdrawals/:id/decision", requirePortalAdmin, handlePortalAdminWithdrawalDecision);

  // Target Profile, Resume & JD Routes
  app.get("/api/profile", (_req, res) => {
    res.json({ profile: activeProfile });
  });

  app.post("/api/profile", (req, res) => {
    const patch = req.body as Partial<StoredProfile>;
    activeProfile = {
      ...activeProfile,
      role: patch.role ?? activeProfile.role,
      experience: patch.experience ?? activeProfile.experience,
      skills: patch.skills ?? activeProfile.skills,
      resumeFileName: patch.resumeFileName ?? activeProfile.resumeFileName,
      resumeText: patch.resumeText ?? activeProfile.resumeText,
      jdFileName: patch.jdFileName ?? activeProfile.jdFileName,
      jdText: patch.jdText ?? activeProfile.jdText,
      answerLanguage: patch.answerLanguage ?? activeProfile.answerLanguage,
      answerStyle:
        patch.answerStyle !== undefined
          ? normalizeAnswerStyle(patch.answerStyle)
          : activeProfile.answerStyle,
      dsaModeEnabled:
        typeof patch.dsaModeEnabled === "boolean"
          ? patch.dsaModeEnabled
          : activeProfile.dsaModeEnabled,
      preferredLanguage:
        patch.preferredLanguage !== undefined
          ? normalizeProgrammingLanguage(patch.preferredLanguage)
          : activeProfile.preferredLanguage,
      updatedAt: new Date().toISOString(),
    };
    if (activeToken?.token && isFirebaseConfigured()) {
      void updateFirestoreTargetProfile(activeToken.token, activeProfile);
    }
    broadcastEvent({ type: "profile_updated", profile: activeProfile });
    res.json({ ok: true, profile: activeProfile });
  });

  // =========================================================================
  // Knowledge Engine CRUD Routes (Synced live with Overlay & AI pipeline, max 300)
  // =========================================================================
  app.get("/api/knowledge", (req, res) => {
    const tokenKey = String(req.query.token || "").trim();
    const scoped = getScopedKnowledgeEntries(tokenKey);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, entries: scoped, limit: MAX_KNOWLEDGE_ENTRIES });
  });

  // Atomic bulk save for the unified Knowledge Engine repeatable Q&A editor
  app.put("/api/knowledge", (req, res) => {
    const body = (req.body || {}) as {
      tokenKey?: string;
      items?: Array<{ id?: string; question?: string; answer?: string; active?: boolean }>;
    };

    if (!Array.isArray(body.items)) {
      res.status(400).json({ error: "items array is required." });
      return;
    }

    const cleanedItems = body.items
      .map((item) => ({
        id: typeof item?.id === "string" && item.id.trim() ? item.id.trim() : "",
        question: String(item?.question || "").trim(),
        answer: String(item?.answer || "").trim(),
        active: item?.active !== false,
      }))
      .filter((item) => item.question.length > 0 && item.answer.length > 0);

    if (cleanedItems.length > MAX_KNOWLEDGE_ENTRIES) {
      res.status(400).json({
        error: `Maximum limit of ${MAX_KNOWLEDGE_ENTRIES} custom questions reached.`,
      });
      return;
    }

    const tokenKey =
      typeof body.tokenKey === "string" && body.tokenKey.trim()
        ? body.tokenKey.trim()
        : undefined;
    const now = new Date().toISOString();
    const existingMap = new Map<string, KnowledgeEntry>(
      knowledgeEntries.map((e) => [e.id, e])
    );

    const nextScoped: KnowledgeEntry[] = cleanedItems.map((item) => {
      const prev = item.id ? existingMap.get(item.id) : undefined;
      return {
        id: prev?.id || `ke-${crypto.randomBytes(4).toString("hex")}`,
        question: item.question,
        answer: item.answer,
        category: prev?.category || "Technical",
        active: item.active,
        tokenKey: tokenKey ?? prev?.tokenKey,
        createdAt: prev?.createdAt || now,
        updatedAt: now,
      };
    });

    if (tokenKey) {
      const otherEntries = knowledgeEntries.filter(
        (entry) => entry.tokenKey && entry.tokenKey !== tokenKey
      );
      knowledgeEntries = [...nextScoped, ...otherEntries];
    } else {
      knowledgeEntries = nextScoped;
    }

    saveKnowledgeStoreToDisk();
    const scoped = getScopedKnowledgeEntries(tokenKey);
    broadcastEvent({ type: "knowledge_updated", entries: knowledgeEntries });
    res.json({
      ok: true,
      savedCount: nextScoped.length,
      entries: scoped,
      limit: MAX_KNOWLEDGE_ENTRIES,
    });
  });

  app.post("/api/knowledge", (req, res) => {
    const body = (req.body || {}) as {
      question?: string;
      answer?: string;
      category?: string;
      active?: boolean;
      tokenKey?: string;
      items?: Array<{ question?: string; answer?: string; category?: string }>;
    };

    const tokenKey =
      typeof body.tokenKey === "string" && body.tokenKey.trim()
        ? body.tokenKey.trim()
        : undefined;
    const currentScopedCount = getScopedKnowledgeEntries(tokenKey).length;

    if (Array.isArray(body.items)) {
      const remainingSlots = MAX_KNOWLEDGE_ENTRIES - currentScopedCount;
      if (remainingSlots <= 0) {
        res.status(400).json({
          error: `Maximum limit of ${MAX_KNOWLEDGE_ENTRIES} custom questions reached.`,
        });
        return;
      }
      const defaultCategory = normalizeKnowledgeCategory(body.category);
      const now = new Date().toISOString();
      const created: KnowledgeEntry[] = [];
      for (const rawItem of body.items) {
        if (created.length >= remainingSlots) break;
        const q = String(rawItem?.question || "").trim();
        const a = String(rawItem?.answer || "").trim();
        if (!q || !a) continue;
        created.push({
          id: `ke-${crypto.randomBytes(4).toString("hex")}`,
          question: q,
          answer: a,
          category: normalizeKnowledgeCategory(rawItem?.category || defaultCategory),
          active: true,
          tokenKey,
          createdAt: now,
          updatedAt: now,
        });
      }
      if (created.length === 0) {
        res.status(400).json({ error: "No valid Q&A pairs found to import." });
        return;
      }
      knowledgeEntries = [...created, ...knowledgeEntries];
      saveKnowledgeStoreToDisk();
      const scoped = getScopedKnowledgeEntries(tokenKey);
      broadcastEvent({ type: "knowledge_updated", entries: knowledgeEntries });
      res.status(201).json({
        ok: true,
        importedCount: created.length,
        entries: scoped,
      });
      return;
    }

    if (currentScopedCount >= MAX_KNOWLEDGE_ENTRIES) {
      res.status(400).json({
        error: `Maximum limit of ${MAX_KNOWLEDGE_ENTRIES} custom questions reached.`,
      });
      return;
    }

    const q = String(body.question || "").trim();
    const a = String(body.answer || "").trim();
    if (!q || !a) {
      res.status(400).json({ error: "Both question and prepared answer are required." });
      return;
    }

    const now = new Date().toISOString();
    const entry: KnowledgeEntry = {
      id: `ke-${crypto.randomBytes(4).toString("hex")}`,
      question: q,
      answer: a,
      category: normalizeKnowledgeCategory(body.category),
      active: body.active !== false,
      tokenKey,
      createdAt: now,
      updatedAt: now,
    };
    knowledgeEntries = [entry, ...knowledgeEntries];
    saveKnowledgeStoreToDisk();
    const scoped = getScopedKnowledgeEntries(tokenKey);
    broadcastEvent({ type: "knowledge_updated", entries: knowledgeEntries });
    res.status(201).json({ ok: true, entry, entries: scoped });
  });

  app.put("/api/knowledge/:id", (req, res) => {
    const id = String(req.params.id || "").trim();
    const idx = knowledgeEntries.findIndex((e) => e.id === id);
    if (idx === -1) {
      res.status(404).json({ error: "Knowledge entry not found." });
      return;
    }
    const patch = (req.body || {}) as {
      question?: string;
      answer?: string;
      category?: string;
      active?: boolean;
    };
    const existing = knowledgeEntries[idx];
    const updated: KnowledgeEntry = {
      ...existing,
      question:
        typeof patch.question === "string" && patch.question.trim()
          ? patch.question.trim()
          : existing.question,
      answer:
        typeof patch.answer === "string" && patch.answer.trim()
          ? patch.answer.trim()
          : existing.answer,
      category:
        patch.category !== undefined
          ? normalizeKnowledgeCategory(patch.category)
          : existing.category,
      active: typeof patch.active === "boolean" ? patch.active : existing.active,
      updatedAt: new Date().toISOString(),
    };
    knowledgeEntries[idx] = updated;
    saveKnowledgeStoreToDisk();
    broadcastEvent({ type: "knowledge_updated", entries: knowledgeEntries });
    res.json({ ok: true, entry: updated, entries: knowledgeEntries });
  });

  app.delete("/api/knowledge/:id", (req, res) => {
    const id = String(req.params.id || "").trim();
    const before = knowledgeEntries.length;
    knowledgeEntries = knowledgeEntries.filter((e) => e.id !== id);
    if (knowledgeEntries.length === before) {
      res.status(404).json({ error: "Knowledge entry not found." });
      return;
    }
    saveKnowledgeStoreToDisk();
    broadcastEvent({ type: "knowledge_updated", entries: knowledgeEntries });
    res.json({ ok: true, entries: knowledgeEntries });
  });

  // Admin-Only Direct Credit Allocation (unauthenticated clients must complete verified Razorpay payment)
  app.post("/api/checkout/apply", requireAdminAuth, async (req, res) => {
    if (!verifyAdminCsrf(req, res)) return;
    const {
      durationMinutes,
      captureQuota,
      token: requestedToken,
      email,
      phone,
      payerPhone,
      paymentMethod,
      totalAmount,
    } = (req.body || {}) as {
      durationMinutes?: number;
      captureQuota?: number;
      currency?: "INR" | "USD";
      totalAmount?: number;
      planLabel?: string;
      token?: string;
      email?: string;
      phone?: string;
      payerPhone?: string;
      paymentMethod?: string;
    };

    const mins = Math.max(30, Math.min(2400, Math.round(Number(durationMinutes) || 30)));
    const captures = Math.max(10, Math.min(800, Math.round(Number(captureQuota) || 10)));

    let targetToken = (requestedToken || activeToken?.token || "").trim();
    let acc = targetToken ? findAccountByToken(targetToken) : undefined;

    if (!acc) {
      targetToken =
        targetToken ||
        `CP-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      acc = registerRegularToken({
        token: targetToken,
        label: currentUser?.name || "Candidate Session",
        email: (typeof email === "string" ? email : currentUser?.email) || "",
        phone: typeof phone === "string" ? phone : "",
        payerPhone: typeof payerPhone === "string" ? payerPhone : typeof phone === "string" ? phone : "",
        paymentMethod: typeof paymentMethod === "string" ? paymentMethod : "Razorpay",
        paidAmount: typeof totalAmount === "number" ? totalAmount : undefined,
        minutes: mins,
        captureLimit: captures,
        promptLimit: captures,
        planType: mins <= 30 ? "Starter" : "Pro Plan",
        paymentStatus: "Paid",
      });
    } else {
      acc =
        adjustAccountQuotas(targetToken, {
          deltaMinutes: mins,
          deltaCaptures: captures,
          deltaPrompts: captures,
        }) || acc;
      acc =
        updateAccountPaymentStatus(targetToken, "Paid", {
          phone: typeof phone === "string" ? phone : undefined,
          payerPhone: typeof payerPhone === "string" ? payerPhone : undefined,
          paymentMethod: typeof paymentMethod === "string" ? paymentMethod : undefined,
          paidAmount: typeof totalAmount === "number" ? totalAmount : undefined,
        }) || acc;
    }

    if (isFirebaseConfigured()) {
      await upsertFirestoreUser(acc);
    }

    if (acc.email) {
      await hydrateReferralPortalStore();
      registerEligibleCrackpilotCustomer({
        email: acc.email,
        name: acc.label,
        durationMinutes: mins,
        hasApprovedPurchase: true,
      });
      processRepeatRechargeRenewal({
        customerEmail: acc.email,
        durationMinutes: mins,
        userName: acc.label,
        ipAddress: getClientIp(req),
      });
      await flushReferralPortalStore();
    }

    const quota = buildQuotaSnapshot(acc);
    activeToken = {
      token: acc.token,
      createdAt: acc.createdAt,
      authenticated: Boolean(activeToken?.token === acc.token && activeToken.authenticated),
      sessionActive: Boolean(activeToken?.token === acc.token && activeToken.sessionActive),
    };
    const tokenPayload = { ...activeToken, quota };
    broadcastEvent({ type: "quota_updated", tokenValue: acc.token, quota });
    res.json({ ok: true, token: tokenPayload, quota });
  });

  // =========================================================================
  // Session History Routes (Full Conversation Log + Duration & Status)
  // =========================================================================
  const handleGetSessions = async (
    req: express.Request,
    res: express.Response
  ) => {
    res.setHeader("Cache-Control", "no-store");
    const emailParam = String(req.query.email || currentUser?.email || "")
      .trim()
      .toLowerCase();
    const tokenParam = String(req.query.token || activeToken?.token || "")
      .trim()
      .toUpperCase();
    const fbList = isFirebaseConfigured()
      ? await listFirestoreInterviewSessions({
          email: emailParam,
          tokenKey: tokenParam,
        })
      : [];
    const localList = listInterviewSessions();
    const filteredLocal =
      emailParam || tokenParam
        ? localList.filter(
            (s) =>
              (emailParam && (s.userEmail || "").toLowerCase() === emailParam) ||
              (tokenParam && (s.tokenKey || "").toUpperCase() === tokenParam)
          )
        : localList;
    const byId = new Map<string, (typeof localList)[number]>();
    for (const s of filteredLocal) byId.set(s.id, s);
    for (const s of fbList) byId.set(s.id, s);
    const merged = Array.from(byId.values()).sort(
      (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
    );
    res.json({ ok: true, sessions: merged });
  };

  const handleSaveSession = async (
    req: express.Request,
    res: express.Response
  ) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const saved = upsertInterviewSession({
      id: typeof body.id === "string" ? body.id : undefined,
      startedAt: typeof body.startedAt === "string" ? body.startedAt : undefined,
      endedAt: typeof body.endedAt === "string" ? body.endedAt : undefined,
      durationSeconds:
        typeof body.durationSeconds === "number" ? body.durationSeconds : undefined,
      role: typeof body.role === "string" ? body.role : activeProfile.role,
      experience:
        typeof body.experience === "string"
          ? body.experience
          : activeProfile.experience,
      tokenKey:
        typeof body.tokenKey === "string" ? body.tokenKey : activeToken?.token,
      userEmail:
        typeof body.userEmail === "string" && body.userEmail.trim()
          ? body.userEmail
          : currentUser?.email,
      status: body.status === "active" ? "active" : "completed",
      turns: Array.isArray(body.turns)
        ? (body.turns as unknown as NonNullable<Parameters<typeof upsertInterviewSession>[0]["turns"]>)
        : [],
    });
    const fbSaved = isFirebaseConfigured()
      ? await saveFirestoreInterviewSession(saved)
      : null;
    const finalRecord = fbSaved || saved;
    const allSessions = listInterviewSessions();
    broadcastEvent({ type: "session_history_updated", session: finalRecord });
    res.status(201).json({ ok: true, session: finalRecord, sessions: allSessions });
  };

  app.get("/api/session", (req, res) => {
    void handleGetSessions(req, res);
  });
  app.post("/api/session", (req, res) => {
    void handleSaveSession(req, res);
  });
  app.get("/api/sessions", (req, res) => {
    void handleGetSessions(req, res);
  });
  app.post("/api/sessions", (req, res) => {
    void handleSaveSession(req, res);
  });

  app.delete("/api/sessions/:id", async (req, res) => {
    const id = String(req.params.id || "").trim();
    const deleted = deleteInterviewSession(id);
    const fbDeleted = isFirebaseConfigured()
      ? await deleteFirestoreInterviewSession(id)
      : false;
    if (!deleted && !fbDeleted) {
      res.status(404).json({ ok: false, error: "Session not found." });
      return;
    }
    res.json({ ok: true, sessions: listInterviewSessions() });
  });

  // =========================================================================
  // Coupon Validation + Razorpay Checkout + Automatic Credit & Commission Sync
  // =========================================================================
  app.post("/api/coupons/validate", (req, res) => {
    const body = (req.body || {}) as {
      code?: string;
      stepIndex?: number;
      currency?: "INR" | "USD";
      email?: string;
    };
    const stepIndex = Number.isFinite(Number(body.stepIndex))
      ? Math.max(0, Math.min(40, Number(body.stepIndex)))
      : 1;
    const currency = body.currency === "USD" ? "USD" : "INR";
    const plan = getPlanPricing(stepIndex, currency);
    const check = validateCouponForCheckout({
      code: String(body.code || ""),
      baseAmount: plan.totalPrice,
      customerEmail: body.email || currentUser?.email || "",
    });
    if (!check.valid) {
      res.status(400).json({ ok: false, valid: false, error: check.error });
      return;
    }
    res.json({ ok: true, ...check });
  });

  app.get("/api/billing/invoices", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      razorpay: getRazorpayConfigStatus(),
      invoices: listBillingInvoices(),
    });
  });

  app.post("/api/razorpay/create-order", async (req, res) => {
    try {
      const body = (req.body || {}) as {
        stepIndex?: number;
        currency?: "INR" | "USD";
        token?: string;
        email?: string;
        couponCode?: string;
      };
      const stepIndex = Number(body.stepIndex);
      if (!Number.isFinite(stepIndex) || stepIndex < 0 || stepIndex > 40) {
        res.status(400).json({ ok: false, error: "Invalid plan stepIndex (expected 0..40)." });
        return;
      }

      const currency = body.currency === "USD" ? "USD" : "INR";
      const plan = getPlanPricing(stepIndex, currency);
      let overridePayableAmount: number | undefined;
      let discountAmount = 0;
      let validatedCouponCode: string | null = null;

      if (body.couponCode && body.couponCode.trim()) {
        const couponCheck = validateCouponForCheckout({
          code: body.couponCode.trim(),
          baseAmount: plan.totalPrice,
          customerEmail: body.email || currentUser?.email || "",
        });
        if (!couponCheck.valid) {
          res.status(400).json({ ok: false, error: couponCheck.error });
          return;
        }
        overridePayableAmount = couponCheck.payableAmount;
        discountAmount = couponCheck.discountAmount;
        validatedCouponCode = couponCheck.code;
      }

      const created = await createServerRazorpayOrder({
        stepIndex,
        currency,
        token: (body.token || activeToken?.token || "").trim() || undefined,
        email: (body.email || currentUser?.email || "").trim() || undefined,
        couponCode: validatedCouponCode,
        overridePayableAmount,
        discountAmount,
      });

      res.json({
        ok: true,
        checkoutProvider: created.checkoutProvider,
        keyId: created.keyId,
        orderId: created.order.orderId,
        mode: created.order.mode,
        amount: created.order.amount,
        baseAmount: created.order.baseAmount ?? created.order.amount,
        discountAmount: created.order.discountAmount ?? 0,
        couponCode: created.order.couponCode ?? null,
        amountSubunits: created.order.amountSubunits,
        currency: created.order.currency,
        planLabel: created.order.planLabel,
        durationMinutes: created.order.durationMinutes,
        captureQuota: created.order.captureQuota,
        testPaymentHint: created.testPaymentHint,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not create Razorpay order.";
      console.error("[/api/razorpay/create-order]", message);
      res.status(500).json({ ok: false, error: message });
    }
  });

  app.post("/api/razorpay/verify-payment", async (req, res) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `rzp-verify:${ip}`, limit: 25, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ ok: false, error: "Too many payment verification requests." });
      return;
    }
    try {
      const body = (req.body || {}) as {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
        token?: string;
        email?: string;
        contactPhone?: string;
        payerPhone?: string;
        phone?: string;
      };

      const verification = verifyServerRazorpayPayment({
        razorpay_order_id: String(body.razorpay_order_id || ""),
        razorpay_payment_id: String(body.razorpay_payment_id || ""),
        razorpay_signature: String(body.razorpay_signature || ""),
        token: (body.token || activeToken?.token || "").trim() || undefined,
        email: (body.email || currentUser?.email || "").trim() || undefined,
      });

      if (!verification.ok) {
        res.status(verification.status).json({
          ok: false,
          error: verification.error,
        });
        return;
      }

      const { order, invoice } = verification;
      const rzpDetails = await fetchRazorpayPaymentDetails(invoice.paymentId);
      const bodyPhone = (body.payerPhone || body.contactPhone || body.phone || "").trim();
      const payerPhone = rzpDetails?.contact || rzpDetails?.vpa || bodyPhone || "";

      const buyerEmail = (
        body.email ||
        rzpDetails?.email ||
        order.email ||
        currentUser?.email ||
        "candidate@crackpilot.app"
      )
        .trim()
        .toLowerCase();

      // 1. Redeem Partner Coupon / Friend Referral Code atomically (single-use)
      let couponRedemption: ReturnType<typeof redeemCouponOnPayment> | null = null;
      if (order.couponCode) {
        couponRedemption = redeemCouponOnPayment({
          code: order.couponCode,
          customerEmail: buyerEmail,
          paidAmount: order.amount,
          razorpayOrderId: order.orderId,
          razorpayPaymentId: invoice.paymentId,
        });
      }

      // 2. Sync customer eligibility & trigger automatic ₹100 repeat-recharge renewal bonus if assigned
      registerEligibleCrackpilotCustomer({
        email: buyerEmail,
        name: currentUser?.name,
        planLabel: order.planLabel,
        durationMinutes: order.durationMinutes,
        hasApprovedPurchase: true,
      });
      const renewalResult = processRepeatRechargeRenewal({
        customerEmail: buyerEmail,
        planLabel: order.planLabel,
        durationMinutes: order.durationMinutes,
        userName: currentUser?.name,
        ipAddress: getClientIp(req),
      });

      // 3. Automatic Credit Sync:
      //    Upgrade user's persistent credit tier to PRO PLAN immediately (clearing any free_trial 15-min cap).
      //    If the user already generated a token, credit it directly (and upsert Firestore).
      //    If they have NOT generated a token yet, store credits on their account WITHOUT auto-generating a CP-... token!
      const upgradedCredits = upgradeUserCreditsToPro({
        email: buyerEmail,
        addMinutes: order.durationMinutes,
        addCaptures: order.captureQuota,
      });

      const existingTokenValue = (body.token || order.token || activeToken?.token || "").trim();
      let tokenPayload: (StoredToken & { quota?: ReturnType<typeof buildQuotaSnapshot> }) | undefined;
      let quota: ReturnType<typeof buildQuotaSnapshot> | undefined;

      if (existingTokenValue) {
        const creditedAccount = creditPurchasedPlan({
          token: existingTokenValue,
          minutes: order.durationMinutes,
          captures: order.captureQuota,
          label: currentUser?.name || "Candidate Session",
          email: buyerEmail,
          phone: bodyPhone || rzpDetails?.contact || "",
          payerPhone,
          paymentMethod: rzpDetails?.method || "Razorpay",
          razorpayPaymentId: invoice.paymentId,
          paidAmount: rzpDetails?.paidAmount ?? order.amount,
        });
        if (isFirebaseConfigured()) {
          void upsertFirestoreUser(creditedAccount, activeProfile);
        }
        quota = buildQuotaSnapshot(creditedAccount);
        activeToken = {
          token: creditedAccount.token,
          createdAt: creditedAccount.createdAt,
          expiresAt: creditedAccount.expiresAt,
          authenticated: Boolean(
            activeToken?.token.toUpperCase() === creditedAccount.token.toUpperCase() &&
              activeToken.authenticated
          ),
          sessionActive: Boolean(
            activeToken?.token.toUpperCase() === creditedAccount.token.toUpperCase() &&
              activeToken.sessionActive
          ),
        };
        tokenPayload = { ...activeToken, quota };
        broadcastEvent({
          type: "quota_updated",
          tokenValue: creditedAccount.token,
          quota,
        });
      } else {
        const prev = userPendingCredits.get(buyerEmail);
        userPendingCredits.set(buyerEmail, {
          minutes: (prev?.minutes ?? 0) + order.durationMinutes,
          captures: (prev?.captures ?? 0) + order.captureQuota,
          planType: "Pro Plan",
          paymentStatus: "Paid",
        });
      }

      res.json({
        ok: true,
        verified: true,
        token: tokenPayload,
        quota,
        credits: upgradedCredits,
        pendingCredits: userPendingCredits.get(buyerEmail) ?? null,
        invoice,
        invoices: listBillingInvoices(),
        couponRedemption,
        renewalCredited: renewalResult.credited,
        renewalCommissionInr: renewalResult.commissionInr,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not verify Razorpay payment.";
      console.error("[/api/razorpay/verify-payment]", message);
      res.status(500).json({ ok: false, error: message });
    }
  });

  // Persistent DSA Coding & Assessment Context Routes
  app.get("/api/dsa/context", (_req, res) => {
    res.json({ ok: true, activeProblemContext });
  });

  app.post("/api/dsa/context/clear", (_req, res) => {
    activeProblemContext = null;
    broadcastEvent({ type: "dsa_problem_cleared" });
    res.json({ ok: true });
  });

  app.post("/api/dsa/analyze", async (req, res) => {
    try {
      const {
        problemText,
        images,
        preferredLanguage,
        answerLanguage,
        role,
        experience,
        source,
        assessmentTypeOverride,
        oaQuestionKindOverride,
      } = req.body as {
        problemText?: string;
        images?: Array<{ data: string; mimeType: string }>;
        preferredLanguage?: string;
        answerLanguage?: string;
        role?: string;
        experience?: string;
        source?: ActiveProblemContext["source"];
        assessmentTypeOverride?: DsaAssessmentType;
        oaQuestionKindOverride?: OaQuestionKind;
      };

      if (
        (!problemText || !problemText.trim()) &&
        (!Array.isArray(images) || images.length === 0)
      ) {
        res.status(400).json({
          error: "Provide either problemText or captured screen images.",
        });
        return;
      }

      const dsaData = await analyzeDsaProblem({
        problemText,
        images,
        preferredLanguage: preferredLanguage || activeProfile.preferredLanguage,
        answerLanguage: answerLanguage || activeProfile.answerLanguage,
        role: role || activeProfile.role,
        experience: experience || activeProfile.experience,
        source: source || "text_simulator",
        assessmentTypeOverride,
        oaQuestionKindOverride,
      });

      activeProblemContext = dsaData.problemContext;
      broadcastEvent({
        type: "dsa_problem_updated",
        activeProblemContext,
      });

      res.json({
        ok: true,
        dsaData,
        activeProblemContext,
        summaryMarkdown: buildDsaAnalysisSummaryMarkdown(dsaData),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "DSA analysis failed.";
      console.error("[/api/dsa/analyze]", message);
      res.status(500).json({ error: message });
    }
  });

  app.post("/api/profile/extract", async (req, res) => {
    try {
      const { fileBase64, mimeType, fileName, kind } = req.body as {
        fileBase64?: string;
        mimeType?: string;
        fileName?: string;
        kind?: "resume" | "jd";
      };

      if (!fileBase64) {
        res.status(400).json({ error: "Missing file content." });
        return;
      }

      const lower = (fileName || "").toLowerCase();
      if (
        mimeType?.startsWith("text/") ||
        lower.endsWith(".txt") ||
        lower.endsWith(".md") ||
        lower.endsWith(".json")
      ) {
        const text = Buffer.from(fileBase64, "base64").toString("utf-8").trim();
        res.json({ ok: true, text });
        return;
      }

      // Extract clean text from PDF / image resumes or JDs via Gemini multimodal
      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: mimeType || "application/pdf",
                data: fileBase64,
              },
            },
            {
              text:
                kind === "jd"
                  ? "Extract all text from this Job Description cleanly as plain structured text (role, responsibilities, required skills, qualifications). Return only the extracted text."
                  : "Extract all text from this candidate Resume cleanly as plain structured text (summary, skills, work experience, projects, achievements, education). Return only the extracted text.",
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingBudget: 0 },
        },
      });

      res.json({ ok: true, text: (response.text || "").trim() });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not extract file text.";
      res.status(500).json({ error: message });
    }
  });

  // Live SSE Event Stream (syncs Dashboard Start Session, Profile updates, and Python loopback audio)
  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.write(
      `data: ${JSON.stringify({
        type: "connected",
        token: null,
        profile: activeProfile,
        activeProblemContext,
        knowledgeEntries,
      })}\n\n`
    );
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
  });

  // Audio Transcription (raw binary audio/wav or base64 JSON; strictly English-locked Deepgram Nova-3 + keyterms -> Groq Whisper -> OpenAI -> Gemini)
  app.post(
    "/api/transcribe",
    express.raw({ type: "audio/*", limit: "15mb" }),
    async (req, res) => {
      try {
        const cleanEnv = (k: string) => {
          const v = (process.env[k] || "").trim().replace(/^['"]|['"]$/g, "");
          return v && !/your_|placeholder/i.test(v) ? v : "";
        };

        let audioBuffer: Buffer;
        let cleanMime = "audio/wav";
        let language: string | undefined;
        let profileCtx: TranscribeProfileContext = {
          role: activeProfile.role,
          experience: activeProfile.experience,
          skills: activeProfile.skills,
          resumeText: activeProfile.resumeText,
          jdText: activeProfile.jdText,
        };

        const reqContentType = String(req.headers["content-type"] || "").toLowerCase();
        if (Buffer.isBuffer(req.body)) {
          audioBuffer = req.body;
          cleanMime = reqContentType.split(";")[0].trim() || "audio/wav";
          language =
            typeof req.query.language === "string"
              ? req.query.language
              : undefined;
          if (typeof req.query.role === "string" && req.query.role.trim()) {
            profileCtx.role = req.query.role.trim();
          }
          if (typeof req.query.skills === "string" && req.query.skills.trim()) {
            profileCtx.skills = req.query.skills.trim();
          }
        } else {
          const {
            audioBase64,
            mimeType,
            language: bodyLang,
            role,
            experience,
            skills,
            resumeText,
            jdText,
          } = (req.body || {}) as {
            audioBase64?: string;
            mimeType?: string;
            language?: string;
            role?: string;
            experience?: string;
            skills?: string;
            resumeText?: string;
            jdText?: string;
          };

          if (!audioBase64) {
            res.status(400).json({ error: "Missing audio payload." });
            return;
          }
          audioBuffer = Buffer.from(audioBase64, "base64");
          cleanMime =
            (mimeType || "audio/wav").split(";")[0].trim() || "audio/wav";
          language = bodyLang;
          profileCtx = {
            role: role || activeProfile.role,
            experience: experience || activeProfile.experience,
            skills: skills || activeProfile.skills,
            resumeText: resumeText || activeProfile.resumeText,
            jdText: jdText || activeProfile.jdText,
          };
        }

        const isValidWav =
          audioBuffer.length >= 44 &&
          audioBuffer.subarray(0, 4).toString("ascii") === "RIFF" &&
          audioBuffer.subarray(8, 12).toString("ascii") === "WAVE";

        // Skip tiny/empty buffers (< 0.4s) cleanly
        if (
          audioBuffer.length < 3200 ||
          (cleanMime === "audio/wav" &&
            (!isValidWav || audioBuffer.length < 44 + 12800))
        ) {
          res.json({ text: "", skipped: true });
          return;
        }

        const dgKey = cleanEnv("DEEPGRAM_API_KEY");
        const groqKey = cleanEnv("GROQ_API_KEY");
        const geminiKey = cleanEnv("GEMINI_API_KEY");
        const errors: string[] = [];

        // Tier 1: Deepgram Nova-3 (strictly English en-IN -> en + dynamic role/skills/resume/JD keyterms)
        if (dgKey) {
          try {
            const { text, language: matchedLang, model: matchedModel } =
              await transcribeWithDeepgramEnglish(
                audioBuffer,
                cleanMime,
                dgKey,
                profileCtx
              );
            res.json({
              text,
              engine: "deepgram",
              model: matchedModel,
              language: matchedLang,
            });
            return;
          } catch (dgErr) {
            const msg = dgErr instanceof Error ? dgErr.message : String(dgErr);
            console.warn("[/api/transcribe] Deepgram failed, falling back:", msg);
            errors.push(msg);
          }
        }

        // Tier 2: Groq Whisper fallback (whisper-large-v3-turbo, locked English + dynamic tech prompt)
        if (groqKey) {
          try {
            const text = await transcribeWithGroqWhisperEnglish(
              audioBuffer,
              cleanMime,
              groqKey,
              profileCtx
            );
            res.json({
              text,
              engine: "groq-whisper",
              model: "whisper-large-v3-turbo",
              language: "en",
            });
            return;
          } catch (groqErr) {
            const msg =
              groqErr instanceof Error ? groqErr.message : String(groqErr);
            console.warn(
              "[/api/transcribe] Groq Whisper failed, falling back:",
              msg
            );
            errors.push(msg);
          }
        }

        // Tier 3: OpenAI Whisper fallback
        const audioBase64Fallback = audioBuffer.toString("base64");
        if (hasOpenAIKey()) {
          try {
            const text = await transcribeWithOpenAI(
              audioBase64Fallback,
              cleanMime,
              language,
              profileCtx
            );
            res.json({ text, engine: "openai", model: "whisper-1" });
            return;
          } catch (oaiErr) {
            const msg =
              oaiErr instanceof Error ? oaiErr.message : String(oaiErr);
            console.warn(
              "[/api/transcribe] OpenAI Whisper failed, falling back:",
              msg
            );
            errors.push(msg);
          }
        }

        // Tier 4: Gemini fallback
        if (geminiKey) {
          const text = await transcribeWithGemini(
            audioBase64Fallback,
            cleanMime,
            language,
            profileCtx
          );
          res.json({ text, engine: "gemini", model: "gemini-3.5-transcribe" });
          return;
        }

        res.status(502).json({
          error:
            errors[errors.length - 1] ||
            "No transcription provider configured (add DEEPGRAM_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY).",
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Audio transcription failed.";
        console.error("[/api/transcribe]", message);
        res.status(500).json({ error: message });
      }
    }
  );

  // Shared 5-second duplicate question trigger suppression (parity with api/answer.ts)
  const DUPLICATE_QUESTION_WINDOW_MS = 5000;
  const recentQuestionTriggers = new Map<string, number>();
  const isDuplicateQuestionWithinWindow = (
    clientKey: string,
    cleanQuestion: string,
    nowMs = Date.now()
  ): boolean => {
    const normalized = cleanQuestion
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!normalized) return false;
    if (recentQuestionTriggers.size > 400) {
      for (const [k, ts] of recentQuestionTriggers.entries()) {
        if (nowMs - ts > DUPLICATE_QUESTION_WINDOW_MS * 2) {
          recentQuestionTriggers.delete(k);
        }
      }
    }
    const dedupKey = `${clientKey}::${normalized}`;
    const prevTs = recentQuestionTriggers.get(dedupKey);
    if (prevTs !== undefined && nowMs - prevTs < DUPLICATE_QUESTION_WINDOW_MS) {
      return true;
    }
    recentQuestionTriggers.set(dedupKey, nowMs);
    return false;
  };

  // Shared sub-second SSE streaming interview answer handler (mounted on both /api/incoming-question and /api/answer)
  const handleStreamingInterviewAnswer = async (
    req: express.Request,
    res: express.Response
  ) => {
    const ip = getClientIp(req);
    const rl = checkRateLimit({ key: `answer:${ip}`, limit: 60, windowMs: 60_000 });
    if (!rl.allowed) {
      appLog("warn", "security", "Answer stream rate limit exceeded", { ip });
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.status(429).json({ error: "Too many requests. Please wait a moment." });
      return;
    }
    const bodyObj = (req.body || {}) as {
      broadcastOnly?: boolean;
      source?: string;
      question?: string;
    };
    if (bodyObj.broadcastOnly && bodyObj.question?.trim()) {
      const cleanedBroadcast = sanitizePhoneticQuestion(
        bodyObj.question.trim(),
        activeProfile
      );
      const broadcastGate = shouldBackendIgnoreTranscript(
        cleanedBroadcast,
        activeProfile
      );
      if (broadcastGate.ignored) {
        res.json({
          ok: true,
          ignored: true,
          reason: broadcastGate.reason,
          deliveredTo: 0,
        });
        return;
      }
      broadcastEvent({
        type: "incoming_question",
        question: cleanedBroadcast,
        source: bodyObj.source || "system-audio",
        timestamp: new Date().toISOString(),
      });
      res.json({ ok: true, deliveredTo: sseClients.size });
      return;
    }

    const {
      token,
      sessionId,
      question,
      role,
      experience,
      skills,
      resumeText,
      jdText,
      answerLanguage,
      answerStyle,
      fastMode,
      dsaModeEnabled,
      preferredLanguage,
      activeProblemContext: reqProblemContext,
      history = [],
      knowledgeEntries: reqKnowledgeEntries,
      force,
    } = req.body as {
      token?: string;
      sessionId?: string;
      question?: string;
      role?: string;
      experience?: string;
      skills?: string;
      resumeText?: string;
      jdText?: string;
      answerLanguage?: string;
      answerStyle?: string;
      fastMode?: boolean;
      dsaModeEnabled?: boolean;
      preferredLanguage?: string;
      activeProblemContext?: ActiveProblemContext | null;
      history?: Array<{ question: string; answer: string }>;
      knowledgeEntries?: MatchableKnowledgeEntry[];
      force?: boolean;
    };

    if (!question || !question.trim()) {
      res.status(400).json({ error: "Question text is required." });
      return;
    }

    const effectiveProfileCtx = {
      role: role || activeProfile.role,
      skills: skills ?? activeProfile.skills,
      resumeText: resumeText ?? activeProfile.resumeText,
      jdText: jdText ?? activeProfile.jdText,
    };
    const rawQuestionTrimmed = question.trim();
    const cleanQuestion = sanitizePhoneticQuestion(
      rawQuestionTrimmed,
      effectiveProfileCtx
    );

    // Fast Second-Layer Question & Intent Gate:
    // Silently ignore casual room chatter, non-questions, and incomplete fragments
    // BEFORE deducting any prompt credit or invoking any LLM.
    const backendGate = shouldBackendIgnoreTranscript(
      cleanQuestion,
      effectiveProfileCtx
    );
    if (backendGate.ignored) {
      res.status(200).json({
        ok: true,
        ignored: true,
        reason: backendGate.reason,
      });
      return;
    }

    const effectiveToken = (token || activeToken?.token || "").trim();
    const headerSessionId = req.headers["x-crackpilot-session-id"];
    const sessionKey =
      (typeof sessionId === "string" && sessionId.trim()) ||
      (typeof headerSessionId === "string" && headerSessionId.trim()) ||
      effectiveToken ||
      ip;
    const dedupClientKey = effectiveToken || sessionKey || ip;
    if (!force && isDuplicateQuestionWithinWindow(dedupClientKey, cleanQuestion)) {
      res.status(200).json({
        ok: true,
        ignored: true,
        duplicate: true,
        reason: "duplicate_within_5s",
      });
      return;
    }
    if (!force) {
      const sessionGuard = checkSessionThrottle(sessionKey, 1200);
      if (!sessionGuard.allowed) {
        res.setHeader("Retry-After", String(sessionGuard.retryAfterSec));
        res.status(429).json({
          error: "Please pause briefly between rapid questions.",
          retryAfterMs: sessionGuard.retryAfterMs,
          throttled: true,
        });
        return;
      }
    }

    // Stage 2 Strict Out-of-Scope Fallback (0 credits deducted, 0 LLM latency):
    // If a longer non-interview household/personal/weather/gossip question reached the backend,
    // immediately stream the exact out-of-scope message without invoking any LLM or deducting quota.
    if (isOffTopicHouseholdQuestion(cleanQuestion, effectiveProfileCtx)) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      res.write(
        `data: ${JSON.stringify({ meta: { engine: "guardrail", model: "interview-scope-guard" } })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({ chunk: OUT_OF_SCOPE_FALLBACK_MESSAGE, text: OUT_OF_SCOPE_FALLBACK_MESSAGE })}\n\n`
      );
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
      return;
    }
    const isDemoAccount = Boolean(
      effectiveToken.toUpperCase().startsWith("DEMO-") && findAgentDemoKey(effectiveToken)
    );
    const useParallelFirestoreGate = Boolean(
      effectiveToken && !isDemoAccount && isFirebaseConfigured()
    );

    if (isDemoAccount) {
      const demoCheck = consumeDemoQuestion(effectiveToken);
      if (!demoCheck.allowed) {
        res.status(429).json({
          error: demoCheck.reason,
          cooldownRemainingSec: demoCheck.cooldownRemainingSec,
          quota: demoCheck.quota,
        });
        return;
      }
      broadcastEvent({
        type: "quota_updated",
        tokenValue: effectiveToken,
        quota: demoCheck.quota,
      });
    } else if (!useParallelFirestoreGate) {
      const quotaCheck = checkQuotaForAction(effectiveToken, "answer");
      if (!quotaCheck.allowed) {
        res.status(403).json({ error: quotaCheck.reason, quota: quotaCheck.quota });
        return;
      }
      if (effectiveToken && quotaCheck.account) {
        const updatedQuota = consumeAccountUsage(effectiveToken, { addPrompts: 1 });
        if (updatedQuota) {
          broadcastEvent({
            type: "quota_updated",
            tokenValue: effectiveToken,
            quota: updatedQuota,
          });
        }
      }
    }

    const startedAt = Date.now();
    const region = (process.env.VERCEL_REGION || "local").trim();
    let firstChunkLogged = false;
    let gateMs: number | null = useParallelFirestoreGate ? null : 0;
    let llmTtftMs: number | null = null;
    let accumulatedAnswer = "";
    let loggedEngine = "ai";
    let loggedModel = "";
    let qaLogged = false;
    let headersOpened = false;
    let quotaAllowed = !useParallelFirestoreGate;
    let quotaDenied = false;
    let clientClosed = false;
    const bufferedEvents: Array<Record<string, unknown>> = [];
    const llmAbortController = new AbortController();

    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        llmAbortController.abort();
      }
    });

    const openSseHeaders = () => {
      if (headersOpened || clientClosed) return;
      headersOpened = true;
      const serverTimingParts = [`region;desc="${region}"`];
      if (gateMs !== null) {
        serverTimingParts.push(`gate;dur=${gateMs}`);
      }
      req.socket?.setNoDelay?.(true);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.setHeader("Content-Encoding", "none");
      res.setHeader("X-Crackpilot-Region", region);
      res.setHeader("Server-Timing", serverTimingParts.join(", "));
      res.flushHeaders();
    };

    if (quotaAllowed) {
      openSseHeaders();
    }

    const writeSsePayload = (payload: Record<string, unknown>) => {
      if (clientClosed || res.writableEnded) return;
      let outboundPayload: Record<string, unknown> = payload;
      const meta = payload.meta as { engine?: string; model?: string } | undefined;
      if (meta?.engine) {
        loggedEngine = String(meta.engine);
      }
      if (meta?.model) {
        loggedModel = String(meta.model);
      }
      if (meta) {
        outboundPayload = {
          ...outboundPayload,
          meta: {
            ...meta,
            region,
            gateMs,
          },
        };
      }
      const piece =
        typeof payload.chunk === "string"
          ? payload.chunk
          : typeof payload.text === "string"
            ? payload.text
            : "";
      if (piece) {
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          llmTtftMs = Date.now() - startedAt;
          appLog("info", "latency", "Live answer first token emitted", {
            latencyMs: llmTtftMs,
            engine: loggedEngine,
          });
          outboundPayload = {
            ...outboundPayload,
            timings: {
              gateMs,
              llmTtftMs,
              region,
              engine: loggedEngine,
              model: loggedModel || undefined,
              httpStatus: 200,
            },
          };
        }
        accumulatedAnswer += piece;
      }
      if (payload.done === true) {
        if (!qaLogged && isFirebaseConfigured()) {
          const finalAnswer = accumulatedAnswer.trim();
          if (finalAnswer) {
            qaLogged = true;
            runInBackground(() =>
              logFirestoreQa({
                token: effectiveToken || "anonymous",
                question: cleanQuestion,
                answer: finalAnswer,
                latencyMs: Date.now() - startedAt,
                engine: loggedEngine,
              })
            );
          }
        }
        outboundPayload = {
          ...outboundPayload,
          timings: {
            gateMs,
            llmTtftMs,
            serverTotalMs: Date.now() - startedAt,
            region,
            engine: loggedEngine,
            model: loggedModel || undefined,
            httpStatus: 200,
          },
        };
      } else if (typeof payload.error === "string") {
        outboundPayload = {
          ...outboundPayload,
          timings: {
            gateMs,
            llmTtftMs,
            serverTotalMs: Date.now() - startedAt,
            region,
            engine: loggedEngine,
            model: loggedModel || undefined,
            httpStatus: 502,
          },
        };
      }
      res.write(`data: ${JSON.stringify(outboundPayload)}\n\n`);
    };

    const quotaGatePromise = useParallelFirestoreGate
      ? prepareFirestoreUsageGate(effectiveToken, "answer").then((gate) => {
          gateMs = Date.now() - startedAt;
          if (!gate.allowed) {
            quotaDenied = true;
            llmAbortController.abort();
            return gate;
          }
          quotaAllowed = true;
          openSseHeaders();
          // Non-blocking background write off the critical SSE response path
          runInBackground(() => gate.commitIncrement());
          broadcastEvent({
            type: "quota_updated",
            tokenValue: effectiveToken,
            quota: gate.quota,
          });
          while (bufferedEvents.length > 0) {
            const next = bufferedEvents.shift();
            if (next) writeSsePayload(next);
          }
          return gate;
        })
      : null;

    const sendEvent = (payload: Record<string, unknown>) => {
      if (quotaDenied || clientClosed) return;
      if (!quotaAllowed) {
        bufferedEvents.push(payload);
        return;
      }
      openSseHeaders();
      writeSsePayload(payload);
    };

    const finishSseResponse = async () => {
      if (quotaGatePromise) {
        const gate = await quotaGatePromise;
        if (!gate.allowed) {
          if (!headersOpened && !clientClosed) {
            res.status(gate.status).json({ error: gate.reason, quota: gate.quota });
          } else if (!res.writableEnded) {
            res.end();
          }
          return;
        }
      }
      if (!res.writableEnded) {
        res.end();
      }
    };

    // Priority 0: Knowledge Engine Custom Q&A Match (exact or paraphrased)
    const serverScopedKnowledge = getScopedKnowledgeEntries(effectiveToken);
    const mergedKnowledgeMap = new Map<string, MatchableKnowledgeEntry>();
    for (const entry of serverScopedKnowledge) {
      mergedKnowledgeMap.set(entry.id, entry);
    }
    if (Array.isArray(reqKnowledgeEntries)) {
      for (const entry of reqKnowledgeEntries) {
        if (entry && typeof entry.id === "string") {
          mergedKnowledgeMap.set(entry.id, entry);
        }
      }
    }
    const knowledgeMatch = matchKnowledgeEntry(
      cleanQuestion,
      Array.from(mergedKnowledgeMap.values())
    );
    if (knowledgeMatch) {
      sendEvent({
        meta: {
          engine: "knowledge",
          model: "knowledge-engine",
          matchedQuestion: knowledgeMatch.entry.question,
          category: knowledgeMatch.entry.category,
          score: Number(knowledgeMatch.score.toFixed(2)),
        },
      });
      sendEvent({
        chunk: knowledgeMatch.entry.answer,
        text: knowledgeMatch.entry.answer,
      });
      sendEvent({ done: true });
      await finishSseResponse();
      return;
    }

    const effectiveDsaMode =
      typeof dsaModeEnabled === "boolean"
        ? dsaModeEnabled
        : activeProfile.dsaModeEnabled;
    const boundProblem =
      reqProblemContext !== undefined ? reqProblemContext : activeProblemContext;
    const effectiveProgLang = normalizeProgrammingLanguage(
      preferredLanguage ||
        boundProblem?.preferredLanguage ||
        activeProfile.preferredLanguage
    );

    const isDsaFollowUp = Boolean(effectiveDsaMode && boundProblem);

    const isCodeReq = !isDsaFollowUp && isCodeCreationRequest(cleanQuestion);

    const systemPrompt = isDsaFollowUp
      ? buildDsaFollowUpSystemPrompt({
          problemContext: boundProblem!,
          preferredLanguage: effectiveProgLang,
          answerLanguage: answerLanguage || activeProfile.answerLanguage,
          role: role || activeProfile.role,
          experience: experience || activeProfile.experience,
        })
      : buildInterviewSystemPrompt({
          role,
          experience,
          skills,
          resumeText,
          jdText,
          answerLanguage,
          answerStyle,
          fastMode: Boolean(fastMode),
          question: cleanQuestion,
        });

    const recentContext =
      Array.isArray(history) && history.length > 0
        ? history
            .slice(-2)
            .map(
              (item, idx) =>
                `Previous Q${idx + 1}: ${item.question}\nPrevious A${idx + 1}: ${item.answer.slice(0, 220)}`
            )
            .join("\n\n")
        : "";

    const isComparisonReq = !isDsaFollowUp && !isCodeReq && isComparisonQuestion(cleanQuestion);
    const isThreeWayComparisonReq =
      isComparisonReq && isThreeWayComparisonQuestion(cleanQuestion);
    const explicitLang = !isDsaFollowUp ? detectExplicitRequestedLanguage(cleanQuestion) : null;
    const langConstraintHint = explicitLang
      ? ` ${explicitLang.directive} Use \`\`\`${explicitLang.fenceTag} for the code block.`
      : "";

    const isDetailedStyle =
      !fastMode &&
      normalizeAnswerStyle(answerStyle || activeProfile.answerStyle) ===
        "Detailed Explanation (In-Depth Human Answer)";
    const comparisonFormatInstruction = isThreeWayComparisonReq
      ? `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers). Silently understand any minor speech-to-text slip from context without mentioning it, and contrast all three directly in 2 to 3 easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"`
      : `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers). Silently understand any minor speech-to-text slip from context without mentioning it, and explain the practical difference in 2 to 3 easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"`;

    const standardFormatInstruction = isDetailedStyle
      ? `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers like "Great question" or "In today's fast-paced world"). Silently understand any minor speech-to-text slip from context without mentioning it, and answer in 3 crisp, natural spoken sentences grounded in the saved profile when available. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"${langConstraintHint}`
      : `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers like "Great question", "Certainly", or "In today's fast-paced world"). Silently understand any minor speech-to-text slip from context without mentioning it, and answer in 2 to 3 crisp, easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"${langConstraintHint}`;

    const userPrompt = isDsaFollowUp
      ? recentContext
        ? `Recent coding discussion:\n${recentContext}\n\nInterviewer's live follow-up question on the current problem (${boundProblem!.title}):\n"${cleanQuestion}"\n\nAnswer directly in first-person candidate voice ("I", "I use" — NEVER "you can use") with natural spoken guidance, updated ${effectiveProgLang} code, and updated Time/Space complexity.`
        : `Interviewer's live follow-up question on the current problem (${boundProblem!.title}):\n"${cleanQuestion}"\n\nAnswer directly in first-person candidate voice ("I", "I use" — NEVER "you can use") with natural spoken guidance, updated ${effectiveProgLang} code, and updated Time/Space complexity.`
      : isCodeReq
        ? recentContext
          ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\nRespond strictly in first-person candidate voice ("I", "I use", "I implement" — NEVER "you can use" or "you should") in two parts: (1) 2 short natural spoken sentences explaining how I implement it (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
          : `Question:\n"${cleanQuestion}"\n\nRespond strictly in first-person candidate voice ("I", "I use", "I implement" — NEVER "you can use" or "you should") in two parts: (1) 2 short natural spoken sentences explaining how I implement it (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
        : isComparisonReq
          ? recentContext
            ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
            : `Question:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
          : recentContext
            ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`
            : `Question:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`;

    const targetMaxTokens =
      isCodeReq || isDsaFollowUp ? 900 : HUMAN_STYLE_MAX_TOKENS;

    const isCacheableGeneralQuestion = !isPersonalOrUncacheableQuestion(cleanQuestion, {
      hasImage: false,
      useDsaFollowUp: isDsaFollowUp,
      hasHistory: recentContext.length > 0,
    });
    const semanticCacheKey = isCacheableGeneralQuestion
      ? buildSemanticAnswerCacheKey({
          question: cleanQuestion,
          role: role || activeProfile.role,
          answerStyle: answerStyle || activeProfile.answerStyle,
          answerLanguage: answerLanguage || activeProfile.answerLanguage,
          fastMode: Boolean(fastMode),
        })
      : "";

    if (semanticCacheKey && !quotaDenied) {
      const cached = getCachedInterviewAnswer(semanticCacheKey);
      if (cached) {
        replayCachedAnswerAsSse(cached, sendEvent);
        await finishSseResponse();
        return;
      }
    }

    const anthropicPool = getAnthropicKeyPool();
    const groqPool = getGroqKeyPool();
    const openaiPool = getOpenAIKeyPool();
    const geminiPool = getGeminiKeyPool();

    const runUpstreamPipeline = async (emit: {
      onMeta: (meta: { engine: string; model: string }) => void;
      onDelta: (chunk: string) => void;
      signal: AbortSignal;
    }): Promise<{ engine: string; model: string }> => {
      let producedAny = false;
      let resolvedEngine = "ai";
      let resolvedModel = "";

      // Pipeline A (Priority 1 - Primary Engine): Anthropic Claude Messages API
      // Instant <50ms failover into Groq if HTTP 400/401/404/429/5xx or >2500ms first-token latency.
      if (anthropicPool.hasKeys() && !emit.signal.aborted) {
        try {
          const { model, emittedChars } = await streamAnthropicChatCompletion({
            systemPrompt,
            userPrompt,
            temperature: HUMAN_STYLE_TEMPERATURE,
            maxTokens: targetMaxTokens,
            firstTokenTimeoutMs: ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS,
            signal: emit.signal,
            onMeta: (m) => {
              resolvedEngine = "anthropic";
              resolvedModel = m;
              emit.onMeta({ engine: "anthropic", model: m });
            },
            onDelta: (delta) => {
              producedAny = true;
              emit.onDelta(delta);
            },
          });
          if (emittedChars > 0) {
            return { engine: "anthropic", model };
          }
        } catch (anthropicErr) {
          if (emit.signal.aborted) throw anthropicErr;
          console.warn(
            "[/api/answer] Anthropic primary failed, failing over immediately to Groq:",
            anthropicErr instanceof Error ? anthropicErr.message : String(anthropicErr)
          );
          if (producedAny) {
            return { engine: resolvedEngine, model: resolvedModel };
          }
        }
      }

      // Pipeline B (Priority 2 - Instant Seamless Fallback): Groq (openai/gpt-oss-120b / llama-3.3-70b-versatile)
      if (groqPool.hasKeys() && !emit.signal.aborted) {
        try {
          const { model, emittedChars } = await streamGroqChatCompletion({
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            temperature: HUMAN_STYLE_TEMPERATURE,
            topP: 0.9,
            frequencyPenalty: 0.25,
            presencePenalty: 0.15,
            maxTokens: targetMaxTokens,
            preferFastModel: false,
            signal: emit.signal,
            onMeta: (m) => {
              resolvedEngine = "groq";
              resolvedModel = m;
              emit.onMeta({ engine: "groq", model: m });
            },
            onDelta: (delta) => {
              producedAny = true;
              emit.onDelta(delta);
            },
          });
          if (emittedChars > 0) {
            return { engine: "groq", model };
          }
        } catch (groqErr) {
          if (emit.signal.aborted) throw groqErr;
          console.warn(
            "[/api/answer] Groq pool failed, silently falling back to next provider:",
            groqErr instanceof Error ? groqErr.message : String(groqErr)
          );
          if (producedAny) {
            return { engine: resolvedEngine, model: resolvedModel };
          }
        }
      }

      // Priority 2: OpenAI multi-key pool
      if (openaiPool.hasKeys() && !emit.signal.aborted) {
        const openaiKeys = openaiPool.getOrderedKeys().slice(0, 4);
        for (let idx = 0; idx < openaiKeys.length; idx++) {
          const keyEntry = openaiKeys[idx];
          try {
            const connectController = new AbortController();
            let timedOut = false;
            const timer = setTimeout(() => {
              timedOut = true;
              connectController.abort();
            }, 3500);
            const onAbort = () => connectController.abort();
            emit.signal.addEventListener("abort", onAbort, { once: true });

            let openaiRes: Response;
            try {
              openaiRes = await fetch("https://api.openai.com/v1/chat/completions", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${keyEntry.key}`,
                  Connection: "keep-alive",
                },
                signal: connectController.signal,
                body: JSON.stringify({
                  model: "gpt-4o-mini",
                  stream: true,
                  temperature: HUMAN_STYLE_TEMPERATURE,
                  top_p: 0.9,
                  frequency_penalty: 0.35,
                  presence_penalty: 0.2,
                  max_tokens: targetMaxTokens,
                  messages: [
                    { role: "system", content: systemPrompt },
                    { role: "user", content: userPrompt },
                  ],
                }),
              });
            } finally {
              clearTimeout(timer);
              emit.signal.removeEventListener("abort", onAbort);
            }

            if (!openaiRes.ok || !openaiRes.body) {
              const errText = await openaiRes.text().catch(() => "");
              const err = new Error(
                `OpenAI ${keyEntry.id} Chat error (${openaiRes.status}): ${errText.slice(0, 140)}`
              );
              if (isRetryableUpstreamError(err, openaiRes.status)) {
                openaiPool.markUnhealthy(keyEntry.key, `http_${openaiRes.status}`, 15_000);
                if (idx + 1 < openaiKeys.length) continue;
              }
              throw err;
            }

            openaiPool.markHealthy(keyEntry.key);
            const reader = openaiRes.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let metaSent = false;
            let emittedChars = 0;
            const openaiQuoteStripper = createQuoteStripEmitter((cleanText) => {
              if (!metaSent) {
                metaSent = true;
                resolvedEngine = "openai";
                resolvedModel = "gpt-4o-mini";
                emit.onMeta({ engine: "openai", model: "gpt-4o-mini" });
              }
              emittedChars += cleanText.length;
              producedAny = true;
              emit.onDelta(cleanText);
            });

            while (true) {
              if (emit.signal.aborted) {
                try {
                  await reader.cancel();
                } catch {}
                throw new DOMException("Aborted", "AbortError");
              }
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() || "";
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("data:")) continue;
                const dataStr = trimmed.slice(5).trim();
                if (dataStr === "[DONE]") continue;
                try {
                  const parsed = JSON.parse(dataStr) as {
                    choices?: Array<{ delta?: { content?: string } }>;
                  };
                  const delta = parsed.choices?.[0]?.delta?.content;
                  if (delta) {
                    openaiQuoteStripper.push(delta);
                  }
                } catch {
                  // Ignore incomplete fragments
                }
              }
            }

            openaiQuoteStripper.flush();
            if (emittedChars > 0) {
              return { engine: "openai", model: "gpt-4o-mini" };
            }
          } catch (openaiErr) {
            if (emit.signal.aborted && !producedAny) throw openaiErr;
            console.warn(
              "[/api/answer] OpenAI failed, silently falling back to Gemini:",
              openaiErr instanceof Error ? openaiErr.message : String(openaiErr)
            );
            if (producedAny) {
              return { engine: resolvedEngine, model: resolvedModel };
            }
            if (idx + 1 < openaiKeys.length) continue;
          }
        }
      }

      // Pipeline B (Mandatory Silent Fallback): Gemini multi-key pool
      if (geminiPool.hasKeys() && !emit.signal.aborted) {
        try {
          const { model, stream } = await generateContentStreamResilient({
            contents: userPrompt,
            config: {
              systemInstruction: systemPrompt,
              temperature: HUMAN_STYLE_TEMPERATURE,
              topP: 0.9,
              maxOutputTokens: targetMaxTokens,
              thinkingConfig: { thinkingBudget: 0 },
            },
          });
          resolvedEngine = "gemini";
          resolvedModel = model;
          emit.onMeta({ engine: "gemini", model });
          const geminiQuoteStripper = createQuoteStripEmitter((cleanText) => {
            producedAny = true;
            emit.onDelta(cleanText);
          });

          for await (const chunk of stream) {
            if (emit.signal.aborted) break;
            if (chunk.text) {
              geminiQuoteStripper.push(chunk.text);
            }
          }
          geminiQuoteStripper.flush();
          if (producedAny) {
            return { engine: "gemini", model };
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Failed to generate answer.";
          console.error("[/api/answer] All answer providers failed:", message);
        }
      }

      if (producedAny) {
        return { engine: resolvedEngine, model: resolvedModel };
      }

      throw new Error(
        "AI answer service is temporarily unavailable. Please verify your ANTHROPIC_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY and try again."
      );
    };

    let streamedAnyChunk = false;

    try {
      if (semanticCacheKey) {
        const coalescedResult = await answerStreamCoalescer.subscribeOrRun(
          semanticCacheKey,
          runUpstreamPipeline,
          {
            signal: llmAbortController.signal,
            onMeta: (meta) => sendEvent({ meta }),
            onDelta: (delta) => {
              streamedAnyChunk = true;
              sendEvent({ chunk: delta, text: delta });
            },
          }
        );

        if (
          !coalescedResult.coalesced &&
          coalescedResult.answer.trim().length > 16 &&
          coalescedResult.answer.trim() !== OUT_OF_SCOPE_FALLBACK_MESSAGE
        ) {
          setCachedInterviewAnswer(semanticCacheKey, {
            answer: coalescedResult.answer,
            engine: coalescedResult.engine,
            model: coalescedResult.model,
          });
        }
      } else {
        await runUpstreamPipeline({
          signal: llmAbortController.signal,
          onMeta: (meta) => sendEvent({ meta }),
          onDelta: (delta) => {
            streamedAnyChunk = true;
            sendEvent({ chunk: delta, text: delta });
          },
        });
      }

      if (quotaDenied || clientClosed) {
        await finishSseResponse();
        return;
      }

      sendEvent({ done: true });
      await finishSseResponse();
    } catch (err) {
      if (quotaDenied || clientClosed || (err instanceof Error && err.name === "AbortError")) {
        await finishSseResponse();
        return;
      }
      if (streamedAnyChunk) {
        sendEvent({ done: true });
        await finishSseResponse();
        return;
      }
      sendEvent({
        error:
          err instanceof Error
            ? err.message
            : "AI answer service is temporarily unavailable. Please try again.",
      });
      await finishSseResponse();
    }
  };

  app.post("/api/answer", handleStreamingInterviewAnswer);
  app.post("/api/incoming-question", handleStreamingInterviewAnswer);
  app.get("/api/incoming-question", async (_req, res) => {
    const anthropicPool = getAnthropicKeyPool();
    const groqPool = getGroqKeyPool();
    if (groqPool.hasKeys()) {
      await warmGroqConnection();
    }
    res.json({
      ok: true,
      endpoint: "/api/incoming-question",
      streaming: true,
      ready: true,
      primaryEngine: anthropicPool.hasKeys() ? "anthropic" : "groq",
      warmed: anthropicPool.hasKeys() || groqPool.hasKeys(),
      anthropicKeys: anthropicPool.size(),
      poolKeys: groqPool.size(),
    });
  });

  // Live Deepgram WebSocket token / proxy discovery with dynamic role/skills/resume/JD keyterm boosting
  const handleDeepgramToken: express.RequestHandler = async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const deepgramPool = getDeepgramKeyPool();
    if (!deepgramPool.hasKeys()) {
      res.json({ ok: false, mode: "fallback", reason: "DEEPGRAM_API_KEY not configured" });
      return;
    }

    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      role?: string;
      skills?: string;
      resumeText?: string;
      jdText?: string;
    };
    const profileCtx: SttProfileContext = {
      role:
        (typeof body.role === "string" && body.role.trim()) ||
        (typeof req.query.role === "string" && req.query.role.trim()) ||
        activeProfile.role,
      skills:
        (typeof body.skills === "string" && body.skills.trim()) ||
        (typeof req.query.skills === "string" && req.query.skills.trim()) ||
        activeProfile.skills,
      resumeText:
        (typeof body.resumeText === "string" && body.resumeText.trim()) ||
        activeProfile.resumeText,
      jdText:
        (typeof body.jdText === "string" && body.jdText.trim()) ||
        activeProfile.jdText,
    };

    const keyterms = extractDynamicTechKeyterms(profileCtx);
    const wsUrl = buildDeepgramLiveWsUrl("en", true, profileCtx);
    const fallbackWsUrl = buildDeepgramLiveWsUrl("en", false, profileCtx);

    const orderedKeys = deepgramPool.getOrderedKeys();
    let grant: { accessToken: string; expiresIn: number } | null = null;
    for (const entry of orderedKeys.slice(0, 4)) {
      grant = await requestDeepgramShortLivedToken(entry.key, 60);
      if (grant) {
        deepgramPool.markHealthy(entry.key);
        break;
      }
    }
    if (grant) {
      res.json({
        ok: true,
        mode: "bearer",
        token: grant.accessToken,
        expiresIn: grant.expiresIn,
        wsUrl,
        fallbackWsUrl,
        keytermCount: keyterms.length,
        keyterms: keyterms.slice(0, 30),
      });
      return;
    }
    // Express server supports native /ws/deepgram proxy even when key lacks /v1/auth/grant scope
    res.json({
      ok: true,
      mode: "proxy",
      wsPath: "/ws/deepgram",
      wsUrl,
      fallbackWsUrl,
      keytermCount: keyterms.length,
      keyterms: keyterms.slice(0, 30),
    });
  };
  app.get("/api/deepgram-token", handleDeepgramToken);
  app.post("/api/deepgram-token", handleDeepgramToken);

  // Screen & Chat Box Capture Solver (supports both standard mode & DSA Coding / OA Teleprompter)
  app.post("/api/analyze-screen", async (req, res) => {
    const {
      token,
      imageBase64,
      mimeType = "image/jpeg",
      role,
      answerLanguage,
      answerStyle,
      dsaModeEnabled,
      preferredLanguage,
      source = "alt_s",
    } = req.body as {
      token?: string;
      imageBase64?: string;
      mimeType?: string;
      role?: string;
      answerLanguage?: string;
      answerStyle?: string;
      dsaModeEnabled?: boolean;
      preferredLanguage?: string;
      source?: ActiveProblemContext["source"];
    };

    if (!imageBase64) {
      res.status(400).json({ error: "Missing imageBase64 payload." });
      return;
    }

    const effectiveToken = (token || activeToken?.token || "").trim();
    if (effectiveToken.toUpperCase().startsWith("DEMO-") && findAgentDemoKey(effectiveToken)) {
      const demoCap = consumeDemoCapture(effectiveToken);
      if (!demoCap.allowed) {
        res.status(403).json({ error: demoCap.reason, quota: demoCap.quota });
        return;
      }
      broadcastEvent({
        type: "quota_updated",
        tokenValue: effectiveToken,
        quota: demoCap.quota,
      });
    } else if (effectiveToken && isFirebaseConfigured()) {
      const fbCap = await checkAndIncrementFirestoreUsage(effectiveToken, "capture");
      if (!fbCap.allowed) {
        res.status(fbCap.status).json({ error: fbCap.reason, quota: fbCap.quota });
        return;
      }
      broadcastEvent({
        type: "quota_updated",
        tokenValue: effectiveToken,
        quota: fbCap.quota,
      });
    } else {
      const quotaCheck = checkQuotaForAction(effectiveToken, "capture");
      if (!quotaCheck.allowed) {
        res.status(403).json({ error: quotaCheck.reason, quota: quotaCheck.quota });
        return;
      }
      if (effectiveToken && quotaCheck.account) {
        const updatedQuota = consumeAccountUsage(effectiveToken, {
          addCaptures: 1,
        });
        if (updatedQuota) {
          broadcastEvent({
            type: "quota_updated",
            tokenValue: effectiveToken,
            quota: updatedQuota,
          });
        }
      }
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");

    const screenStartedAt = Date.now();
    let screenAnswer = "";
    let screenEngine = "vision";
    let screenLogged = false;

    const sendEvent = (payload: Record<string, unknown>) => {
      const meta = payload.meta as { engine?: string } | undefined;
      if (meta?.engine) {
        screenEngine = String(meta.engine);
      }
      const piece =
        typeof payload.chunk === "string"
          ? payload.chunk
          : typeof payload.text === "string"
            ? payload.text
            : "";
      if (piece) {
        screenAnswer += piece;
      }
      if (payload.done === true && !screenLogged && isFirebaseConfigured()) {
        const finalAnswer = screenAnswer.trim();
        if (finalAnswer) {
          screenLogged = true;
          void logFirestoreQa({
            token: effectiveToken || "anonymous",
            question: "[Screen Capture]",
            answer: finalAnswer,
            latencyMs: Date.now() - screenStartedAt,
            engine: screenEngine,
          });
        }
      }
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const effectiveDsaMode =
      typeof dsaModeEnabled === "boolean"
        ? dsaModeEnabled
        : activeProfile.dsaModeEnabled;

    if (effectiveDsaMode) {
      try {
        sendEvent({ meta: { engine: "gemini", model: "gemini-2.5-flash (DSA Mode)" } });
        const dsaData = await analyzeDsaProblem({
          images: [{ data: imageBase64, mimeType }],
          preferredLanguage: preferredLanguage || activeProfile.preferredLanguage,
          answerLanguage: answerLanguage || activeProfile.answerLanguage,
          role: role || activeProfile.role,
          experience: activeProfile.experience,
          source,
        });
        activeProblemContext = dsaData.problemContext;
        broadcastEvent({
          type: "dsa_problem_updated",
          activeProblemContext,
        });
        sendEvent({
          dsaData,
          chunk: buildDsaAnalysisSummaryMarkdown(dsaData),
        });
        sendEvent({ done: true });
        res.end();
        return;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "DSA screen analysis failed.";
        console.error("[/api/analyze-screen DSA]", message);
        sendEvent({ error: message });
        res.end();
        return;
      }
    }

    try {
      await streamScreenVisionSSE({
        image: {
          base64: imageBase64,
          mimeType,
          dataUrl: `data:${mimeType};base64,${imageBase64}`,
        },
        answerLanguage: answerLanguage || activeProfile.answerLanguage,
        sendEvent,
      });
      res.end();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Screen analysis failed.";
      console.error("[/api/analyze-screen]", message);
      sendEvent({ error: message });
      res.end();
    }
  });

  // Multi-frame 4s–10s Video Page Scanner (supports standard mode & DSA Coding / OA Teleprompter)
  app.post("/api/analyze-video", async (req, res) => {
    const {
      token,
      frames = [],
      mimeType = "image/jpeg",
      durationSec = 4,
      role,
      answerLanguage,
      answerStyle,
      dsaModeEnabled,
      preferredLanguage,
    } = req.body as {
      token?: string;
      frames?: string[];
      mimeType?: string;
      durationSec?: number;
      role?: string;
      answerLanguage?: string;
      answerStyle?: string;
      dsaModeEnabled?: boolean;
      preferredLanguage?: string;
    };

    if (!Array.isArray(frames) || frames.length === 0) {
      res.status(400).json({ error: "No video frames captured." });
      return;
    }

    const effectiveToken = (token || activeToken?.token || "").trim();
    if (effectiveToken.toUpperCase().startsWith("DEMO-") && findAgentDemoKey(effectiveToken)) {
      const demoCap = consumeDemoCapture(effectiveToken);
      if (!demoCap.allowed) {
        res.status(403).json({ error: demoCap.reason, quota: demoCap.quota });
        return;
      }
      broadcastEvent({
        type: "quota_updated",
        tokenValue: effectiveToken,
        quota: demoCap.quota,
      });
    } else if (effectiveToken && isFirebaseConfigured()) {
      const fbCap = await checkAndIncrementFirestoreUsage(effectiveToken, "capture");
      if (!fbCap.allowed) {
        res.status(fbCap.status).json({ error: fbCap.reason, quota: fbCap.quota });
        return;
      }
      broadcastEvent({
        type: "quota_updated",
        tokenValue: effectiveToken,
        quota: fbCap.quota,
      });
    } else {
      const quotaCheck = checkQuotaForAction(effectiveToken, "capture");
      if (!quotaCheck.allowed) {
        res.status(403).json({ error: quotaCheck.reason, quota: quotaCheck.quota });
        return;
      }
      if (effectiveToken && quotaCheck.account) {
        const updatedQuota = consumeAccountUsage(effectiveToken, {
          addCaptures: 1,
        });
        if (updatedQuota) {
          broadcastEvent({
            type: "quota_updated",
            tokenValue: effectiveToken,
            quota: updatedQuota,
          });
        }
      }
    }

    const boundedFrames = frames.slice(0, 8);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");

    const videoStartedAt = Date.now();
    let videoAnswer = "";
    let videoEngine = "video-vision";
    let videoLogged = false;

    const sendEvent = (payload: Record<string, unknown>) => {
      const meta = payload.meta as { engine?: string } | undefined;
      if (meta?.engine) {
        videoEngine = String(meta.engine);
      }
      const piece =
        typeof payload.chunk === "string"
          ? payload.chunk
          : typeof payload.text === "string"
            ? payload.text
            : "";
      if (piece) {
        videoAnswer += piece;
      }
      if (payload.done === true && !videoLogged && isFirebaseConfigured()) {
        const finalAnswer = videoAnswer.trim();
        if (finalAnswer) {
          videoLogged = true;
          void logFirestoreQa({
            token: effectiveToken || "anonymous",
            question: "[Video Screen Scan]",
            answer: finalAnswer,
            latencyMs: Date.now() - videoStartedAt,
            engine: videoEngine,
          });
        }
      }
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const effectiveDsaMode =
      typeof dsaModeEnabled === "boolean"
        ? dsaModeEnabled
        : activeProfile.dsaModeEnabled;

    if (effectiveDsaMode) {
      try {
        sendEvent({ meta: { engine: "gemini", model: "gemini-2.5-flash (DSA Video)" } });
        const dsaData = await analyzeDsaProblem({
          images: boundedFrames.map((data) => ({ data, mimeType })),
          preferredLanguage: preferredLanguage || activeProfile.preferredLanguage,
          answerLanguage: answerLanguage || activeProfile.answerLanguage,
          role: role || activeProfile.role,
          experience: activeProfile.experience,
          source: "alt_v",
        });
        activeProblemContext = dsaData.problemContext;
        broadcastEvent({
          type: "dsa_problem_updated",
          activeProblemContext,
        });
        sendEvent({
          dsaData,
          chunk: buildDsaAnalysisSummaryMarkdown(dsaData),
        });
        sendEvent({ done: true });
        res.end();
        return;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "DSA video analysis failed.";
        console.error("[/api/analyze-video DSA]", message);
        sendEvent({ error: message });
        res.end();
        return;
      }
    }

    const systemPrompt = buildInterviewSystemPrompt({
      role,
      answerLanguage,
      answerStyle,
    });

    const userInstruction = `These ${boundedFrames.length} sequential frames were recorded over a ${durationSec}-second screen video scan of a webpage/chat. Inspect ALL frames, deduplicate overlapping content, identify every distinct question visible across the page, and provide clear, natural human-spoken answers in order.`;

    try {
      if (hasOpenAIKey()) {
        sendEvent({ meta: { engine: "openai", model: "gpt-4o-mini" } });
        const contentParts = [
          { type: "text", text: userInstruction },
          ...boundedFrames.map((b64) => ({
            type: "image_url",
            image_url: { url: `data:${mimeType};base64,${b64}` },
          })),
        ];
        const openaiRes = await fetch(
          "https://api.openai.com/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            },
            body: JSON.stringify({
              model: "gpt-4o-mini",
              stream: true,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: contentParts },
              ],
            }),
          }
        );
        if (!openaiRes.ok || !openaiRes.body) {
          const errText = await openaiRes.text();
          throw new Error(`OpenAI Video Scan error (${openaiRes.status}): ${errText}`);
        }
        const reader = openaiRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === "[DONE]") continue;
            try {
              const parsed = JSON.parse(dataStr) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) sendEvent({ chunk: delta });
            } catch {
              // Ignore partial chunks
            }
          }
        }
        sendEvent({ done: true });
        res.end();
        return;
      }

      const { model, stream } = await generateContentStreamResilient({
        contents: {
          parts: [
            ...boundedFrames.map((b64) => ({
              inlineData: { mimeType, data: b64 },
            })),
            { text: userInstruction },
          ],
        },
        config: {
          systemInstruction: systemPrompt,
          temperature: HUMAN_STYLE_TEMPERATURE,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      sendEvent({ meta: { engine: "gemini", model } });

      const videoCleaner = createHumanResponseStreamCleaner((cleanText) => {
        sendEvent({ chunk: cleanText });
      });
      for await (const chunk of stream) {
        if (chunk.text) videoCleaner.push(chunk.text);
      }
      videoCleaner.flush();
      sendEvent({ done: true });
      res.end();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Video page scan failed.";
      console.error("[/api/analyze-video]", message);
      sendEvent({ error: message });
      res.end();
    }
  });

  // Native 64-bit Windows Crackpilot-Setup.exe Download (dynamically patched with live app origin)
  app.get("/api/download/crackpilot.exe", (req, res) => {
    const candidates = [
      path.resolve(__dirname, "public/downloads/Crackpilot-Setup.exe"),
      path.resolve(__dirname, "dist/downloads/Crackpilot-Setup.exe"),
    ];
    const exePath = candidates.find((p) => fs.existsSync(p));
    if (!exePath) {
      res.status(404).json({ error: "Crackpilot-Setup.exe not found on server." });
      return;
    }

    const raw = Buffer.from(fs.readFileSync(exePath));
    const marker = Buffer.from("CRACKPILOT_URL_SLOT_BEGIN_", "ascii");
    const slotOffset = raw.indexOf(marker);

    if (slotOffset !== -1) {
      const forwardedProto = (req.headers["x-forwarded-proto"] as string | undefined)
        ?.split(",")[0]
        ?.trim();
      const proto = forwardedProto || req.protocol || "https";
      const host = req.get("host");
      const baseOrigin = host
        ? `${proto}://${host}`
        : (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
      const targetUrl = `${baseOrigin}/?mode=software`;

      const valueStart = slotOffset + marker.length;
      const maxLen = 255 - marker.length;
      const clipped = targetUrl.slice(0, maxLen);
      raw.fill("_".charCodeAt(0), valueStart, valueStart + maxLen);
      raw.write(clipped, valueStart, "ascii");
    }

    res.setHeader("Content-Type", "application/vnd.microsoft.portable-executable");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="Crackpilot-Setup.exe"'
    );
    res.setHeader("Cache-Control", "no-store");
    res.send(raw);
  });

  // Live Pipeline & API Health Smoke Diagnostics (Express + Vercel parity)
  app.get(["/api/diagnostics", "/api/diagnostics/smoke"], async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const report = await runLivePipelineSmokeDiagnostics();
      res.json(report);
    } catch (err) {
      res.status(500).json({
        ok: false,
        testedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : "Failed to run pipeline diagnostics",
      });
    }
  });

  // Admin-Only Structured Runtime Logs & API Latency Diagnostics
  app.get("/api/logs", requireAdminAuth, (req, res) => {
    const category = String(req.query.category || "all");
    const level = String(req.query.level || "all");
    const limit = Number(req.query.limit || 100);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      latency: getLatencySummary(),
      logs: getRecentLogs({ category, level, limit }),
    });
  });

  app.get("/api/logs/latency", requireAdminAuth, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      ...getLatencySummary(),
    });
  });

  // Developer export: admin-authenticated source archive export
  app.get("/api/export-github-update.zip", requireAdminAuth, (_req, res) => {
    const zipPath = path.resolve(__dirname, "public", "crackpilot-github-update.zip");
    if (!fs.existsSync(zipPath)) {
      res.status(404).json({ error: "Update archive not found." });
      return;
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="crackpilot-github-update.zip"'
    );
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(zipPath);
  });

  // =========================================================================
  // Session Reviews, Demo Bookings, Account Deletion & Admin Moderation
  // (Express + Vercel parity)
  // =========================================================================
  app.get("/api/reviews", async (req, res) => {
    if (String(req.query.public || "") === "true") {
      try {
        const payload = await listPublicHomepageReviews();
        res.setHeader(
          "Cache-Control",
          "public, max-age=30, stale-while-revalidate=60"
        );
        res.json({ ok: true, ...payload });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to load reviews.",
        });
      }
      return;
    }

    const caller = await resolveAuthenticatedCaller(req);
    if (!caller) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    try {
      const reviews = await listUserReviews(caller.uid, caller.email);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, reviews });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to load your reviews.",
      });
    }
  });

  app.post("/api/reviews", async (req, res) => {
    const caller = await resolveAuthenticatedCaller(req);
    if (!caller) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    try {
      const result = await createSessionReview(
        caller,
        (req.body || {}) as Record<string, unknown>
      );
      if (!result.ok) {
        res.status(result.status).json({ ok: false, error: result.error });
        return;
      }
      res.status(201).json({ ok: true, review: result.review });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to submit review.",
      });
    }
  });

  app.get("/api/demo-bookings", async (req, res) => {
    const caller = await resolveAuthenticatedCaller(req);
    if (!caller) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    try {
      const bookings = await listUserDemoBookings(caller.uid, caller.email);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, bookings });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to load demo bookings.",
      });
    }
  });

  app.post("/api/demo-bookings", async (req, res) => {
    const caller = await resolveAuthenticatedCaller(req);
    if (!caller) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    try {
      const result = await createDemoBooking(
        caller,
        (req.body || {}) as Record<string, unknown>
      );
      if (!result.ok) {
        res.status(result.status).json({ ok: false, error: result.error });
        return;
      }
      res.status(201).json({ ok: true, booking: result.booking });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to schedule demo.",
      });
    }
  });

  const handleExpressAccountDelete = async (
    req: express.Request,
    res: express.Response
  ) => {
    const caller = await resolveAuthenticatedCaller(req);
    if (!caller) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return;
    }
    const confirmation = String(
      (req.body as { confirmation?: string } | undefined)?.confirmation || ""
    ).trim();
    if (confirmation !== "DELETE") {
      res.status(400).json({
        ok: false,
        error:
          'Please type "DELETE" exactly to confirm permanent account deletion.',
      });
      return;
    }
    try {
      const result = await cascadeDeleteUserAccount(caller);
      const isHttps =
        req.secure ||
        String(req.headers["x-forwarded-proto"] || "")
          .toLowerCase()
          .includes("https");
      res.setHeader("Set-Cookie", buildWorkspaceClearCookieHeader(isHttps));
      res.json({ ok: true, deleted: true, ...result });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to delete your account.",
      });
    }
  };
  app.post("/api/account/delete", handleExpressAccountDelete);
  app.delete("/api/account/delete", handleExpressAccountDelete);

  app.get("/api/admin/reviews", requireAdminAuth, async (_req, res) => {
    try {
      const reviews = await listAllReviewsForAdmin();
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, reviews });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load reviews.",
      });
    }
  });

  app.patch("/api/admin/reviews/:id", requireAdminAuth, async (req, res) => {
    try {
      const updated = await updateReviewModerationAdmin(
        decodeURIComponent(req.params.id || ""),
        (req.body || {}) as { showOnHomepage?: boolean; isApproved?: boolean }
      );
      if (!updated.ok) {
        res.status(updated.status).json({ ok: false, error: updated.error });
        return;
      }
      res.json({ ok: true, review: updated.review });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to update review.",
      });
    }
  });

  app.delete("/api/admin/reviews/:id", requireAdminAuth, async (req, res) => {
    try {
      const removed = await deleteReviewAdmin(
        decodeURIComponent(req.params.id || "")
      );
      if (!removed.ok) {
        res.status(removed.status).json({ ok: false, error: removed.error });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to delete review.",
      });
    }
  });

  app.get("/api/admin/demo-bookings", requireAdminAuth, async (_req, res) => {
    try {
      const bookings = await listAllDemoBookingsForAdmin();
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, bookings });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to load demo bookings.",
      });
    }
  });

  app.patch(
    "/api/admin/demo-bookings/:id",
    requireAdminAuth,
    async (req, res) => {
      try {
        const updated = await updateDemoBookingAdmin(
          decodeURIComponent(req.params.id || ""),
          (req.body || {}) as { status?: unknown; meetingLink?: unknown }
        );
        if (!updated.ok) {
          res.status(updated.status).json({ ok: false, error: updated.error });
          return;
        }
        res.json({ ok: true, booking: updated.booking });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Failed to update demo booking.",
        });
      }
    }
  );

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const httpServer = http.createServer(app);
  attachLiveQaWebSocketServer(httpServer, {
    getProfile: () => activeProfile,
    getActiveProblem: () => activeProblemContext,
    getKnowledgeEntries: () => getScopedKnowledgeEntries(activeToken?.token),
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Crackpilot server running on http://localhost:${PORT}`);
    const bootGroqKey = (process.env.GROQ_API_KEY || "")
      .trim()
      .replace(/^['"]|['"]$/g, "");
    if (bootGroqKey && !/your_|placeholder/i.test(bootGroqKey)) {
      void warmGroqConnection(bootGroqKey);
    }
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
