import fs from "fs";
import type { IncomingMessage, ServerResponse } from "http";
import { PROMPT_VERSION } from "../shared/answerPrompt.ts";
import { runLivePipelineSmokeDiagnostics } from "../server/diagnosticsRunner.ts";
import { applySecurityHeaders } from "../server/securityOps.ts";
import { clearFirestoreStoredAnswersIfPromptChanged } from "./_firebase.ts";
import { clearSemanticAnswerCache } from "./utils/hotPathCache.ts";

const EPHEMERAL_KNOWLEDGE_PATH = "/tmp/crackpilot-data/knowledge-engine.json";

function pruneEphemeralKnowledgeByPromptVersion(currentPromptVersion: string): number {
  try {
    if (!fs.existsSync(EPHEMERAL_KNOWLEDGE_PATH)) return 0;
    const raw = JSON.parse(fs.readFileSync(EPHEMERAL_KNOWLEDGE_PATH, "utf8")) as unknown;
    if (!Array.isArray(raw)) return 0;
    const kept = raw.filter(
      (item) =>
        item &&
        typeof item === "object" &&
        (item as { promptVersion?: unknown }).promptVersion === currentPromptVersion
    );
    const removed = raw.length - kept.length;
    if (removed > 0) {
      fs.writeFileSync(EPHEMERAL_KNOWLEDGE_PATH, JSON.stringify(kept), "utf8");
    }
    return removed;
  } catch {
    return 0;
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
) {
  applySecurityHeaders(req, res);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === "POST") {
    const clearedMemoryEntries = clearSemanticAnswerCache();
    const clearedKnowledgeEntries = pruneEphemeralKnowledgeByPromptVersion(PROMPT_VERSION);
    const firestore = await clearFirestoreStoredAnswersIfPromptChanged(
      PROMPT_VERSION,
      true
    ).catch(() => ({ cleared: false, deletedDocs: 0, previousPromptVersion: null }));
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        promptVersion: PROMPT_VERSION,
        clearedMemoryEntries,
        clearedKnowledgeEntries,
        firestore,
      })
    );
    return;
  }

  if (req.method !== "GET") {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: "Method not allowed." }));
    return;
  }

  const report = await runLivePipelineSmokeDiagnostics();
  res.statusCode = 200;
  res.end(JSON.stringify(report));
}
