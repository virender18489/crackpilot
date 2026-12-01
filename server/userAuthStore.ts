import crypto from "crypto";
import fs from "fs";
import path from "path";

export interface StoredWorkspaceCredential {
  email: string;
  name: string;
  passwordHash: string;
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

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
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
  password?: string;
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
    if (!rawPassword) {
      return { ok: false, status: 401, error: "Invalid email or password." };
    }
    if (!verifyPassword(rawPassword, existing.passwordHash)) {
      return { ok: false, status: 401, error: "Invalid email or password." };
    }
    if (params.name && params.name.trim()) {
      existing.name = params.name.trim();
      saveDb(db);
    }
    return { ok: true, user: existing };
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
