import crypto from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import {
  adjustAccountQuotas,
  buildAdminClearCookieHeader,
  buildAdminSetCookieHeader,
  buildQuotaSnapshot,
  claimFirstRunAdmin,
  computeAdminStats,
  createManagedAccount,
  deleteAccountByToken,
  getAdminAuthConfigStatus,
  getAdminCookieName,
  listAllAccounts,
  parseCookieHeader,
  signAdminSessionToken,
  updateAccountPaymentStatus,
  updateAccountStatus,
  verifyAdminCredentials,
  verifyAdminSessionToken,
  type AccountStatus,
  type AccountType,
  type PaymentStatus,
  type PlanType,
} from "../server/adminStore.ts";
import {
  appLog,
  applyStrictAdminCors,
  checkRateLimit,
  getClientIpFromReq,
} from "../server/securityOps.ts";
import {
  adjustFirestoreUserQuotas,
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  deleteFirestoreUser,
  getFirestoreSuperAdminConfig,
  isFirebaseConfigured,
  listFirestoreAdminUsers,
  updateFirestoreUserPayment,
  updateFirestoreUserStatus,
} from "./_firebase.ts";
import {
  handleAdminForgotPasswordRequest,
  handleAdminResetPasswordRequest,
  verifyAdminCredentialsWithFirestore,
} from "../server/adminPasswordResetService.ts";

function applyAdminCors(req: IncomingMessage, res: ServerResponse): boolean {
  return applyStrictAdminCors(req, res);
}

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

function checkSession(req: IncomingMessage): {
  authenticated: boolean;
  subject: string | null;
} {
  const cookies = parseCookieHeader(req.headers.cookie);
  const rawCookie = cookies[getAdminCookieName()];
  const verified = verifyAdminSessionToken(rawCookie);
  if (verified.valid) {
    return { authenticated: true, subject: verified.subject };
  }
  return { authenticated: false, subject: null };
}

function checkCsrfHeader(req: IncomingMessage, res: ServerResponse): boolean {
  const hdr = String(req.headers["x-requested-with"] || "").trim();
  if (hdr !== "CrackpilotAdmin") {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "Missing required CSRF header." }));
    return false;
  }
  return true;
}

function requireAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  checkCsrf = false
): string | null {
  const session = checkSession(req);
  if (!session.authenticated || !session.subject) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "Admin authentication required." }));
    return null;
  }
  if (checkCsrf && !checkCsrfHeader(req, res)) {
    return null;
  }
  return session.subject;
}

function resolveSubPath(req: IncomingMessage): {
  url: URL;
  segments: string[];
} {
  const url = new URL(req.url || "/api/admin", "http://localhost");
  const fromQuery = (url.searchParams.get("__path") || "").trim();
  const rawPath = fromQuery
    ? fromQuery
    : url.pathname.replace(/^\/api\/admin\/?/, "");
  const segments = rawPath
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  return { url, segments };
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (applyAdminCors(req, res)) return;

  const { url, segments } = resolveSubPath(req);
  const method = (req.method || "GET").toUpperCase();

  // /api/admin/auth/*
  if (segments[0] === "auth") {
    const action = segments[1] || "";

    if (action === "status" && method === "GET") {
      const config = getAdminAuthConfigStatus();
      const session = checkSession(req);
      let setupRequired = config.setupRequired;
      let claimedConfigured = config.claimedConfigured;
      if (setupRequired && isFirebaseConfigured()) {
        const fsCfg = await getFirestoreSuperAdminConfig();
        if (fsCfg?.passwordHash) {
          setupRequired = false;
          claimedConfigured = true;
        }
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          authenticated: session.authenticated,
          subject: session.subject,
          ...config,
          claimedConfigured,
          setupRequired,
        })
      );
      return;
    }

    if (action === "logout" && method === "POST") {
      res.setHeader("Set-Cookie", buildAdminClearCookieHeader());
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (action === "login" && method === "POST") {
      if (!checkCsrfHeader(req, res)) return;
      const ip = getClientIpFromReq(req);
      const rl = checkRateLimit({ key: `admin-login:${ip}`, limit: 15, windowMs: 5 * 60_000 });
      if (!rl.allowed) {
        appLog("warn", "security", "Admin login rate limit exceeded", { ip });
        res.statusCode = 429;
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        res.end(JSON.stringify({ error: "Too many login attempts. Try again later." }));
        return;
      }
      let body: { identifier?: string; email?: string; password?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }
      const verified = await verifyAdminCredentialsWithFirestore(
        String(body.identifier || body.email || ""),
        String(body.password || "")
      );
      if (!verified.valid) {
        appLog("warn", "security", "Failed admin login attempt", { ip });
        res.statusCode = 401;
        res.end(
          JSON.stringify({
            error: "Invalid Super-Admin email/username or password.",
          })
        );
        return;
      }
      const sessionToken = signAdminSessionToken(verified.subject);
      res.setHeader("Set-Cookie", buildAdminSetCookieHeader(sessionToken));
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          subject: verified.subject,
        })
      );
      return;
    }

    if (action === "setup" && method === "POST") {
      if (!checkCsrfHeader(req, res)) return;
      const ip = getClientIpFromReq(req);
      const rl = checkRateLimit({ key: `admin-setup:${ip}`, limit: 10, windowMs: 10 * 60_000 });
      if (!rl.allowed) {
        res.statusCode = 429;
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        res.end(JSON.stringify({ error: "Too many setup attempts." }));
        return;
      }
      let body: { identifier?: string; email?: string; password?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }
      const claim = claimFirstRunAdmin({
        identifier: String(body.identifier || body.email || ""),
        password: String(body.password || ""),
      });
      if (!claim.ok) {
        res.statusCode = claim.status;
        res.end(JSON.stringify({ error: claim.error }));
        return;
      }
      const jwt = signAdminSessionToken(claim.email);
      res.setHeader("Set-Cookie", buildAdminSetCookieHeader(jwt));
      res.statusCode = 200;
      res.end(
        JSON.stringify({ ok: true, authenticated: true, subject: claim.email })
      );
      return;
    }

    if (action === "forgot-password" && method === "POST") {
      const ip = getClientIpFromReq(req);
      const rl = checkRateLimit({ key: `admin-forgot:${ip}`, limit: 10, windowMs: 10 * 60_000 });
      if (!rl.allowed) {
        res.statusCode = 429;
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        res.end(JSON.stringify({ error: "Too many reset requests. Please try again later." }));
        return;
      }
      let body: { email?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }
      const result = await handleAdminForgotPasswordRequest({ email: body.email });
      res.statusCode = result.status;
      res.end(JSON.stringify(result.payload));
      return;
    }

    if (action === "reset-password" && method === "POST") {
      const ip = getClientIpFromReq(req);
      const rl = checkRateLimit({ key: `admin-reset:${ip}`, limit: 15, windowMs: 10 * 60_000 });
      if (!rl.allowed) {
        res.statusCode = 429;
        res.setHeader("Retry-After", String(rl.retryAfterSec));
        res.end(JSON.stringify({ error: "Too many reset attempts. Please try again later." }));
        return;
      }
      let body: {
        email?: string;
        token?: string;
        newPassword?: string;
        confirmPassword?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }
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
      res.statusCode = result.status;
      res.end(JSON.stringify(result.payload));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Unknown admin auth endpoint." }));
    return;
  }

  // /api/admin/forgot-password & /api/admin/reset-password
  if (segments[0] === "forgot-password" && method === "POST") {
    const ip = getClientIpFromReq(req);
    const rl = checkRateLimit({ key: `admin-forgot:${ip}`, limit: 10, windowMs: 10 * 60_000 });
    if (!rl.allowed) {
      res.statusCode = 429;
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.end(JSON.stringify({ error: "Too many reset requests. Please try again later." }));
      return;
    }
    let body: { email?: string } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON payload." }));
      return;
    }
    const result = await handleAdminForgotPasswordRequest({ email: body.email });
    res.statusCode = result.status;
    res.end(JSON.stringify(result.payload));
    return;
  }

  if (segments[0] === "reset-password" && method === "POST") {
    const ip = getClientIpFromReq(req);
    const rl = checkRateLimit({ key: `admin-reset:${ip}`, limit: 15, windowMs: 10 * 60_000 });
    if (!rl.allowed) {
      res.statusCode = 429;
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      res.end(JSON.stringify({ error: "Too many reset attempts. Please try again later." }));
      return;
    }
    let body: {
      email?: string;
      token?: string;
      newPassword?: string;
      confirmPassword?: string;
    } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON payload." }));
      return;
    }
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
    res.statusCode = result.status;
    res.end(JSON.stringify(result.payload));
    return;
  }

  // /api/admin/accounts*
  if (segments[0] === "accounts") {
    // GET /api/admin/accounts
    if (segments.length === 1 && method === "GET") {
      if (!requireAdmin(req, res, false)) return;
      const search = (url.searchParams.get("search") || "").trim();
      const rawFilter = (url.searchParams.get("filter") || "all").trim();
      const allowed = [
        "all",
        "paid",
        "pending",
        "active",
        "demo",
        "expired",
      ] as const;
      const filter = (allowed as readonly string[]).includes(rawFilter)
        ? (rawFilter as (typeof allowed)[number])
        : "all";

      if (isFirebaseConfigured()) {
        const result = await listFirestoreAdminUsers({ search, filter });
        if (result) {
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, ...result, source: "firebase" }));
          return;
        }
      }

      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          accounts: listAllAccounts({ search, filter }),
          stats: computeAdminStats(),
          source: "fallback",
        })
      );
      return;
    }

    // POST /api/admin/accounts
    if (segments.length === 1 && method === "POST") {
      if (!requireAdmin(req, res, true)) return;
      let body: {
        label?: string;
        email?: string;
        password?: string;
        planType?: PlanType;
        paymentStatus?: PaymentStatus;
        minutes?: number;
        captureLimit?: number;
        promptLimit?: number;
        expiryHours?: number | null;
        notes?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }

      const cleanLabel = String(body.label || "").trim();
      if (!cleanLabel) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Full Name is required." }));
        return;
      }

      const validPlan: PlanType =
        body.planType === "Demo" ||
        body.planType === "Starter" ||
        body.planType === "Pro Plan" ||
        body.planType === "Unlimited"
          ? body.planType
          : "Pro Plan";
      const validPayment: PaymentStatus =
        body.paymentStatus === "Paid" ? "Paid" : "Pending";
      const isDemo = validPlan === "Demo";
      const minutes =
        Number(body.minutes) > 0 ? Number(body.minutes) : isDemo ? 30 : 240;
      const captureLimit =
        Number(body.captureLimit) > 0
          ? Number(body.captureLimit)
          : 100;
      const promptLimit =
        Number(body.promptLimit) > 0 ? Number(body.promptLimit) : captureLimit;
      const expiryHours =
        body.expiryHours === null
          ? 48
          : Number(body.expiryHours) > 0
            ? Number(body.expiryHours)
            : 48;
      const generatedPassword =
        typeof body.password === "string" && body.password.trim()
          ? body.password.trim()
          : `CP-${crypto.randomBytes(4).toString("hex")}`;

      if (isFirebaseConfigured()) {
        const acc = await createFirestoreAdminUser({
          label: cleanLabel,
          email: typeof body.email === "string" ? body.email : "",
          accountType: isDemo ? "DEMO" : "REGULAR",
          planType: validPlan,
          paymentStatus: validPayment,
          minutes,
          captureLimit,
          promptLimit,
          expiryHours,
          notes: typeof body.notes === "string" ? body.notes : "",
        });
        if (acc) {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              ok: true,
              account: acc,
              generatedPassword,
              quota: buildFirestoreQuotaSnapshot(acc, true),
              source: "firebase",
            })
          );
          return;
        }
      }

      const created = createManagedAccount({
        label: cleanLabel,
        email: typeof body.email === "string" ? body.email : "",
        password: generatedPassword,
        accountType: isDemo ? "DEMO" : "REGULAR",
        planType: validPlan,
        paymentStatus: validPayment,
        minutes,
        captureLimit,
        promptLimit,
        expiryHours,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      res.statusCode = 201;
      res.end(
        JSON.stringify({
          ok: true,
          account: created.account,
          generatedPassword: created.generatedPassword,
          quota: buildQuotaSnapshot(created.account),
        })
      );
      return;
    }

    // POST /api/admin/accounts/demo
    if (segments.length === 2 && segments[1] === "demo" && method === "POST") {
      if (!requireAdmin(req, res, true)) return;
      let body: {
        label?: string;
        email?: string;
        accountType?: AccountType;
        minutes?: number;
        captureLimit?: number;
        promptLimit?: number;
        expiryHours?: number | null;
        notes?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Invalid JSON payload." }));
        return;
      }

      const type: AccountType =
        body.accountType === "REGULAR" ? "REGULAR" : "DEMO";
      const cleanLabel =
        String(body.label || "").trim() ||
        (type === "DEMO"
          ? `Live Demo #${crypto.randomBytes(2).toString("hex").toUpperCase()}`
          : "New User");
      const minutes = Number(body.minutes) > 0 ? Number(body.minutes) : 30;
      const captureLimit =
        Number(body.captureLimit) > 0 ? Number(body.captureLimit) : 100;
      const promptLimit =
        Number(body.promptLimit) > 0 ? Number(body.promptLimit) : captureLimit;
      const expiryHours =
        body.expiryHours === null
          ? 48
          : Number(body.expiryHours) > 0
            ? Number(body.expiryHours)
            : 24;
      const generatedPassword = `CP-${crypto.randomBytes(4).toString("hex")}`;

      if (isFirebaseConfigured()) {
        const acc = await createFirestoreAdminUser({
          label: cleanLabel,
          email: typeof body.email === "string" ? body.email : "",
          accountType: type,
          planType: type === "DEMO" ? "Demo" : "Starter",
          paymentStatus: "Pending",
          minutes,
          captureLimit,
          promptLimit,
          expiryHours,
          notes: typeof body.notes === "string" ? body.notes : "",
        });
        if (acc) {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              ok: true,
              account: acc,
              generatedPassword,
              quota: buildFirestoreQuotaSnapshot(acc, true),
              source: "firebase",
            })
          );
          return;
        }
      }

      const created = createManagedAccount({
        label: cleanLabel,
        email: typeof body.email === "string" ? body.email : "",
        password: generatedPassword,
        accountType: type,
        planType: type === "DEMO" ? "Demo" : "Starter",
        paymentStatus: "Pending",
        minutes,
        captureLimit,
        promptLimit,
        expiryHours,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      res.statusCode = 201;
      res.end(
        JSON.stringify({
          ok: true,
          account: created.account,
          generatedPassword: created.generatedPassword,
          quota: buildQuotaSnapshot(created.account),
        })
      );
      return;
    }

    // DELETE /api/admin/accounts/:token
    if (segments.length === 2 && method === "DELETE") {
      if (!requireAdmin(req, res, true)) return;
      const targetToken = segments[1];
      if (isFirebaseConfigured()) {
        const deleted = await deleteFirestoreUser(targetToken);
        if (!deleted) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Account token not found." }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, source: "firebase" }));
        return;
      }
      const deleted = deleteAccountByToken(targetToken);
      if (!deleted) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Account token not found." }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // /api/admin/accounts/:token/(status|payment|quotas)
    if (segments.length === 3) {
      const targetToken = segments[1];
      const subAction = segments[2];

      if (subAction === "status" && method === "PATCH") {
        if (!requireAdmin(req, res, true)) return;
        let body: { status?: AccountStatus } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid JSON payload." }));
          return;
        }
        if (
          body.status !== "Active" &&
          body.status !== "Suspended" &&
          body.status !== "Expired"
        ) {
          res.statusCode = 400;
          res.end(
            JSON.stringify({
              error: "Status must be Active, Suspended, or Expired.",
            })
          );
          return;
        }
        if (isFirebaseConfigured()) {
          const updated = await updateFirestoreUserStatus(
            targetToken,
            body.status
          );
          if (!updated) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "Account token not found." }));
            return;
          }
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              account: updated,
              quota: buildFirestoreQuotaSnapshot(
                updated,
                updated.status === "Active"
              ),
              source: "firebase",
            })
          );
          return;
        }
        const updated = updateAccountStatus(targetToken, body.status);
        if (!updated) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Account token not found." }));
          return;
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            account: updated,
            quota: buildQuotaSnapshot(updated),
          })
        );
        return;
      }

      if (subAction === "payment" && method === "PATCH") {
        if (!requireAdmin(req, res, true)) return;
        let body: { paymentStatus?: PaymentStatus } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid JSON payload." }));
          return;
        }
        if (body.paymentStatus !== "Paid" && body.paymentStatus !== "Pending") {
          res.statusCode = 400;
          res.end(
            JSON.stringify({ error: "paymentStatus must be Paid or Pending." })
          );
          return;
        }
        if (isFirebaseConfigured()) {
          const updated = await updateFirestoreUserPayment(
            targetToken,
            body.paymentStatus
          );
          if (!updated) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "Account token not found." }));
            return;
          }
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              account: updated,
              quota: buildFirestoreQuotaSnapshot(
                updated,
                updated.status === "Active"
              ),
              source: "firebase",
            })
          );
          return;
        }
        const updated = updateAccountPaymentStatus(
          targetToken,
          body.paymentStatus
        );
        if (!updated) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Account token not found." }));
          return;
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            account: updated,
            quota: buildQuotaSnapshot(updated),
          })
        );
        return;
      }

      if (subAction === "quotas" && method === "POST") {
        if (!requireAdmin(req, res, true)) return;
        let body: {
          deltaMinutes?: number;
          deltaCaptures?: number;
          deltaPrompts?: number;
          resetUsed?: boolean;
          extendExpiryHours?: number;
        } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid JSON payload." }));
          return;
        }
        const opts = {
          deltaMinutes:
            typeof body.deltaMinutes === "number"
              ? body.deltaMinutes
              : undefined,
          deltaCaptures:
            typeof body.deltaCaptures === "number"
              ? body.deltaCaptures
              : undefined,
          deltaPrompts:
            typeof body.deltaPrompts === "number"
              ? body.deltaPrompts
              : undefined,
          resetUsed: Boolean(body.resetUsed),
          extendExpiryHours:
            typeof body.extendExpiryHours === "number"
              ? body.extendExpiryHours
              : undefined,
        };
        if (isFirebaseConfigured()) {
          const updated = await adjustFirestoreUserQuotas(targetToken, opts);
          if (!updated) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "Account token not found." }));
            return;
          }
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              account: updated,
              quota: buildFirestoreQuotaSnapshot(
                updated,
                updated.status === "Active"
              ),
              source: "firebase",
            })
          );
          return;
        }
        const updated = adjustAccountQuotas(targetToken, opts);
        if (!updated) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Account token not found." }));
          return;
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            account: updated,
            quota: buildQuotaSnapshot(updated),
          })
        );
        return;
      }
    }
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Admin endpoint not found." }));
}
