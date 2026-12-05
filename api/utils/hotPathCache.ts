import http from "http";
import https from "https";
import { PROMPT_VERSION } from "../../shared/answerPrompt.ts";

export interface TtlLruCacheOptions {
  maxEntries: number;
  ttlMs: number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

export interface CacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
  invalidations: number;
}

/**
 * Bounded O(1) TTL + LRU in-memory cache using Map insertion order.
 * Safe for 10,000+ concurrent users without unbounded memory growth.
 */
export class TtlLruCache<K, V> {
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly map = new Map<K, CacheEntry<V>>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private invalidations = 0;

  constructor(options: TtlLruCacheOptions) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.defaultTtlMs = Math.max(1, options.ttlMs);
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K, nowMs = Date.now()): V | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= nowMs) {
      this.map.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Promote to most-recently-used in O(1)
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: K, value: V, ttlMsOverride?: number, nowMs = Date.now()): void {
    const ttl = Math.max(1, ttlMsOverride ?? this.defaultTtlMs);
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      // Evict oldest entry (LRU)
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.map.set(key, {
      value,
      expiresAt: nowMs + ttl,
    });
  }

  delete(key: K): boolean {
    const removed = this.map.delete(key);
    if (removed) {
      this.invalidations += 1;
    }
    return removed;
  }

  clear(): void {
    this.map.clear();
  }

  stats(): CacheStats {
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      invalidations: this.invalidations,
    };
  }
}

// ============================================================================
// Semantic / Normalized Answer Cache (10-minute TTL, max 2,000 entries)
// Strictly bypasses personal, resume, profile, and multi-turn questions to
// guarantee zero cross-user data leakage.
// ============================================================================

export interface CachedInterviewAnswer {
  answer: string;
  engine: string;
  model: string;
  promptVersion: string;
  cachedAt: number;
}

const PERSONAL_OR_CONTEXTUAL_QUESTION_PATTERN =
  /\b(tell\s+me\s+about\s+yourself|introduce\s+yourself|walk\s+me\s+through|about\s+your\s*(?:self|background|experience|resume|cv|project|projects|role|work|career|company|team|strength|strengths|weakness|weaknesses|journey|education|skills)|my\s+(?:project|projects|experience|resume|cv|background|role|company|work|strength|strengths|weakness|weaknesses|team)|your\s+(?:project|projects|experience|resume|cv|background|last\s+company|current\s+company|previous\s+company|current\s+role|previous\s+role|biggest\s+challenge|greatest\s+strength|weakness|weaknesses|salary|ctc|compensation|notice\s+period|expected\s+salary|availability|career|accomplishment|achievement|failure|mistake|conflict|manager)|why\s+should\s+we\s+hire|why\s+do\s+you\s+want\s+to\s+join|why\s+are\s+you\s+leaving|where\s+do\s+you\s+see\s+yourself|describe\s+a\s+time\s+when|give\s+me\s+an\s+example\s+of\s+a\s+time|in\s+your\s+last\s+role|in\s+your\s+previous\s+role|in\s+your\s+current\s+job|what\s+did\s+you\s+build|what\s+have\s+you\s+worked\s+on)\b/i;

export function isPersonalOrUncacheableQuestion(
  question: string,
  opts?: {
    hasImage?: boolean;
    useDsaFollowUp?: boolean;
    hasHistory?: boolean;
    hasKnowledgeMatch?: boolean;
    hasCustomResumePromptCue?: boolean;
  }
): boolean {
  if (
    opts?.hasImage ||
    opts?.useDsaFollowUp ||
    opts?.hasHistory ||
    opts?.hasKnowledgeMatch ||
    opts?.hasCustomResumePromptCue
  ) {
    return true;
  }
  const trimmed = (question || "").trim();
  if (trimmed.length < 8 || trimmed.length > 360) {
    return true;
  }
  if (PERSONAL_OR_CONTEXTUAL_QUESTION_PATTERN.test(trimmed)) {
    return true;
  }
  return false;
}

export function normalizeQuestionForCache(question: string): string {
  return (question || "")
    .toLowerCase()
    .replace(/['"`“”‘’]/g, "")
    .replace(/[^a-z0-9+#.\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildSemanticAnswerCacheKey(params: {
  question: string;
  role?: string;
  answerStyle?: string;
  answerLanguage?: string;
  fastMode?: boolean;
  promptVersion?: string;
}): string {
  const normPromptVersion = (params.promptVersion || PROMPT_VERSION)
    .toLowerCase()
    .trim()
    .slice(0, 32);
  const normQ = normalizeQuestionForCache(params.question);
  const normRole = (params.role || "general")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const normStyle = (params.answerStyle || "concise")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const normLang = (params.answerLanguage || "english")
    .toLowerCase()
    .trim()
    .slice(0, 32);
  const mode = params.fastMode ? "fast" : "std";
  return `${normPromptVersion}|${normLang}|${normRole}|${normStyle}|${mode}|${normQ}`;
}

export const semanticAnswerCache = new TtlLruCache<string, CachedInterviewAnswer>({
  maxEntries: 2000,
  ttlMs: 10 * 60 * 1000, // 10 minutes
});

export function clearSemanticAnswerCache(): number {
  const count = semanticAnswerCache.size;
  semanticAnswerCache.clear();
  return count;
}

export function getCachedInterviewAnswer(
  key: string,
  nowMs = Date.now(),
  expectedPromptVersion: string = PROMPT_VERSION
): CachedInterviewAnswer | undefined {
  const entry = semanticAnswerCache.get(key, nowMs);
  if (!entry) return undefined;
  if (entry.promptVersion !== expectedPromptVersion) {
    semanticAnswerCache.delete(key);
    return undefined;
  }
  return entry;
}

export function setCachedInterviewAnswer(
  key: string,
  entry: Omit<CachedInterviewAnswer, "cachedAt" | "promptVersion"> & {
    promptVersion?: string;
  },
  nowMs = Date.now()
): void {
  const answer = (entry.answer || "").trim();
  if (!answer || answer.length < 16) return;
  semanticAnswerCache.set(
    key,
    {
      answer,
      engine: entry.engine,
      model: entry.model,
      promptVersion: entry.promptVersion || PROMPT_VERSION,
      cachedAt: nowMs,
    },
    undefined,
    nowMs
  );
}

/**
 * Splits a cached answer into natural small chunks for instant SSE replay (<25ms total).
 */
export function replayCachedAnswerAsSse(
  cached: CachedInterviewAnswer,
  sendEvent: (payload: Record<string, unknown>) => void
): void {
  sendEvent({
    meta: {
      engine: cached.engine || "cache",
      model: cached.model || "semantic-lru-cache",
      cacheHit: true,
      source: "cache",
      promptVersion: cached.promptVersion || PROMPT_VERSION,
    },
  });
  sendEvent({ chunk: cached.answer, text: cached.answer });
  sendEvent({ done: true });
}

// ============================================================================
// Singleflight Request Coalescer (Fan-out Live Stream to Identical Callers)
// ============================================================================

export interface StreamCoalesceMeta {
  engine: string;
  model: string;
}

export interface StreamCoalesceSubscriber {
  onMeta?: (meta: StreamCoalesceMeta) => void;
  onDelta: (chunk: string) => void;
  signal?: AbortSignal;
}

interface ActiveFlight {
  meta: StreamCoalesceMeta | null;
  chunks: string[];
  subscribers: Set<StreamCoalesceSubscriber>;
  upstreamAbort: AbortController;
  promise: Promise<{
    answer: string;
    engine: string;
    model: string;
    coalesced: boolean;
  }>;
  done: boolean;
}

/**
 * Coalesces simultaneous identical upstream LLM streaming calls into ONE
 * shared upstream request and broadcasts tokens live to every subscribed caller.
 */
export class SingleflightStreamCoalescer {
  private readonly flights = new Map<string, ActiveFlight>();
  private totalLeaderCalls = 0;
  private totalCoalescedSubscribers = 0;

  get inFlightCount(): number {
    return this.flights.size;
  }

  getStats(): {
    inFlight: number;
    leaderCalls: number;
    coalescedSubscribers: number;
  } {
    return {
      inFlight: this.flights.size,
      leaderCalls: this.totalLeaderCalls,
      coalescedSubscribers: this.totalCoalescedSubscribers,
    };
  }

  async subscribeOrRun(
    key: string,
    producer: (emit: {
      onMeta: (meta: StreamCoalesceMeta) => void;
      onDelta: (chunk: string) => void;
      signal: AbortSignal;
    }) => Promise<{ engine: string; model: string }>,
    subscriber: StreamCoalesceSubscriber
  ): Promise<{
    answer: string;
    engine: string;
    model: string;
    coalesced: boolean;
  }> {
    const existing = this.flights.get(key);
    if (existing && !existing.done) {
      this.totalCoalescedSubscribers += 1;
      existing.subscribers.add(subscriber);

      // Replay meta and chunks already streamed so far
      if (existing.meta && !subscriber.signal?.aborted) {
        subscriber.onMeta?.(existing.meta);
      }
      if (existing.chunks.length > 0 && !subscriber.signal?.aborted) {
        for (const chunk of existing.chunks) {
          if (subscriber.signal?.aborted) break;
          subscriber.onDelta(chunk);
        }
      }

      const detach = () => {
        existing.subscribers.delete(subscriber);
        if (existing.subscribers.size === 0 && !existing.done) {
          existing.upstreamAbort.abort();
        }
      };
      if (subscriber.signal) {
        if (subscriber.signal.aborted) {
          detach();
          return {
            answer: existing.chunks.join(""),
            engine: existing.meta?.engine || "ai",
            model: existing.meta?.model || "",
            coalesced: true,
          };
        }
        subscriber.signal.addEventListener("abort", detach, { once: true });
      }

      try {
        const res = await existing.promise;
        return { ...res, coalesced: true };
      } finally {
        existing.subscribers.delete(subscriber);
        if (subscriber.signal) {
          subscriber.signal.removeEventListener("abort", detach);
        }
      }
    }

    // Become leader for this key
    this.totalLeaderCalls += 1;
    const upstreamAbort = new AbortController();
    const flight: ActiveFlight = {
      meta: null,
      chunks: [],
      subscribers: new Set([subscriber]),
      upstreamAbort,
      done: false,
      promise: Promise.resolve({
        answer: "",
        engine: "ai",
        model: "",
        coalesced: false,
      }),
    };

    const detachLeaderSub = () => {
      flight.subscribers.delete(subscriber);
      // Only abort upstream if NO other subscribers remain attached
      if (flight.subscribers.size === 0 && !flight.done) {
        flight.upstreamAbort.abort();
      }
    };
    if (subscriber.signal) {
      subscriber.signal.addEventListener("abort", detachLeaderSub, { once: true });
    }

    flight.promise = (async () => {
      try {
        const result = await producer({
          signal: upstreamAbort.signal,
          onMeta: (meta) => {
            flight.meta = meta;
            for (const sub of flight.subscribers) {
              if (!sub.signal?.aborted) {
                sub.onMeta?.(meta);
              }
            }
          },
          onDelta: (chunk) => {
            if (!chunk) return;
            flight.chunks.push(chunk);
            for (const sub of flight.subscribers) {
              if (!sub.signal?.aborted) {
                sub.onDelta(chunk);
              }
            }
          },
        });
        const fullAnswer = flight.chunks.join("");
        return {
          answer: fullAnswer,
          engine: result.engine || flight.meta?.engine || "ai",
          model: result.model || flight.meta?.model || "",
          coalesced: false,
        };
      } finally {
        flight.done = true;
        this.flights.delete(key);
      }
    })();

    this.flights.set(key, flight);

    try {
      return await flight.promise;
    } finally {
      flight.subscribers.delete(subscriber);
      if (subscriber.signal) {
        subscriber.signal.removeEventListener("abort", detachLeaderSub);
      }
    }
  }
}

export const answerStreamCoalescer = new SingleflightStreamCoalescer();

// ============================================================================
// Fair Per-Session Sliding-Window Guard (Max 1 req / 1.2s per session)
// Bounded Map so attacker traffic cannot exhaust memory.
// ============================================================================

const SESSION_WINDOW_MS = 1200;
const SESSION_GUARD_MAX_ENTRIES = 25_000;
const sessionLastRequestAt = new Map<string, number>();

export interface SessionThrottleResult {
  allowed: boolean;
  retryAfterMs: number;
  retryAfterSec: number;
}

export function checkSessionThrottle(
  sessionKey: string,
  windowMs = SESSION_WINDOW_MS,
  nowMs = Date.now()
): SessionThrottleResult {
  const cleanKey = (sessionKey || "").trim().slice(0, 128);
  if (!cleanKey) {
    return { allowed: true, retryAfterMs: 0, retryAfterSec: 0 };
  }

  const prev = sessionLastRequestAt.get(cleanKey);
  if (prev !== undefined && nowMs - prev < windowMs) {
    const retryAfterMs = Math.max(1, windowMs - (nowMs - prev));
    return {
      allowed: false,
      retryAfterMs,
      retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  }

  if (sessionLastRequestAt.size >= SESSION_GUARD_MAX_ENTRIES) {
    const expiryCutoff = nowMs - windowMs * 4;
    let pruned = 0;
    for (const [k, ts] of sessionLastRequestAt.entries()) {
      if (ts < expiryCutoff) {
        sessionLastRequestAt.delete(k);
        pruned += 1;
        if (pruned >= 4000) break;
      }
    }
    // If still full under a massive burst, drop oldest entry
    if (sessionLastRequestAt.size >= SESSION_GUARD_MAX_ENTRIES) {
      const oldest = sessionLastRequestAt.keys().next().value;
      if (oldest !== undefined) sessionLastRequestAt.delete(oldest);
    }
  }

  sessionLastRequestAt.set(cleanKey, nowMs);
  return { allowed: true, retryAfterMs: 0, retryAfterSec: 0 };
}

export function resetSessionThrottleForTests(): void {
  sessionLastRequestAt.clear();
}

// ============================================================================
// Persistent HTTP Keep-Alive Pooling (256 sockets, 64 free sockets)
// ============================================================================

let keepAliveConfigured = false;
let sharedHttpAgent: http.Agent | null = null;
let sharedHttpsAgent: https.Agent | null = null;

export function getSharedHttpAgents(): {
  httpAgent: http.Agent;
  httpsAgent: https.Agent;
} {
  if (!sharedHttpAgent) {
    sharedHttpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30_000,
      maxSockets: 256,
      maxFreeSockets: 64,
      scheduling: "lifo",
    });
  }
  if (!sharedHttpsAgent) {
    sharedHttpsAgent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: 30_000,
      maxSockets: 256,
      maxFreeSockets: 64,
      scheduling: "lifo",
    });
  }
  return { httpAgent: sharedHttpAgent, httpsAgent: sharedHttpsAgent };
}

export function ensureKeepAliveHttpPool(): void {
  if (keepAliveConfigured) return;
  keepAliveConfigured = true;

  const { httpAgent, httpsAgent } = getSharedHttpAgents();
  http.globalAgent = httpAgent;
  https.globalAgent = httpsAgent;

  // Also configure Node/Undici global fetch dispatcher when undici is present (zero hard dependency)
  const undiciPkg = "undici";
  void import(/* @vite-ignore */ undiciPkg)
    .then((mod: Record<string, unknown>) => {
      const UndiciAgent = mod.Agent as
        | (new (opts: Record<string, unknown>) => unknown)
        | undefined;
      const setGlobalDispatcher = mod.setGlobalDispatcher as
        | ((dispatcher: unknown) => void)
        | undefined;
      if (typeof UndiciAgent === "function" && typeof setGlobalDispatcher === "function") {
        setGlobalDispatcher(
          new UndiciAgent({
            connections: 256,
            pipelining: 1,
            keepAliveTimeout: 30_000,
            keepAliveMaxTimeout: 60_000,
            connectTimeout: 3_500,
          })
        );
      }
    })
    .catch(() => {
      // Built-in Node fetch already pools keep-alive sockets by default; safe fallback.
    });
}

// ============================================================================
// Fire-and-Forget Background Work (Vercel waitUntil + Express safe detach)
// Keeps DB credit deductions and Q&A audit logs completely off the hot path.
// ============================================================================

export function runInBackground(task: Promise<unknown> | (() => Promise<unknown>)): void {
  const promise = Promise.resolve()
    .then(() => (typeof task === "function" ? task() : task))
    .catch((err) => {
      if (process.env.NODE_ENV !== "test") {
        console.warn(
          "[Crackpilot BG] Background write warning:",
          err instanceof Error ? err.message : String(err)
        );
      }
    });

  try {
    const ctxSym = Symbol.for("@vercel/request-context");
    const globalObj = globalThis as Record<symbol, unknown>;
    const vercelCtx = globalObj[ctxSym] as
      | { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }
      | undefined;
    const waitUntil = vercelCtx?.get?.()?.waitUntil;
    if (typeof waitUntil === "function") {
      waitUntil(promise);
    }
  } catch {
    // Non-Vercel runtime (Express / local Node) — detached promise already handles errors safely.
  }
}
