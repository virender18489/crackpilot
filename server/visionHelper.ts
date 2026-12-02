import { GoogleGenAI } from "@google/genai";
import {
  HUMAN_STYLE_PROMPT,
  HUMAN_STYLE_TEMPERATURE,
  createHumanResponseStreamCleaner,
} from "../src/lib/humanStyle.ts";

export const SCREEN_VISION_SYSTEM_PROMPT = `${HUMAN_STYLE_PROMPT}

Screen task: You are reading a screenshot of the user's screen (such as a code editor, Notepad, terminal, or coding assessment). Ignore any CrackPilot UI overlay. Read all visible code or questions carefully. If code is shown, state the exact output first on its own line (like Output: Amit, John), then explain briefly how it works or how to fix a bug. If a multiple-choice or written question is shown, give the exact answer first, then a short explanation.`;

export const GROQ_VISION_MODEL = "meta-llama/llama-4-maverick-17b-128e-instruct";
export const GEMINI_VISION_MODEL = "gemini-3.5-flash-lite";

export const GEMINI_VISION_PRIORITY = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
  "gemini-2.0-flash",
  "gemini-2.0-flash-001",
  "gemini-pro-latest",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
] as const;

export const GROQ_VISION_PRIORITY = [
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "meta-llama/llama-4-scout-17b-16e-instruct",
] as const;

const VISION_CACHE_TTL_MS = 10 * 60 * 1000;

interface ModelCacheEntry {
  keyFp: string;
  models: string[];
  fetchedAt: number;
}

let geminiVisionCache: ModelCacheEntry | null = null;
let groqVisionCache: ModelCacheEntry | null = null;

function keyFingerprint(key: string): string {
  return `${key.slice(0, 8)}:${key.length}`;
}

export async function discoverGeminiVisionModels(apiKey: string): Promise<string[]> {
  const cleanKey = (apiKey || "").trim();
  if (!cleanKey) return [...GEMINI_VISION_PRIORITY];
  const fp = keyFingerprint(cleanKey);
  if (
    geminiVisionCache &&
    geminiVisionCache.keyFp === fp &&
    Date.now() - geminiVisionCache.fetchedAt < VISION_CACHE_TTL_MS &&
    geminiVisionCache.models.length > 0
  ) {
    return geminiVisionCache.models;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}`,
      { signal: controller.signal }
    ).finally(() => clearTimeout(timer));

    if (resp.ok) {
      const payload = (await resp.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const eligible = (payload.models || [])
        .filter((m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent")
        )
        .map((m) => String(m.name || "").replace(/^models\//, "").trim())
        .filter((id) =>
          /^gemini-/i.test(id) &&
          !/(embedding|aqa|imagen|veo|tts|robotics|audio-only)/i.test(id)
        );

      if (eligible.length > 0) {
        const eligibleSet = new Set(eligible);
        const ordered: string[] = [];
        for (const pref of GEMINI_VISION_PRIORITY) {
          if (eligibleSet.has(pref)) ordered.push(pref);
        }
        // Prefer any newer active gemini-3.x / gemini-4.x flash/pro models next
        for (const id of eligible) {
          if (!ordered.includes(id) && /^gemini-[34]/i.test(id)) ordered.push(id);
        }
        for (const id of eligible) {
          if (!ordered.includes(id)) ordered.push(id);
        }
        const selected = ordered.slice(0, 10);
        geminiVisionCache = { keyFp: fp, models: selected, fetchedAt: Date.now() };
        return selected;
      }
    }
  } catch {
    // Fall back to static Gemini priority list
  }

  return [...GEMINI_VISION_PRIORITY];
}

export async function discoverGroqVisionModels(apiKey: string): Promise<string[]> {
  const cleanKey = (apiKey || "").trim();
  if (!cleanKey) return [...GROQ_VISION_PRIORITY];
  const fp = keyFingerprint(cleanKey);
  if (
    groqVisionCache &&
    groqVisionCache.keyFp === fp &&
    Date.now() - groqVisionCache.fetchedAt < VISION_CACHE_TTL_MS &&
    groqVisionCache.models.length > 0
  ) {
    return groqVisionCache.models;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch("https://api.groq.com/openai/v1/models", {
      method: "GET",
      headers: { Authorization: `Bearer ${cleanKey}` },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (resp.ok) {
      const payload = (await resp.json()) as {
        data?: Array<{ id?: string; active?: boolean }>;
      };
      const visionIds = (payload.data || [])
        .filter((m) => m.active !== false && typeof m.id === "string")
        .map((m) => m.id!.trim())
        .filter((id) => /(?:llama-4|vision|maverick|scout|llava)/i.test(id))
        .filter((id) => !/(guard|whisper|tts|playai)/i.test(id));

      if (visionIds.length > 0) {
        const activeSet = new Set(visionIds);
        const ordered: string[] = [];
        for (const pref of GROQ_VISION_PRIORITY) {
          if (activeSet.has(pref)) ordered.push(pref);
        }
        for (const id of visionIds) {
          if (!ordered.includes(id)) ordered.push(id);
        }
        const selected = ordered.slice(0, 5);
        groqVisionCache = { keyFp: fp, models: selected, fetchedAt: Date.now() };
        return selected;
      }
      // Groq responded cleanly with 0 active vision models enabled on this API key
      groqVisionCache = { keyFp: fp, models: [], fetchedAt: Date.now() };
      return [];
    }
  } catch {
    // Fall back to static Groq vision priority list
  }

  return [...GROQ_VISION_PRIORITY];
}

function readCleanKey(name: string): string {
  const raw = (process.env[name] || "").trim().replace(/^['"]|['"]$/g, "");
  if (!raw || /your_|placeholder/i.test(raw)) return "";
  return raw;
}

export interface NormalizedImageInput {
  base64: string;
  mimeType: string;
  dataUrl: string;
}

/**
 * Accepts either a base64 data URL (`image: "data:image/jpeg;base64,..."`) or
 * raw `imageBase64` + `mimeType`. Returns null if missing or empty.
 */
export function normalizeImagePayload(payload: {
  image?: unknown;
  imageBase64?: unknown;
  mimeType?: unknown;
}): NormalizedImageInput | null {
  let rawImage = "";
  let mimeType =
    typeof payload.mimeType === "string" && payload.mimeType.trim()
      ? payload.mimeType.split(";")[0].trim()
      : "image/jpeg";

  if (typeof payload.image === "string" && payload.image.trim()) {
    rawImage = payload.image.trim();
  } else if (
    typeof payload.imageBase64 === "string" &&
    payload.imageBase64.trim()
  ) {
    rawImage = payload.imageBase64.trim();
  }

  if (!rawImage) return null;

  let base64 = rawImage;
  const dataUrlMatch = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(
    rawImage
  );
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase();
    base64 = dataUrlMatch[2].replace(/\s+/g, "");
  } else {
    base64 = rawImage.replace(/\s+/g, "");
  }

  // Reject empty or clearly corrupt payloads (< 64 base64 chars)
  if (base64.length < 64) {
    return null;
  }

  return {
    base64,
    mimeType,
    dataUrl: `data:${mimeType};base64,${base64}`,
  };
}

export interface StreamVisionParams {
  image: NormalizedImageInput;
  question?: string;
  answerLanguage?: string;
  sendEvent: (payload: Record<string, unknown>) => void;
}

async function streamGeminiVision(params: {
  apiKey: string;
  model: string;
  image: NormalizedImageInput;
  systemPrompt: string;
  userPrompt: string;
  sendEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ emittedChars: number; model: string }> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      apiVersion: "v1beta",
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  const config: Record<string, unknown> = {
    systemInstruction: params.systemPrompt,
    temperature: HUMAN_STYLE_TEMPERATURE,
    maxOutputTokens: 700,
  };
  if (params.model.startsWith("gemini-2.5-flash")) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }

  const stream = await ai.models.generateContentStream({
    model: params.model,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.image.mimeType,
            data: params.image.base64,
          },
        },
        {
          text: params.userPrompt,
        },
      ],
    },
    config,
  });

  let metaSent = false;
  let emittedChars = 0;
  const cleaner = createHumanResponseStreamCleaner((cleanText) => {
    if (!metaSent) {
      metaSent = true;
      params.sendEvent({
        meta: { engine: "gemini", model: params.model },
      });
    }
    emittedChars += cleanText.length;
    params.sendEvent({ chunk: cleanText, text: cleanText });
  });

  for await (const chunk of stream) {
    const text = chunk.text;
    if (text) {
      cleaner.push(text);
    }
  }
  cleaner.flush();

  return { emittedChars, model: params.model };
}

async function streamOpenAICompatibleVision(params: {
  url: string;
  apiKey: string;
  model: string;
  engine: "groq" | "openai";
  image: NormalizedImageInput;
  systemPrompt: string;
  userPrompt: string;
  sendEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ emittedChars: number; model: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 14_000);

  let upstream: Response;
  try {
    upstream = await fetch(params.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: params.model,
        stream: true,
        temperature: HUMAN_STYLE_TEMPERATURE,
        max_tokens: 700,
        messages: [
          { role: "system", content: params.systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: params.userPrompt },
              {
                type: "image_url",
                image_url: { url: params.image.dataUrl },
              },
            ],
          },
        ],
      }),
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!upstream.ok || !upstream.body) {
    const errText = await upstream.text().catch(() => "");
    throw new Error(
      `${params.engine} vision (${params.model}) HTTP ${upstream.status}: ${errText.slice(0, 180)}`
    );
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let metaSent = false;
  let emittedChars = 0;
  const cleaner = createHumanResponseStreamCleaner((cleanText) => {
    if (!metaSent) {
      metaSent = true;
      params.sendEvent({
        meta: { engine: params.engine, model: params.model },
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
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          cleaner.push(delta);
        }
      } catch {
        // Ignore partial JSON frames
      }
    }
  }
  cleaner.flush();

  return { emittedChars, model: params.model };
}

/**
 * Streams a real multimodal Vision AI analysis over SSE.
 * Priority 1: Gemini `gemini-2.5-flash` (GEMINI_API_KEY)
 * Priority 2: Groq Vision `meta-llama/llama-4-scout-17b-16e-instruct` (GROQ_API_KEY)
 * Priority 3: OpenAI `gpt-4o-mini` (OPENAI_API_KEY, if configured)
 * NEVER falls back to a text-only model (eliminates hallucinations).
 */
export async function streamScreenVisionSSE(
  params: StreamVisionParams
): Promise<void> {
  const geminiKey = readCleanKey("GEMINI_API_KEY");
  const groqKey = readCleanKey("GROQ_API_KEY");
  const openaiKey = readCleanKey("OPENAI_API_KEY");

  const langHint =
    params.answerLanguage && params.answerLanguage !== "English"
      ? `\n\nExplain in natural ${params.answerLanguage} while keeping all code, identifiers, and exact Output values verbatim.`
      : "";

  const systemPrompt = `${SCREEN_VISION_SYSTEM_PROMPT}${langHint}`;
  const customNote =
    params.question &&
    params.question.trim() &&
    !/^screen capture/i.test(params.question.trim())
      ? ` User note: "${params.question.trim()}".`
      : "";
  const userPrompt = `Inspect this screenshot carefully (ignoring any CrackPilot overlay). Read all visible code, terminal output, Notepad text, or interview/assessment questions and respond directly.${customNote}`;

  const errors: string[] = [];

  // Primary Vision Engine: Dynamically discovered active Gemini Vision models
  if (geminiKey) {
    const geminiCandidates = await discoverGeminiVisionModels(geminiKey);
    for (const modelId of geminiCandidates) {
      try {
        const { emittedChars } = await streamGeminiVision({
          apiKey: geminiKey,
          model: modelId,
          image: params.image,
          systemPrompt,
          userPrompt,
          sendEvent: params.sendEvent,
        });
        if (emittedChars > 0) {
          params.sendEvent({ done: true });
          return;
        }
        errors.push(`Gemini (${modelId}) returned an empty response.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Vision] Gemini (${modelId}) failed, trying next model:`, msg);
        errors.push(`Gemini (${modelId}): ${msg.slice(0, 140)}`);
      }
    }
  }

  // Secondary Vision Engine: Dynamically discovered active Groq Vision models
  if (groqKey) {
    const groqCandidates = await discoverGroqVisionModels(groqKey);
    for (const modelId of groqCandidates) {
      try {
        const { emittedChars } = await streamOpenAICompatibleVision({
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey: groqKey,
          model: modelId,
          engine: "groq",
          image: params.image,
          systemPrompt,
          userPrompt,
          sendEvent: params.sendEvent,
        });
        if (emittedChars > 0) {
          params.sendEvent({ done: true });
          return;
        }
        errors.push(`Groq (${modelId}) returned an empty response.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Vision] Groq (${modelId}) failed, trying next model:`, msg);
        errors.push(`Groq (${modelId}): ${msg.slice(0, 140)}`);
      }
    }
  }

  // Optional Tertiary Vision Model: OpenAI gpt-4o-mini (only if key present)
  if (openaiKey && openaiKey.startsWith("sk-")) {
    try {
      const { emittedChars } = await streamOpenAICompatibleVision({
        url: "https://api.openai.com/v1/chat/completions",
        apiKey: openaiKey,
        model: "gpt-4o-mini",
        engine: "openai",
        image: params.image,
        systemPrompt,
        userPrompt,
        sendEvent: params.sendEvent,
      });
      if (emittedChars > 0) {
        params.sendEvent({ done: true });
        return;
      }
      errors.push("OpenAI Vision returned an empty response.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`OpenAI (gpt-4o-mini): ${msg.slice(0, 140)}`);
    }
  }

  const diagnostic =
    !geminiKey && !groqKey && !openaiKey
      ? "Vision capture failed: no vision API key (GEMINI_API_KEY or GROQ_API_KEY) is configured on the server."
      : `Vision analysis failed on all configured multimodal models (${errors.join(" | ") || "unknown error"}). Verify GEMINI_API_KEY (gemini-2.5-flash) or GROQ_API_KEY vision quota.`;

  params.sendEvent({ error: diagnostic });
}
