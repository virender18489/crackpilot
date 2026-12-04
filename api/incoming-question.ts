import type { IncomingMessage, ServerResponse } from "http";
import { warmGroqConnection } from "../server/groqHelper.ts";
import { applySecurityHeaders } from "../server/securityOps.ts";
import { isFirebaseConfigured, pingFirestore } from "./_firebase.ts";
import answerHandler from "./answer.ts";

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
    const groqKey = (process.env.GROQ_API_KEY || "")
      .trim()
      .replace(/^['"]|['"]$/g, "");
    await Promise.all([
      groqKey && !/your_|placeholder/i.test(groqKey)
        ? warmGroqConnection(groqKey)
        : Promise.resolve(),
      isFirebaseConfigured() ? pingFirestore().catch(() => null) : Promise.resolve(),
    ]);
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(
      JSON.stringify({
        ok: true,
        endpoint: "/api/incoming-question",
        region: process.env.VERCEL_REGION || "local",
        streaming: true,
        ready: true,
        warmed: true,
      })
    );
    return;
  }

  // Stream real-time SSE tokens directly for both voice and typed questions
  await answerHandler(req, res);
}
