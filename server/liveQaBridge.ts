import type http from "http";
import crypto from "crypto";
import { WebSocket, WebSocketServer } from "ws";
import {
  GoogleGenAI,
  Modality,
  type LiveServerMessage,
} from "@google/genai";
import {
  HUMAN_STYLE_COMPARISON_MAX_TOKENS,
  HUMAN_STYLE_MAX_TOKENS,
  HUMAN_STYLE_PROMPT,
  HUMAN_STYLE_TEMPERATURE,
  createHumanResponseStreamCleaner,
} from "../src/lib/humanStyle.ts";
import { PROMPT_VERSION } from "../shared/answerPrompt.ts";
import {
  type LiveQaPipeline,
  type LiveQaServerEvent,
  type LiveQaServerStatus,
} from "../src/lib/liveQaPrompts.ts";
import { shouldBackendIgnoreTranscript } from "../src/lib/questionFilter.ts";
import type {
  ActiveProblemContext,
  TargetProfile,
} from "../src/types.ts";
import {
  DEEPGRAM_ENDPOINTING_MS,
  DEEPGRAM_KEEPALIVE_INTERVAL_MS,
  DEEPGRAM_UTTERANCE_END_MS,
  MAX_UTTERANCE_DISPATCH_MS,
  MIN_AUTO_SEND_WORDS,
  TranscriptAccumulator,
  countMeaningfulWords,
} from "../src/lib/transcriptionPipeline.ts";
import {
  buildDsaFollowUpSystemPrompt,
  buildHumanInterviewSystemPrompt,
  generateContentStreamResilient,
  isComparisonQuestion,
  normalizeProgrammingLanguage,
} from "./dsaEngine.ts";
import {
  createQuoteStripEmitter,
  DEFAULT_GROQ_CHAT_MODEL,
  resolveActiveGroqChatModel,
  streamGroqChatCompletion,
} from "./groqHelper.ts";
import {
  type MatchableKnowledgeEntry,
  matchKnowledgeEntry,
} from "./knowledgeMatcher.ts";
import { sanitizePhoneticQuestion } from "./phoneticSanitizer.ts";
import { buildDeepgramLiveWsUrl } from "./sttConfig.ts";

export interface LiveQaContextProvider {
  getProfile: () => TargetProfile;
  getActiveProblem: () => ActiveProblemContext | null;
  getKnowledgeEntries?: () => MatchableKnowledgeEntry[];
}

const GEMINI_LIVE_MODEL = "gemini-2.5-flash-native-audio-preview-12-2025";

function readCleanKey(name: string, placeholder?: string): string {
  const val = process.env[name]?.trim() || "";
  if (!val || (placeholder && val === placeholder)) return "";
  return val;
}

export function getLiveQaServerStatus(): LiveQaServerStatus {
  const deepgramConfigured = Boolean(readCleanKey("DEEPGRAM_API_KEY"));
  const groqConfigured = Boolean(readCleanKey("GROQ_API_KEY"));
  const geminiConfigured = Boolean(
    readCleanKey("GEMINI_API_KEY", "MY_GEMINI_API_KEY")
  );
  return {
    deepgramConfigured,
    groqConfigured,
    geminiConfigured,
    pipelineAReady: deepgramConfigured && (groqConfigured || geminiConfigured),
    pipelineBReady: geminiConfigured,
    pipelineAModels: {
      stt: "deepgram/nova-3",
      llm: groqConfigured ? `groq/${DEFAULT_GROQ_CHAT_MODEL}` : "gemini-2.5-flash",
    },
    pipelineBModel: GEMINI_LIVE_MODEL,
  };
}

function sendJson(ws: WebSocket, event: LiveQaServerEvent): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(event));
  }
}

interface ClientStartMessage {
  type: "start";
  pipeline: LiveQaPipeline;
}

interface ClientAudioMessage {
  type: "audio";
  data: string; // base64 signed 16-bit LE PCM @ 16kHz
}

interface ClientTextQuestionMessage {
  type: "text_question";
  text: string;
}

interface ClientForceAnswerMessage {
  type: "force_answer";
}

interface ClientStopMessage {
  type: "stop";
}

type ClientInboundMessage =
  | ClientStartMessage
  | ClientAudioMessage
  | ClientTextQuestionMessage
  | ClientForceAnswerMessage
  | ClientStopMessage;

export function attachLiveQaWebSocketServer(
  httpServer: http.Server,
  contextProvider?: LiveQaContextProvider
): void {
  const buildDynamicLiveSystemPrompt = (question?: string): string => {
    if (!contextProvider) return HUMAN_STYLE_PROMPT;
    const profile = contextProvider.getProfile();
    const activeProblem = contextProvider.getActiveProblem();
    if (profile.dsaModeEnabled && activeProblem) {
      return buildDsaFollowUpSystemPrompt({
        problemContext: activeProblem,
        preferredLanguage: normalizeProgrammingLanguage(
          profile.preferredLanguage || activeProblem.preferredLanguage
        ),
        answerLanguage: profile.answerLanguage,
        role: profile.role,
        experience: profile.experience,
      });
    }
    return buildHumanInterviewSystemPrompt({
      role: profile.role,
      experience: profile.experience,
      skills: profile.skills,
      resumeText: profile.resumeText,
      jdText: profile.jdText,
      answerLanguage: profile.answerLanguage,
      answerStyle: profile.answerStyle,
      question,
    });
  };

  const wss = new WebSocketServer({ noServer: true });
  const dgProxyWss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = (req.url || "").split("?")[0];
    if (pathname === "/ws/live-qa") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return;
    }
    if (pathname === "/ws/deepgram") {
      dgProxyWss.handleUpgrade(req, socket, head, (ws) => {
        dgProxyWss.emit("connection", ws, req);
      });
      return;
    }
  });

  // Raw 16kHz linear16 PCM WebSocket proxy to Deepgram Nova-3
  dgProxyWss.on("connection", (clientWs) => {
    const dgKey = readCleanKey("DEEPGRAM_API_KEY");
    if (!dgKey) {
      try {
        clientWs.send(
          JSON.stringify({ type: "Error", message: "DEEPGRAM_API_KEY not configured." })
        );
      } catch {
        // Ignore
      }
      clientWs.close(1011, "Missing DEEPGRAM_API_KEY");
      return;
    }

    let upstream: WebSocket | null = null;
    let upstreamKeepAliveTimer: ReturnType<typeof setInterval> | null = null;
    let triedFallbackModel = false;
    let closedByClient = false;
    const pendingBuffers: Buffer[] = [];

    const clearUpstreamKeepAlive = () => {
      if (upstreamKeepAliveTimer) {
        clearInterval(upstreamKeepAliveTimer);
        upstreamKeepAliveTimer = null;
      }
    };

    const connectUpstream = (lang: "en" | "en-IN", model: "nova-3" | "nova-2") => {
      if (closedByClient) return;
      clearUpstreamKeepAlive();
      const dgUrl = buildDeepgramLiveWsUrl(lang, model);
      console.log(`[Deepgram Proxy] Final Deepgram URL: ${dgUrl}`);
      const ws = new WebSocket(dgUrl, {
        headers: {
          Authorization: `Token ${dgKey}`,
        },
      });
      upstream = ws;
      let opened = false;

      ws.on("open", () => {
        opened = true;
        if (closedByClient) {
          ws.close();
          return;
        }
        console.log(
          `[Deepgram Proxy] Connected using model=${model} language=${lang}`
        );
        clearUpstreamKeepAlive();
        upstreamKeepAliveTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "KeepAlive" }));
            } catch {
              // Ignore transient send errors
            }
          }
        }, DEEPGRAM_KEEPALIVE_INTERVAL_MS);

        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(
            JSON.stringify({ type: "DeepgramReady", model, language: lang })
          );
        }
        while (pendingBuffers.length > 0 && ws.readyState === WebSocket.OPEN) {
          const buf = pendingBuffers.shift();
          if (buf) ws.send(buf);
        }
      });

      ws.on("message", (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(isBinary ? data : data.toString());
        }
      });

      ws.on("error", () => {
        clearUpstreamKeepAlive();
        if (!opened && !triedFallbackModel && !closedByClient) {
          triedFallbackModel = true;
          console.warn(
            "[Deepgram Proxy] nova-3 connection failed, retrying once with nova-2"
          );
          connectUpstream("en", "nova-2");
        }
      });

      ws.on("close", (code) => {
        clearUpstreamKeepAlive();
        if (!opened && !triedFallbackModel && !closedByClient && code !== 1000) {
          triedFallbackModel = true;
          console.warn(
            `[Deepgram Proxy] nova-3 closed (${code}) before open, retrying once with nova-2`
          );
          connectUpstream("en", "nova-2");
          return;
        }
        if (!closedByClient && clientWs.readyState === WebSocket.OPEN) {
          clientWs.close();
        }
      });
    };

    connectUpstream("en", "nova-3");

    clientWs.on("message", (data, isBinary) => {
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        upstream.send(isBinary ? data : data.toString());
      } else if (isBinary && pendingBuffers.length < 40) {
        pendingBuffers.push(
          Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
        );
      }
    });

    clientWs.on("close", () => {
      closedByClient = true;
      clearUpstreamKeepAlive();
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        try {
          upstream.send(JSON.stringify({ type: "CloseStream" }));
        } catch {
          // Ignore
        }
        upstream.close();
      }
    });
  });

  wss.on("connection", (clientWs) => {
    let activeCleanup: (() => void) | null = null;
    let activeAudioSender: ((pcmBase64: string) => void) | null = null;
    let activeTextSender: ((text: string) => void) | null = null;
    let activeForceAnswer: (() => void) | null = null;

    const cleanupCurrentPipeline = () => {
      if (activeCleanup) {
        try {
          activeCleanup();
        } catch (err) {
          console.error("[LiveQA] Pipeline cleanup error:", err);
        }
        activeCleanup = null;
      }
      activeAudioSender = null;
      activeTextSender = null;
    };

    const startDeepgramGroqPipeline = () => {
      cleanupCurrentPipeline();

      const dgKey = readCleanKey("DEEPGRAM_API_KEY");
      const groqKey = readCleanKey("GROQ_API_KEY");
      const geminiKey = readCleanKey("GEMINI_API_KEY", "MY_GEMINI_API_KEY");

      if (!dgKey || (!groqKey && !geminiKey)) {
        const missing = [
          !dgKey && "DEEPGRAM_API_KEY",
          !groqKey && !geminiKey && "GROQ_API_KEY or GEMINI_API_KEY",
        ]
          .filter(Boolean)
          .join(" and ");
        sendJson(clientWs, {
          type: "error",
          code: "MISSING_ENV_KEYS",
          message: `Pipeline A requires ${missing} configured on the server (.env or Settings → Secrets). Switch to Pipeline B (Gemini Live API) to test immediately.`,
        });
        return;
      }

      let closed = false;
      const activeGroqControllers = new Set<AbortController>();
      const conversationHistory: Array<{ role: "user" | "assistant"; content: string }> = [];

      const streamGroqAnswer = async (questionText: string, speechEndedAt: number) => {
        const activeProfile = contextProvider?.getProfile();
        const trimmed = sanitizePhoneticQuestion(questionText.trim(), activeProfile);
        if (!trimmed || closed) return;

        // Let any already-running turn finish cleanly; never abort in-flight requests
        const abortController = new AbortController();
        activeGroqControllers.add(abortController);

        const turnId = `dg-${crypto.randomBytes(4).toString("hex")}`;
        sendJson(clientWs, {
          type: "answer_start",
          turnId,
          transcript: trimmed,
          speechEndedAt,
        });

        let firstTokenSent = false;
        let fullAnswer = "";
        const systemPrompt = buildDynamicLiveSystemPrompt(trimmed);

        const emitDelta = (delta: string) => {
          if (closed || abortController.signal.aborted) return;
          fullAnswer += delta;
          const serverTtfwMs = !firstTokenSent
            ? Math.max(1, Date.now() - speechEndedAt)
            : undefined;
          firstTokenSent = true;
          sendJson(clientWs, {
            type: "answer_delta",
            turnId,
            delta,
            serverTtfwMs,
          });
        };

        // Priority 0: Knowledge Engine custom Q&A match — disabled by default
        // so spoken turns always call the live model unless explicitly opted in.
        const useSavedAnswers = false;
        if (useSavedAnswers) {
          const knowledgeMatch = matchKnowledgeEntry(
            trimmed,
            contextProvider?.getKnowledgeEntries?.(),
            { requiredPromptVersion: PROMPT_VERSION }
          );
          if (knowledgeMatch) {
            emitDelta(knowledgeMatch.entry.answer);
            conversationHistory.push(
              { role: "user", content: trimmed },
              { role: "assistant", content: knowledgeMatch.entry.answer.trim() }
            );
            if (conversationHistory.length > 8) {
              conversationHistory.splice(0, conversationHistory.length - 8);
            }
            sendJson(clientWs, { type: "answer_done", turnId });
            return;
          }
        }

        const targetLiveMaxTokens = isComparisonQuestion(trimmed)
          ? HUMAN_STYLE_COMPARISON_MAX_TOKENS
          : HUMAN_STYLE_MAX_TOKENS;

        // Try Pipeline A (Groq dynamic active chat model) first
        let answered = false;
        if (groqKey) {
          try {
            const { emittedChars } = await streamGroqChatCompletion({
              apiKey: groqKey,
              signal: abortController.signal,
              temperature: HUMAN_STYLE_TEMPERATURE,
              topP: 0.9,
              frequencyPenalty: 0.45,
              presencePenalty: 0.3,
              maxTokens: targetLiveMaxTokens,
              preferFastModel: true,
              messages: [
                { role: "system", content: systemPrompt },
                ...conversationHistory.slice(-4),
                { role: "user", content: trimmed },
              ],
              onDelta: emitDelta,
            });
            answered = emittedChars > 0;
          } catch (err) {
            if ((err as Error).name === "AbortError") {
              return;
            }
            console.warn(
              "[LiveQA Pipeline A - Groq] Falling back silently to Gemini:",
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        // Silent Mandatory Fallback to Gemini if Groq failed or wasn't configured
        if (!answered && !firstTokenSent && !closed && !abortController.signal.aborted && geminiKey) {
          try {
            const historyContext = conversationHistory
              .slice(-4)
              .map((m) => `${m.role === "user" ? "Interviewer" : "Candidate"}: ${m.content}`)
              .join("\n");
            const geminiPrompt = historyContext
              ? `${historyContext}\nInterviewer: ${trimmed}`
              : trimmed;

            const { stream } = await generateContentStreamResilient({
              contents: geminiPrompt,
              config: {
                systemInstruction: systemPrompt,
                temperature: HUMAN_STYLE_TEMPERATURE,
                topP: 0.9,
                maxOutputTokens: targetLiveMaxTokens,
                thinkingConfig: { thinkingBudget: 0 },
              },
            });

            const geminiQuoteStripper = createQuoteStripEmitter((cleanText) => {
              emitDelta(cleanText);
              answered = true;
            });

            for await (const chunk of stream) {
              if (closed || abortController.signal.aborted) return;
              if (chunk.text) {
                geminiQuoteStripper.push(chunk.text);
              }
            }
            geminiQuoteStripper.flush();
          } catch (geminiErr) {
            console.error(
              "[LiveQA Pipeline A - Gemini fallback error]:",
              geminiErr instanceof Error ? geminiErr.message : String(geminiErr)
            );
          }
        }

        activeGroqControllers.delete(abortController);
        if (closed || abortController.signal.aborted) return;

        if (fullAnswer.trim()) {
          conversationHistory.push(
            { role: "user", content: trimmed },
            { role: "assistant", content: fullAnswer.trim() }
          );
          if (conversationHistory.length > 8) {
            conversationHistory.splice(0, conversationHistory.length - 8);
          }
          sendJson(clientWs, { type: "answer_done", turnId });
          return;
        }

        sendJson(clientWs, {
          type: "error",
          message: "Couldn't get an answer, press Alt+A to retry",
        });
      };

      let dgWs: WebSocket | null = null;
      let triedFallbackModel = false;
      const pendingAudio: Buffer[] = [];

      const transcriptAcc = new TranscriptAccumulator();
      let silenceTriggerTimer: NodeJS.Timeout | null = null;
      let maxTurnCapTimer: NodeJS.Timeout | null = null;

      const clearSilenceTimer = () => {
        if (silenceTriggerTimer !== null) {
          clearTimeout(silenceTriggerTimer);
          silenceTriggerTimer = null;
        }
      };

      const clearTurnTimers = () => {
        clearSilenceTimer();
        if (maxTurnCapTimer !== null) {
          clearTimeout(maxTurnCapTimer);
          maxTurnCapTimer = null;
        }
      };

      type SubmitTurnReason = "silence" | "manual" | "max-length";

      const submitTurn = (text: string, reason: SubmitTurnReason, openMs: number) => {
        const cleaned = sanitizePhoneticQuestion(
          (text || "").trim(),
          contextProvider?.getProfile()
        );
        if (!cleaned) return;
        const wordCount = countMeaningfulWords(cleaned);
        if (reason !== "manual" && wordCount < MIN_AUTO_SEND_WORDS) {
          return;
        }
        if (reason !== "manual" && shouldBackendIgnoreTranscript(cleaned).ignored) {
          return;
        }
        clearTurnTimers();
        transcriptAcc.reset();
        console.log("[LiveQA submitTurn]", {
          reason,
          openMs,
          text: cleaned,
        });
        sendJson(clientWs, {
          type: "transcript",
          text: cleaned,
          isFinal: true,
          speechFinal: true,
          speechEndedAt: Date.now(),
        });
        void streamGroqAnswer(cleaned, Date.now());
      };

      // KeepAlive heartbeat every 5 seconds so Deepgram stays open during silent interview pauses
      const keepAliveTimer = setInterval(() => {
        if (dgWs && dgWs.readyState === WebSocket.OPEN) {
          dgWs.send(JSON.stringify({ type: "KeepAlive" }));
        }
      }, DEEPGRAM_KEEPALIVE_INTERVAL_MS);

      const connectPipelineADeepgram = (model: "nova-3" | "nova-2") => {
        if (closed) return;
        const dynamicDgWsUrl = buildDeepgramLiveWsUrl("en", model);
        console.log(`[LiveQA Pipeline A] Final Deepgram URL: ${dynamicDgWsUrl}`);
        const ws = new WebSocket(dynamicDgWsUrl, {
          headers: {
            Authorization: `Token ${dgKey}`,
          },
        });
        dgWs = ws;
        let opened = false;

        ws.on("open", () => {
          opened = true;
          if (closed) {
            ws.close();
            return;
          }
          console.log(
            `[LiveQA Pipeline A] Deepgram connected using model=${model} language=en`
          );
          while (pendingAudio.length > 0 && ws.readyState === WebSocket.OPEN) {
            const buf = pendingAudio.shift();
            if (buf) ws.send(buf);
          }
          void (async () => {
            const activeModel = groqKey
              ? await resolveActiveGroqChatModel(groqKey).catch(() => DEFAULT_GROQ_CHAT_MODEL)
              : "gemini-2.5-flash";
            if (closed) return;
            sendJson(clientWs, {
              type: "ready",
              pipeline: "deepgram-groq",
              modelInfo: `Deepgram ${model} (endpointing=${DEEPGRAM_ENDPOINTING_MS}ms, utterance_end=${DEEPGRAM_UTTERANCE_END_MS}ms) → ${groqKey ? `Groq ${activeModel}` : activeModel}`,
            });
          })();
        });

        ws.on("message", (raw) => {
          if (closed) return;
          try {
            const msg = JSON.parse(raw.toString()) as {
              type?: string;
              is_final?: boolean;
              speech_final?: boolean;
              channel?: { alternatives?: Array<{ transcript?: string }> };
            };

            const result = transcriptAcc.ingestDeepgramEvent(msg, Date.now(), {
              fastCompleteTrigger: true,
            });

            if (result.didUpdate && result.displayText) {
              sendJson(clientWs, {
                type: "transcript",
                text: result.displayText,
                isFinal: Boolean(msg.is_final),
                speechFinal: false,
              });
            }

            if (transcriptAcc.hasContent() && maxTurnCapTimer === null) {
              maxTurnCapTimer = setTimeout(() => {
                maxTurnCapTimer = null;
                if (!closed && transcriptAcc.hasContent()) {
                  submitTurn(
                    transcriptAcc.getDisplayText(),
                    "max-length",
                    transcriptAcc.getElapsedMs()
                  );
                }
              }, MAX_UTTERANCE_DISPATCH_MS);
            }

            if (result.silenceTimerActionMs === -1) {
              clearSilenceTimer();
            } else if (result.silenceTimerActionMs > 0) {
              clearSilenceTimer();
              silenceTriggerTimer = setTimeout(() => {
                if (!closed && transcriptAcc.hasContent()) {
                  submitTurn(
                    transcriptAcc.getDisplayText(),
                    "silence",
                    transcriptAcc.getElapsedMs()
                  );
                }
              }, result.silenceTimerActionMs);
            }
          } catch (err) {
            console.error("[LiveQA Pipeline A - Deepgram parse]", err);
          }
        });

        ws.on("error", (err) => {
          clearTurnTimers();
          if (!opened && !triedFallbackModel && !closed) {
            triedFallbackModel = true;
            console.warn(
              `[LiveQA Pipeline A] Deepgram nova-3 failed (${err.message}), retrying once with nova-2`
            );
            connectPipelineADeepgram("nova-2");
            return;
          }
          console.error("[LiveQA Pipeline A - Deepgram WS error]:", err.message);
          sendJson(clientWs, {
            type: "error",
            message: `Deepgram connection failed: ${err.message}. Verify your DEEPGRAM_API_KEY.`,
          });
        });

        ws.on("close", (code, reason) => {
          clearTurnTimers();
          if (!opened && !triedFallbackModel && !closed && code !== 1000) {
            triedFallbackModel = true;
            console.warn(
              `[LiveQA Pipeline A] Deepgram nova-3 closed (${code}) before open, retrying once with nova-2`
            );
            connectPipelineADeepgram("nova-2");
            return;
          }
          if (!closed && code !== 1000) {
            const reasonStr = reason?.toString() || `code ${code}`;
            sendJson(clientWs, {
              type: "error",
              message: `Deepgram stream closed (${reasonStr}).`,
            });
          }
        });
      };

      connectPipelineADeepgram("nova-3");

      activeAudioSender = (pcmBase64: string) => {
        const buf = Buffer.from(pcmBase64, "base64");
        if (dgWs && dgWs.readyState === WebSocket.OPEN) {
          dgWs.send(buf);
        } else if (!closed && pendingAudio.length < 40) {
          pendingAudio.push(buf);
        }
      };

      activeTextSender = (text: string) => {
        submitTurn(text, "manual", transcriptAcc.getElapsedMs());
      };

      activeForceAnswer = () => {
        if (!closed && transcriptAcc.hasContent()) {
          submitTurn(
            transcriptAcc.getDisplayText(),
            "manual",
            transcriptAcc.getElapsedMs()
          );
        }
      };

      activeCleanup = () => {
        closed = true;
        activeForceAnswer = null;
        clearTurnTimers();
        clearInterval(keepAliveTimer);
        for (const ctrl of activeGroqControllers) {
          ctrl.abort();
        }
        activeGroqControllers.clear();
        try {
          if (dgWs) {
            if (dgWs.readyState === WebSocket.OPEN) {
              dgWs.send(JSON.stringify({ type: "CloseStream" }));
            }
            dgWs.close();
          }
        } catch {
          // Ignore close errors
        }
      };
    };

    const startGeminiLivePipeline = async () => {
      cleanupCurrentPipeline();

      const geminiKey = readCleanKey("GEMINI_API_KEY", "MY_GEMINI_API_KEY");
      if (!geminiKey) {
        sendJson(clientWs, {
          type: "error",
          code: "MISSING_GEMINI_KEY",
          message:
            "GEMINI_API_KEY is not configured on the server. Add it in Settings → Secrets or .env.",
        });
        return;
      }

      let closed = false;
      let currentTurnId: string | null = null;
      let currentInputTranscript = "";
      let lastInputTranscriptAt = Date.now();
      let firstOutputDeltaSent = false;
      let generationCompleteTimer: ReturnType<typeof setTimeout> | null = null;
      let generationDoneFlag = false;
      let liveCleaner: ReturnType<typeof createHumanResponseStreamCleaner> | null = null;

      const clearGenTimer = () => {
        if (generationCompleteTimer) {
          clearTimeout(generationCompleteTimer);
          generationCompleteTimer = null;
        }
      };

      const finishCurrentTurn = () => {
        clearGenTimer();
        if (liveCleaner) {
          liveCleaner.flush();
          liveCleaner = null;
        }
        if (currentTurnId) {
          sendJson(clientWs, { type: "answer_done", turnId: currentTurnId });
        }
        currentTurnId = null;
        currentInputTranscript = "";
        firstOutputDeltaSent = false;
        generationDoneFlag = false;
      };

      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        apiVersion: "v1beta",
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });

      try {
        const session = await ai.live.connect({
          model: GEMINI_LIVE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            temperature: HUMAN_STYLE_TEMPERATURE,
            systemInstruction: buildDynamicLiveSystemPrompt(),
          },
          callbacks: {
            onopen: () => {
              // Wait until ai.live.connect resolves (setupComplete) and senders are bound before emitting ready
            },
            onmessage: (message: LiveServerMessage) => {
              if (closed) return;
              const content = message.serverContent;
              if (!content) return;

              // Live incoming speech transcription from Gemini built-in VAD
              if (content.inputTranscription?.text) {
                const chunk = content.inputTranscription.text;
                currentInputTranscript = currentInputTranscript
                  ? `${currentInputTranscript}${chunk}`
                  : chunk;
                lastInputTranscriptAt = Date.now();
                sendJson(clientWs, {
                  type: "transcript",
                  text: currentInputTranscript.trim(),
                  isFinal: false,
                });
              }

              // Extract streaming text response (from outputTranscription or non-thought text parts)
              let deltaText = "";
              if (content.outputTranscription?.text) {
                deltaText += content.outputTranscription.text;
              }
              for (const part of content.modelTurn?.parts ?? []) {
                const isThought = Boolean((part as { thought?: boolean }).thought);
                if (part.text && !isThought) {
                  deltaText += part.text;
                }
                // Consume/drain audio part cleanly per Live API multimodal contract
                // (Silent text overlay by default so interview audio doesn't play back out loud)
                if (part.inlineData?.data) {
                  void part.inlineData.data.length;
                }
              }

              if (deltaText) {
                if (!currentTurnId) {
                  const turnId = `gem-${crypto.randomBytes(4).toString("hex")}`;
                  currentTurnId = turnId;
                  firstOutputDeltaSent = false;
                  generationDoneFlag = false;
                  const finalQuestion =
                    currentInputTranscript.trim() || "Live spoken question";
                  sendJson(clientWs, {
                    type: "answer_start",
                    turnId,
                    transcript: finalQuestion,
                    speechEndedAt: lastInputTranscriptAt,
                  });
                  liveCleaner = createHumanResponseStreamCleaner((cleanDelta) => {
                    const serverTtfwMs = !firstOutputDeltaSent
                      ? Math.max(1, Date.now() - lastInputTranscriptAt)
                      : undefined;
                    firstOutputDeltaSent = true;
                    sendJson(clientWs, {
                      type: "answer_delta",
                      turnId,
                      delta: cleanDelta,
                      serverTtfwMs,
                    });
                  });
                }

                liveCleaner?.push(deltaText);

                // If generationComplete already arrived, short debounce so trailing transcription words flush within <200ms
                if (generationDoneFlag) {
                  clearGenTimer();
                  generationCompleteTimer = setTimeout(finishCurrentTurn, 180);
                }
              }

              if (content.interrupted) {
                clearGenTimer();
                liveCleaner = null;
                sendJson(clientWs, { type: "interrupted" });
                currentTurnId = null;
                firstOutputDeltaSent = false;
                generationDoneFlag = false;
              }

              if (content.generationComplete && currentTurnId) {
                generationDoneFlag = true;
                clearGenTimer();
                generationCompleteTimer = setTimeout(finishCurrentTurn, 180);
              }

              if (content.turnComplete) {
                finishCurrentTurn();
              }
            },
            onerror: (err) => {
              console.error("[LiveQA Pipeline B - Gemini Live error]:", err);
              if (!closed) {
                sendJson(clientWs, {
                  type: "error",
                  message:
                    err instanceof Error
                      ? err.message
                      : "Gemini Live API WebSocket error.",
                });
              }
            },
            onclose: () => {
              if (!closed) {
                console.log("[LiveQA Pipeline B - Gemini Live session closed]");
              }
            },
          },
        });

        if (closed) {
          session.close();
          return;
        }

        activeAudioSender = (pcmBase64: string) => {
          if (closed) return;
          try {
            session.sendRealtimeInput({
              audio: {
                data: pcmBase64,
                mimeType: "audio/pcm;rate=16000",
              },
            });
          } catch (err) {
            console.error("[LiveQA Pipeline B - sendRealtimeInput error]:", err);
          }
        };

        activeTextSender = (text: string) => {
          if (closed) return;
          clearGenTimer();
          currentTurnId = null;
          firstOutputDeltaSent = false;
          generationDoneFlag = false;
          currentInputTranscript = text;
          lastInputTranscriptAt = Date.now();
          sendJson(clientWs, {
            type: "transcript",
            text,
            isFinal: true,
            speechFinal: true,
            speechEndedAt: lastInputTranscriptAt,
          });
          try {
            session.sendClientContent({
              turns: [{ role: "user", parts: [{ text }] }],
              turnComplete: true,
            });
          } catch (err) {
            console.error("[LiveQA Pipeline B - sendClientContent error]:", err);
            sendJson(clientWs, {
              type: "error",
              message:
                err instanceof Error ? err.message : "Failed to send prompt to Gemini Live.",
            });
          }
        };

        activeCleanup = () => {
          closed = true;
          clearGenTimer();
          try {
            session.close();
          } catch {
            // Ignore close errors
          }
        };

        // Emit ready only after Live setup is complete and both audio & text senders are bound
        sendJson(clientWs, {
          type: "ready",
          pipeline: "gemini-live",
          modelInfo: `Google Gemini Live API (${GEMINI_LIVE_MODEL}, built-in VAD, 16kHz PCM)`,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to connect to Gemini Live API.";
        console.error("[LiveQA Pipeline B - connect failed]:", msg);
        sendJson(clientWs, { type: "error", message: msg });
      }
    };

    clientWs.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as ClientInboundMessage;
        if (msg.type === "start") {
          if (msg.pipeline === "deepgram-groq") {
            startDeepgramGroqPipeline();
          } else {
            void startGeminiLivePipeline();
          }
        } else if (msg.type === "audio" && msg.data) {
          activeAudioSender?.(msg.data);
        } else if (msg.type === "text_question" && msg.text?.trim()) {
          activeTextSender?.(msg.text.trim());
        } else if (msg.type === "force_answer") {
          activeForceAnswer?.();
        } else if (msg.type === "stop") {
          cleanupCurrentPipeline();
        }
      } catch (err) {
        console.error("[LiveQA] Invalid client WS message:", err);
      }
    });

    clientWs.on("close", () => {
      cleanupCurrentPipeline();
    });

    clientWs.on("error", (err) => {
      console.error("[LiveQA] Client WS error:", err.message);
      cleanupCurrentPipeline();
    });
  });
}
