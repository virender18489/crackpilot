import { performance } from "node:perf_hooks";
import { pingFirestore, isFirebaseConfigured } from "../api/_firebase.ts";
import { streamGroqChatCompletion } from "./groqHelper.ts";

export interface DiagnosticCheckResult {
  ok: boolean;
  status: number;
  ms: number;
  ttftMs?: number | null;
  totalMs?: number;
  model?: string;
  detail?: string;
  error?: string;
}

export interface LivePipelineSmokeReport {
  ok: boolean;
  testedAt: string;
  domain: {
    ok: boolean;
    region: string;
    runtime: string;
    totalDurationMs: number;
  };
  deepgram: DiagnosticCheckResult;
  groq: DiagnosticCheckResult;
  gemini: DiagnosticCheckResult;
  firestore: DiagnosticCheckResult;
}

function readKey(name: string): string {
  const raw = (process.env[name] || "").trim().replace(/^['"]|['"]$/g, "");
  if (!raw || /your_|placeholder/i.test(raw)) return "";
  return raw;
}

function buildMinimalTestWav(seconds = 0.4): Buffer {
  const sampleRate = 16000;
  const numSamples = Math.floor(sampleRate * seconds);
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  return buf;
}

async function checkDeepgramRest(): Promise<DiagnosticCheckResult> {
  const key = readKey("DEEPGRAM_API_KEY");
  if (!key) {
    return { ok: false, status: 503, ms: 0, error: "DEEPGRAM_API_KEY not configured" };
  }
  const t0 = performance.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(
      "https://api.deepgram.com/v1/listen?model=nova-3&language=en-IN&smart_format=true",
      {
        method: "POST",
        headers: {
          Authorization: `Token ${key}`,
          "Content-Type": "audio/wav",
        },
        body: new Uint8Array(buildMinimalTestWav(0.4)),
        signal: controller.signal,
      }
    ).finally(() => clearTimeout(timer));
    const ms = Math.round(performance.now() - t0);
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      return {
        ok: false,
        status: resp.status,
        ms,
        model: "nova-3",
        error: txt.slice(0, 140) || `HTTP ${resp.status}`,
      };
    }
    return {
      ok: true,
      status: resp.status,
      ms,
      model: "nova-3",
      detail: "REST /v1/listen healthy",
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: Math.round(performance.now() - t0),
      model: "nova-3",
      error: err instanceof Error ? err.message : "Deepgram check failed",
    };
  }
}

async function checkGroqStream(): Promise<DiagnosticCheckResult> {
  const key = readKey("GROQ_API_KEY");
  if (!key) {
    return { ok: false, status: 503, ms: 0, error: "GROQ_API_KEY not configured" };
  }
  const t0 = performance.now();
  let ttftMs: number | null = null;
  let activeModel = "qwen/qwen3.8-27b";
  try {
    const { model } = await streamGroqChatCompletion({
      apiKey: key,
      messages: [
        { role: "system", content: "Reply with OK only." },
        { role: "user", content: "OK" },
      ],
      maxTokens: 16,
      preferFastModel: true,
      onMeta: (m) => {
        activeModel = m;
      },
      onDelta: () => {
        if (ttftMs === null) {
          ttftMs = Math.round(performance.now() - t0);
        }
      },
    });
    const totalMs = Math.round(performance.now() - t0);
    return {
      ok: true,
      status: 200,
      ms: ttftMs ?? totalMs,
      ttftMs: ttftMs ?? totalMs,
      totalMs,
      model,
      detail: "SSE streaming ready",
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const statusMatch = msg.match(/\bstatus\s+(\d{3})\b/i);
    return {
      ok: false,
      status: statusMatch ? Number(statusMatch[1]) : 500,
      ms: Math.round(performance.now() - t0),
      model: activeModel,
      error: msg.slice(0, 160),
    };
  }
}

async function checkGeminiFallback(): Promise<DiagnosticCheckResult> {
  const key = readKey("GEMINI_API_KEY");
  if (!key) {
    return { ok: false, status: 503, ms: 0, model: "gemini-2.5-flash", error: "GEMINI_API_KEY not configured" };
  }
  const t0 = performance.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "Reply OK." }] }],
        generationConfig: { thinkingConfig: { thinkingBudget: 0 }, maxOutputTokens: 12 },
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!resp.ok || !resp.body) {
      const txt = await resp.text().catch(() => "");
      let conciseErr = txt.slice(0, 140);
      try {
        const parsed = JSON.parse(txt) as { error?: { message?: string; status?: string } };
        if (parsed.error?.message) {
          conciseErr = `${parsed.error.status || resp.status}: ${parsed.error.message}`.slice(0, 140);
        }
      } catch {
        // use raw snippet
      }
      return {
        ok: false,
        status: resp.status,
        ms: Math.round(performance.now() - t0),
        model: "gemini-2.5-flash",
        error: conciseErr || `HTTP ${resp.status}`,
      };
    }

    const rd = resp.body.getReader();
    const dec = new TextDecoder();
    let ttftMs: number | null = null;
    while (true) {
      const { done, value } = await rd.read();
      if (done) break;
      const chunk = dec.decode(value, { stream: true });
      if (ttftMs === null && chunk.includes("text")) {
        ttftMs = Math.round(performance.now() - t0);
        void rd.cancel();
        break;
      }
    }
    const totalMs = Math.round(performance.now() - t0);
    return {
      ok: true,
      status: 200,
      ms: ttftMs ?? totalMs,
      ttftMs: ttftMs ?? totalMs,
      totalMs,
      model: "gemini-2.5-flash",
      detail: "thinkingBudget=0 stream ready",
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: Math.round(performance.now() - t0),
      model: "gemini-2.5-flash",
      error: err instanceof Error ? err.message : "Gemini check failed",
    };
  }
}

async function checkFirestoreDb(): Promise<DiagnosticCheckResult> {
  if (!isFirebaseConfigured()) {
    return {
      ok: true,
      status: 200,
      ms: 0,
      detail: "Local JSON fallback (Firebase env not active)",
    };
  }
  const t0 = performance.now();
  try {
    const res = await pingFirestore();
    return {
      ok: res.connected,
      status: res.connected ? 200 : 503,
      ms: Math.round(performance.now() - t0),
      detail: res.connected ? `Connected (${res.projectId || "firebase"})` : undefined,
      error: res.error,
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      ms: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : "Firestore ping failed",
    };
  }
}

/**
 * Executes real parallel smoke diagnostics across Deepgram, Groq, Gemini, and Firestore.
 */
export async function runLivePipelineSmokeDiagnostics(): Promise<LivePipelineSmokeReport> {
  const startedAt = performance.now();
  const [deepgram, groq, gemini, firestore] = await Promise.all([
    checkDeepgramRest(),
    checkGroqStream(),
    checkGeminiFallback(),
    checkFirestoreDb(),
  ]);

  return {
    ok: deepgram.ok && groq.ok,
    testedAt: new Date().toISOString(),
    domain: {
      ok: true,
      region: process.env.VERCEL_REGION || "express-local",
      runtime: process.version,
      totalDurationMs: Math.round(performance.now() - startedAt),
    },
    deepgram,
    groq,
    gemini,
    firestore,
  };
}
