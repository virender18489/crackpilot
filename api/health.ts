import type { IncomingMessage, ServerResponse } from "http";
import { warmGroqConnection } from "../server/groqHelper.ts";
import { db, getDb, getFirebaseInitError } from "./_firebase.ts";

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
  res.setHeader("Cache-Control", "no-store");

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

  let firebaseStatus: "connected" | "error" = "error";
  let firebaseError: string | undefined;

  const firestore = db || getDb();
  if (!firestore) {
    firebaseStatus = "error";
    firebaseError =
      getFirebaseInitError() ||
      "Firebase Admin SDK is not initialized. Check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.";
  } else {
    try {
      const nowMs = Date.now();
      await firestore
        .collection("_health")
        .doc("ping")
        .set(
          {
            ts: nowMs,
            status: "ok",
            lastPingAt: new Date(nowMs).toISOString(),
            service: "crackpilot",
          },
          { merge: true }
        );
      firebaseStatus = "connected";
    } catch (err) {
      firebaseStatus = "error";
      firebaseError =
        err instanceof Error ? err.message : "Firestore live ping failed.";
    }
  }

  res.statusCode = 200;
  res.end(
    JSON.stringify({
      ok: true,
      status: "ok",
      firebase: firebaseStatus,
      ...(firebaseError ? { firebaseError } : {}),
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
