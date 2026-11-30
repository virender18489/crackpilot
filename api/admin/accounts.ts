import crypto from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  computeAdminStats,
  createManagedAccount,
  listAllAccounts,
  type PaymentStatus,
  type PlanType,
} from "../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  isFirebaseConfigured,
  listFirestoreAdminUsers,
} from "../_firebase.ts";
import {
  applyAdminCors,
  readAdminJsonBody,
  requireVercelAdmin,
} from "./_auth.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (applyAdminCors(req, res)) return;

  if (req.method === "GET") {
    if (!requireVercelAdmin(req, res, false)) return;
    const url = new URL(req.url || "/", "http://localhost");
    const search = (url.searchParams.get("search") || "").trim();
    const rawFilter = (url.searchParams.get("filter") || "all").trim();
    const allowed = ["all", "paid", "pending", "active", "demo", "expired"] as const;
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

  if (req.method === "POST") {
    if (!requireVercelAdmin(req, res, true)) return;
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
      body = await readAdminJsonBody(req);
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
    const minutes = Number(body.minutes) > 0 ? Number(body.minutes) : isDemo ? 30 : 240;
    const captureLimit =
      Number(body.captureLimit) > 0 ? Number(body.captureLimit) : isDemo ? 15 : 80;
    const promptLimit =
      Number(body.promptLimit) > 0 ? Number(body.promptLimit) : captureLimit;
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
        expiryHours:
          body.expiryHours === null
            ? 48
            : Number(body.expiryHours) > 0
              ? Number(body.expiryHours)
              : 48,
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
      expiryHours:
        body.expiryHours === null
          ? 48
          : Number(body.expiryHours) > 0
            ? Number(body.expiryHours)
            : 48,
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

  res.statusCode = 405;
  res.end(JSON.stringify({ error: "Method not allowed." }));
}
