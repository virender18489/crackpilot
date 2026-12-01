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
      if (!fs.existsSync(LOG_DIR)) {
        fs.mkdirSync(LOG_DIR, { recursive: true });
      }
      fs.appendFile(LOG_FILE, `${JSON.stringify(entry)}\n`, () => {});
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
// Security Headers & Strict Admin CORS
// =========================================================================
export function applySecurityHeaders(
  req: IncomingMessage,
  res: ServerResponse
): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), payment=(), usb=()");
  res.setHeader("X-XSS-Protection", "0");
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  if (proto === "https") {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }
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
  const allowlist = (process.env.ALLOWED_ADMIN_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.includes(parsedOrigin.origin.toLowerCase())) {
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
    "Content-Type,Authorization,X-Requested-With"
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
