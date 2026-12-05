import {
  DEEPGRAM_ENDPOINTING_MS,
  DEEPGRAM_UTTERANCE_END_MS,
} from "../src/lib/transcriptionPipeline.ts";
import { sanitizePhoneticQuestion } from "./phoneticSanitizer.ts";

export interface SttProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export function buildDynamicWhisperPrompt(_profile?: SttProfileContext): string {
  return "Live spoken interview conversation in clear, natural English.";
}

export const GROQ_WHISPER_TECH_PROMPT = buildDynamicWhisperPrompt();

function getFileExtension(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "mp4";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  return "webm";
}

export function buildDeepgramListenUrl(
  langCode: "en" | "en-IN" = "en",
  model: "nova-3" | "nova-2" = "nova-3"
): string {
  const params = new URLSearchParams();
  params.set("model", model);
  params.set("language", langCode);
  params.set("smart_format", "true");
  params.set("punctuate", "true");
  return `https://api.deepgram.com/v1/listen?${params.toString()}`;
}

export function buildDeepgramLiveWsUrl(
  langCode: "en" | "en-IN" = "en",
  model: "nova-3" | "nova-2" = "nova-3"
): string {
  const params = new URLSearchParams();
  params.set("model", model);
  params.set("language", langCode);
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("channels", "1");
  params.set("smart_format", "true");
  params.set("punctuate", "true");
  params.set("interim_results", "true");
  params.set("endpointing", String(DEEPGRAM_ENDPOINTING_MS));
  params.set("utterance_end_ms", String(DEEPGRAM_UTTERANCE_END_MS));
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

const deepgramGrantUnsupportedUntil = new Map<string, number>();

/**
 * Mints a short-lived Deepgram temporary JWT (60s TTL) via /v1/auth/grant so browser/Electron
 * clients can stream continuous 16kHz PCM directly to wss://api.deepgram.com/v1/listen
 * without ever exposing the permanent DEEPGRAM_API_KEY.
 * Caches unsupported grant scope (401/403) so proxy mode resolves in <1ms instead of 1.8s.
 */
export async function requestDeepgramShortLivedToken(
  apiKey: string,
  ttlSeconds = 60
): Promise<{ accessToken: string; expiresIn: number } | null> {
  const keyFp = `${apiKey.slice(0, 8)}:${apiKey.length}`;
  if ((deepgramGrantUnsupportedUntil.get(keyFp) || 0) > Date.now()) {
    return null;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const resp = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({ ttl_seconds: ttlSeconds }),
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
        deepgramGrantUnsupportedUntil.set(keyFp, Date.now() + 60 * 60 * 1000);
      }
      return null;
    }
    const payload = (await resp.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (payload.access_token && typeof payload.access_token === "string") {
      return {
        accessToken: payload.access_token,
        expiresIn: Number(payload.expires_in) || ttlSeconds,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function transcribeWithDeepgramEnglish(
  audioBuffer: Buffer,
  mimeType: string,
  apiKey: string,
  profile?: SttProfileContext
): Promise<{ text: string; language: string; model: "nova-3" | "nova-2" }> {
  const attempts: Array<{ lang: "en"; model: "nova-3" | "nova-2" }> = [
    { lang: "en", model: "nova-3" },
    { lang: "en", model: "nova-2" },
  ];

  let lastErr: Error = new Error("Deepgram transcription failed.");

  for (const attempt of attempts) {
    const dgUrl = buildDeepgramListenUrl(attempt.lang, attempt.model);
    const dgRes = await fetch(dgUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": mimeType,
      },
      body: new Uint8Array(audioBuffer),
    });

    if (dgRes.ok) {
      console.log(
        `[Deepgram REST] Transcribed using model=${attempt.model} language=${attempt.lang}`
      );
      const dgJson = (await dgRes.json()) as {
        results?: {
          channels?: Array<{
            alternatives?: Array<{ transcript?: string }>;
          }>;
        };
      };
      const rawText = (
        dgJson.results?.channels?.[0]?.alternatives?.[0]?.transcript || ""
      ).trim();
      return {
        text: sanitizePhoneticQuestion(rawText, profile),
        language: attempt.lang,
        model: attempt.model,
      };
    }

    const errBody = await dgRes.text().catch(() => "");
    lastErr = new Error(
      `Deepgram ${attempt.model} (${attempt.lang}) error (${dgRes.status}): ${errBody.slice(0, 180)}`
    );

    if (attempt.model === "nova-3") {
      console.warn(
        `[Deepgram REST] nova-3 failed (${dgRes.status}), retrying once with nova-2`
      );
      continue;
    }

    throw lastErr;
  }

  throw lastErr;
}

/**
 * Clean English Groq Whisper transcription with universal non-mutating prompt.
 */
export async function transcribeWithGroqWhisperEnglish(
  audioBuffer: Buffer,
  mimeType: string,
  apiKey: string,
  profile?: SttProfileContext
): Promise<string> {
  const ext = getFileExtension(mimeType);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(audioBuffer)], { type: mimeType }),
    `utterance.${ext}`
  );
  form.append("model", "whisper-large-v3-turbo");
  form.append("language", "en");
  form.append("prompt", buildDynamicWhisperPrompt(profile));
  form.append("response_format", "json");
  form.append("temperature", "0");

  const groqRes = await fetch(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    }
  );

  if (!groqRes.ok) {
    const errBody = await groqRes.text().catch(() => "");
    throw new Error(
      `Groq Whisper error (${groqRes.status}): ${errBody.slice(0, 180)}`
    );
  }

  const groqJson = (await groqRes.json()) as { text?: string };
  return sanitizePhoneticQuestion(groqJson.text || "", profile);
}
