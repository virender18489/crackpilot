import crypto from "crypto";
import fs from "fs";
import type { IncomingMessage, ServerResponse } from "http";
import { MAX_KNOWLEDGE_ENTRIES } from "../server/knowledgeMatcher.ts";
import {
  buildQuotaSnapshot,
  creditPurchasedPlan,
  findAccountByToken,
} from "../server/adminStore.ts";
import {
  getOrInitUserTrialCredits,
  upgradeUserCreditsToPro,
} from "../server/trialCreditsStore.ts";
import {
  analyzeDsaProblem,
  buildDsaAnalysisSummaryMarkdown,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "../server/dsaEngine.ts";
import {
  createServerRazorpayOrder,
  deleteInterviewSession,
  fetchRazorpayPaymentDetails,
  listBillingInvoices,
  listInterviewSessions,
  upsertInterviewSession,
  verifyServerRazorpayPayment,
} from "../server/workspaceDataStore.ts";
import type {
  DsaAssessmentType,
  OaQuestionKind,
  TargetProfile,
} from "../src/types.ts";
import {
  appLog,
  applySecurityHeaders,
  checkRateLimit,
  getClientIpFromReq,
} from "../server/securityOps.ts";
import {
  authenticateAgentCredentials,
  authenticateDemoKey,
  findAgentByEmail,
  findAgentDemoKey,
  revokeAgentSessionToken,
  updateAgentPassword,
  verifyAgentSessionToken,
} from "../server/agentStore.ts";
import {
  buildWorkspaceClearCookieHeader,
  buildWorkspaceSetCookieHeader,
  getWorkspaceCookieName,
  parseWorkspaceCookieHeader,
  registerOrVerifyUserLogin,
  updateWorkspaceUserPassword,
  verifyWorkspaceSessionToken,
} from "../server/userAuthStore.ts";
import {
  handleForgotPasswordRequest,
  handleResetPasswordRequest,
} from "../server/passwordResetService.ts";
import {
  authenticateOrRegisterFirestoreWorkspaceUser,
  checkAndIncrementFirestoreUsage,
  deleteFirestoreInterviewSession,
  getFirestoreUserRecord,
  isFirebaseConfigured,
  listFirestoreInterviewSessions,
  logFirestoreQa,
  saveFirestoreInterviewSession,
  updateFirestoreTargetProfile,
  updateFirestoreWorkspacePassword,
  upsertFirestoreUser,
  verifyFirestoreToken,
} from "./_firebase.ts";

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object" && !Buffer.isBuffer(existing)) {
    return existing as T;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

function parseDataUrl(
  dataUrl: string
): { data: string; mimeType: string } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function resolveRoutePath(req: IncomingMessage): { url: URL; route: string } {
  const url = new URL(req.url || "/api/workspace", "http://localhost");
  const fromQuery = (url.searchParams.get("__path") || "").trim();
  const raw = fromQuery
    ? fromQuery
    : url.pathname.replace(/^\/api\/?/, "");
  return { url, route: raw.replace(/^\/+|\/+$/g, "") };
}

function isHttpsRequest(req: IncomingMessage): boolean {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  if (proto.includes("https")) return true;
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

function getAuthenticatedWorkspaceUser(req: IncomingMessage) {
  const cookies = parseWorkspaceCookieHeader(req.headers.cookie);
  return verifyWorkspaceSessionToken(cookies[getWorkspaceCookieName()]);
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (reqOrigin) {
    res.setHeader("Access-Control-Allow-Origin", reqOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const { url, route } = resolveRoutePath(req);
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIpFromReq(req);

  if (
    method === "POST" &&
    (route === "auth/login" ||
      route === "auth/signup" ||
      route === "auth/forgot-password" ||
      route === "auth/reset-password" ||
      route === "session/start")
  ) {
    const rl = checkRateLimit({ key: `ws-${route}:${ip}`, limit: 30, windowMs: 5 * 60_000 });
    if (!rl.allowed) {
      appLog("warn", "security", "Workspace auth rate limit exceeded", { ip, route });
      res.statusCode = 429;
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.end(JSON.stringify({ ok: false, error: "Too many attempts. Please wait." }));
      return;
    }
  }

  // 1. /api/profile (GET/POST)
  if (route === "profile") {
    if (method === "GET") {
      const token = (url.searchParams.get("token") || "").trim();
      if (token && isFirebaseConfigured()) {
        const found = await getFirestoreUserRecord(token);
        if (found?.targetProfile) {
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, profile: found.targetProfile }));
          return;
        }
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, profile: null }));
      return;
    }

    if (method === "POST") {
      let body: Partial<TargetProfile> & { token?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }
      const token = (body.token || url.searchParams.get("token") || "").trim();
      const profilePayload: TargetProfile = {
        role: body.role || "Frontend Development (React, Next.js, Vue, Web)",
        experience: body.experience || "Junior (1-3 Years)",
        skills: body.skills || "",
        resumeFileName: body.resumeFileName || "",
        resumeText: body.resumeText || "",
        jdFileName: body.jdFileName || "",
        jdText: body.jdText || "",
        answerLanguage: body.answerLanguage || "English",
        answerStyle: normalizeAnswerStyle(body.answerStyle),
        dsaModeEnabled: Boolean(body.dsaModeEnabled),
        preferredLanguage: normalizeProgrammingLanguage(body.preferredLanguage),
        updatedAt: new Date().toISOString(),
      };
      if (token && isFirebaseConfigured()) {
        await updateFirestoreTargetProfile(token, profilePayload);
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, profile: profilePayload }));
      return;
    }
  }

  // 2. /api/auth/me, /api/auth/logout, /api/auth/login, /api/auth/update-password
  if (route === "auth/me" && method === "GET") {
    const verifiedSession = getAuthenticatedWorkspaceUser(req);
    if (!verifiedSession.valid || !verifiedSession.user) {
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          authenticated: false,
          user: null,
          token: null,
          credits: null,
          pendingCredits: null,
          profile: null,
        })
      );
      return;
    }
    const credits = getOrInitUserTrialCredits(verifiedSession.user.email);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        authenticated: true,
        user: verifiedSession.user,
        token: null,
        credits,
        pendingCredits: null,
        profile: null,
      })
    );
    return;
  }

  if (route === "auth/logout" && method === "POST") {
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (bearer) revokeAgentSessionToken(bearer);
    res.setHeader("Set-Cookie", buildWorkspaceClearCookieHeader(isHttpsRequest(req)));
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // 2b. /api/auth/login & /api/auth/signup (POST) — strict password verification + HttpOnly signed cookie
  if ((route === "auth/login" || route === "auth/signup") && method === "POST") {
    const body = await readJsonBody<{
      email?: string;
      name?: string;
      phone?: string;
      password?: string;
      mode?: "signin" | "signup";
    }>(req);
    const cleanEmail = (body.email || "").trim().toLowerCase();
    const cleanPhone = typeof body.phone === "string" ? body.phone.trim().slice(0, 40) : "";
    if (!cleanEmail || !cleanEmail.includes("@")) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Valid email address is required." }));
      return;
    }
    const authMode =
      route === "auth/signup"
        ? "signup"
        : body.mode === "signup"
          ? "signup"
          : "signin";
    const password = typeof body.password === "string" ? body.password : "";
    if (!password) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Password is required." }));
      return;
    }

    const existingAgent = findAgentByEmail(cleanEmail);
    if (existingAgent && authMode === "signin") {
      const auth = authenticateAgentCredentials(cleanEmail, password);
      if (!auth.ok) {
        res.statusCode = auth.status;
        res.end(JSON.stringify({ ok: false, error: auth.error }));
        return;
      }
      const agentUser = {
        id: auth.agent.id,
        name: auth.agent.name,
        email: auth.agent.email,
        role: "agent" as const,
      };
      res.setHeader(
        "Set-Cookie",
        buildWorkspaceSetCookieHeader(agentUser, isHttpsRequest(req))
      );
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          user: agentUser,
          agentToken: auth.agentToken,
          token: null,
        })
      );
      return;
    }

    let verifiedUser: { id: string; name: string; email: string; role: "user"; phone?: string } | null = null;
    if (isFirebaseConfigured()) {
      const fbRes = await authenticateOrRegisterFirestoreWorkspaceUser({
        email: cleanEmail,
        name: body.name,
        phone: cleanPhone || undefined,
        password,
        mode: authMode,
      });
      if (fbRes.handled) {
        if (!fbRes.ok) {
          res.statusCode = fbRes.status;
          res.end(JSON.stringify({ ok: false, error: fbRes.error }));
          return;
        }
        verifiedUser = fbRes.user;
      }
    }

    if (!verifiedUser) {
      const localRes = registerOrVerifyUserLogin({
        email: cleanEmail,
        name: body.name,
        phone: cleanPhone || undefined,
        password,
        mode: authMode,
      });
      if (!localRes.ok) {
        res.statusCode = localRes.status;
        res.end(JSON.stringify({ ok: false, error: localRes.error }));
        return;
      }
      verifiedUser = {
        id: "usr-" + crypto.createHash("sha256").update(cleanEmail).digest("hex").slice(0, 8),
        name: localRes.user.name,
        email: localRes.user.email,
        role: "user",
        ...(localRes.user.phone || cleanPhone ? { phone: localRes.user.phone || cleanPhone } : {}),
      };
    }

    res.setHeader(
      "Set-Cookie",
      buildWorkspaceSetCookieHeader(verifiedUser, isHttpsRequest(req))
    );
    const credits = getOrInitUserTrialCredits(verifiedUser.email);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        authenticated: true,
        user: verifiedUser,
        credits,
        token: null,
      })
    );
    return;
  }

  // 2b-i. /api/auth/forgot-password (POST)
  if (route === "auth/forgot-password" && method === "POST") {
    const body = await readJsonBody<{ email?: string }>(req);
    const result = await handleForgotPasswordRequest({ email: body.email });
    res.statusCode = result.status;
    res.end(JSON.stringify(result.payload));
    return;
  }

  // 2b-i2. /api/auth/reset-password (POST)
  if (route === "auth/reset-password" && method === "POST") {
    const body = await readJsonBody<{
      email?: string;
      token?: string;
      newPassword?: string;
      confirmPassword?: string;
    }>(req);
    const result = await handleResetPasswordRequest({
      email: body.email,
      token: body.token,
      newPassword: body.newPassword,
      confirmPassword: body.confirmPassword,
    });
    res.statusCode = result.status;
    res.end(JSON.stringify(result.payload));
    return;
  }

  // 2b-ii. /api/auth/update-password & /api/user/password
  if ((route === "auth/update-password" || route === "user/password") && method === "POST") {
    const body = await readJsonBody<{
      oldPassword?: string;
      newPassword?: string;
      confirmNewPassword?: string;
    }>(req);
    const oldPassword = typeof body.oldPassword === "string" ? body.oldPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirmNewPassword =
      typeof body.confirmNewPassword === "string" ? body.confirmNewPassword : "";

    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const agentAccount = bearer ? verifyAgentSessionToken(bearer) : null;
    if (agentAccount) {
      if (newPassword !== confirmNewPassword) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "New password and confirm password do not match." }));
        return;
      }
      const agentRes = updateAgentPassword({
        agentId: agentAccount.id,
        currentPassword: oldPassword,
        newPassword,
      });
      res.statusCode = agentRes.ok ? 200 : 400;
      res.end(JSON.stringify(agentRes.ok ? { ok: true, message: "Password updated successfully!" } : { ok: false, error: agentRes.error }));
      return;
    }

    const verifiedSession = getAuthenticatedWorkspaceUser(req);
    if (!verifiedSession.valid || !verifiedSession.user) {
      res.statusCode = 401;
      res.end(JSON.stringify({ ok: false, error: "Please sign in to update your password." }));
      return;
    }

    if (isFirebaseConfigured()) {
      const fbPass = await updateFirestoreWorkspacePassword({
        email: verifiedSession.user.email,
        oldPassword,
        newPassword,
        confirmNewPassword,
      });
      if (fbPass.handled) {
        res.statusCode = fbPass.ok ? 200 : fbPass.status;
        res.end(JSON.stringify(fbPass.ok ? { ok: true, message: fbPass.message } : { ok: false, error: fbPass.error }));
        return;
      }
    }

    const localPass = updateWorkspaceUserPassword({
      email: verifiedSession.user.email,
      oldPassword,
      newPassword,
      confirmNewPassword,
    });
    res.statusCode = localPass.ok ? 200 : localPass.status;
    res.end(JSON.stringify(localPass.ok ? { ok: true, message: localPass.message } : { ok: false, error: localPass.error }));
    return;
  }

  // 2b. /api/user/credits (GET)
  if (route === "user/credits" && method === "GET") {
    const email = (url.searchParams.get("email") || "").trim().toLowerCase();
    const token = (url.searchParams.get("token") || "").trim();
    let quota = null;
    if (token) {
      const localAcc = findAccountByToken(token);
      if (localAcc) {
        quota = buildQuotaSnapshot(localAcc);
      }
    }
    const credits = email
      ? getOrInitUserTrialCredits(email)
      : null;
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        credits,
        quota,
        serverNow: Date.now(),
      })
    );
    return;
  }

  // 2c. /api/user/support (POST)
  if (route === "user/support" && method === "POST") {
    const body = await readJsonBody<{
      email?: string;
      subject?: string;
      message?: string;
    }>(req);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        ticket: {
          id: `tkt-${crypto.randomBytes(4).toString("hex")}`,
          userEmail: (body.email || "").trim(),
          subject: (body.subject || "Support Inquiry").trim(),
          message: (body.message || "").trim(),
          status: "Open",
          createdAt: new Date().toISOString(),
        },
      })
    );
    return;
  }

  // 3. /api/session/start & /api/session/stop
  if (route === "session/start" && method === "POST") {
    let body: { token?: string } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }
    const submitted = (body.token || "").trim();
    if (submitted && isFirebaseConfigured()) {
      const verified = await verifyFirestoreToken(submitted);
      if (!verified.ok) {
        res.statusCode = verified.status;
        res.end(
          JSON.stringify({
            error: verified.error,
            ...(verified.quota ? { quota: verified.quota } : {}),
          })
        );
        return;
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          token: {
            token: verified.account.token,
            createdAt: verified.account.createdAt,
            expiresAt: verified.account.expiresAt,
            authenticated: true,
            sessionActive: true,
            quota: verified.quota,
          },
          profile: verified.targetProfile || undefined,
        })
      );
      return;
    }
    if (!submitted) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Session token is required." }));
      return;
    }
    if (submitted.toUpperCase().startsWith("DEMO-") && findAgentDemoKey(submitted)) {
      const demoAuth = authenticateDemoKey(submitted, `ip-${ip}`);
      if (!demoAuth.ok) {
        res.statusCode = demoAuth.status;
        res.end(JSON.stringify({ ok: false, error: demoAuth.error }));
        return;
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          token: {
            token: demoAuth.demoKey.token,
            createdAt: demoAuth.demoKey.createdAt,
            expiresAt: demoAuth.quota.expiresAt,
            authenticated: true,
            sessionActive: true,
            quota: demoAuth.quota,
          },
        })
      );
      return;
    }
    const localAcc = findAccountByToken(submitted);
    if (!localAcc || localAcc.status !== "Active") {
      res.statusCode = localAcc ? 403 : 401;
      res.end(
        JSON.stringify({
          ok: false,
          error: localAcc
            ? `Token is ${localAcc.status}. Contact support.`
            : "Invalid or expired session token.",
        })
      );
      return;
    }
    const localQuota = buildQuotaSnapshot(localAcc);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        token: {
          token: localAcc.token,
          createdAt: localAcc.createdAt,
          expiresAt: localAcc.expiresAt,
          authenticated: true,
          sessionActive: true,
          quota: localQuota,
        },
      })
    );
    return;
  }

  if (route === "session/stop" && method === "POST") {
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // 3b. /api/session & /api/sessions (GET/POST/DELETE) — Real duration & Recent Sessions Firestore parity
  if (
    route === "session" ||
    route === "sessions" ||
    route.startsWith("sessions/")
  ) {
    const cookieUser = getAuthenticatedWorkspaceUser(req);
    const cookieEmail = cookieUser.valid && cookieUser.user ? cookieUser.user.email : "";

    if ((route === "session" || route === "sessions") && method === "GET") {
      const emailParam = (url.searchParams.get("email") || cookieEmail || "")
        .trim()
        .toLowerCase();
      const tokenParam = (url.searchParams.get("token") || "")
        .trim()
        .toUpperCase();

      const fbList = isFirebaseConfigured()
        ? await listFirestoreInterviewSessions({
            email: emailParam,
            tokenKey: tokenParam,
          })
        : [];
      const localAll = listInterviewSessions();
      const filteredLocal =
        emailParam || tokenParam
          ? localAll.filter(
              (s) =>
                (emailParam && (s.userEmail || "").toLowerCase() === emailParam) ||
                (tokenParam && (s.tokenKey || "").toUpperCase() === tokenParam)
            )
          : localAll;

      const byId = new Map<string, (typeof localAll)[number]>();
      for (const s of filteredLocal) byId.set(s.id, s);
      for (const s of fbList) byId.set(s.id, s);
      const merged = Array.from(byId.values()).sort(
        (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, sessions: merged }));
      return;
    }

    if ((route === "session" || route === "sessions") && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }

      const saved = upsertInterviewSession({
        id: typeof body.id === "string" ? body.id : undefined,
        startedAt: typeof body.startedAt === "string" ? body.startedAt : undefined,
        endedAt: typeof body.endedAt === "string" ? body.endedAt : undefined,
        durationSeconds:
          typeof body.durationSeconds === "number"
            ? body.durationSeconds
            : undefined,
        role: typeof body.role === "string" ? body.role : undefined,
        experience:
          typeof body.experience === "string" ? body.experience : undefined,
        tokenKey:
          typeof body.tokenKey === "string" ? body.tokenKey : undefined,
        userEmail:
          typeof body.userEmail === "string" && body.userEmail.trim()
            ? body.userEmail
            : cookieEmail || undefined,
        status: body.status === "active" ? "active" : "completed",
        turns: Array.isArray(body.turns) ? body.turns : [],
      });

      const fbSaved = isFirebaseConfigured()
        ? await saveFirestoreInterviewSession(saved)
        : null;
      const finalRecord = fbSaved || saved;

      const emailParam = (finalRecord.userEmail || cookieEmail || "")
        .trim()
        .toLowerCase();
      const tokenParam = (finalRecord.tokenKey || "").trim().toUpperCase();
      const fbList = isFirebaseConfigured()
        ? await listFirestoreInterviewSessions({
            email: emailParam,
            tokenKey: tokenParam,
          })
        : [];
      const localAll = listInterviewSessions();
      const byId = new Map<string, (typeof localAll)[number]>();
      for (const s of localAll) byId.set(s.id, s);
      for (const s of fbList) byId.set(s.id, s);
      byId.set(finalRecord.id, finalRecord);

      const merged = Array.from(byId.values()).sort(
        (a, b) => Date.parse(b.startedAt || "") - Date.parse(a.startedAt || "")
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, session: finalRecord, sessions: merged }));
      return;
    }

    const delId = route.replace(/^sessions\//, "").trim();
    if (delId && method === "DELETE") {
      const localDeleted = deleteInterviewSession(delId);
      const fbDeleted = isFirebaseConfigured()
        ? await deleteFirestoreInterviewSession(delId)
        : false;
      if (!localDeleted && !fbDeleted) {
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: "Session not found." }));
        return;
      }
      const sessions = isFirebaseConfigured()
        ? await listFirestoreInterviewSessions({ email: cookieEmail || undefined })
        : listInterviewSessions();
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, sessions }));
      return;
    }
  }

  // 4. /api/dsa/analyze (POST)
  if (route === "dsa/analyze" && method === "POST") {
    try {
      const body = await readJsonBody<{
        token?: string;
        problemText?: string;
        image?: string;
        images?: string[];
        preferredLanguage?: string;
        answerLanguage?: string;
        role?: string;
        experience?: string;
        assessmentTypeOverride?: DsaAssessmentType;
        oaQuestionKindOverride?: OaQuestionKind;
        source?: "alt_s" | "alt_v" | "mobile_companion" | "text_simulator";
      }>(req);

      const parsedImages: Array<{ data: string; mimeType: string }> = [];
      if (typeof body.image === "string") {
        const parsed = parseDataUrl(body.image);
        if (parsed) parsedImages.push(parsed);
      }
      if (Array.isArray(body.images)) {
        for (const raw of body.images.slice(0, 4)) {
          if (typeof raw === "string") {
            const parsed = parseDataUrl(raw);
            if (parsed) parsedImages.push(parsed);
          }
        }
      }

      const problemText = (body.problemText || "").trim();
      if (!problemText && parsedImages.length === 0) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: "Provide problemText or a captured screen image.",
          })
        );
        return;
      }

      const effectiveToken =
        typeof body.token === "string" ? body.token.trim() : "";
      if (
        effectiveToken &&
        !effectiveToken.toUpperCase().startsWith("DEMO-") &&
        isFirebaseConfigured()
      ) {
        const usageResult = await checkAndIncrementFirestoreUsage(
          effectiveToken,
          parsedImages.length > 0 ? "capture" : "answer"
        );
        if (!usageResult.allowed) {
          res.statusCode = usageResult.status;
          res.end(
            JSON.stringify({
              error: usageResult.reason,
              quota: usageResult.quota,
            })
          );
          return;
        }
      }

      const startedAt = Date.now();
      const preferredLanguage = normalizeProgrammingLanguage(
        body.preferredLanguage
      );
      const dsaData = await analyzeDsaProblem({
        problemText,
        images: parsedImages,
        preferredLanguage,
        answerLanguage: body.answerLanguage || "English",
        role: body.role,
        experience: body.experience,
        assessmentTypeOverride: body.assessmentTypeOverride,
        oaQuestionKindOverride: body.oaQuestionKindOverride,
        source:
          body.source || (parsedImages.length > 0 ? "alt_s" : "text_simulator"),
      });

      const summaryMarkdown = buildDsaAnalysisSummaryMarkdown(dsaData);
      if (isFirebaseConfigured()) {
        void logFirestoreQa({
          token: effectiveToken || "anonymous",
          question:
            problemText || dsaData.problemContext?.title || "[DSA Capture]",
          answer: summaryMarkdown,
          latencyMs: Date.now() - startedAt,
          engine: "dsa-gemini",
        });
      }

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          dsaData,
          activeProblemContext: dsaData.problemContext,
          summaryMarkdown,
        })
      );
      return;
    } catch (err) {
      res.statusCode = 500;
      res.end(
        JSON.stringify({
          error:
            err instanceof Error
              ? err.message
              : "Failed to analyze DSA problem.",
        })
      );
      return;
    }
  }

  // 5. /api/razorpay/create-order (POST)
  if (route === "razorpay/create-order" && method === "POST") {
    try {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const stepIndex = Number(body.stepIndex);
      if (!Number.isFinite(stepIndex) || stepIndex < 0 || stepIndex > 40) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            ok: false,
            error: "Invalid plan stepIndex (expected 0..40).",
          })
        );
        return;
      }

      const created = await createServerRazorpayOrder({
        stepIndex,
        currency: body.currency === "USD" ? "USD" : "INR",
        token: typeof body.token === "string" ? body.token : undefined,
        email: typeof body.email === "string" ? body.email : undefined,
      });

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          checkoutProvider: created.checkoutProvider,
          keyId: created.keyId,
          orderId: created.order.orderId,
          mode: created.order.mode,
          amount: created.order.amount,
          amountSubunits: created.order.amountSubunits,
          currency: created.order.currency,
          planLabel: created.order.planLabel,
          durationMinutes: created.order.durationMinutes,
          captureQuota: created.order.captureQuota,
          testPaymentHint: created.testPaymentHint,
        })
      );
      return;
    } catch (err) {
      res.statusCode = 500;
      res.end(
        JSON.stringify({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not create Razorpay order.",
        })
      );
      return;
    }
  }

  // 6. /api/razorpay/verify-payment (POST)
  if (route === "razorpay/verify-payment" && method === "POST") {
    try {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const verification = verifyServerRazorpayPayment({
        razorpay_order_id: String(body.razorpay_order_id || ""),
        razorpay_payment_id: String(body.razorpay_payment_id || ""),
        razorpay_signature: String(body.razorpay_signature || ""),
        token: typeof body.token === "string" ? body.token : undefined,
        email: typeof body.email === "string" ? body.email : undefined,
      });

      if (!verification.ok) {
        res.statusCode = verification.status;
        res.end(JSON.stringify({ ok: false, error: verification.error }));
        return;
      }

      const { order, invoice } = verification;
      const targetToken =
        (typeof body.token === "string" ? body.token.trim() : "") ||
        order.token ||
        `CP-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

      const rzpDetails = await fetchRazorpayPaymentDetails(invoice.paymentId);
      const bodyPhone =
        (typeof body.payerPhone === "string" ? body.payerPhone.trim() : "") ||
        (typeof body.contactPhone === "string" ? body.contactPhone.trim() : "") ||
        (typeof body.phone === "string" ? body.phone.trim() : "");
      const payerPhone =
        rzpDetails?.contact || rzpDetails?.vpa || bodyPhone || "";

      const buyerEmail = (
        (typeof body.email === "string" ? body.email : "") ||
        rzpDetails?.email ||
        order.email ||
        ""
      )
        .trim()
        .toLowerCase();
      const upgradedCredits = buyerEmail
        ? upgradeUserCreditsToPro({
            email: buyerEmail,
            addMinutes: order.durationMinutes,
            addCaptures: order.captureQuota,
          })
        : null;

      const credited = creditPurchasedPlan({
        token: targetToken,
        minutes: order.durationMinutes,
        captures: order.captureQuota,
        email: buyerEmail,
        phone: bodyPhone || rzpDetails?.contact || "",
        payerPhone,
        paymentMethod: rzpDetails?.method || "Razorpay",
        razorpayPaymentId: invoice.paymentId,
        paidAmount: rzpDetails?.paidAmount ?? order.amount,
      });
      if (isFirebaseConfigured()) {
        await upsertFirestoreUser(credited);
      }
      const quota = buildQuotaSnapshot(credited);

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          verified: true,
          token: {
            token: credited.token,
            createdAt: credited.createdAt,
            authenticated: false,
            sessionActive: false,
            quota,
          },
          quota,
          credits: upgradedCredits,
          invoice,
          invoices: listBillingInvoices(),
        })
      );
      return;
    } catch (err) {
      res.statusCode = 500;
      res.end(
        JSON.stringify({
          ok: false,
          error:
            err instanceof Error ? err.message : "Could not verify payment.",
        })
      );
      return;
    }
  }

  // 7. /api/knowledge (GET/PUT/POST/DELETE) — Vercel parity for Knowledge Engine
  if (route === "knowledge" || route.startsWith("knowledge/")) {
    const storePath = "/tmp/crackpilot-data/knowledge-engine.json";
    type KnowledgeItem = {
      id: string;
      question: string;
      answer: string;
      category: string;
      active: boolean;
      tokenKey?: string;
      createdAt: string;
      updatedAt: string;
    };
    const loadEntries = (): KnowledgeItem[] => {
      try {
        if (!fs.existsSync(storePath)) return [];
        const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const saveEntries = (entries: KnowledgeItem[]) => {
      try {
        fs.mkdirSync("/tmp/crackpilot-data", { recursive: true });
        fs.writeFileSync(storePath, JSON.stringify(entries), "utf8");
      } catch {
        // Ignore ephemeral fs error
      }
    };

    const tokenKey = (url.searchParams.get("token") || "").trim();
    if (route === "knowledge" && method === "GET") {
      const all = loadEntries();
      const entries = tokenKey
        ? all.filter((e) => !e.tokenKey || e.tokenKey === tokenKey)
        : all;
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, entries, limit: MAX_KNOWLEDGE_ENTRIES }));
      return;
    }

    if (route === "knowledge" && method === "PUT") {
      const body = await readJsonBody<{
        tokenKey?: string;
        items?: Array<{ id?: string; question?: string; answer?: string; active?: boolean }>;
      }>(req);
      if (!Array.isArray(body.items)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "items array is required." }));
        return;
      }
      const cleaned = body.items
        .map((it) => ({
          id: typeof it?.id === "string" && it.id.trim() ? it.id.trim() : "",
          question: String(it?.question || "").trim(),
          answer: String(it?.answer || "").trim(),
          active: it?.active !== false,
        }))
        .filter((it) => it.question && it.answer)
        .slice(0, MAX_KNOWLEDGE_ENTRIES);
      const now = new Date().toISOString();
      const tk = typeof body.tokenKey === "string" && body.tokenKey.trim() ? body.tokenKey.trim() : undefined;
      const nextScoped: KnowledgeItem[] = cleaned.map((it) => ({
        id: it.id || `ke-${crypto.randomBytes(4).toString("hex")}`,
        question: it.question,
        answer: it.answer,
        category: "Technical",
        active: it.active,
        tokenKey: tk,
        createdAt: now,
        updatedAt: now,
      }));
      const all = loadEntries();
      const merged = tk
        ? [...nextScoped, ...all.filter((e) => e.tokenKey && e.tokenKey !== tk)]
        : nextScoped;
      saveEntries(merged);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, savedCount: nextScoped.length, entries: nextScoped, limit: MAX_KNOWLEDGE_ENTRIES }));
      return;
    }

    if (route === "knowledge" && method === "POST") {
      const body = await readJsonBody<{
        question?: string;
        answer?: string;
        category?: string;
        active?: boolean;
        tokenKey?: string;
      }>(req);
      const q = String(body.question || "").trim();
      const a = String(body.answer || "").trim();
      if (!q || !a) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Both question and prepared answer are required." }));
        return;
      }
      const now = new Date().toISOString();
      const entry: KnowledgeItem = {
        id: `ke-${crypto.randomBytes(4).toString("hex")}`,
        question: q,
        answer: a,
        category: typeof body.category === "string" && body.category.trim() ? body.category.trim() : "Technical",
        active: body.active !== false,
        tokenKey: typeof body.tokenKey === "string" && body.tokenKey.trim() ? body.tokenKey.trim() : undefined,
        createdAt: now,
        updatedAt: now,
      };
      const next = [entry, ...loadEntries()].slice(0, MAX_KNOWLEDGE_ENTRIES);
      saveEntries(next);
      res.statusCode = 201;
      res.end(JSON.stringify({ ok: true, entry, entries: next }));
      return;
    }

    const id = route.replace(/^knowledge\//, "").trim();
    if (id && method === "DELETE") {
      const all = loadEntries();
      const filtered = all.filter((e) => e.id !== id);
      saveEntries(filtered);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, entries: filtered }));
      return;
    }
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Workspace API endpoint not found." }));
}
