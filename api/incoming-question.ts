import type { IncomingMessage, ServerResponse } from "http";
import { warmGroqConnection } from "../server/groqHelper.ts";
import { applySecurityHeaders } from "../server/securityOps.ts";
import { API_BUILD_VERSION } from "../src/lib/humanStyle.ts";
import { shouldWaitForMoreSpeech } from "../src/lib/transcriptionPipeline.ts";
import { isFirebaseConfigured, pingFirestore } from "./_firebase.ts";
import answerHandler from "./answer.ts";
import { ensureKeepAliveHttpPool } from "./utils/hotPathCache.ts";
import { getAnthropicKeyPool, getGroqKeyPool } from "./utils/keyPool.ts";

ensureKeepAliveHttpPool();

async function readIncomingJsonBody(
  req: IncomingMessage
): Promise<Record<string, unknown> | null> {
  const reqWithBody = req as IncomingMessage & { body?: unknown };
  if (reqWithBody.body && typeof reqWithBody.body === "object") {
    return reqWithBody.body as Record<string, unknown>;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    reqWithBody.body = {};
    return {};
  }
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  reqWithBody.body = parsed;
  return parsed;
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
  res.setHeader("X-Crackpilot-Api-Version", API_BUILD_VERSION);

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
    res.setHeader("Cache-Control", "no-store");
    res.end(
      JSON.stringify({
        ok: true,
        apiVersion: API_BUILD_VERSION,
        endpoint: "/api/incoming-question",
        region: process.env.VERCEL_REGION || "local",
        streaming: true,
        ready: true,
        primaryEngine: anthropicPool.hasKeys() ? "anthropic" : "groq",
        warmed: anthropicPool.hasKeys() || groqPool.hasKeys(),
        anthropicKeys: anthropicPool.size(),
        poolKeys: groqPool.size(),
      })
    );
    return;
  }

  // Server-side safety check before generating an answer:
  // If text is under 6 words OR setup-only with no question (unless forced/image),
  // return { status: "wait" } with no answer so the client keeps listening.
  if (req.method === "POST") {
    try {
      const body = await readIncomingJsonBody(req);
      if (body && !body.force && !body.image && !body.imageBase64) {
        const questionText =
          typeof body.question === "string" ? body.question.trim() : "";
        if (questionText && shouldWaitForMoreSpeech(questionText, 6)) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.end(
            JSON.stringify({
              status: "wait",
              apiVersion: API_BUILD_VERSION,
            })
          );
          return;
        }
      }
    } catch {
      // Let answerHandler return standard 400 Invalid JSON error
    }
  }

  // Stream real-time SSE tokens directly for both voice and typed questions
  await answerHandler(req, res);
}
