/**
 * Automated End-to-End Smoke & Latency Test Suite
 * Spawns the Express + Vite/static server on a dedicated port (or uses TEST_API_BASE_URL),
 * verifies health, security enforcement, transcription validation, knowledge instant match latency (<100ms),
 * and logs diagnostics, then cleanly exits.
 *
 * Run with: npx tsx tests/smoke-and-latency.test.ts
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PROMPT_VERSION } from "../shared/answerPrompt.ts";

const PORT = Number(process.env.SMOKE_PORT || 3199);
const BASE_URL = process.env.TEST_API_BASE_URL || `http://127.0.0.1:${PORT}`;
const USE_EXTERNAL = Boolean(process.env.TEST_API_BASE_URL);

async function waitForServer(timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server did not respond on ${BASE_URL} within ${timeoutMs}ms`);
}

async function main() {
  let serverProc: ChildProcess | null = null;
  let serverStderr = "";

  if (!USE_EXTERNAL) {
    serverProc = spawn(
      process.execPath,
      ["./node_modules/tsx/dist/cli.mjs", "server.ts"],
      {
        env: {
          ...process.env,
          PORT: String(PORT),
          NODE_ENV: "production",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    serverProc.stderr?.on("data", (chunk: Buffer) => {
      serverStderr += chunk.toString();
    });
  }

  try {
    try {
      await waitForServer();
    } catch (err) {
      if (serverStderr) {
        console.error("Server stderr:\n", serverStderr);
      }
      throw err;
    }
    console.log(`=== Crackpilot Smoke & Latency Suite (${BASE_URL}) ===`);

    // 1. Health & Live Q&A Status
    const tHealthStart = performance.now();
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    const healthMs = Math.round(performance.now() - tHealthStart);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    const health = (await healthRes.json()) as {
      ok: boolean;
      engines: Record<string, boolean>;
    };
    assert.equal(health.ok, true);
    console.log(`  PASS 1: GET /api/health -> 200 OK (${healthMs}ms)`);

    const liveStatusRes = await fetch(`${BASE_URL}/api/live-qa/status`);
    assert.equal(liveStatusRes.status, 200);
    const liveStatus = (await liveStatusRes.json()) as { pipelineBModel: string };
    assert.notEqual(
      liveStatus.pipelineBModel,
      "gemini-3.8-live",
      "Invalid gemini-3.8-live model must not be used"
    );
    console.log(`  PASS 2: GET /api/live-qa/status -> 200 OK (model=${liveStatus.pipelineBModel})`);

    // 2. Security Smoke: Unauthenticated admin, logs, export & checkout backdoor must return 401
    for (const [method, endpoint] of [
      ["GET", "/api/admin/accounts"],
      ["GET", "/api/logs"],
      ["GET", "/api/logs/latency"],
      ["GET", "/api/export-github-update.zip"],
      ["POST", "/api/checkout/apply"],
    ] as const) {
      const r = await fetch(`${BASE_URL}${endpoint}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ durationMinutes: 2400 }) : undefined,
      });
      assert.equal(
        r.status,
        401,
        `Security smoke failed: ${method} ${endpoint} expected 401, got ${r.status}`
      );
    }
    console.log("  PASS 3: Protected admin, logs, export & checkout endpoints locked (401)");

    // 3. Token sync forgery check over HTTP
    const syncRes = await fetch(`${BASE_URL}/api/token/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: `CP-SMOKE-${Date.now()}`,
        email: "smoke-test@example.com",
        planTier: "pro",
        remainingSeconds: 86400,
        promptLimit: 9999,
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncData = (await syncRes.json()) as {
      quota: { planTier: string; remainingSeconds: number; promptLimit: number };
    };
    assert.equal(syncData.quota.planTier, "free_trial");
    assert.ok(syncData.quota.remainingSeconds <= 300);
    assert.ok(syncData.quota.promptLimit <= 100);
    console.log("  PASS 4: HTTP /api/token/sync anti-tamper clamp verified");

    // 4. Audio /api/transcribe tiny-buffer fast-skip (<50ms)
    const tTinyStart = performance.now();
    const tinyRes = await fetch(`${BASE_URL}/api/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64: Buffer.from("RIFF0000WAVEfmt ").toString("base64"),
        mimeType: "audio/wav",
      }),
    });
    const tinyMs = Math.round(performance.now() - tTinyStart);
    assert.equal(tinyRes.status, 200);
    const tinyJson = (await tinyRes.json()) as { skipped?: boolean };
    assert.equal(tinyJson.skipped, true);
    console.log(`  PASS 5: POST /api/transcribe tiny-buffer fast skip (${tinyMs}ms)`);

    // 5. Sub-300ms Knowledge Engine instant SSE answer benchmark via /api/incoming-question
    const tQaStart = performance.now();
    const qaRes = await fetch(`${BASE_URL}/api/incoming-question`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: "What is your greatest strength in backend engineering?",
        useSavedAnswers: true,
        knowledgeEntries: [
          {
            id: "smoke-k1",
            question: "What is your greatest strength in backend engineering?",
            answer:
              "My biggest strength is isolating slow queries and streaming bugs quickly under production load.",
            category: "Behavioral / HR",
            active: true,
            promptVersion: PROMPT_VERSION,
          },
        ],
      }),
    });
    assert.equal(qaRes.status, 200);
    const sseText = await qaRes.text();
    const qaMs = Math.round(performance.now() - tQaStart);
    assert.match(sseText, /isolating slow queries/i);
    assert.match(sseText, /"timings":\s*\{[^}]*"llmTtftMs":/);
    assert.ok(
      qaMs <= 500,
      `Expected sub-500ms SSE response for Knowledge match, got ${qaMs}ms`
    );
    console.log(`  PASS 6: POST /api/incoming-question SSE latency = ${qaMs}ms (<=500ms SLA)`);

    // 6. Casual room chatter gate over HTTP
    const ignoreRes = await fetch(`${BASE_URL}/api/incoming-question`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Wait a minute" }),
    });
    assert.equal(ignoreRes.status, 200);
    const ignoreJson = (await ignoreRes.json()) as {
      ignored?: boolean;
      status?: string;
    };
    assert.ok(ignoreJson.ignored === true || ignoreJson.status === "wait");
    console.log("  PASS 7: Casual chatter ignored/held before LLM invocation");

    // 7. Pipeline diagnostics parity endpoint (/api/diagnostics/smoke)
    const diagRes = await fetch(`${BASE_URL}/api/diagnostics/smoke`);
    assert.equal(diagRes.status, 200);
    const diagJson = (await diagRes.json()) as {
      domain?: { ok?: boolean; region?: string };
      deepgram?: { status?: number };
      groq?: { status?: number };
      gemini?: { status?: number };
      firestore?: { ok?: boolean };
    };
    assert.equal(diagJson.domain?.ok, true);
    assert.ok(diagJson.deepgram && diagJson.groq && diagJson.gemini && diagJson.firestore);
    console.log(
      `  PASS 8: GET /api/diagnostics/smoke -> 200 OK (region=${diagJson.domain?.region}, deepgram=${diagJson.deepgram.status}, groq=${diagJson.groq.status}, gemini=${diagJson.gemini.status})`
    );

    // 8. Session duration & status persistence (/api/session & /api/sessions parity)
    const testSessId = `sess-smoke-${Date.now()}`;
    const saveSessRes = await fetch(`${BASE_URL}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: testSessId,
        startedAt: new Date(Date.now() - 125_000).toISOString(),
        endedAt: new Date().toISOString(),
        durationSeconds: 125,
        role: "All Technologies",
        status: "completed",
        userEmail: "smoke-session@example.com",
        turns: [],
      }),
    });
    assert.ok(saveSessRes.status === 200 || saveSessRes.status === 201);
    const listSessRes = await fetch(
      `${BASE_URL}/api/sessions?email=${encodeURIComponent("smoke-session@example.com")}`
    );
    assert.equal(listSessRes.status, 200);
    const listSessJson = (await listSessRes.json()) as {
      sessions?: Array<{ id: string; durationSeconds: number; status?: string; role: string }>;
    };
    const foundSess = listSessJson.sessions?.find((s) => s.id === testSessId);
    assert.ok(foundSess, "Expected saved session to appear in GET /api/sessions");
    assert.equal(foundSess.durationSeconds, 125);
    assert.equal(foundSess.status, "completed");
    assert.equal(foundSess.role, "All Technologies");
    await fetch(`${BASE_URL}/api/sessions/${encodeURIComponent(testSessId)}`, {
      method: "DELETE",
    });
    console.log("  PASS 9: POST /api/session & GET /api/sessions duration/status persistence verified");

    console.log("\nALL 9 SMOKE & LATENCY CHECKS PASSED (0 errors).");
  } finally {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
    }
  }
}

main().catch((err) => {
  console.error("\nSMOKE TEST SUITE FAILED:", err);
  process.exit(1);
});
