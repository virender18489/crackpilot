import type { IncomingMessage, ServerResponse } from "http";
import {
  buildDeepgramLiveWsUrl,
  extractDynamicTechKeyterms,
  requestDeepgramShortLivedToken,
  type SttProfileContext,
} from "../server/sttConfig.ts";
import { ensureKeepAliveHttpPool } from "./utils/hotPathCache.ts";
import { getDeepgramKeyPool } from "./utils/keyPool.ts";

ensureKeepAliveHttpPool();

async function readProfileContext(req: IncomingMessage): Promise<SttProfileContext> {
  const parsedUrl = new URL(
    req.url || "/api/deepgram-token",
    "https://crackpilot.vercel.app"
  );
  const queryProfile: SttProfileContext = {
    role: parsedUrl.searchParams.get("role")?.trim() || undefined,
    skills: parsedUrl.searchParams.get("skills")?.trim() || undefined,
  };

  if (req.method !== "POST") return queryProfile;

  try {
    const existing = (req as IncomingMessage & { body?: unknown }).body;
    let body: Record<string, unknown> = {};
    if (existing && typeof existing === "object" && !Buffer.isBuffer(existing)) {
      body = existing as Record<string, unknown>;
    } else {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        total += buf.length;
        if (total > 256 * 1024) break;
        chunks.push(buf);
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw) body = JSON.parse(raw) as Record<string, unknown>;
    }

    return {
      role:
        (typeof body.role === "string" && body.role.trim()) ||
        queryProfile.role,
      skills:
        (typeof body.skills === "string" && body.skills.trim()) ||
        queryProfile.skills,
      resumeText:
        typeof body.resumeText === "string" && body.resumeText.trim()
          ? body.resumeText.trim()
          : undefined,
      jdText:
        typeof body.jdText === "string" && body.jdText.trim()
          ? body.jdText.trim()
          : undefined,
    };
  } catch {
    return queryProfile;
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "GET" && req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: "Method not allowed." }));
    return;
  }

  const deepgramPool = getDeepgramKeyPool();
  if (!deepgramPool.hasKeys()) {
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: false,
        mode: "fallback",
        reason: "DEEPGRAM_API_KEY not configured",
      })
    );
    return;
  }

  const profileCtx = await readProfileContext(req);
  const keyterms = extractDynamicTechKeyterms(profileCtx);

  const orderedKeys = deepgramPool.getOrderedKeys();
  let grant: { accessToken: string; expiresIn: number } | null = null;
  for (const entry of orderedKeys.slice(0, 4)) {
    grant = await requestDeepgramShortLivedToken(entry.key, 60);
    if (grant) {
      deepgramPool.markHealthy(entry.key);
      break;
    }
  }

  if (grant) {
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        mode: "bearer",
        token: grant.accessToken,
        expiresIn: grant.expiresIn,
        wsUrl: buildDeepgramLiveWsUrl("en", true, profileCtx),
        fallbackWsUrl: buildDeepgramLiveWsUrl("en", false, profileCtx),
        keytermCount: keyterms.length,
        keyterms: keyterms.slice(0, 30),
      })
    );
    return;
  }

  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: false,
      mode: "fallback",
      reason: "Temporary token grant unavailable for this Deepgram key scope",
    })
  );
}
