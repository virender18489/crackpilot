import type { IncomingMessage, ServerResponse } from "http";
import {
  buildDeepgramLiveWsUrl,
  requestDeepgramShortLivedToken,
} from "../server/sttConfig.ts";
import { ensureKeepAliveHttpPool } from "./utils/hotPathCache.ts";
import { getDeepgramKeyPool } from "./utils/keyPool.ts";

ensureKeepAliveHttpPool();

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
        wsUrl: buildDeepgramLiveWsUrl("en-IN", "nova-3"),
        fallbackWsUrl: buildDeepgramLiveWsUrl("en", "nova-2"),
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
