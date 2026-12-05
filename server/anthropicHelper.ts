import {
  HUMAN_STYLE_MAX_TOKENS,
  HUMAN_STYLE_TEMPERATURE,
  createHumanResponseStreamCleaner,
} from "../src/lib/humanStyle.ts";
import { ensureKeepAliveHttpPool } from "../api/utils/hotPathCache.ts";
import { getAnthropicKeyPool } from "../api/utils/keyPool.ts";

ensureKeepAliveHttpPool();

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-4-5-20251001";
export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS = 2500;

const ANTHROPIC_KEY_COOLDOWN_MS = 15_000;

export function resolveAnthropicModel(): string {
  const configured = (process.env.ANTHROPIC_MODEL || "").trim();
  return configured || DEFAULT_ANTHROPIC_MODEL;
}

export interface StreamAnthropicChatParams {
  apiKey?: string;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  firstTokenTimeoutMs?: number;
  signal?: AbortSignal;
  onMeta?: (model: string) => void;
  onDelta: (text: string) => void;
}

interface AnthropicSseEvent {
  type?: string;
  delta?: {
    type?: string;
    text?: string;
  };
  error?: {
    type?: string;
    message?: string;
  };
}

/**
 * Streams an Anthropic Claude Messages API response (`stream: true`) with:
 * - Round-robin multi-key pool rotation (`ANTHROPIC_API_KEYS` / `ANTHROPIC_API_KEY`)
 * - 15-second per-key cooldown on HTTP 400/401/403/404/429/5xx or timeout
 * - Strict 2500ms first-token deadline so callers can fail over to Groq in <50ms
 */
export async function streamAnthropicChatCompletion(
  params: StreamAnthropicChatParams
): Promise<{ model: string; emittedChars: number }> {
  const pool = getAnthropicKeyPool();
  const poolOrdered = pool.getOrderedKeys();
  const keyCandidates: Array<{ key: string; id: string }> = [];
  const seenKeys = new Set<string>();

  for (const item of poolOrdered) {
    if (!seenKeys.has(item.key)) {
      seenKeys.add(item.key);
      keyCandidates.push(item);
    }
  }

  const explicitKey = (params.apiKey || "").trim();
  if (explicitKey && !seenKeys.has(explicitKey)) {
    seenKeys.add(explicitKey);
    keyCandidates.unshift({ key: explicitKey, id: "anthropic#explicit" });
  }

  if (keyCandidates.length === 0) {
    throw new Error("No Anthropic API key configured.");
  }

  const model = (params.model || "").trim() || resolveAnthropicModel();
  const maxTokens = params.maxTokens ?? HUMAN_STYLE_MAX_TOKENS;
  const temperature = params.temperature ?? HUMAN_STYLE_TEMPERATURE;
  const firstTokenBudgetMs = Math.max(
    500,
    params.firstTokenTimeoutMs ?? ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS
  );

  let lastError: Error = new Error("Anthropic Messages API unavailable.");
  const maxKeyAttempts = Math.min(keyCandidates.length, 4);

  for (let keyIdx = 0; keyIdx < maxKeyAttempts; keyIdx++) {
    const activeKeyEntry = keyCandidates[keyIdx];
    const attemptStartedAt = Date.now();

    const connectController = new AbortController();
    let connectTimedOut = false;
    const connectTimer = setTimeout(() => {
      connectTimedOut = true;
      connectController.abort();
    }, firstTokenBudgetMs);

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
      upstream = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: {
          "x-api-key": activeKeyEntry.key,
          "anthropic-version": ANTHROPIC_VERSION,
          "content-type": "application/json",
          Connection: "keep-alive",
        },
        signal: connectController.signal,
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          stream: true,
          system: params.systemPrompt,
          messages: [{ role: "user", content: params.userPrompt }],
        }),
      });
    } catch (fetchErr) {
      clearTimeout(connectTimer);
      params.signal?.removeEventListener("abort", onExternalAbort);
      if (params.signal?.aborted && !connectTimedOut) {
        throw fetchErr;
      }
      const reason = connectTimedOut
        ? `timeout_${firstTokenBudgetMs}ms`
        : "network_error";
      pool.markUnhealthy(activeKeyEntry.key, reason, ANTHROPIC_KEY_COOLDOWN_MS);
      lastError = new Error(
        `Anthropic ${activeKeyEntry.id} ${reason}: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`
      );
      if (keyIdx + 1 < maxKeyAttempts) {
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(connectTimer);
      params.signal?.removeEventListener("abort", onExternalAbort);
    }

    if (!upstream.ok || !upstream.body) {
      const errBody = await upstream.text().catch(() => "");
      pool.markUnhealthy(
        activeKeyEntry.key,
        `http_${upstream.status}`,
        ANTHROPIC_KEY_COOLDOWN_MS
      );
      lastError = new Error(
        `Anthropic ${activeKeyEntry.id} upstream status ${upstream.status}${errBody ? `: ${errBody.slice(0, 140)}` : ""}`
      );
      if (keyIdx + 1 < maxKeyAttempts) {
        continue;
      }
      throw lastError;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let metaSent = false;
    let emittedChars = 0;
    let shouldRotateKey = false;

    const cleaner = createHumanResponseStreamCleaner((cleanText) => {
      if (!metaSent) {
        metaSent = true;
        pool.markHealthy(activeKeyEntry.key);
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
          // Ignore stream cancel errors
        }
        throw new DOMException("Aborted", "AbortError");
      }

      let readResult: ReadableStreamReadResult<Uint8Array>;
      if (emittedChars === 0) {
        const remainingMs = firstTokenBudgetMs - (Date.now() - attemptStartedAt);
        if (remainingMs <= 0) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel errors
          }
          pool.markUnhealthy(
            activeKeyEntry.key,
            `first_token_timeout_${firstTokenBudgetMs}ms`,
            ANTHROPIC_KEY_COOLDOWN_MS
          );
          lastError = new Error(
            `Anthropic ${activeKeyEntry.id} stalled before first token (>${firstTokenBudgetMs}ms).`
          );
          if (keyIdx + 1 < maxKeyAttempts) {
            shouldRotateKey = true;
            break;
          }
          throw lastError;
        }

        let firstChunkTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          readResult = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              firstChunkTimer = setTimeout(() => {
                try {
                  void reader.cancel();
                } catch {
                  // Ignore cancel errors
                }
                reject(
                  new Error(
                    `Anthropic ${activeKeyEntry.id} stalled before first token (>${firstTokenBudgetMs}ms).`
                  )
                );
              }, remainingMs);
            }),
          ]);
        } catch (stallErr) {
          pool.markUnhealthy(
            activeKeyEntry.key,
            `first_token_timeout_${firstTokenBudgetMs}ms`,
            ANTHROPIC_KEY_COOLDOWN_MS
          );
          lastError =
            stallErr instanceof Error ? stallErr : new Error(String(stallErr));
          if (keyIdx + 1 < maxKeyAttempts) {
            shouldRotateKey = true;
            break;
          }
          throw lastError;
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
          const parsed = JSON.parse(dataStr) as AnthropicSseEvent;
          if (
            parsed.type === "content_block_delta" &&
            parsed.delta?.type === "text_delta" &&
            typeof parsed.delta.text === "string" &&
            parsed.delta.text.length > 0
          ) {
            cleaner.push(parsed.delta.text);
          } else if (parsed.type === "error") {
            const errMsg =
              parsed.error?.message ||
              parsed.error?.type ||
              "Anthropic SSE stream error";
            if (emittedChars === 0) {
              pool.markUnhealthy(
                activeKeyEntry.key,
                "sse_error",
                ANTHROPIC_KEY_COOLDOWN_MS
              );
              lastError = new Error(`Anthropic ${activeKeyEntry.id}: ${errMsg}`);
              shouldRotateKey = true;
              try {
                await reader.cancel();
              } catch {
                // Ignore cancel errors
              }
              break;
            }
          }
        } catch {
          // Ignore incomplete SSE JSON fragments
        }
      }

      if (shouldRotateKey) {
        break;
      }
    }

    if (shouldRotateKey) {
      if (keyIdx + 1 < maxKeyAttempts) {
        continue;
      }
      throw lastError;
    }

    cleaner.flush();

    if (emittedChars > 0) {
      pool.markHealthy(activeKeyEntry.key);
      return { model, emittedChars };
    }

    pool.markUnhealthy(
      activeKeyEntry.key,
      "empty_stream",
      ANTHROPIC_KEY_COOLDOWN_MS
    );
    lastError = new Error(
      `Anthropic ${activeKeyEntry.id} model ${model} returned an empty stream.`
    );
  }

  throw lastError;
}
