export interface KeyPoolOptions {
  provider: string;
  multiEnvVar: string;
  singleEnvVar: string;
  defaultCooldownMs?: number;
  keyFilter?: (key: string) => boolean;
}

export interface KeyEntryState {
  id: string;
  key: string;
  cooldownUntil: number;
  consecutiveFailures: number;
  totalRequests: number;
  totalFailovers: number;
  lastFailureReason: string | null;
}

export interface KeyPoolHealthItem {
  id: string;
  healthy: boolean;
  cooldownRemainingMs: number;
  consecutiveFailures: number;
  totalRequests: number;
  totalFailovers: number;
  lastFailureReason: string | null;
}

export interface ExecuteWithFailoverOptions {
  timeoutMs?: number;
  cooldownMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  shouldRetry?: (err: unknown) => boolean;
}

const DEFAULT_COOLDOWN_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 3_500;

export function cleanApiKeyValue(raw: string): string {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!cleaned || /your_|placeholder/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

export function parseApiKeyList(
  multiRaw: string | undefined,
  singleRaw: string | undefined,
  keyFilter?: (key: string) => boolean
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushRaw = (candidate: string) => {
    const cleaned = cleanApiKeyValue(candidate);
    if (!cleaned) return;
    if (keyFilter && !keyFilter(cleaned)) return;
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    result.push(cleaned);
  };

  if (multiRaw) {
    for (const part of multiRaw.split(/[,;\n\r]+/)) {
      pushRaw(part);
    }
  }
  if (singleRaw) {
    for (const part of singleRaw.split(/[,;\n\r]+/)) {
      pushRaw(part);
    }
  }

  return result;
}

export function extractHttpStatusFromError(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const anyErr = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    message?: unknown;
  };
  const direct = Number(anyErr.status ?? anyErr.statusCode ?? anyErr.response?.status);
  if (Number.isFinite(direct) && direct >= 100 && direct <= 599) {
    return direct;
  }
  if (typeof anyErr.message === "string") {
    const match = anyErr.message.match(/\b(429|500|502|503|504|529)\b/);
    if (match) {
      return Number(match[1]);
    }
  }
  return null;
}

export function isRetryableUpstreamError(err: unknown, status?: number | null): boolean {
  const code = status ?? extractHttpStatusFromError(err);
  if (code === 429 || code === 502 || code === 503 || code === 504 || code === 529) {
    return true;
  }
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : "";
  if (
    name === "TimeoutError" ||
    /rate[\s_-]?limit|too\s+many\s+requests|resource_exhausted|quota|temporarily\s+unavailable|bad\s+gateway|service\s+unavailable|overloaded|econnreset|etimedout|epipe|socket\s+hang\s+up|fetch\s+failed|timed?\s*out/i.test(
      msg
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Event-loop-safe Round-Robin + Health-Aware API Key Pool.
 * Supports comma-separated multi-key env vars (e.g. GROQ_API_KEYS) while staying
 * 100% backward-compatible with legacy single-key env vars (e.g. GROQ_API_KEY).
 * Never exposes raw secret keys in telemetry or health snapshots.
 */
export class ApiKeyPool {
  readonly provider: string;
  private readonly multiEnvVar: string;
  private readonly singleEnvVar: string;
  private readonly defaultCooldownMs: number;
  private readonly keyFilter?: (key: string) => boolean;
  private readonly staticKeys: string[] | null;

  private envFingerprint = "";
  private entries: KeyEntryState[] = [];
  private cursor = 0;

  constructor(options: KeyPoolOptions & { staticKeys?: string[] }) {
    this.provider = options.provider;
    this.multiEnvVar = options.multiEnvVar;
    this.singleEnvVar = options.singleEnvVar;
    this.defaultCooldownMs = options.defaultCooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.keyFilter = options.keyFilter;
    this.staticKeys = options.staticKeys ? [...options.staticKeys] : null;
    this.syncFromSource();
  }

  private syncFromSource(): void {
    if (this.staticKeys !== null) {
      if (this.entries.length === 0 && this.staticKeys.length > 0) {
        const cleaned = parseApiKeyList(
          this.staticKeys.join(","),
          undefined,
          this.keyFilter
        );
        this.entries = cleaned.map((key, idx) => ({
          id: `${this.provider}#${idx + 1}`,
          key,
          cooldownUntil: 0,
          consecutiveFailures: 0,
          totalRequests: 0,
          totalFailovers: 0,
          lastFailureReason: null,
        }));
      }
      return;
    }

    const multiRaw = process.env[this.multiEnvVar] || "";
    const singleRaw = process.env[this.singleEnvVar] || "";
    const fp = `${multiRaw.length}:${singleRaw.length}:${multiRaw.slice(0, 12)}:${singleRaw.slice(0, 12)}:${multiRaw.slice(-8)}:${singleRaw.slice(-8)}`;
    if (fp === this.envFingerprint && this.entries.length > 0) {
      return;
    }
    this.envFingerprint = fp;

    const nextKeys = parseApiKeyList(multiRaw, singleRaw, this.keyFilter);
    const prevByKey = new Map(this.entries.map((e) => [e.key, e]));
    this.entries = nextKeys.map((key, idx) => {
      const existing = prevByKey.get(key);
      if (existing) {
        existing.id = `${this.provider}#${idx + 1}`;
        return existing;
      }
      return {
        id: `${this.provider}#${idx + 1}`,
        key,
        cooldownUntil: 0,
        consecutiveFailures: 0,
        totalRequests: 0,
        totalFailovers: 0,
        lastFailureReason: null,
      };
    });
    if (this.entries.length > 0) {
      this.cursor = this.cursor % this.entries.length;
    } else {
      this.cursor = 0;
    }
  }

  size(): number {
    this.syncFromSource();
    return this.entries.length;
  }

  hasKeys(): boolean {
    return this.size() > 0;
  }

  /**
   * Acquires the next healthy key in round-robin order.
   * If all non-excluded keys are cooling down, returns the one closest to recovery
   * so traffic continues smoothly instead of hard-failing.
   */
  acquire(
    excludeKeys?: ReadonlySet<string>,
    nowMs = Date.now()
  ): { key: string; id: string } | null {
    this.syncFromSource();
    const n = this.entries.length;
    if (n === 0) return null;

    const start = this.cursor % n;
    this.cursor = (start + 1) % n;

    // Pass 1: healthy, non-excluded key in round-robin order
    for (let offset = 0; offset < n; offset++) {
      const idx = (start + offset) % n;
      const entry = this.entries[idx];
      if (excludeKeys?.has(entry.key)) continue;
      if (entry.cooldownUntil <= nowMs) {
        entry.totalRequests += 1;
        this.cursor = (idx + 1) % n;
        return { key: entry.key, id: entry.id };
      }
    }

    // Pass 2: all non-excluded keys are in cooldown — choose earliest recovery
    let best: KeyEntryState | null = null;
    for (let i = 0; i < n; i++) {
      const entry = this.entries[i];
      if (excludeKeys?.has(entry.key)) continue;
      if (!best || entry.cooldownUntil < best.cooldownUntil) {
        best = entry;
      }
    }

    if (!best) return null;
    best.totalRequests += 1;
    return { key: best.key, id: best.id };
  }

  /**
   * Convenience accessor returning all distinct keys ordered from current round-robin cursor,
   * prioritizing healthy keys first and cooling keys last.
   */
  getOrderedKeys(nowMs = Date.now()): Array<{ key: string; id: string }> {
    this.syncFromSource();
    const n = this.entries.length;
    if (n === 0) return [];
    const start = this.cursor % n;
    this.cursor = (start + 1) % n;

    const healthy: Array<{ key: string; id: string }> = [];
    const cooling: Array<{ entry: KeyEntryState }> = [];

    for (let offset = 0; offset < n; offset++) {
      const entry = this.entries[(start + offset) % n];
      if (entry.cooldownUntil <= nowMs) {
        healthy.push({ key: entry.key, id: entry.id });
      } else {
        cooling.push({ entry });
      }
    }

    cooling.sort((a, b) => a.entry.cooldownUntil - b.entry.cooldownUntil);
    return [
      ...healthy,
      ...cooling.map((item) => ({ key: item.entry.key, id: item.entry.id })),
    ];
  }

  markHealthy(key: string): void {
    const entry = this.entries.find((e) => e.key === key);
    if (!entry) return;
    entry.cooldownUntil = 0;
    entry.consecutiveFailures = 0;
    entry.lastFailureReason = null;
  }

  markUnhealthy(
    key: string,
    reason: string,
    cooldownMs = this.defaultCooldownMs,
    nowMs = Date.now()
  ): void {
    const entry = this.entries.find((e) => e.key === key);
    if (!entry) return;
    entry.cooldownUntil = nowMs + Math.max(1000, cooldownMs);
    entry.consecutiveFailures += 1;
    entry.totalFailovers += 1;
    entry.lastFailureReason = reason.slice(0, 120);
  }

  /**
   * Executes an upstream call across healthy keys in the pool.
   * On HTTP 429, 502, 503, or timeout (>3500ms), puts the failing key into a 15s cooldown
   * and immediately retries on the next healthy key within <50ms (zero artificial sleep).
   */
  async executeWithFailover<T>(
    fn: (ctx: {
      key: string;
      keyId: string;
      attempt: number;
      signal: AbortSignal;
    }) => Promise<T>,
    options: ExecuteWithFailoverOptions = {}
  ): Promise<T> {
    this.syncFromSource();
    const totalKeys = this.entries.length;
    if (totalKeys === 0) {
      throw new Error(`No ${this.provider} API keys configured.`);
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const cooldownMs = options.cooldownMs ?? this.defaultCooldownMs;
    const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? totalKeys, totalKeys));
    const tried = new Set<string>();
    let lastError: unknown = new Error(`${this.provider} request failed.`);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (options.signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      const acquired = this.acquire(tried);
      if (!acquired) break;
      tried.add(acquired.key);

      const attemptController = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => attemptController.abort();
      if (options.signal) {
        options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              attemptController.abort();
            }, timeoutMs)
          : null;

      try {
        const result = await fn({
          key: acquired.key,
          keyId: acquired.id,
          attempt,
          signal: attemptController.signal,
        });
        if (timer) clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener("abort", onExternalAbort);
        }
        this.markHealthy(acquired.key);
        return result;
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener("abort", onExternalAbort);
        }

        // Caller explicitly cancelled — do not penalize key or retry
        if (options.signal?.aborted && !timedOut) {
          throw err;
        }

        const effectiveErr = timedOut
          ? Object.assign(
              new Error(`${this.provider} ${acquired.id} timed out after ${timeoutMs}ms`),
              { name: "TimeoutError", status: 504 }
            )
          : err;
        lastError = effectiveErr;

        const retryable = options.shouldRetry
          ? options.shouldRetry(effectiveErr)
          : isRetryableUpstreamError(effectiveErr);

        if (retryable) {
          const status = extractHttpStatusFromError(effectiveErr);
          const reason = timedOut
            ? `timeout_${timeoutMs}ms`
            : status
              ? `http_${status}`
              : "transient_error";
          this.markUnhealthy(acquired.key, reason, cooldownMs);
          if (attempt < maxAttempts) {
            continue;
          }
        }
        throw effectiveErr;
      }
    }

    throw lastError;
  }

  getHealthSnapshot(nowMs = Date.now()): KeyPoolHealthItem[] {
    this.syncFromSource();
    return this.entries.map((entry) => ({
      id: entry.id,
      healthy: entry.cooldownUntil <= nowMs,
      cooldownRemainingMs: Math.max(0, entry.cooldownUntil - nowMs),
      consecutiveFailures: entry.consecutiveFailures,
      totalRequests: entry.totalRequests,
      totalFailovers: entry.totalFailovers,
      lastFailureReason: entry.lastFailureReason,
    }));
  }
}

let anthropicPoolInstance: ApiKeyPool | null = null;
let groqPoolInstance: ApiKeyPool | null = null;
let deepgramPoolInstance: ApiKeyPool | null = null;
let geminiPoolInstance: ApiKeyPool | null = null;
let openAiPoolInstance: ApiKeyPool | null = null;

export function getAnthropicKeyPool(): ApiKeyPool {
  if (!anthropicPoolInstance) {
    anthropicPoolInstance = new ApiKeyPool({
      provider: "anthropic",
      multiEnvVar: "ANTHROPIC_API_KEYS",
      singleEnvVar: "ANTHROPIC_API_KEY",
      defaultCooldownMs: DEFAULT_COOLDOWN_MS,
    });
  }
  return anthropicPoolInstance;
}

export function getGroqKeyPool(): ApiKeyPool {
  if (!groqPoolInstance) {
    groqPoolInstance = new ApiKeyPool({
      provider: "groq",
      multiEnvVar: "GROQ_API_KEYS",
      singleEnvVar: "GROQ_API_KEY",
      defaultCooldownMs: DEFAULT_COOLDOWN_MS,
    });
  }
  return groqPoolInstance;
}

export function getDeepgramKeyPool(): ApiKeyPool {
  if (!deepgramPoolInstance) {
    deepgramPoolInstance = new ApiKeyPool({
      provider: "deepgram",
      multiEnvVar: "DEEPGRAM_API_KEYS",
      singleEnvVar: "DEEPGRAM_API_KEY",
      defaultCooldownMs: DEFAULT_COOLDOWN_MS,
    });
  }
  return deepgramPoolInstance;
}

export function getGeminiKeyPool(): ApiKeyPool {
  if (!geminiPoolInstance) {
    geminiPoolInstance = new ApiKeyPool({
      provider: "gemini",
      multiEnvVar: "GEMINI_API_KEYS",
      singleEnvVar: "GEMINI_API_KEY",
      defaultCooldownMs: DEFAULT_COOLDOWN_MS,
    });
  }
  return geminiPoolInstance;
}

export function getOpenAIKeyPool(): ApiKeyPool {
  if (!openAiPoolInstance) {
    openAiPoolInstance = new ApiKeyPool({
      provider: "openai",
      multiEnvVar: "OPENAI_API_KEYS",
      singleEnvVar: "OPENAI_API_KEY",
      defaultCooldownMs: DEFAULT_COOLDOWN_MS,
      keyFilter: (key) => key.startsWith("sk-"),
    });
  }
  return openAiPoolInstance;
}

export function getPoolHealthSnapshot(): Record<string, KeyPoolHealthItem[]> {
  return {
    anthropic: getAnthropicKeyPool().getHealthSnapshot(),
    groq: getGroqKeyPool().getHealthSnapshot(),
    deepgram: getDeepgramKeyPool().getHealthSnapshot(),
    gemini: getGeminiKeyPool().getHealthSnapshot(),
    openai: getOpenAIKeyPool().getHealthSnapshot(),
  };
}
