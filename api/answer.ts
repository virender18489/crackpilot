import type { IncomingMessage, ServerResponse } from "http";
import {
  buildDsaFollowUpSystemPrompt,
  buildHumanInterviewSystemPrompt,
  detectExplicitRequestedLanguage,
  generateContentStreamResilient,
  isCodeCreationRequest,
  isComparisonQuestion,
  isThreeWayComparisonQuestion,
  normalizeProgrammingLanguage,
} from "../server/dsaEngine.ts";
import {
  ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS,
  streamAnthropicChatCompletion,
} from "../server/anthropicHelper.ts";
import {
  createQuoteStripEmitter,
  streamGroqChatCompletion,
  warmGroqConnection,
} from "../server/groqHelper.ts";
import {
  type MatchableKnowledgeEntry,
  matchKnowledgeEntry,
} from "../server/knowledgeMatcher.ts";
import { sanitizePhoneticQuestion } from "../server/phoneticSanitizer.ts";
import {
  normalizeImagePayload,
  streamScreenVisionSSE,
} from "../server/visionHelper.ts";
import {
  HUMAN_STYLE_MAX_TOKENS,
  HUMAN_STYLE_TEMPERATURE,
  OUT_OF_SCOPE_FALLBACK_MESSAGE,
} from "../src/lib/humanStyle.ts";
import {
  isOffTopicHouseholdQuestion,
  shouldBackendIgnoreTranscript,
} from "../src/lib/questionFilter.ts";
import type { ActiveProblemContext } from "../src/types.ts";
import {
  appLog,
  applySecurityHeaders,
  checkRateLimit,
  getClientIpFromReq,
} from "../server/securityOps.ts";
import {
  checkAndIncrementFirestoreUsage,
  isFirebaseConfigured,
  logFirestoreQa,
  pingFirestore,
  prepareFirestoreUsageGate,
} from "./_firebase.ts";
import {
  answerStreamCoalescer,
  buildSemanticAnswerCacheKey,
  checkSessionThrottle,
  ensureKeepAliveHttpPool,
  getCachedInterviewAnswer,
  isPersonalOrUncacheableQuestion,
  replayCachedAnswerAsSse,
  runInBackground,
  setCachedInterviewAnswer,
} from "./utils/hotPathCache.ts";
import {
  getAnthropicKeyPool,
  getGeminiKeyPool,
  getGroqKeyPool,
  getOpenAIKeyPool,
  isRetryableUpstreamError,
} from "./utils/keyPool.ts";

ensureKeepAliveHttpPool();

interface AnswerBody {
  token?: string;
  sessionId?: string;
  question?: string;
  image?: string;
  imageBase64?: string;
  mimeType?: string;
  role?: string;
  experience?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
  answerLanguage?: string;
  answerStyle?: string;
  fastMode?: boolean;
  dsaModeEnabled?: boolean;
  preferredLanguage?: string;
  activeProblemContext?: ActiveProblemContext | null;
  history?: Array<{ question: string; answer: string }>;
  knowledgeEntries?: MatchableKnowledgeEntry[];
  force?: boolean;
}

const DUPLICATE_QUESTION_WINDOW_MS = 5000;
const recentQuestionTriggers = new Map<string, number>();

function isDuplicateQuestionWithinWindow(
  clientKey: string,
  cleanQuestion: string,
  nowMs = Date.now()
): boolean {
  const normalized = cleanQuestion
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!normalized) return false;

  if (recentQuestionTriggers.size > 4000) {
    for (const [k, ts] of recentQuestionTriggers.entries()) {
      if (nowMs - ts > DUPLICATE_QUESTION_WINDOW_MS * 2) {
        recentQuestionTriggers.delete(k);
      }
    }
  }

  const dedupKey = `${clientKey}::${normalized}`;
  const prevTs = recentQuestionTriggers.get(dedupKey);
  if (prevTs !== undefined && nowMs - prevTs < DUPLICATE_QUESTION_WINDOW_MS) {
    return true;
  }
  recentQuestionTriggers.set(dedupKey, nowMs);
  return false;
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object") {
    return existing as T;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

async function streamOpenAICompatible(params: {
  url: string;
  model: string;
  engineLabel: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  signal?: AbortSignal;
  onMeta: (meta: { engine: string; model: string }) => void;
  onDelta: (chunk: string) => void;
}): Promise<number> {
  const pool = getOpenAIKeyPool();
  const keys = pool.getOrderedKeys().slice(0, 4);
  if (keys.length === 0) {
    throw new Error("OpenAI API key not configured.");
  }

  let lastErr: Error = new Error("OpenAI upstream unavailable.");

  for (let idx = 0; idx < keys.length; idx++) {
    const keyEntry = keys[idx];
    const connectController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      connectController.abort();
    }, 3500);
    const onAbort = () => connectController.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        clearTimeout(timer);
        throw new DOMException("Aborted", "AbortError");
      }
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    let upstream: Response;
    try {
      upstream = await fetch(params.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${keyEntry.key}`,
          "Content-Type": "application/json",
          Connection: "keep-alive",
        },
        signal: connectController.signal,
        body: JSON.stringify({
          model: params.model,
          stream: true,
          temperature: HUMAN_STYLE_TEMPERATURE,
          top_p: 0.9,
          frequency_penalty: 0.35,
          presence_penalty: 0.2,
          max_tokens: params.maxTokens ?? HUMAN_STYLE_MAX_TOKENS,
          messages: [
            { role: "system", content: params.systemPrompt },
            { role: "user", content: params.userPrompt },
          ],
        }),
      });
    } catch (fetchErr) {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      if (params.signal?.aborted && !timedOut) throw fetchErr;
      pool.markUnhealthy(
        keyEntry.key,
        timedOut ? "timeout_3500ms" : "network_error",
        15_000
      );
      lastErr = fetchErr instanceof Error ? fetchErr : new Error(String(fetchErr));
      if (idx + 1 < keys.length) continue;
      throw lastErr;
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
    }

    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text().catch(() => "");
      lastErr = new Error(
        `${params.engineLabel} ${keyEntry.id} upstream status ${upstream.status}: ${errText.slice(0, 140)}`
      );
      if (isRetryableUpstreamError(lastErr, upstream.status)) {
        pool.markUnhealthy(keyEntry.key, `http_${upstream.status}`, 15_000);
        if (idx + 1 < keys.length) continue;
      }
      throw lastErr;
    }

    pool.markHealthy(keyEntry.key);
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let metaSent = false;
    let emittedChars = 0;
    const quoteStripper = createQuoteStripEmitter((cleanText) => {
      if (!metaSent) {
        metaSent = true;
        params.onMeta({
          engine: params.engineLabel.toLowerCase(),
          model: params.model,
        });
      }
      emittedChars += cleanText.length;
      params.onDelta(cleanText);
    });

    while (true) {
      if (params.signal?.aborted) {
        try {
          await reader.cancel();
        } catch {}
        throw new DOMException("Aborted", "AbortError");
      }
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const raw = trimmed.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try {
          const parsed = JSON.parse(raw) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const text = parsed.choices?.[0]?.delta?.content;
          if (text) {
            quoteStripper.push(text);
          }
        } catch {
          // Ignore partial SSE JSON chunk
        }
      }
    }

    quoteStripper.flush();
    return emittedChars;
  }

  throw lastErr;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type,Authorization,X-Crackpilot-Session-Id"
  );

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === "GET") {
    const anthropicPool = getAnthropicKeyPool();
    const groqPool = getGroqKeyPool();
    await Promise.all([
      groqPool.hasKeys() ? warmGroqConnection() : Promise.resolve(),
      isFirebaseConfigured() ? pingFirestore().catch(() => null) : Promise.resolve(),
    ]);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        ok: true,
        primaryEngine: anthropicPool.hasKeys() ? "anthropic" : "groq",
        warmed: anthropicPool.hasKeys() || groqPool.hasKeys(),
        anthropicKeys: anthropicPool.size(),
        poolKeys: groqPool.size(),
      })
    );
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  const ip = getClientIpFromReq(req);
  const rl = checkRateLimit({ key: `answer:${ip}`, limit: 120, windowMs: 60_000 });
  if (!rl.allowed) {
    appLog("warn", "security", "Answer API rate limit exceeded", { ip });
    res.statusCode = 429;
    res.setHeader("Retry-After", String(rl.retryAfterSec));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Rate limit exceeded. Slow down requests." }));
    return;
  }

  let body: AnswerBody;
  try {
    body = await readJsonBody<AnswerBody>(req);
  } catch {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Invalid JSON payload." }));
    return;
  }

  const normalizedImage = normalizeImagePayload(body);
  const rawQuestion = typeof body.question === "string" ? body.question.trim() : "";

  if (!normalizedImage && !rawQuestion) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Question or screenshot image is required." }));
    return;
  }

  const profileCtx = {
    role: body.role,
    skills: body.skills,
    resumeText: body.resumeText,
    jdText: body.jdText,
  };
  // Fast Second-Layer Question & Intent Gate for text/voice transcripts
  const cleanQuestion = rawQuestion
    ? sanitizePhoneticQuestion(rawQuestion, profileCtx)
    : "";
  const effectiveToken = typeof body.token === "string" ? body.token.trim() : "";
  const headerSessionId = req.headers["x-crackpilot-session-id"];
  const sessionKey =
    (typeof body.sessionId === "string" && body.sessionId.trim()) ||
    (typeof headerSessionId === "string" && headerSessionId.trim()) ||
    effectiveToken ||
    ip;

  if (!normalizedImage) {
    const backendGate = shouldBackendIgnoreTranscript(cleanQuestion, profileCtx);
    if (backendGate.ignored) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          ok: true,
          ignored: true,
          reason: backendGate.reason,
        })
      );
      return;
    }

    // Block duplicate triggers of the same question within 5 seconds (unless explicitly forced)
    if (!body.force) {
      const dedupClientKey = effectiveToken || sessionKey || ip;
      if (isDuplicateQuestionWithinWindow(dedupClientKey, cleanQuestion)) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            ok: true,
            ignored: true,
            duplicate: true,
            reason: "duplicate_within_5s",
          })
        );
        return;
      }

      // Fair per-session sliding-window guard (max 1 non-forced request per 1.2s per session)
      const sessionGuard = checkSessionThrottle(sessionKey, 1200);
      if (!sessionGuard.allowed) {
        res.statusCode = 429;
        res.setHeader("Retry-After", String(sessionGuard.retryAfterSec));
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            error: "Please pause briefly between rapid questions.",
            retryAfterMs: sessionGuard.retryAfterMs,
            throttled: true,
          })
        );
        return;
      }
    }

    // Stage 2 Strict Out-of-Scope Fallback (0 credits deducted, 0 LLM latency):
    // If a longer non-interview household/personal/weather/gossip question reached the backend,
    // immediately stream the exact out-of-scope message without invoking any LLM or deducting quota.
    if (isOffTopicHouseholdQuestion(cleanQuestion, profileCtx)) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.write(
        `data: ${JSON.stringify({ meta: { engine: "guardrail", model: "interview-scope-guard" } })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({ chunk: OUT_OF_SCOPE_FALLBACK_MESSAGE, text: OUT_OF_SCOPE_FALLBACK_MESSAGE })}\n\n`
      );
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
      return;
    }
  }
  const requiresFirestoreGate = Boolean(
    effectiveToken &&
      !effectiveToken.toUpperCase().startsWith("DEMO-") &&
      isFirebaseConfigured()
  );

  // Vision / screen-capture calls verify & increment capture quota before invoking multimodal inference.
  if (normalizedImage && requiresFirestoreGate) {
    const usageResult = await checkAndIncrementFirestoreUsage(effectiveToken, "capture");
    if (!usageResult.allowed) {
      res.statusCode = usageResult.status;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          error: usageResult.reason,
          quota: usageResult.quota,
        })
      );
      return;
    }
  }

  const startedAt = Date.now();
  const region = (process.env.VERCEL_REGION || "local").trim();
  let firstChunkLogged = false;
  let gateMs: number | null = !normalizedImage && requiresFirestoreGate ? null : 0;
  let llmTtftMs: number | null = null;
  let accumulatedAnswer = "";
  let loggedEngine = normalizedImage ? "vision" : "ai";
  let loggedModel = "";
  let qaLogged = false;
  let headersOpened = false;
  let quotaAllowed = !requiresFirestoreGate || Boolean(normalizedImage);
  let quotaDenied = false;
  let clientClosed = false;
  const bufferedEvents: Array<Record<string, unknown>> = [];
  const llmAbortController = new AbortController();

  res.on("close", () => {
    if (!res.writableEnded) {
      clientClosed = true;
      llmAbortController.abort();
    }
  });

  const openSseHeaders = () => {
    if (headersOpened || clientClosed) return;
    headersOpened = true;
    const serverTimingParts = [`region;desc="${region}"`];
    if (gateMs !== null) {
      serverTimingParts.push(`gate;dur=${gateMs}`);
    }
    req.socket?.setNoDelay?.(true);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Content-Encoding", "none");
    res.setHeader("X-Crackpilot-Region", region);
    res.setHeader("Server-Timing", serverTimingParts.join(", "));
    if (typeof (res as ServerResponse & { flushHeaders?: () => void }).flushHeaders === "function") {
      (res as ServerResponse & { flushHeaders?: () => void }).flushHeaders?.();
    }
  };

  if (quotaAllowed) {
    openSseHeaders();
  }

  const flushQaLog = () => {
    if (qaLogged || !isFirebaseConfigured()) return;
    const finalAnswer = accumulatedAnswer.trim();
    const finalQuestion = cleanQuestion || rawQuestion || "[Screen Capture]";
    if (!finalAnswer) return;
    qaLogged = true;
    runInBackground(() =>
      logFirestoreQa({
        token: effectiveToken || "anonymous",
        question: finalQuestion,
        answer: finalAnswer,
        latencyMs: Date.now() - startedAt,
        engine: loggedEngine,
      })
    );
  };

  const writeSsePayload = (payload: Record<string, unknown>) => {
    if (clientClosed || res.writableEnded) return;
    let outboundPayload: Record<string, unknown> = payload;
    const meta = payload.meta as { engine?: string; model?: string } | undefined;
    if (meta?.engine) {
      loggedEngine = String(meta.engine);
    }
    if (meta?.model) {
      loggedModel = String(meta.model);
    }
    if (meta) {
      outboundPayload = {
        ...outboundPayload,
        meta: {
          ...meta,
          region,
          gateMs,
        },
      };
    }
    const piece =
      typeof payload.chunk === "string"
        ? payload.chunk
        : typeof payload.text === "string"
          ? payload.text
          : "";
    if (piece) {
      if (!firstChunkLogged) {
        firstChunkLogged = true;
        llmTtftMs = Date.now() - startedAt;
        appLog("info", "latency", "Answer first token emitted", {
          latencyMs: llmTtftMs,
          engine: loggedEngine,
        });
        outboundPayload = {
          ...outboundPayload,
          timings: {
            gateMs,
            llmTtftMs,
            region,
            engine: loggedEngine,
            model: loggedModel || undefined,
            httpStatus: 200,
          },
        };
      }
      accumulatedAnswer += piece;
    }
    if (payload.done === true) {
      flushQaLog();
      outboundPayload = {
        ...outboundPayload,
        timings: {
          gateMs,
          llmTtftMs,
          serverTotalMs: Date.now() - startedAt,
          region,
          engine: loggedEngine,
          model: loggedModel || undefined,
          httpStatus: 200,
        },
      };
    } else if (typeof payload.error === "string") {
      outboundPayload = {
        ...outboundPayload,
        timings: {
          gateMs,
          llmTtftMs,
          serverTotalMs: Date.now() - startedAt,
          region,
          engine: loggedEngine,
          model: loggedModel || undefined,
          httpStatus: 502,
        },
      };
    }
    res.write(`data: ${JSON.stringify(outboundPayload)}\n\n`);
  };

  const quotaGatePromise = !normalizedImage && requiresFirestoreGate
    ? prepareFirestoreUsageGate(effectiveToken, "answer").then((gate) => {
        gateMs = Date.now() - startedAt;
        if (!gate.allowed) {
          quotaDenied = true;
          llmAbortController.abort();
          return gate;
        }
        quotaAllowed = true;
        openSseHeaders();
        // Fire-and-forget async usage write off the critical streaming path (uses waitUntil on Vercel)
        runInBackground(() => gate.commitIncrement());
        while (bufferedEvents.length > 0) {
          const next = bufferedEvents.shift();
          if (next) writeSsePayload(next);
        }
        return gate;
      })
    : null;

  const sendEvent = (payload: Record<string, unknown>) => {
    if (quotaDenied || clientClosed) return;
    if (!quotaAllowed) {
      bufferedEvents.push(payload);
      return;
    }
    openSseHeaders();
    writeSsePayload(payload);
  };

  const finishSseResponse = async () => {
    if (quotaGatePromise) {
      const gate = await quotaGatePromise;
      if (!gate.allowed) {
        if (!headersOpened && !clientClosed) {
          res.statusCode = gate.status;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              error: gate.reason,
              quota: gate.quota,
            })
          );
        } else if (!res.writableEnded) {
          res.end();
        }
        return;
      }
    }
    if (!res.writableEnded) {
      res.end();
    }
  };

  // MULTIMODAL VISION ROUTE: Never send screenshot payloads to a text-only LLM
  if (normalizedImage) {
    await streamScreenVisionSSE({
      image: normalizedImage,
      question: rawQuestion,
      answerLanguage: body.answerLanguage || "English",
      sendEvent,
    });
    flushQaLog();
    await finishSseResponse();
    return;
  }

  // Priority 0: Knowledge Engine custom Q&A match (exact or paraphrased)
  const knowledgeMatch = matchKnowledgeEntry(cleanQuestion, body.knowledgeEntries);
  if (knowledgeMatch) {
    sendEvent({
      meta: {
        engine: "knowledge",
        model: "knowledge-engine",
        matchedQuestion: knowledgeMatch.entry.question,
        category: knowledgeMatch.entry.category,
        score: Number(knowledgeMatch.score.toFixed(2)),
      },
    });
    sendEvent({
      chunk: knowledgeMatch.entry.answer,
      text: knowledgeMatch.entry.answer,
    });
    sendEvent({ done: true });
    await finishSseResponse();
    return;
  }

  const role = typeof body.role === "string" ? body.role.trim() : "";
  const experience = typeof body.experience === "string" ? body.experience.trim() : "";
  const lang = body.answerLanguage || "English";
  const preferredLanguage = normalizeProgrammingLanguage(body.preferredLanguage);
  const useDsaFollowUp = Boolean(body.dsaModeEnabled && body.activeProblemContext);
  const isCodeReq = !useDsaFollowUp && isCodeCreationRequest(cleanQuestion);

  const recentContext =
    Array.isArray(body.history) && body.history.length > 0
      ? body.history
          .slice(-2)
          .map(
            (item, idx) =>
              `Previous Q${idx + 1}: ${item.question}\nPrevious A${idx + 1}: ${String(item.answer || "").slice(0, 220)}`
          )
          .join("\n\n")
      : "";

  // Semantic Answer LRU Cache (10-minute TTL, max 2,000 entries) — strictly bypassed
  // for personal/resume/profile questions, DSA follow-ups, and multi-turn history.
  const isCacheableGeneralQuestion = !isPersonalOrUncacheableQuestion(cleanQuestion, {
    hasImage: false,
    useDsaFollowUp,
    hasHistory: recentContext.length > 0,
  });
  const semanticCacheKey = isCacheableGeneralQuestion
    ? buildSemanticAnswerCacheKey({
        question: cleanQuestion,
        role,
        answerStyle: body.answerStyle,
        answerLanguage: lang,
        fastMode: Boolean(body.fastMode),
      })
    : "";

  if (semanticCacheKey && !quotaDenied) {
    const cached = getCachedInterviewAnswer(semanticCacheKey);
    if (cached) {
      replayCachedAnswerAsSse(cached, sendEvent);
      await finishSseResponse();
      return;
    }
  }

  const systemPrompt =
    useDsaFollowUp && body.activeProblemContext
      ? buildDsaFollowUpSystemPrompt({
          problemContext: body.activeProblemContext,
          preferredLanguage,
          answerLanguage: lang,
          role,
          experience,
        })
      : buildHumanInterviewSystemPrompt({
          role,
          experience,
          skills: body.skills || "",
          resumeText: body.resumeText || "",
          jdText: body.jdText || "",
          answerLanguage: lang,
          answerStyle: body.answerStyle,
          fastMode: body.fastMode,
          question: cleanQuestion,
        });

  const isComparisonReq = !useDsaFollowUp && !isCodeReq && isComparisonQuestion(cleanQuestion);
  const isThreeWayComparisonReq =
    isComparisonReq && isThreeWayComparisonQuestion(cleanQuestion);
  const explicitLang = !useDsaFollowUp ? detectExplicitRequestedLanguage(cleanQuestion) : null;
  const langConstraintHint = explicitLang
    ? ` ${explicitLang.directive} Use \`\`\`${explicitLang.fenceTag} for the code block.`
    : "";

  const isDetailedStyle =
    !body.fastMode &&
    body.answerStyle === "Detailed Explanation (In-Depth Human Answer)";
  const comparisonFormatInstruction = isThreeWayComparisonReq
    ? `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers). Silently understand any minor speech-to-text slip from context without mentioning it, and contrast all three directly in 2 to 3 easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"`
    : `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers). Silently understand any minor speech-to-text slip from context without mentioning it, and explain the practical difference in 2 to 3 easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"`;

  const standardFormatInstruction = isDetailedStyle
    ? `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers like "Great question" or "In today's fast-paced world"). Silently understand any minor speech-to-text slip from context without mentioning it, and answer in 3 crisp, natural spoken sentences grounded in the saved profile when available. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"${langConstraintHint}`
    : `Reply in simple, natural, everyday first-person spoken English ("In my experience...", "Usually I...", "The way I approach this..." — NEVER "you should", "you can", textbook "[Term] stands for..." / "[Term] is defined as..." definitions, or AI openers like "Great question", "Certainly", or "In today's fast-paced world"). Silently understand any minor speech-to-text slip from context without mentioning it, and answer in 2 to 3 crisp, easy-to-speak sentences. If this is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"${langConstraintHint}`;

  const userPrompt = isCodeReq
    ? recentContext
      ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\nRespond strictly in first-person candidate voice ("I", "I use", "I implement" — NEVER "you can use" or "you should") in two parts: (1) 2 short natural spoken sentences explaining how I implement it (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
      : `Question:\n"${cleanQuestion}"\n\nRespond strictly in first-person candidate voice ("I", "I use", "I implement" — NEVER "you can use" or "you should") in two parts: (1) 2 short natural spoken sentences explaining how I implement it (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
    : isComparisonReq
      ? recentContext
        ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
        : `Question:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
      : recentContext
        ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`
        : `Question:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`;

  const targetMaxTokens =
    isCodeReq || useDsaFollowUp ? 900 : HUMAN_STYLE_MAX_TOKENS;

  const anthropicPool = getAnthropicKeyPool();
  const groqPool = getGroqKeyPool();
  const openaiPool = getOpenAIKeyPool();
  const geminiPool = getGeminiKeyPool();

  const runUpstreamPipeline = async (emit: {
    onMeta: (meta: { engine: string; model: string }) => void;
    onDelta: (chunk: string) => void;
    signal: AbortSignal;
  }): Promise<{ engine: string; model: string }> => {
    let producedAny = false;
    let resolvedEngine = "ai";
    let resolvedModel = "";

    // Pipeline A (Priority 1 - Primary Engine): Anthropic Claude Messages API
    // Instant <50ms failover into Groq if HTTP 400/401/404/429/5xx or >2500ms first-token latency.
    if (anthropicPool.hasKeys() && !emit.signal.aborted) {
      try {
        const { model, emittedChars } = await streamAnthropicChatCompletion({
          systemPrompt,
          userPrompt,
          temperature: HUMAN_STYLE_TEMPERATURE,
          maxTokens: targetMaxTokens,
          firstTokenTimeoutMs: ANTHROPIC_FIRST_TOKEN_TIMEOUT_MS,
          signal: emit.signal,
          onMeta: (m) => {
            resolvedEngine = "anthropic";
            resolvedModel = m;
            emit.onMeta({ engine: "anthropic", model: m });
          },
          onDelta: (delta) => {
            producedAny = true;
            emit.onDelta(delta);
          },
        });
        if (emittedChars > 0) {
          return { engine: "anthropic", model };
        }
      } catch (anthropicErr) {
        if (emit.signal.aborted) throw anthropicErr;
        console.warn(
          "[/api/answer] Anthropic primary failed, failing over immediately to Groq:",
          anthropicErr instanceof Error ? anthropicErr.message : String(anthropicErr)
        );
        if (producedAny) {
          return { engine: resolvedEngine, model: resolvedModel };
        }
      }
    }

    // Pipeline B (Priority 2 - Instant Seamless Fallback): Groq (openai/gpt-oss-120b / llama-3.3-70b-versatile)
    if (groqPool.hasKeys() && !emit.signal.aborted) {
      try {
        const { model, emittedChars } = await streamGroqChatCompletion({
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: HUMAN_STYLE_TEMPERATURE,
          topP: 0.9,
          frequencyPenalty: 0.25,
          presencePenalty: 0.15,
          maxTokens: targetMaxTokens,
          preferFastModel: false,
          signal: emit.signal,
          onMeta: (m) => {
            resolvedEngine = "groq";
            resolvedModel = m;
            emit.onMeta({ engine: "groq", model: m });
          },
          onDelta: (delta) => {
            producedAny = true;
            emit.onDelta(delta);
          },
        });
        if (emittedChars > 0) {
          return { engine: "groq", model };
        }
      } catch (groqErr) {
        if (emit.signal.aborted) throw groqErr;
        console.warn(
          "[/api/answer] Groq pool failed, silently falling back to next provider:",
          groqErr instanceof Error ? groqErr.message : String(groqErr)
        );
        if (producedAny) {
          return { engine: resolvedEngine, model: resolvedModel };
        }
      }
    }

    // Priority 2: OpenAI multi-key pool
    if (openaiPool.hasKeys() && !emit.signal.aborted) {
      try {
        const emittedChars = await streamOpenAICompatible({
          url: "https://api.openai.com/v1/chat/completions",
          model: "gpt-4o-mini",
          engineLabel: "OpenAI",
          systemPrompt,
          userPrompt,
          maxTokens: targetMaxTokens,
          signal: emit.signal,
          onMeta: (meta) => {
            resolvedEngine = meta.engine;
            resolvedModel = meta.model;
            emit.onMeta(meta);
          },
          onDelta: (delta) => {
            producedAny = true;
            emit.onDelta(delta);
          },
        });
        if (emittedChars > 0) {
          return { engine: "openai", model: "gpt-4o-mini" };
        }
      } catch (openaiErr) {
        if (emit.signal.aborted) throw openaiErr;
        console.warn(
          "[/api/answer] OpenAI pool failed, silently falling back to Gemini:",
          openaiErr instanceof Error ? openaiErr.message : String(openaiErr)
        );
        if (producedAny) {
          return { engine: resolvedEngine, model: resolvedModel };
        }
      }
    }

    // Pipeline B (Mandatory Silent Fallback): Gemini multi-key pool
    if (geminiPool.hasKeys() && !emit.signal.aborted) {
      try {
        const { model, stream } = await generateContentStreamResilient({
          contents: userPrompt,
          config: {
            systemInstruction: systemPrompt,
            temperature: HUMAN_STYLE_TEMPERATURE,
            topP: 0.9,
            maxOutputTokens: targetMaxTokens,
            thinkingConfig: { thinkingBudget: 0 },
          },
        });
        resolvedEngine = "gemini";
        resolvedModel = model;
        emit.onMeta({ engine: "gemini", model });
        const geminiQuoteStripper = createQuoteStripEmitter((cleanText) => {
          producedAny = true;
          emit.onDelta(cleanText);
        });
        for await (const chunk of stream) {
          if (emit.signal.aborted) break;
          if (chunk.text) {
            geminiQuoteStripper.push(chunk.text);
          }
        }
        geminiQuoteStripper.flush();
        if (producedAny) {
          return { engine: "gemini", model };
        }
      } catch (geminiErr) {
        console.error(
          "[/api/answer] Gemini fallback failed:",
          geminiErr instanceof Error ? geminiErr.message : String(geminiErr)
        );
      }
    }

    if (producedAny) {
      return { engine: resolvedEngine, model: resolvedModel };
    }

    throw new Error(
      !anthropicPool.hasKeys() &&
        !groqPool.hasKeys() &&
        !openaiPool.hasKeys() &&
        !geminiPool.hasKeys()
        ? "No AI provider key is configured on the server. Add ANTHROPIC_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY and try again."
        : "AI answer service is temporarily busy. Please resend your question."
    );
  };

  let streamedAnyChunk = false;

  try {
    if (semanticCacheKey) {
      // Singleflight Coalescing: simultaneous identical general questions share ONE upstream LLM stream
      // and broadcast tokens live to every waiting client simultaneously.
      const coalescedResult = await answerStreamCoalescer.subscribeOrRun(
        semanticCacheKey,
        runUpstreamPipeline,
        {
          signal: llmAbortController.signal,
          onMeta: (meta) => sendEvent({ meta }),
          onDelta: (delta) => {
            streamedAnyChunk = true;
            sendEvent({ chunk: delta, text: delta });
          },
        }
      );

      if (
        !coalescedResult.coalesced &&
        coalescedResult.answer.trim().length > 16 &&
        coalescedResult.answer.trim() !== OUT_OF_SCOPE_FALLBACK_MESSAGE
      ) {
        setCachedInterviewAnswer(semanticCacheKey, {
          answer: coalescedResult.answer,
          engine: coalescedResult.engine,
          model: coalescedResult.model,
        });
      }
    } else {
      await runUpstreamPipeline({
        signal: llmAbortController.signal,
        onMeta: (meta) => sendEvent({ meta }),
        onDelta: (delta) => {
          streamedAnyChunk = true;
          sendEvent({ chunk: delta, text: delta });
        },
      });
    }

    if (quotaDenied || clientClosed) {
      await finishSseResponse();
      return;
    }

    sendEvent({ done: true });
    await finishSseResponse();
  } catch (err) {
    if (quotaDenied || clientClosed || (err instanceof Error && err.name === "AbortError")) {
      await finishSseResponse();
      return;
    }
    if (streamedAnyChunk) {
      sendEvent({ done: true });
      await finishSseResponse();
      return;
    }
    sendEvent({
      error:
        err instanceof Error
          ? err.message
          : "AI answer service is temporarily busy. Please resend your question.",
    });
    await finishSseResponse();
  }
}
