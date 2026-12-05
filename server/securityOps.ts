import fs from "fs";
import type { IncomingMessage, ServerResponse } from "http";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type LogLevel = "info" | "warn" | "error";
export type LogCategory =
  | "auth"
  | "security"
  | "latency"
  | "stt"
  | "llm"
  | "payment"
  | "system";

export interface StructuredLogEntry {
  id: string;
  ts: string;
  level: LogLevel;
  category: LogCategory;
  message: string;
  latencyMs?: number;
  meta?: Record<string, unknown>;
}

const MAX_LOG_ENTRIES = 500;
const LOG_DIR = path.resolve(__dirname, "..", "logs");
const LOG_FILE = path.join(LOG_DIR, "crackpilot.log");
const logRing: StructuredLogEntry[] = [];
let logSeq = 0;
let logDirInitPromise: Promise<void> | null = null;

const SENSITIVE_KEY_RE =
  /password|secret|private_key|api_key|apikey|authorization|cookie|tokenHash/i;

function redactValue(key: string, val: unknown): unknown {
  if (SENSITIVE_KEY_RE.test(key) && typeof val === "string") {
    if (val.length <= 6) return "***";
    return `${val.slice(0, 3)}***${val.slice(-2)}`;
  }
  if (typeof val === "string" && val.length > 500) {
    return `${val.slice(0, 500)}...[truncated]`;
  }
  return val;
}

function sanitizeMeta(
  meta?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = sanitizeMeta(v as Record<string, unknown>);
    } else {
      out[k] = redactValue(k, v);
    }
  }
  return out;
}

/**
 * Structured ring-buffer + local file logger for API latency, security events, and runtime errors.
 */
export function appLog(
  level: LogLevel,
  category: LogCategory,
  message: string,
  meta?: Record<string, unknown> & { latencyMs?: number }
): StructuredLogEntry {
  const { latencyMs, ...restMeta } = meta || {};
  const entry: StructuredLogEntry = {
    id: `log-${Date.now()}-${++logSeq}`,
    ts: new Date().toISOString(),
    level,
    category,
    message,
    ...(typeof latencyMs === "number" && Number.isFinite(latencyMs)
      ? { latencyMs: Math.round(latencyMs) }
      : {}),
    ...(Object.keys(restMeta).length > 0
      ? { meta: sanitizeMeta(restMeta) }
      : {}),
  };

  logRing.unshift(entry);
  if (logRing.length > MAX_LOG_ENTRIES) {
    logRing.length = MAX_LOG_ENTRIES;
  }

  if (!process.env.VERCEL && process.env.NODE_ENV !== "test") {
    try {
      if (!logDirInitPromise) {
        logDirInitPromise = fs.promises
          .mkdir(LOG_DIR, { recursive: true })
          .then(() => undefined)
          .catch(() => undefined);
      }
      void logDirInitPromise.then(() => {
        fs.appendFile(LOG_FILE, `${JSON.stringify(entry)}\n`, () => {});
      });
    } catch {
      // Never crash request handling on log write errors
    }
  }

  return entry;
}

export function getRecentLogs(opts?: {
  category?: string;
  level?: string;
  limit?: number;
}): StructuredLogEntry[] {
  const limit = Math.max(1, Math.min(200, Number(opts?.limit) || 100));
  return logRing
    .filter((entry) => {
      if (opts?.category && opts.category !== "all" && entry.category !== opts.category) {
        return false;
      }
      if (opts?.level && opts.level !== "all" && entry.level !== opts.level) {
        return false;
      }
      return true;
    })
    .slice(0, limit);
}

export function getLatencySummary(): {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  lastMs: number | null;
  recentSlow: StructuredLogEntry[];
} {
  const samples = logRing
    .filter((e) => typeof e.latencyMs === "number" && e.category === "latency")
    .map((e) => e.latencyMs as number);

  if (samples.length === 0) {
    return { count: 0, p50Ms: null, p95Ms: null, lastMs: null, recentSlow: [] };
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)] ?? null;
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? null;
  const recentSlow = logRing
    .filter(
      (e) =>
        e.category === "latency" &&
        typeof e.latencyMs === "number" &&
        e.latencyMs > 500
    )
    .slice(0, 15);

  return {
    count: samples.length,
    p50Ms,
    p95Ms,
    lastMs: samples[0] ?? null,
    recentSlow,
  };
}

// =========================================================================
// Sliding-Window Rate Limiter
// =========================================================================
interface RateBucket {
  hits: number[];
}

const rateBuckets = new Map<string, RateBucket>();
let lastPruneAt = Date.now();

export function resetRateLimitsForTest(): void {
  rateBuckets.clear();
}

export function checkRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = params.nowMs ?? Date.now();
  const cutoff = now - params.windowMs;

  if (now - lastPruneAt > 60_000) {
    lastPruneAt = now;
    for (const [k, bucket] of rateBuckets.entries()) {
      bucket.hits = bucket.hits.filter((ts) => ts > now - 15 * 60_000);
      if (bucket.hits.length === 0) {
        rateBuckets.delete(k);
      }
    }
  }

  let bucket = rateBuckets.get(params.key);
  if (!bucket) {
    bucket = { hits: [] };
    rateBuckets.set(params.key, bucket);
  }
  bucket.hits = bucket.hits.filter((ts) => ts > cutoff);

  if (bucket.hits.length >= params.limit) {
    const oldest = bucket.hits[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + params.windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  bucket.hits.push(now);
  return {
    allowed: true,
    remaining: Math.max(0, params.limit - bucket.hits.length),
    retryAfterSec: 0,
  };
}

export function getClientIpFromReq(req: IncomingMessage): string {
  const fwd = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    ?.trim();
  return fwd || req.socket?.remoteAddress || "127.0.0.1";
}

// =========================================================================
// Security Headers, Strict API CORS, Input Sanitization & Safe Error Scrubbing
// =========================================================================
export const PRODUCTION_CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://apis.google.com https://www.gstatic.com https://accounts.google.com https://*.firebaseapp.com https://*.vercel-insights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://*.googleusercontent.com https://*.gstatic.com https://checkout.razorpay.com https://crackpilot.vercel.app",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self' https://crackpilot.vercel.app https://*.vercel.app https://*.firebaseio.com https://*.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://api.deepgram.com wss://api.deepgram.com https://api.groq.com https://api.openai.com https://api.razorpay.com https://lumberjack.razorpay.com https://checkout.razorpay.com",
  "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://accounts.google.com https://*.firebaseapp.com",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export function applySecurityHeaders(
  req: IncomingMessage,
  res: ServerResponse
): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=()");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains; preload"
  );
  // Keep CSP on non-API HTML or optional consumers without breaking JSON/SSE
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  if (proto === "https" && !res.getHeader("Strict-Transport-Security")) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload"
    );
  }
}

const DEFAULT_ALLOWED_API_ORIGINS = [
  "https://crackpilot.vercel.app",
  "https://www.crackpilot.vercel.app",
];

export function isAllowedApiOrigin(
  req: IncomingMessage,
  originHeader?: string
): boolean {
  if (!originHeader) return true;
  const trimmed = originHeader.trim();
  if (!trimmed) return true;

  // Allow local Electron desktop renderer origins (file://, app://, electron://)
  const lower = trimmed.toLowerCase();
  if (
    lower === "null" ||
    lower.startsWith("file://") ||
    lower.startsWith("app://") ||
    lower.startsWith("electron://") ||
    lower.startsWith("capacitor://")
  ) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmed);
  } catch {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  if (DEFAULT_ALLOWED_API_ORIGINS.includes(normalizedOrigin)) {
    return true;
  }

  const hostHeader = String(
    req.headers["x-forwarded-host"] || req.headers.host || ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader) {
    return true;
  }

  // Allow local dev / Electron loopback origins
  const hostname = parsedOrigin.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  ) {
    return true;
  }

  // Allow explicit Vercel preview or configured origins via env
  const envOrigins = [
    process.env.ALLOWED_API_ORIGINS || "",
    process.env.ALLOWED_ADMIN_ORIGINS || "",
    process.env.APP_URL || "",
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
  ]
    .join(",")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
  if (envOrigins.includes(normalizedOrigin)) {
    return true;
  }

  return false;
}

export function applyStrictApiCors(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: {
    methods?: string;
    headers?: string;
    contentType?: string;
    cacheControl?: string;
    allowCredentials?: boolean;
  }
): boolean {
  applySecurityHeaders(req, res);
  const origin =
    typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (origin) {
    if (!isAllowedApiOrigin(req, origin)) {
      appLog("warn", "security", "Blocked cross-origin API request", {
        origin,
        ip: getClientIpFromReq(req),
        url: req.url,
      });
      res.setHeader("Content-Type", "application/json");
      res.statusCode = 403;
      res.end(
        JSON.stringify({
          ok: false,
          error: "Cross-origin API access blocked by security policy.",
        })
      );
      return true;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    if (opts?.allowCredentials !== false) {
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    res.setHeader("Vary", "Origin");
  }

  res.setHeader(
    "Access-Control-Allow-Methods",
    opts?.methods || "GET,POST,PUT,PATCH,DELETE,OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    opts?.headers ||
      "Content-Type,Authorization,X-Requested-With,X-Crackpilot-Version"
  );
  if (opts?.contentType) {
    res.setHeader("Content-Type", opts.contentType);
  }
  if (opts?.cacheControl !== undefined) {
    res.setHeader("Cache-Control", opts.cacheControl);
  } else {
    res.setHeader("Cache-Control", "no-store");
  }

  if ((req.method || "").toUpperCase() === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

export function isTrustedAdminOrigin(
  req: IncomingMessage,
  originHeader?: string
): boolean {
  if (!originHeader) return true;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  if (DEFAULT_ALLOWED_API_ORIGINS.includes(normalizedOrigin)) {
    return true;
  }

  const hostHeader = String(
    req.headers["x-forwarded-host"] || req.headers.host || ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase();

  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader) {
    return true;
  }

  // Allow explicit allowlist via env (comma-separated origins)
  const allowlist = [
    process.env.ALLOWED_ADMIN_ORIGINS || "",
    process.env.ALLOWED_API_ORIGINS || "",
    process.env.APP_URL || "",
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
  ]
    .join(",")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
  if (allowlist.includes(normalizedOrigin)) {
    return true;
  }

  // Allow local Electron/dev loopback origins when running locally
  const hostname = parsedOrigin.hostname.toLowerCase();
  if (
    (hostname === "localhost" || hostname === "127.0.0.1") &&
    (hostHeader.startsWith("localhost") || hostHeader.startsWith("127.0.0.1"))
  ) {
    return true;
  }

  return false;
}

export function applyStrictAdminCors(
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  applySecurityHeaders(req, res);
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (origin) {
    if (!isTrustedAdminOrigin(req, origin)) {
      res.setHeader("Content-Type", "application/json");
      res.statusCode = 403;
      res.end(JSON.stringify({ error: "Cross-origin admin access blocked." }));
      return true;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PATCH,DELETE,OPTIONS"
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
    return true;
  }
  return false;
}

// =========================================================================
// Input Sanitization, Payload Limits, Masking & Safe Error Scrubbing
// =========================================================================
export function sanitizePlainText(raw: unknown, maxLen = 1000): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/on\w+\s*=/gi, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, maxLen);
}

export function sanitizeEmail(raw: unknown): string {
  const cleaned = sanitizePlainText(raw, 254).toLowerCase();
  if (!cleaned) return "";
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleaned);
  return ok ? cleaned : "";
}

export function sanitizePhone(raw: unknown): string {
  const cleaned = sanitizePlainText(raw, 40).replace(/[^0-9+\-()\s]/g, "").trim();
  return cleaned.slice(0, 24);
}

export function maskClientIp(ip: string): string {
  const clean = String(ip || "").trim().replace(/^::ffff:/i, "");
  if (!clean) return "Unknown IP";
  if (clean.includes(".")) {
    const parts = clean.split(".");
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.xxx.${parts[3]}`;
    }
  }
  if (clean.includes(":")) {
    const parts = clean.split(":").filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:****:${parts[parts.length - 1]}`;
    }
  }
  return "Unknown IP";
}

export function maskUserAgent(ua: string): string {
  const clean = sanitizePlainText(ua, 240);
  if (!clean) return "Unknown Device";
  const browser = /Edg\//i.test(clean)
    ? "Microsoft Edge"
    : /Chrome\//i.test(clean)
      ? "Chrome"
      : /Firefox\//i.test(clean)
        ? "Firefox"
        : /Safari\//i.test(clean)
          ? "Safari"
          : /Electron\//i.test(clean)
            ? "Crackpilot Desktop"
            : "Browser";
  const os = /Windows/i.test(clean)
    ? "Windows"
    : /Mac OS X|Macintosh/i.test(clean)
      ? "macOS"
      : /Android/i.test(clean)
        ? "Android"
        : /iPhone|iPad|iOS/i.test(clean)
          ? "iOS"
          : /Linux/i.test(clean)
            ? "Linux"
            : "Desktop";
  return `${browser} on ${os}`;
}

export class PayloadTooLargeError extends Error {
  readonly status = 413;
  constructor(maxBytes: number) {
    super(`Request payload exceeds maximum allowed size (${Math.round(maxBytes / 1024)}KB).`);
    this.name = "PayloadTooLargeError";
  }
}

export async function readJsonBodySafe<T>(
  req: IncomingMessage,
  maxBytes = 128 * 1024
): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object" && !Buffer.isBuffer(existing)) {
    const approxSize = Buffer.byteLength(JSON.stringify(existing), "utf8");
    if (approxSize > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    return existing as T;
  }

  const contentLengthHeader = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

const INTERNAL_LEAK_RE =
  /projects\/|databases\/|documents\/|firestore|googleapis|gsk_|AIza|sk-|re_|BEGIN PRIVATE KEY|at\s+\S+\s+\(|node_modules|ECONNREFUSED|ENOTFOUND|stack:/i;

export function sanitizeSafeErrorMessage(
  err: unknown,
  fallback = "Request could not be completed. Please try again."
): string {
  if (err instanceof PayloadTooLargeError) {
    return err.message;
  }
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const cleaned = sanitizePlainText(raw, 240);
  if (!cleaned || INTERNAL_LEAK_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

