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
import { HUMAN_STYLE_MAX_TOKENS, HUMAN_STYLE_TEMPERATURE } from "../src/lib/humanStyle.ts";
import { shouldBackendIgnoreTranscript } from "../src/lib/questionFilter.ts";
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

interface AnswerBody {
  token?: string;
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

  if (recentQuestionTriggers.size > 400) {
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

function readCleanKey(name: string): string {
  const raw = (process.env[name] || "").trim().replace(/^['"]|['"]$/g, "");
  if (!raw || /your_|placeholder/i.test(raw)) return "";
  return raw;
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
  apiKey: string;
  model: string;
  engineLabel: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  sendEvent: (payload: Record<string, unknown>) => void;
}): Promise<number> {
  const upstream = await fetch(params.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
    },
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

  if (!upstream.ok || !upstream.body) {
    const errText = await upstream.text().catch(() => "");
    throw new Error(
      `${params.engineLabel} upstream status ${upstream.status}: ${errText.slice(0, 140)}`
    );
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let metaSent = false;
  let emittedChars = 0;
  const quoteStripper = createQuoteStripEmitter((cleanText) => {
    if (!metaSent) {
      metaSent = true;
      params.sendEvent({
        meta: { engine: params.engineLabel.toLowerCase(), model: params.model },
      });
    }
    emittedChars += cleanText.length;
    params.sendEvent({ chunk: cleanText, text: cleanText });
  });

  while (true) {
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

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === "GET") {
    const groqKey = readCleanKey("GROQ_API_KEY");
    await Promise.all([
      groqKey ? warmGroqConnection(groqKey) : Promise.resolve(),
      isFirebaseConfigured() ? pingFirestore().catch(() => null) : Promise.resolve(),
    ]);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, warmed: Boolean(groqKey) }));
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  const ip = getClientIpFromReq(req);
  const rl = checkRateLimit({ key: `answer:${ip}`, limit: 60, windowMs: 60_000 });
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
      const dedupClientKey = effectiveToken || ip;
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
  let commitUsagePromise: Promise<void> | null = null;
  const bufferedEvents: Array<Record<string, unknown>> = [];
  const llmAbortController = new AbortController();

  const openSseHeaders = () => {
    if (headersOpened) return;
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
    void logFirestoreQa({
      token: effectiveToken || "anonymous",
      question: finalQuestion,
      answer: finalAnswer,
      latencyMs: Date.now() - startedAt,
      engine: loggedEngine,
    });
  };

  const writeSsePayload = (payload: Record<string, unknown>) => {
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
          ...(cleanQuestion && cleanQuestion !== rawQuestion
            ? { repairedQuestion: cleanQuestion }
            : {}),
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
        commitUsagePromise = gate.commitIncrement();
        while (bufferedEvents.length > 0) {
          const next = bufferedEvents.shift();
          if (next) writeSsePayload(next);
        }
        return gate;
      })
    : null;

  const sendEvent = (payload: Record<string, unknown>) => {
    if (quotaDenied) return;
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
        if (!headersOpened) {
          res.statusCode = gate.status;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              error: gate.reason,
              quota: gate.quota,
            })
          );
        } else {
          res.end();
        }
        return;
      }
    }
    if (commitUsagePromise) {
      await commitUsagePromise;
    }
    res.end();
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
    ? `Contrast all three directly in 2 to 3 natural spoken sentences. Vary your opening—skip textbook templates, AI filler, or robotic phrasing.`
    : `Explain the practical difference in 2 to 3 natural spoken sentences. Vary your opening naturally—no textbook formulas, robotic filler, or AI buzzwords.`;

  const standardFormatInstruction = isDetailedStyle
    ? `Answer the exact question asked in 3 crisp, natural spoken sentences. Vary your sentence opening naturally, ground any personal details strictly in the saved profile/resume, and use zero AI filler or robotic phrasing.${langConstraintHint}`
    : `Answer the exact question asked in 2 to 3 crisp, natural spoken sentences. Vary how you start—never use a rigid "X is a... I use it to..." template, never say "I am here and listening clearly", "As an AI", or "Great question", and ground personal answers strictly in the saved profile/resume.${langConstraintHint}`;

  const userPrompt = isCodeReq
    ? recentContext
      ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\nRespond strictly in two parts: (1) 2 short natural spoken sentences explaining how it works (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
      : `Question:\n"${cleanQuestion}"\n\nRespond strictly in two parts: (1) 2 short natural spoken sentences explaining how it works (no filler, no bold text, no summary closing), immediately followed by (2) one clean runnable fenced code block.${langConstraintHint} Stop immediately after the closing code fence.`
    : isComparisonReq
      ? recentContext
        ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
        : `Question:\n"${cleanQuestion}"\n\n${comparisonFormatInstruction}`
      : recentContext
        ? `Recent context:\n${recentContext}\n\nQuestion:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`
        : `Question:\n"${cleanQuestion}"\n\n${standardFormatInstruction}`;

  const targetMaxTokens =
    isCodeReq || useDsaFollowUp
      ? 900
      : isDetailedStyle
        ? 140
        : HUMAN_STYLE_MAX_TOKENS;

  const groqKey = readCleanKey("GROQ_API_KEY");
  const openaiKey = readCleanKey("OPENAI_API_KEY");
  const geminiKey = readCleanKey("GEMINI_API_KEY");

  let streamedAnyChunk = false;

  // Pipeline A (Priority 1): Groq with lowest-latency instant model & streaming
  if (groqKey && !quotaDenied) {
    try {
      const { emittedChars } = await streamGroqChatCompletion({
        apiKey: groqKey,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: HUMAN_STYLE_TEMPERATURE,
        topP: 0.9,
        frequencyPenalty: 0.25,
        presencePenalty: 0.15,
        maxTokens: targetMaxTokens,
        preferFastModel: !isCodeReq && !useDsaFollowUp,
        signal: llmAbortController.signal,
        onMeta: (model) => {
          sendEvent({ meta: { engine: "groq", model } });
        },
        onDelta: (delta) => {
          streamedAnyChunk = true;
          sendEvent({ chunk: delta, text: delta });
        },
      });

      if (emittedChars > 0) {
        sendEvent({ done: true });
        await finishSseResponse();
        return;
      }
    } catch (groqErr) {
      if (quotaDenied) {
        await finishSseResponse();
        return;
      }
      console.warn(
        "[/api/answer] Groq failed, silently falling back to next provider:",
        groqErr instanceof Error ? groqErr.message : String(groqErr)
      );
      if (streamedAnyChunk) {
        sendEvent({ done: true });
        await finishSseResponse();
        return;
      }
    }
  }

  if (quotaDenied) {
    await finishSseResponse();
    return;
  }

  // Priority 2: OpenAI (if configured)
  if (openaiKey && openaiKey.startsWith("sk-") && !quotaDenied) {
    try {
      const emittedChars = await streamOpenAICompatible({
        url: "https://api.openai.com/v1/chat/completions",
        apiKey: openaiKey,
        model: "gpt-4o-mini",
        engineLabel: "OpenAI",
        systemPrompt,
        userPrompt,
        maxTokens: targetMaxTokens,
        sendEvent: (payload) => {
          if (payload.chunk) streamedAnyChunk = true;
          sendEvent(payload);
        },
      });
      if (emittedChars > 0) {
        sendEvent({ done: true });
        await finishSseResponse();
        return;
      }
    } catch (openaiErr) {
      console.warn(
        "[/api/answer] OpenAI failed, silently falling back to Gemini:",
        openaiErr instanceof Error ? openaiErr.message : String(openaiErr)
      );
      if (streamedAnyChunk) {
        sendEvent({ done: true });
        await finishSseResponse();
        return;
      }
    }
  }

  // Pipeline B (Mandatory Silent Fallback): Gemini
  if (geminiKey && !quotaDenied) {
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
      sendEvent({ meta: { engine: "gemini", model } });
      const geminiQuoteStripper = createQuoteStripEmitter((cleanText) => {
        streamedAnyChunk = true;
        sendEvent({ chunk: cleanText, text: cleanText });
      });
      for await (const chunk of stream) {
        if (quotaDenied) break;
        if (chunk.text) {
          geminiQuoteStripper.push(chunk.text);
        }
      }
      geminiQuoteStripper.flush();
      sendEvent({ done: true });
      await finishSseResponse();
      return;
    } catch (geminiErr) {
      console.error(
        "[/api/answer] Gemini fallback failed:",
        geminiErr instanceof Error ? geminiErr.message : String(geminiErr)
      );
    }
  }

  if (streamedAnyChunk) {
    sendEvent({ done: true });
    await finishSseResponse();
    return;
  }

  sendEvent({
    error: !groqKey && !openaiKey && !geminiKey
      ? "No AI provider key is configured on the server. Add GROQ_API_KEY or GEMINI_API_KEY and try again."
      : "AI answer service is temporarily busy. Please resend your question.",
  });
  await finishSseResponse();
}
