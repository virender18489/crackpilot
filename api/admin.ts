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
  getLatestSoftwareRelease,
  saveAdminSoftwareRelease,
} from "../server/releaseService.ts";
import {
  adjustFirestoreUserQuotas,
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  deleteFirestoreUser,
  getFirestoreSuperAdminConfig,
  isFirebaseConfigured,
  listFirestoreAdminAgents,
  listFirestoreAdminUsers,
  saveFirestoreAdminAgent,
  updateFirestoreAdminAgentStatus,
  updateFirestoreUserPayment,
  updateFirestoreUserStatus,
} from "./_firebase.ts";
import {
  createAgentAccount,
  listAllAgentsForAdmin,
  updateAgentStatus,
  updateCouponPayoutStatus,
} from "../server/agentStore.ts";
import {
  handleAdminForgotPasswordRequest,
  handleAdminResetPasswordRequest,
  verifyAdminCredentialsWithFirestore,
} from "../server/adminPasswordResetService.ts";
import {
  deleteReviewAdmin,
  listAllDemoBookingsForAdmin,
  listAllReviewsForAdmin,
  updateDemoBookingAdmin,
  updateReviewModerationAdmin,
} from "../server/engagementStore.ts";
import {
  flushReferralPortalStore,
  hydrateReferralPortalStore,
  processRepeatRechargeRenewal,
  registerEligibleCrackpilotCustomer,
} from "../server/referralPortalStore.ts";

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
        typeof body.minutes === "number" && Number.isFinite(body.minutes) && body.minutes >= 0
          ? Math.floor(body.minutes)
          : isDemo
            ? 30
            : 240;
      const captureLimit =
        typeof body.captureLimit === "number" && Number.isFinite(body.captureLimit) && body.captureLimit >= 0
          ? Math.floor(body.captureLimit)
          : 100;
      const promptLimit =
        typeof body.promptLimit === "number" && Number.isFinite(body.promptLimit) && body.promptLimit >= 0
          ? Math.floor(body.promptLimit)
          : captureLimit;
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
          phone: typeof body.phone === "string" ? body.phone : "",
          payerPhone: typeof body.payerPhone === "string" ? body.payerPhone : "",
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
        phone: typeof body.phone === "string" ? body.phone : "",
        payerPhone: typeof body.payerPhone === "string" ? body.payerPhone : "",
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
        phone?: string;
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
      const minutes =
        typeof body.minutes === "number" && Number.isFinite(body.minutes) && body.minutes >= 0
          ? Math.floor(body.minutes)
          : 30;
      const captureLimit =
        typeof body.captureLimit === "number" && Number.isFinite(body.captureLimit) && body.captureLimit >= 0
          ? Math.floor(body.captureLimit)
          : 15;
      const promptLimit =
        typeof body.promptLimit === "number" && Number.isFinite(body.promptLimit) && body.promptLimit >= 0
          ? Math.floor(body.promptLimit)
          : captureLimit;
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
          phone: typeof body.phone === "string" ? body.phone : "",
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
        phone: typeof body.phone === "string" ? body.phone : "",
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
        let body: {
          paymentStatus?: PaymentStatus;
          payerPhone?: string;
          phone?: string;
          paymentMethod?: string;
          razorpayPaymentId?: string;
          paidAmount?: number;
        } = {};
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
        const paymentMeta = {
          payerPhone: typeof body.payerPhone === "string" ? body.payerPhone : undefined,
          phone: typeof body.phone === "string" ? body.phone : undefined,
          paymentMethod: typeof body.paymentMethod === "string" ? body.paymentMethod : undefined,
          razorpayPaymentId: typeof body.razorpayPaymentId === "string" ? body.razorpayPaymentId : undefined,
          paidAmount: typeof body.paidAmount === "number" ? body.paidAmount : undefined,
        };
        if (isFirebaseConfigured()) {
          const updated = await updateFirestoreUserPayment(
            targetToken,
            body.paymentStatus,
            paymentMeta
          );
          if (!updated) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "Account token not found." }));
            return;
          }
          if (body.paymentStatus === "Paid" && updated.email) {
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
              ipAddress: getClientIpFromReq(req),
            });
            await flushReferralPortalStore();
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
          body.paymentStatus,
          paymentMeta
        );
        if (!updated) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Account token not found." }));
          return;
        }
        if (body.paymentStatus === "Paid" && updated.email) {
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
            ipAddress: getClientIpFromReq(req),
          });
          await flushReferralPortalStore();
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
          setMinutes?: number;
          deltaCaptures?: number;
          setCaptures?: number;
          deltaPrompts?: number;
          setPrompts?: number;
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
          setMinutes:
            typeof body.setMinutes === "number" ? body.setMinutes : undefined,
          deltaCaptures:
            typeof body.deltaCaptures === "number"
              ? body.deltaCaptures
              : undefined,
          setCaptures:
            typeof body.setCaptures === "number" ? body.setCaptures : undefined,
          deltaPrompts:
            typeof body.deltaPrompts === "number"
              ? body.deltaPrompts
              : undefined,
          setPrompts:
            typeof body.setPrompts === "number" ? body.setPrompts : undefined,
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

  // /api/admin/agents & /api/admin/agents/:id/status (Express parity + Firestore sync)
  if (segments[0] === "agents") {
    if (segments.length === 1 && method === "GET") {
      if (!requireAdmin(req, res, false)) return;
      res.setHeader("Cache-Control", "no-store");
      const localData = listAllAgentsForAdmin();
      const fbAgents = isFirebaseConfigured()
        ? await listFirestoreAdminAgents()
        : [];
      const agentMap = new Map<string, (typeof localData.agents)[number]>();
      for (const a of localData.agents) agentMap.set(a.id, a);
      for (const fa of fbAgents) {
        if (!agentMap.has(fa.id)) {
          agentMap.set(fa.id, {
            id: fa.id,
            name: fa.name,
            email: fa.email,
            status: fa.status,
            createdAt: fa.createdAt,
            demosCreated: 0,
            convertedSales: 0,
            totalCommissionEarned: 0,
            pendingPayout: 0,
            paidPayout: 0,
          });
        }
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          agents: Array.from(agentMap.values()),
          coupons: localData.coupons,
          missingSaleReports: localData.missingSaleReports,
        })
      );
      return;
    }

    if (segments.length === 1 && method === "POST") {
      if (!requireAdmin(req, res, true)) return;
      let body: {
        name?: string;
        email?: string;
        password?: string;
        status?: "Active" | "Suspended";
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }
      const result = createAgentAccount({
        name: String(body.name || ""),
        email: String(body.email || ""),
        password: String(body.password || ""),
        status: body.status === "Suspended" ? "Suspended" : "Active",
      });
      if (!result.ok) {
        res.statusCode = result.status;
        res.end(JSON.stringify({ ok: false, error: result.error }));
        return;
      }
      if (isFirebaseConfigured()) {
        await saveFirestoreAdminAgent({
          id: result.agent.id,
          name: result.agent.name,
          email: result.agent.email,
          status: result.agent.status,
          createdAt: result.agent.createdAt,
          updatedAt: new Date().toISOString(),
        });
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, agent: result.agent }));
      return;
    }

    if (segments.length === 3 && segments[2] === "status" && method === "PATCH") {
      if (!requireAdmin(req, res, true)) return;
      let body: { status?: "Active" | "Suspended" } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }
      if (body.status !== "Active" && body.status !== "Suspended") {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid agent status." }));
        return;
      }
      const agentId = segments[1];
      const updated = updateAgentStatus(agentId, body.status);
      const fbUpdated = isFirebaseConfigured()
        ? await updateFirestoreAdminAgentStatus(agentId, body.status)
        : false;
      if (!updated && !fbUpdated) {
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: "Agent not found." }));
        return;
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: true,
          agent: updated || { id: agentId, status: body.status },
        })
      );
      return;
    }
  }

  // /api/admin/coupons/:code/payout
  if (segments[0] === "coupons" && segments.length === 3 && segments[2] === "payout" && method === "PATCH") {
    if (!requireAdmin(req, res, true)) return;
    let body: { payoutStatus?: "NONE" | "PENDING" | "PAID" } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
      return;
    }
    if (
      body.payoutStatus !== "NONE" &&
      body.payoutStatus !== "PENDING" &&
      body.payoutStatus !== "PAID"
    ) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: "Invalid payout status." }));
      return;
    }
    const updated = updateCouponPayoutStatus(segments[1], body.payoutStatus);
    if (!updated) {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: "Coupon not found." }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, coupon: updated }));
    return;
  }

  // /api/admin/payouts (GET)
  if (segments[0] === "payouts" && method === "GET") {
    if (!requireAdmin(req, res, false)) return;
    res.setHeader("Cache-Control", "no-store");
    const localData = listAllAgentsForAdmin();
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        coupons: localData.coupons.filter(
          (c) => c.payoutStatus === "PENDING" || c.payoutStatus === "PAID"
        ),
        missingSaleReports: localData.missingSaleReports,
      })
    );
    return;
  }

  // /api/admin/release (GET / POST / PUT) — Inspect or publish/override latest desktop software version
  if (segments[0] === "release") {
    if (method === "GET") {
      if (!requireAdmin(req, res, false)) return;
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const release = await getLatestSoftwareRelease(forceRefresh);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, release }));
      return;
    }

    if (method === "POST" || method === "PUT") {
      if (!requireAdmin(req, res, true)) return;
      let body: {
        latestVersion?: string;
        releaseNotes?: string;
        windowsUrl?: string;
        macUrl?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }
      const admin = checkSession(req);
      const saved = await saveAdminSoftwareRelease({
        latestVersion: String(body.latestVersion || ""),
        releaseNotes:
          typeof body.releaseNotes === "string" ? body.releaseNotes : undefined,
        windowsUrl:
          typeof body.windowsUrl === "string" ? body.windowsUrl : undefined,
        macUrl: typeof body.macUrl === "string" ? body.macUrl : undefined,
        updatedBy: admin.subject || "Super Admin",
      });
      if (!saved.ok) {
        res.statusCode = saved.status;
        res.end(JSON.stringify({ ok: false, error: saved.error }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, release: saved.release }));
      return;
    }
  }

  // =========================================================================
  // Super Admin Customer Reviews Moderation (/api/admin/reviews)
  // =========================================================================
  if (segments[0] === "reviews") {
    if (method === "GET") {
      if (!requireAdmin(req, res, false)) return;
      try {
        const reviews = await listAllReviewsForAdmin();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, reviews }));
      } catch (err) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            ok: false,
            error:
              err instanceof Error ? err.message : "Failed to load reviews.",
          })
        );
      }
      return;
    }

    if (method === "PATCH" && segments[1]) {
      if (!requireAdmin(req, res, true)) return;
      let body: {
        published?: boolean;
        showOnHomepage?: boolean;
        isApproved?: boolean;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }
      try {
        const updated = await updateReviewModerationAdmin(
          decodeURIComponent(segments[1]),
          body
        );
        if (!updated.ok) {
          res.statusCode = updated.status;
          res.end(JSON.stringify({ ok: false, error: updated.error }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, review: updated.review }));
      } catch (err) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            ok: false,
            error:
              err instanceof Error ? err.message : "Failed to update review.",
          })
        );
      }
      return;
    }

    if (method === "DELETE" && segments[1]) {
      if (!requireAdmin(req, res, true)) return;
      try {
        const removed = await deleteReviewAdmin(decodeURIComponent(segments[1]));
        if (!removed.ok) {
          res.statusCode = removed.status;
          res.end(JSON.stringify({ ok: false, error: removed.error }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            ok: false,
            error:
              err instanceof Error ? err.message : "Failed to delete review.",
          })
        );
      }
      return;
    }
  }

  // =========================================================================
  // Super Admin Demo Bookings Management (/api/admin/demo-bookings)
  // =========================================================================
  if (segments[0] === "demo-bookings") {
    if (method === "GET") {
      if (!requireAdmin(req, res, false)) return;
      try {
        const bookings = await listAllDemoBookingsForAdmin();
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, bookings }));
      } catch (err) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Failed to load demo bookings.",
          })
        );
      }
      return;
    }

    if (method === "PATCH" && segments[1]) {
      if (!requireAdmin(req, res, true)) return;
      let body: { status?: unknown; meetingLink?: unknown } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON payload." }));
        return;
      }
      try {
        const updated = await updateDemoBookingAdmin(
          decodeURIComponent(segments[1]),
          body
        );
        if (!updated.ok) {
          res.statusCode = updated.status;
          res.end(JSON.stringify({ ok: false, error: updated.error }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, booking: updated.booking }));
      } catch (err) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Failed to update demo booking.",
          })
        );
      }
      return;
    }
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Admin endpoint not found." }));
}
