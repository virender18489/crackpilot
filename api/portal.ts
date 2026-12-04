import type { IncomingMessage, ServerResponse } from "http";
import {
  findAccountByEmail,
  getAdminCookieName,
  parseCookieHeader,
  verifyAdminSessionToken,
} from "../server/adminStore.ts";
import { verifyAdminCredentialsWithFirestore } from "../server/adminPasswordResetService.ts";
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
  processWithdrawalDecision,
  requestEmployeeWithdrawal,
  revokePortalSession,
  updateEmployeeBankDetails,
  verifyPortalSession,
  type ExternalCustomerLookupResult,
  type PortalSessionEntry,
} from "../server/referralPortalStore.ts";
import {
  appLog,
  applySecurityHeaders,
  checkRateLimit,
  getClientIpFromReq,
} from "../server/securityOps.ts";
import { listBillingInvoices } from "../server/workspaceDataStore.ts";
import {
  isFirebaseConfigured,
  lookupFirestoreCustomerByEmail,
} from "./_firebase.ts";
import type { WithdrawalStatus } from "../src/types.ts";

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

function extractBearerToken(req: IncomingMessage): string {
  const raw = String(req.headers.authorization || "");
  if (raw.toLowerCase().startsWith("bearer ")) {
    return raw.slice(7).trim();
  }
  return "";
}

function getAdminCookieSubject(req: IncomingMessage): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const rawCookie = cookies[getAdminCookieName()];
  const verified = verifyAdminSessionToken(rawCookie);
  return verified.valid && verified.subject ? verified.subject : null;
}

function resolveSubPath(req: IncomingMessage): {
  url: URL;
  segments: string[];
} {
  const url = new URL(req.url || "/api/portal", "http://localhost");
  const fromQuery = (url.searchParams.get("__path") || "").trim();
  const rawPath = fromQuery
    ? fromQuery
    : url.pathname.replace(/^\/api\/portal\/?/, "");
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

async function resolveExternalCustomer(
  cleanEmail: string
): Promise<ExternalCustomerLookupResult> {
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
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function requireAgentSession(
  req: IncomingMessage,
  res: ServerResponse
): PortalSessionEntry | null {
  const session = verifyPortalSession(extractBearerToken(req));
  if (!session || session.role !== "employee") {
    sendJson(res, 401, {
      ok: false,
      error: "Agent portal authentication required.",
    });
    return null;
  }
  return session;
}

function requireAdminSession(
  req: IncomingMessage,
  res: ServerResponse
): { email: string } | null {
  const session = verifyPortalSession(extractBearerToken(req));
  if (session && session.role === "admin") {
    return { email: session.email };
  }
  const cookieSubject = getAdminCookieSubject(req);
  if (cookieSubject) {
    return { email: cookieSubject };
  }
  sendJson(res, 401, {
    ok: false,
    error: "Super Admin authentication required.",
  });
  return null;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  const reqOrigin =
    typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (reqOrigin) {
    res.setHeader("Access-Control-Allow-Origin", reqOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PATCH,PUT,DELETE,OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type,Authorization,X-Requested-With,X-Crackpilot-Version"
  );
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  await hydrateReferralPortalStore();

  const { segments } = resolveSubPath(req);
  const method = (req.method || "GET").toUpperCase();
  const ipAddress = getClientIpFromReq(req);

  // POST /api/portal/login
  if (segments[0] === "login" && method === "POST") {
    const rl = checkRateLimit({
      key: `portal-login:${ipAddress}`,
      limit: 20,
      windowMs: 5 * 60_000,
    });
    if (!rl.allowed) {
      appLog("warn", "security", "Portal login rate limit exceeded", { ip: ipAddress });
      res.setHeader("Retry-After", String(rl.retryAfterSec));
      sendJson(res, 429, {
        ok: false,
        error: "Too many login attempts. Please wait.",
      });
      return;
    }

    let body: {
      role?: "employee" | "agent" | "admin" | "super_admin";
      email?: string;
      password?: string;
    } = {};
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
      return;
    }

    const normalizedRole =
      body.role === "admin" || body.role === "super_admin" ? "admin" : "employee";

    if (normalizedRole === "admin") {
      const check = await verifyAdminCredentialsWithFirestore(
        String(body.email || ""),
        String(body.password || "")
      );
      if (!check.valid) {
        sendJson(res, 401, {
          ok: false,
          error: "Invalid Super Admin email or password.",
        });
        return;
      }
      const portalToken = issuePortalAdminSession({
        email: check.subject,
        ipAddress,
      });
      await flushReferralPortalStore();
      sendJson(res, 200, {
        ok: true,
        role: "admin",
        portalToken,
        user: {
          id: "admin",
          name: "Super Admin",
          email: check.subject,
          role: "admin",
        },
      });
      return;
    }

    const result = loginPortalEmployee({
      email: String(body.email || ""),
      password: String(body.password || ""),
      ipAddress,
    });
    if (!result.ok) {
      sendJson(res, result.status, { ok: false, error: result.error });
      return;
    }
    await flushReferralPortalStore();
    sendJson(res, 200, {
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
    return;
  }

  // POST /api/portal/logout
  if (segments[0] === "logout" && method === "POST") {
    const token = extractBearerToken(req);
    if (token) revokePortalSession(token);
    sendJson(res, 200, { ok: true });
    return;
  }

  // Agent Portal routes: /api/portal/employee/* OR /api/portal/agent/*
  if (segments[0] === "employee" || segments[0] === "agent") {
    const sub = segments[1] || "";

    if (sub === "dashboard" && method === "GET") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      const data = getEmployeePortalDashboard(sess.actorId);
      if (!data) {
        sendJson(res, 404, { ok: false, error: "Agent account not found." });
        return;
      }
      sendJson(res, 200, { ok: true, ...data });
      return;
    }

    if (sub === "check-email" && method === "POST") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      let body: { email?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const cleanEmail = String(body.email || "").trim().toLowerCase();
      const externalResult = cleanEmail
        ? await resolveExternalCustomer(cleanEmail)
        : null;
      const result = checkReferralEmailEligibility({
        employeeId: sess.actorId,
        customerEmail: cleanEmail,
        externalResult,
        ipAddress,
      });
      if (!result.ok) {
        sendJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      await flushReferralPortalStore();
      sendJson(res, 200, { ok: true, check: result.check, log: result.log });
      return;
    }

    if (sub === "referrals" && method === "POST") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      let body: { email?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const cleanEmail = String(body.email || "").trim().toLowerCase();
      const externalResult = cleanEmail
        ? await resolveExternalCustomer(cleanEmail)
        : null;
      const result = assignReferralToEmployee({
        employeeId: sess.actorId,
        customerEmail: cleanEmail,
        externalResult,
        ipAddress,
      });
      await flushReferralPortalStore();
      if (!result.ok) {
        sendJson(res, result.status, {
          ok: false,
          error: result.error,
          check: result.check,
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        referral: result.referral,
        commissionInr: result.commissionInr,
        ledgerEntry: result.ledgerEntry,
        employee: result.employee,
        check: result.check,
      });
      return;
    }

    if (sub === "bank-details" && method === "POST") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      let body: {
        accountHolderName?: string;
        accountNumber?: string;
        ifscCode?: string;
        bankName?: string;
        upiId?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const result = updateEmployeeBankDetails({
        employeeId: sess.actorId,
        bankDetails: {
          accountHolderName: String(body.accountHolderName || ""),
          accountNumber: String(body.accountNumber || ""),
          ifscCode: String(body.ifscCode || ""),
          bankName: String(body.bankName || ""),
          upiId: String(body.upiId || ""),
        },
        ipAddress,
      });
      if (!result.ok) {
        sendJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      await flushReferralPortalStore();
      sendJson(res, 200, { ok: true, employee: result.employee });
      return;
    }

    if (sub === "withdrawals" && method === "POST") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      let body: { upiId?: string; amount?: number } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const result = requestEmployeeWithdrawal({
        employeeId: sess.actorId,
        upiId: String(body.upiId || ""),
        amount: Number(body.amount || 0),
        ipAddress,
      });
      if (!result.ok) {
        sendJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      await flushReferralPortalStore();
      sendJson(res, 200, {
        ok: true,
        withdrawal: result.withdrawal,
        ledgerEntry: result.ledgerEntry,
        employee: result.employee,
      });
      return;
    }

    if (sub === "password" && method === "POST") {
      const sess = requireAgentSession(req, res);
      if (!sess) return;
      let body: { currentPassword?: string; newPassword?: string } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
      const result = changeEmployeePassword({
        employeeId: sess.actorId,
        currentPassword: String(body.currentPassword || ""),
        newPassword: String(body.newPassword || ""),
        ipAddress,
      });
      if (!result.ok) {
        sendJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      await flushReferralPortalStore();
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // Super Admin Portal routes: /api/portal/admin/*
  if (segments[0] === "admin") {
    const sess = requireAdminSession(req, res);
    if (!sess) return;

    const sub = segments[1] || "";

    if (sub === "dashboard" && method === "GET") {
      sendJson(res, 200, { ok: true, ...getAdminPortalDashboard() });
      return;
    }

    // /api/portal/admin/employees OR /api/portal/admin/agents
    if (sub === "employees" || sub === "agents") {
      if (segments.length === 2 && method === "POST") {
        let body: {
          name?: string;
          email?: string;
          password?: string;
          status?: "Active" | "Suspended";
        } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
          return;
        }
        const result = createPortalEmployee({
          name: String(body.name || ""),
          email: String(body.email || ""),
          password: String(body.password || ""),
          status: body.status === "Suspended" ? "Suspended" : "Active",
          adminEmail: sess.email,
          ipAddress,
        });
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, error: result.error });
          return;
        }
        await flushReferralPortalStore();
        sendJson(res, 200, { ok: true, employee: result.employee });
        return;
      }

      const targetId = segments[2] || "";
      const action = segments[3] || "";

      if (targetId && action === "inspect" && method === "GET") {
        const detail = getAdminAgentInspection(targetId);
        if (!detail) {
          sendJson(res, 404, { ok: false, error: "Agent not found." });
          return;
        }
        sendJson(res, 200, { ok: true, ...detail });
        return;
      }

      if (targetId && action === "status" && method === "PATCH") {
        let body: { status?: "Active" | "Suspended" } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
          return;
        }
        if (body.status !== "Active" && body.status !== "Suspended") {
          sendJson(res, 400, { ok: false, error: "Invalid agent status." });
          return;
        }
        const updated = adminUpdateEmployeeStatus({
          employeeId: targetId,
          status: body.status,
          adminEmail: sess.email,
          ipAddress,
        });
        if (!updated) {
          sendJson(res, 404, { ok: false, error: "Agent not found." });
          return;
        }
        await flushReferralPortalStore();
        sendJson(res, 200, { ok: true, employee: updated });
        return;
      }

      if (targetId && action === "reset-password" && method === "POST") {
        let body: { newPassword?: string } = {};
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
          return;
        }
        const result = adminResetEmployeePassword({
          employeeId: targetId,
          newPassword: String(body.newPassword || ""),
          adminEmail: sess.email,
          ipAddress,
        });
        if (!result.ok) {
          sendJson(res, result.status, { ok: false, error: result.error });
          return;
        }
        await flushReferralPortalStore();
        sendJson(res, 200, { ok: true, employee: result.employee });
        return;
      }
    }

    // /api/portal/admin/withdrawals/:id/decision
    if (
      sub === "withdrawals" &&
      segments[2] &&
      segments[3] === "decision" &&
      (method === "POST" || method === "PATCH")
    ) {
      let body: {
        decision?: WithdrawalStatus | "REJECTED";
        status?: WithdrawalStatus | "REJECTED";
        remarks?: string;
      } = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload." });
        return;
      }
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
        sendJson(res, 400, {
          ok: false,
          error:
            "Status must be PENDING, APPROVED, DECLINED, or CANCELLED.",
        });
        return;
      }
      const result = processWithdrawalDecision({
        withdrawalId: Number(segments[2]),
        decision: rawDecision as WithdrawalStatus | "REJECTED",
        remarks: typeof body.remarks === "string" ? body.remarks : undefined,
        adminEmail: sess.email,
        ipAddress,
      });
      if (!result.ok) {
        sendJson(res, result.status, { ok: false, error: result.error });
        return;
      }
      await flushReferralPortalStore();
      sendJson(res, 200, {
        ok: true,
        withdrawal: result.withdrawal,
        employee: result.employee,
      });
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: "Portal endpoint not found." });
}
