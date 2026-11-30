import type { IncomingMessage, ServerResponse } from "http";
import { warmGroqConnection } from "../server/groqHelper.ts";
import { pingFirestore } from "./_firebase.ts";

function readCleanKey(name: string): string {
  const val = (process.env[name] || "").trim().replace(/^['"]|['"]$/g, "");
  return val && !/your_|placeholder/i.test(val) ? val : "";
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const groqKey = readCleanKey("GROQ_API_KEY");
  const groq = Boolean(groqKey);
  const deepgram = Boolean(readCleanKey("DEEPGRAM_API_KEY"));
  const openai = Boolean(readCleanKey("OPENAI_API_KEY"));
  const gemini = Boolean(readCleanKey("GEMINI_API_KEY"));

  if (groqKey) {
    void warmGroqConnection(groqKey);
  }

  const fb = await pingFirestore();

  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      status: "ok",
      firebase: fb.firebase,
      firebaseConfigured: fb.configured,
      ...(fb.error ? { firebaseError: fb.error } : {}),
      sseSupported: false,
      ts: Date.now(),
      engines: {
        groq,
        deepgram,
        openai,
        gemini,
        sttReady: deepgram || groq || openai || gemini,
        llmReady: groq || openai || gemini,
      },
    })
  );
}
