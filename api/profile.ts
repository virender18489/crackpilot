import type { IncomingMessage, ServerResponse } from "http";
import {
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "../server/dsaEngine.ts";
import type { TargetProfile } from "../src/types.ts";
import {
  getFirestoreUserRecord,
  isFirebaseConfigured,
  updateFirestoreTargetProfile,
} from "./_firebase.ts";

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const existing = (req as IncomingMessage & { body?: unknown }).body;
  if (existing && typeof existing === "object") return existing as T;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "GET") {
    const token = (url.searchParams.get("token") || "").trim();
    if (token && isFirebaseConfigured()) {
      const found = await getFirestoreUserRecord(token);
      if (found?.targetProfile) {
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, profile: found.targetProfile }));
        return;
      }
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, profile: null }));
    return;
  }

  if (req.method === "POST") {
    let body: (Partial<TargetProfile> & { token?: string }) = {};
    try {
      body = await readJsonBody(req);
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON payload." }));
      return;
    }
    const token = (body.token || url.searchParams.get("token") || "").trim();
    const profilePayload: TargetProfile = {
      role: body.role || "Frontend Development (React, Next.js, Vue, Web)",
      experience: body.experience || "Junior (1-3 Years)",
      skills: body.skills || "",
      resumeFileName: body.resumeFileName || "",
      resumeText: body.resumeText || "",
      jdFileName: body.jdFileName || "",
      jdText: body.jdText || "",
      answerLanguage: body.answerLanguage || "English",
      answerStyle: normalizeAnswerStyle(body.answerStyle),
      dsaModeEnabled: Boolean(body.dsaModeEnabled),
      preferredLanguage: normalizeProgrammingLanguage(body.preferredLanguage),
      updatedAt: new Date().toISOString(),
    };

    if (token && isFirebaseConfigured()) {
      await updateFirestoreTargetProfile(token, profilePayload);
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, profile: profilePayload }));
    return;
  }

  res.statusCode = 405;
  res.end(JSON.stringify({ error: "Method not allowed." }));
}
