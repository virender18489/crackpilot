import crypto from "crypto";
import fs from "fs";
import path from "path";

export interface StoredWorkspaceCredential {
  email: string;
  name: string;
  phone?: string;
  passwordHash: string;
  resetTokenHash?: string;
  resetTokenExpiresAt?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AuthActivityLog {
  id: string;
  email: string;
  action: string;
  timestamp: string;
}

interface UserAuthDb {
  users: Record<string, StoredWorkspaceCredential>;
  activityLogs: AuthActivityLog[];
}

const DEFAULT_STORE_PATH = path.resolve(
  process.cwd(),
  "server",
  "data",
  "user-auth.json"
);

let storePath = DEFAULT_STORE_PATH;
let cachedDb: UserAuthDb | null = null;

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashWorkspacePassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyWorkspacePassword(password: string, storedHash: string): boolean {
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

const WORKSPACE_SESSION_COOKIE = "crackpilot_user_session";
const WORKSPACE_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getWorkspaceSessionSecret(): string {
  const explicit =
    (process.env.WORKSPACE_SESSION_SECRET || process.env.ADMIN_SESSION_SECRET || "").trim();
  if (explicit.length >= 16) return explicit;
  // Deterministic server-only key material so cookies verify reliably across serverless lambdas.
  const seed =
    process.env.FIREBASE_PRIVATE_KEY ||
    process.env.GROQ_API_KEY ||
    process.env.ADMIN_PASSWORD_HASH ||
    "crackpilot-workspace-dev-secret";
  return crypto.createHash("sha256").update(`cp-ws-hmac:${seed}`).digest("hex");
}

export interface WorkspaceSessionUser {
  id: string;
  name: string;
  email: string;
  role: "user" | "agent";
}

export function getWorkspaceCookieName(): string {
  return WORKSPACE_SESSION_COOKIE;
}

export function parseWorkspaceCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function signWorkspaceSessionToken(
  user: WorkspaceSessionUser,
  ttlMs = WORKSPACE_SESSION_TTL_MS
): string {
  const payload = Buffer.from(
    JSON.stringify({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      exp: Date.now() + ttlMs,
    }),
    "utf8"
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getWorkspaceSessionSecret())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyWorkspaceSessionToken(rawToken?: string | null): {
  valid: boolean;
  user: WorkspaceSessionUser | null;
} {
  if (!rawToken || typeof rawToken !== "string") return { valid: false, user: null };
  const dotIdx = rawToken.indexOf(".");
  if (dotIdx <= 0) return { valid: false, user: null };
  const payload = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  if (!payload || !sig) return { valid: false, user: null };

  try {
    const expectedSig = crypto
      .createHmac("sha256", getWorkspaceSessionSecret())
      .update(payload)
      .digest("base64url");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expectedSig, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, user: null };
    }
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    ) as Partial<WorkspaceSessionUser> & { exp?: number };
    if (!parsed.email || !parsed.exp || Date.now() > parsed.exp) {
      return { valid: false, user: null };
    }
    return {
      valid: true,
      user: {
        id: String(parsed.id || `usr-${parsed.email}`),
        name: String(parsed.name || parsed.email.split("@")[0] || "User"),
        email: String(parsed.email),
        role: parsed.role === "agent" ? "agent" : "user",
      },
    };
  } catch {
    return { valid: false, user: null };
  }
}

export function buildWorkspaceSetCookieHeader(
  user: WorkspaceSessionUser,
  isHttps = false
): string {
  const token = signWorkspaceSessionToken(user);
  const maxAgeSec = Math.floor(WORKSPACE_SESSION_TTL_MS / 1000);
  const secureFlag = isHttps ? "; Secure" : "";
  return `${WORKSPACE_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureFlag}`;
}

export function buildWorkspaceClearCookieHeader(isHttps = false): string {
  const secureFlag = isHttps ? "; Secure" : "";
  return `${WORKSPACE_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}

function hashPassword(password: string): string {
  return hashWorkspacePassword(password);
}

function verifyPassword(password: string, storedHash: string): boolean {
  return verifyWorkspacePassword(password, storedHash);
}

function loadDb(): UserAuthDb {
  if (cachedDb) return cachedDb;
  try {
    if (fs.existsSync(storePath)) {
      const raw = fs.readFileSync(storePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<UserAuthDb>;
      cachedDb = {
        users:
          parsed.users && typeof parsed.users === "object" ? parsed.users : {},
        activityLogs: Array.isArray(parsed.activityLogs)
          ? parsed.activityLogs
          : [],
      };
      return cachedDb;
    }
  } catch {
    // Recreate clean store on malformed file
  }
  cachedDb = { users: {}, activityLogs: [] };
  return cachedDb;
}

function saveDb(db: UserAuthDb): void {
  cachedDb = db;
  try {
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(storePath, JSON.stringify(db, null, 2), "utf8");
  } catch {
    // Keep in-memory state if filesystem is read-only
  }
}

export function configureUserAuthStorePathForTest(customPath: string): void {
  storePath = customPath;
  cachedDb = null;
}

export function resetUserAuthStoreForTest(): void {
  cachedDb = { users: {}, activityLogs: [] };
  if (fs.existsSync(storePath)) {
    try {
      fs.unlinkSync(storePath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function recordUserAuthActivity(email: string, action: string): AuthActivityLog {
  const db = loadDb();
  const entry: AuthActivityLog = {
    id: `authlog-${crypto.randomBytes(4).toString("hex")}`,
    email: normalizeEmail(email),
    action,
    timestamp: new Date().toISOString(),
  };
  db.activityLogs.unshift(entry);
  if (db.activityLogs.length > 500) {
    db.activityLogs = db.activityLogs.slice(0, 500);
  }
  saveDb(db);
  return entry;
}

export function listUserAuthActivity(email?: string): AuthActivityLog[] {
  const db = loadDb();
  if (!email) return [...db.activityLogs];
  const key = normalizeEmail(email);
  return db.activityLogs.filter((l) => l.email === key);
}

/**
 * Verifies an existing workspace user's password or registers credentials
 * on first sign-in / sign-up so subsequent password updates and logins are enforced.
 */
export function registerOrVerifyUserLogin(params: {
  email: string;
  name?: string;
  phone?: string;
  password?: string;
  mode?: "signin" | "signup";
}):
  | { ok: true; user: StoredWorkspaceCredential }
  | { ok: false; status: number; error: string } {
  const key = normalizeEmail(params.email);
  if (!key) {
    return { ok: false, status: 400, error: "Email address is required." };
  }

  const db = loadDb();
  const existing = db.users[key];
  const rawPassword = typeof params.password === "string" ? params.password : "";

  if (existing) {
    if (params.mode === "signup") {
      return {
        ok: false,
        status: 409,
        error: "An account with this email already exists. Please sign in.",
      };
    }
    if (!rawPassword) {
      return { ok: false, status: 401, error: "Invalid email or password." };
    }
    if (!verifyPassword(rawPassword, existing.passwordHash)) {
      return { ok: false, status: 401, error: "Invalid email or password." };
    }
    let dirty = false;
    if (params.name && params.name.trim()) {
      existing.name = params.name.trim();
      dirty = true;
    }
    if (params.phone && params.phone.trim() && !existing.phone) {
      existing.phone = params.phone.trim().slice(0, 40);
      dirty = true;
    }
    if (dirty) saveDb(db);
    return { ok: true, user: existing };
  }

  if (params.mode === "signin") {
    return {
      ok: false,
      status: 401,
      error: "Invalid email or password. Please sign up if you don't have an account.",
    };
  }

  // First login/signup for this email: require an explicit password (never fall back to a hardcoded default)
  if (!rawPassword || rawPassword.length < 6) {
    return {
      ok: false,
      status: 400,
      error: "Password of at least 6 characters is required to register or sign in.",
    };
  }
  const now = new Date().toISOString();
  const record: StoredWorkspaceCredential = {
    email: key,
    name:
      (params.name && params.name.trim()) ||
      key.split("@")[0] ||
      "Candidate",
    phone: params.phone ? params.phone.trim().slice(0, 40) : "",
    passwordHash: hashPassword(rawPassword),
    createdAt: now,
    updatedAt: now,
  };
  db.users[key] = record;
  saveDb(db);
  return { ok: true, user: record };
}

export function updateWorkspaceUserPassword(params: {
  email: string;
  oldPassword?: string;
  newPassword?: string;
  confirmNewPassword?: string;
}):
  | { ok: true; message: string }
  | { ok: false; status: number; error: string } {
  const key = normalizeEmail(params.email || "");
  const oldPassword = typeof params.oldPassword === "string" ? params.oldPassword : "";
  const newPassword = typeof params.newPassword === "string" ? params.newPassword : "";
  const confirmNewPassword =
    typeof params.confirmNewPassword === "string"
      ? params.confirmNewPassword
      : "";

  if (!oldPassword || !newPassword || !confirmNewPassword) {
    return {
      ok: false,
      status: 400,
      error: "Please fill in Old Password, New Password, and Confirm New Password.",
    };
  }

  if (!key) {
    return {
      ok: false,
      status: 401,
      error: "Please sign in to update your password.",
    };
  }

  const db = loadDb();
  const existing = db.users[key];
  if (!existing || !verifyPassword(oldPassword, existing.passwordHash)) {
    return {
      ok: false,
      status: 400,
      error: "Current password is incorrect.",
    };
  }

  if (newPassword.length < 6 || newPassword === oldPassword) {
    return {
      ok: false,
      status: 400,
      error:
        "New password must be at least 6 characters and different from your old password.",
    };
  }

  if (newPassword !== confirmNewPassword) {
    return {
      ok: false,
      status: 400,
      error: "New password and confirm password do not match.",
    };
  }

  existing.passwordHash = hashPassword(newPassword);
  existing.updatedAt = new Date().toISOString();
  saveDb(db);
  recordUserAuthActivity(key, "Password Updated");

  return {
    ok: true,
    message: "Password updated successfully!",
  };
}

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function createLocalPasswordResetToken(email: string):
  | { found: true; rawToken: string; expiresAt: number; name: string }
  | { found: false } {
  const key = normalizeEmail(email || "");
  if (!key) return { found: false };
  const db = loadDb();
  const existing = db.users[key];
  if (!existing) return { found: false };

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = Date.now() + PASSWORD_RESET_TTL_MS;

  existing.resetTokenHash = tokenHash;
  existing.resetTokenExpiresAt = expiresAt;
  existing.updatedAt = new Date().toISOString();
  saveDb(db);
  recordUserAuthActivity(key, "Password Reset Requested");

  return {
    found: true,
    rawToken,
    expiresAt,
    name: existing.name,
  };
}

export function resetLocalWorkspacePassword(params: {
  email: string;
  token: string;
  newPassword: string;
}):
  | { ok: true; message: string }
  | { ok: false; status: number; error: string } {
  const key = normalizeEmail(params.email || "");
  const rawToken = typeof params.token === "string" ? params.token.trim() : "";
  const newPassword = typeof params.newPassword === "string" ? params.newPassword : "";

  if (!key || !key.includes("@") || !rawToken) {
    return {
      ok: false,
      status: 400,
      error: "Reset token and valid email address are required.",
    };
  }
  if (newPassword.length < 6) {
    return {
      ok: false,
      status: 400,
      error: "New password must be at least 6 characters.",
    };
  }

  const db = loadDb();
  const existing = db.users[key];
  if (!existing || !existing.resetTokenHash || typeof existing.resetTokenExpiresAt !== "number") {
    return {
      ok: false,
      status: 400,
      error: "Invalid or expired password reset link.",
    };
  }

  if (existing.resetTokenExpiresAt <= Date.now()) {
    return {
      ok: false,
      status: 400,
      error: "This password reset link has expired. Please request a new one.",
    };
  }

  const candidateHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  if (!timingSafeEqualHex(candidateHash, existing.resetTokenHash)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid or expired password reset link.",
    };
  }

  existing.passwordHash = hashPassword(newPassword);
  delete existing.resetTokenHash;
  delete existing.resetTokenExpiresAt;
  existing.updatedAt = new Date().toISOString();
  saveDb(db);
  recordUserAuthActivity(key, "Password Reset Completed");

  return {
    ok: true,
    message: "Password has been reset successfully. You can now sign in.",
  };
}
