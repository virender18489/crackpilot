import crypto from "crypto";
import type { IncomingMessage, ServerResponse } from "http";
import {
  buildQuotaSnapshot,
  createManagedAccount,
  type AccountType,
} from "../../../server/adminStore.ts";
import {
  buildFirestoreQuotaSnapshot,
  createFirestoreAdminUser,
  isFirebaseConfigured,
} from "../../_firebase.ts";
import {
  applyAdminCors,
  readAdminJsonBody,
  requireVercelAdmin,
} from "../_auth.ts";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  if (applyAdminCors(req, res)) return;

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  if (!requireVercelAdmin(req, res, true)) return;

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
    body = await readAdminJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const type: AccountType = body.accountType === "REGULAR" ? "REGULAR" : "DEMO";
  const cleanLabel =
    String(body.label || "").trim() ||
    (type === "DEMO"
      ? `Live Demo #${crypto.randomBytes(2).toString("hex").toUpperCase()}`
      : "New User");
  const minutes = Number(body.minutes) > 0 ? Number(body.minutes) : 30;
  const captureLimit =
    Number(body.captureLimit) > 0 ? Number(body.captureLimit) : 15;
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
}
