import {
  HUMAN_STYLE_TEMPERATURE,
  createHumanResponseStreamCleaner,
} from "../src/lib/humanStyle.ts";

export const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
export const GROQ_CHAT_COMPLETIONS_URL =
  "https://api.groq.com/openai/v1/chat/completions";

export const DEFAULT_GROQ_CHAT_MODEL = "llama-3.1-8b-instant";

export const PREFERRED_GROQ_MODELS = [
  "llama-3.1-8b-instant",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile",
] as const;

const NON_CHAT_MODEL_PATTERN =
  /whisper|guard|tts|playai|embed|rerank|moderation|safeguard|prompt-guard|orpheus|distil-whisper|allam|compound-beta|speech/i;

const CACHE_TTL_MS = 5 * 60 * 1000;

interface GroqModelCacheEntry {
  keyFingerprint: string;
  candidates: string[];
  fetchedAt: number;
}

let modelCache: GroqModelCacheEntry | null = null;

function fingerprintKey(apiKey: string): string {
  return apiKey.slice(0, 8) + ":" + apiKey.length;
}

export function invalidateGroqModelCache(): void {
  modelCache = null;
}

export async function getGroqCandidateModels(
  apiKey: string,
  forceRefresh = false
): Promise<string[]> {
  const keyFp = fingerprintKey(apiKey);
  if (
    !forceRefresh &&
    modelCache &&
    modelCache.keyFingerprint === keyFp &&
    Date.now() - modelCache.fetchedAt < CACHE_TTL_MS &&
    modelCache.candidates.length > 0
  ) {
    return modelCache.candidates;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(GROQ_MODELS_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (resp.ok) {
      const payload = (await resp.json()) as {
        data?: Array<{ id?: string; active?: boolean }>;
      };
      const activeIds = (payload.data || [])
        .filter((m) => typeof m.id === "string" && m.id.trim().length > 0)
        .filter((m) => m.active !== false)
        .map((m) => m.id!.trim())
        .filter((id) => !NON_CHAT_MODEL_PATTERN.test(id));

      if (activeIds.length > 0) {
        const activeSet = new Set(activeIds);
        const ordered: string[] = [];

        for (const preferred of PREFERRED_GROQ_MODELS) {
          if (activeSet.has(preferred)) {
            ordered.push(preferred);
          }
        }
        for (const id of activeIds) {
          if (!ordered.includes(id)) {
            ordered.push(id);
          }
        }

        const candidates = ordered.slice(0, 4);
        const nowTs = Date.now();
        for (const preferred of PREFERRED_GROQ_MODELS) {
          if (!activeSet.has(preferred)) {
            deadModelsUntil.set(preferred, nowTs + DEAD_MODEL_TTL_MS);
          }
        }
        modelCache = {
          keyFingerprint: keyFp,
          candidates,
          fetchedAt: nowTs,
        };
        return candidates;
      }
    }
  } catch {
    // Fall through to default preferred model list
  }

  const fallbackCandidates = [...PREFERRED_GROQ_MODELS];
  modelCache = {
    keyFingerprint: keyFp,
    candidates: fallbackCandidates,
    fetchedAt: Date.now() - CACHE_TTL_MS + 30_000, // Short 30s TTL when lookup failed
  };
  return fallbackCandidates;
}

let warmupInFlight: Promise<void> | null = null;

/**
 * Non-blocking pre-warm for Groq TLS + active model cache so Question #1
 * hits the fastest active model immediately with zero 404 probe penalty.
 */
export function warmGroqConnection(apiKey: string): Promise<void> {
  const cleanKey = (apiKey || "").trim();
  if (!cleanKey) return Promise.resolve();
  const keyFp = fingerprintKey(cleanKey);
  if (
    modelCache &&
    modelCache.keyFingerprint === keyFp &&
    Date.now() - modelCache.fetchedAt < CACHE_TTL_MS &&
    modelCache.candidates.length > 0
  ) {
    return Promise.resolve();
  }
  if (!warmupInFlight) {
    warmupInFlight = getGroqCandidateModels(cleanKey)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        warmupInFlight = null;
      });
  }
  return warmupInFlight;
}

export async function resolveActiveGroqChatModel(
  apiKey: string,
  forceRefresh = false
): Promise<string> {
  const candidates = await getGroqCandidateModels(apiKey, forceRefresh);
  return candidates[0] || DEFAULT_GROQ_CHAT_MODEL;
}

export interface StreamGroqChatParams {
  apiKey: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  maxTokens?: number;
  preferFastModel?: boolean;
  signal?: AbortSignal;
  onMeta?: (model: string) => void;
  onDelta: (text: string) => void;
}

// Track models that returned 404/decommissioned so subsequent requests skip them with zero extra round-trip
const deadModelsUntil = new Map<string, number>();
const DEAD_MODEL_TTL_MS = 60 * 60 * 1000;

/**
 * Streaming post-processor that strips markdown symbols (**, ##, *, -), emojis,
 * opening AI filler lines ("Sure!", "Certainly!", "Great question!", "As an AI"),
 * and outer wrapping quotation marks while preserving fenced code blocks.
 */
export function createQuoteStripEmitter(emit: (chunk: string) => void): {
  push: (delta: string) => void;
  flush: () => void;
} {
  return createHumanResponseStreamCleaner(emit);
}

export async function streamGroqChatCompletion(
  params: StreamGroqChatParams
): Promise<{ model: string; emittedChars: number }> {
  const now = Date.now();
  const keyFp = fingerprintKey(params.apiKey);
  const warmCached =
    modelCache &&
    modelCache.keyFingerprint === keyFp &&
    now - modelCache.fetchedAt < CACHE_TTL_MS &&
    modelCache.candidates.length > 0
      ? modelCache.candidates.filter((m) => (deadModelsUntil.get(m) || 0) <= now)
      : [];

  // Fast path: use pre-warmed active model cache first (0 wasted 404 round-trips on Q1),
  // otherwise try preferred models immediately with zero blocking /models pre-flight lookup.
  const fastOrder =
    warmCached.length > 0
      ? warmCached
      : PREFERRED_GROQ_MODELS.filter((m) => (deadModelsUntil.get(m) || 0) <= now);
  const rawModelsToTry: string[] =
    fastOrder.length > 0 ? [...fastOrder] : await getGroqCandidateModels(params.apiKey);
  const modelsToTry: string[] = params.preferFastModel
    ? [...rawModelsToTry].sort((a, b) => {
        const rank = (m: string) =>
          m === "llama-3.1-8b-instant"
            ? -2
            : m.includes("8b-instant") || m.startsWith("qwen/qwen3")
              ? -1
              : 0;
        return rank(a) - rank(b);
      })
    : rawModelsToTry;

  let lastError: Error = new Error("Groq chat completion unavailable.");

  for (let i = 0; i < Math.min(modelsToTry.length, 3); i++) {
    const model = modelsToTry[i];
    const isGptOssReasoning = /^openai\/gpt-oss/i.test(model);
    const isQwenReasoning = /^qwen\/qwen3/i.test(model);
    const requestedMaxTokens = params.maxTokens ?? 280;
    const requestPayload: Record<string, unknown> = {
      model,
      stream: true,
      temperature: params.temperature ?? HUMAN_STYLE_TEMPERATURE,
      top_p: params.topP ?? 0.9,
      frequency_penalty: params.frequencyPenalty ?? 0.45,
      presence_penalty: params.presencePenalty ?? 0.3,
      max_tokens: isGptOssReasoning
        ? Math.max(requestedMaxTokens, 650)
        : requestedMaxTokens,
      messages: params.messages,
    };
    if (isGptOssReasoning) {
      requestPayload.reasoning_effort = "low";
    } else if (isQwenReasoning) {
      requestPayload.reasoning_effort = "none";
    }

    const connectController = new AbortController();
    const connectTimer = setTimeout(() => connectController.abort(), 3500);
    const onExternalAbort = () => connectController.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        clearTimeout(connectTimer);
        throw new DOMException("Aborted", "AbortError");
      }
      params.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let upstream: Response;
    try {
      upstream = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: connectController.signal,
        body: JSON.stringify(requestPayload),
      });
    } finally {
      clearTimeout(connectTimer);
      params.signal?.removeEventListener("abort", onExternalAbort);
    }

    if (!upstream.ok || !upstream.body) {
      const errBody = await upstream.text().catch(() => "");
      lastError = new Error(
        `Groq upstream status ${upstream.status}${errBody ? `: ${errBody.slice(0, 140)}` : ""}`
      );
      if (upstream.status === 404 || /model_not_found|decommissioned/i.test(errBody)) {
        deadModelsUntil.set(model, Date.now() + DEAD_MODEL_TTL_MS);
        invalidateGroqModelCache();
        continue;
      }
      // For 400/401/403/429/5xx, immediately abort Groq so caller falls back to Gemini without delay
      throw lastError;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let metaSent = false;
    let emittedChars = 0;
    const quoteStripper = createQuoteStripEmitter((cleanText) => {
      if (!metaSent) {
        metaSent = true;
        params.onMeta?.(model);
      }
      emittedChars += cleanText.length;
      params.onDelta(cleanText);
    });

    while (true) {
      if (params.signal?.aborted) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors
        }
        throw new DOMException("Aborted", "AbortError");
      }
      let readResult: ReadableStreamReadResult<Uint8Array>;
      if (emittedChars === 0) {
        let firstChunkTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          readResult = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              firstChunkTimer = setTimeout(() => {
                try {
                  void reader.cancel();
                } catch {}
                reject(new Error(`Groq model ${model} stalled before first token (>2400ms).`));
              }, 2400);
            }),
          ]);
        } finally {
          if (firstChunkTimer !== null) clearTimeout(firstChunkTimer);
        }
      } else {
        readResult = await reader.read();
      }
      const { done, value } = readResult;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        try {
          const parsed = JSON.parse(dataStr) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            quoteStripper.push(delta);
          }
        } catch {
          // Ignore incomplete SSE fragments
        }
      }
    }

    quoteStripper.flush();

    if (emittedChars > 0) {
      return { model, emittedChars };
    }

    lastError = new Error(`Groq model ${model} returned an empty stream.`);
  }

  throw lastError;
}
