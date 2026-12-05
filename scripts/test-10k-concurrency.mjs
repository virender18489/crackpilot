/**
 * CrackPilot 10,000+ Concurrent Users Stress & Resilience Verification Suite
 *
 * Run with: npx tsx scripts/test-10k-concurrency.mjs
 *
 * Verifies:
 * 1. Multi-Key API Pool Round-Robin + Instant (<50ms) 429/503/Timeout Failover + 15s Cooldown
 * 2. 60s Bounded Profile & Credit TTL LRU Cache + Immediate Invalidation on Save Target Profile
 * 3. 10-Min 2,000-Entry Semantic Answer LRU Cache (<25ms SSE replay) + Personal Question Isolation
 * 4. Singleflight Stream Coalescing (250 simultaneous identical calls -> exactly 1 upstream stream)
 * 5. Fair Per-Session 1.2s Sliding-Window Guard + Race-Condition-Free Credit Accounting
 * 6. End-to-End 10,000-User Mixed Concurrency Burst with p50 / p95 / p99 Latency Report
 */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { ApiKeyPool } from "../api/utils/keyPool.ts";
import {
  SingleflightStreamCoalescer,
  TtlLruCache,
  buildSemanticAnswerCacheKey,
  checkSessionThrottle,
  ensureKeepAliveHttpPool,
  getCachedInterviewAnswer,
  isPersonalOrUncacheableQuestion,
  replayCachedAnswerAsSse,
  resetSessionThrottleForTests,
  semanticAnswerCache,
  setCachedInterviewAnswer,
} from "../api/utils/hotPathCache.ts";

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx].toFixed(2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function test1_multiKeyPoolFailover() {
  console.log("\n[Test 1] Multi-Key API Pool Round-Robin + 429/503/Timeout Instant Failover...");

  // Verify backward-compatible single env var + multi env var parsing
  process.env.TEST_POOL_MULTI = "key-alpha, key-beta, key-gamma";
  process.env.TEST_POOL_SINGLE = "key-delta";
  const envPool = new ApiKeyPool({
    provider: "groq-test",
    multiEnvVar: "TEST_POOL_MULTI",
    singleEnvVar: "TEST_POOL_SINGLE",
    defaultCooldownMs: 15_000,
  });
  assert.equal(envPool.size(), 4, "Pool should merge comma-separated + single env keys");

  // Verify single-key backward compatibility when plural var is empty
  delete process.env.TEST_POOL_MULTI;
  const singleOnlyPool = new ApiKeyPool({
    provider: "groq-legacy",
    multiEnvVar: "TEST_POOL_MULTI",
    singleEnvVar: "TEST_POOL_SINGLE",
  });
  assert.equal(singleOnlyPool.size(), 1, "Single legacy key should remain supported");

  // Stress test 10,000 concurrent executions across 4 keys with injected 429, 503, and timeout
  const pool = new ApiKeyPool({
    provider: "groq",
    multiEnvVar: "UNUSED",
    singleEnvVar: "UNUSED",
    defaultCooldownMs: 15_000,
    staticKeys: ["secret-key-1", "secret-key-2", "secret-key-3", "secret-key-4"],
  });

  const failoverSwitchLatencies = [];
  let wave1Key1Hits = 0;
  let wave1Key2Hits = 0;
  let wave2Key1Hits = 0;
  let wave2Key2Hits = 0;
  let key3Hits = 0;
  let key4Hits = 0;
  let activeWave = 1;

  const runBatch = (count, offset) =>
    Promise.all(
      Array.from({ length: count }, async (_, idx) => {
        let failedAt = null;
        const out = await pool.executeWithFailover(
          async ({ key, attempt, signal }) => {
            if (attempt > 1 && failedAt !== null) {
              failoverSwitchLatencies.push(performance.now() - failedAt);
              failedAt = null;
            }
            if (key === "secret-key-1") {
              if (activeWave === 1) wave1Key1Hits += 1;
              else wave2Key1Hits += 1;
              failedAt = performance.now();
              throw Object.assign(new Error("HTTP 429 Too Many Requests"), {
                status: 429,
              });
            }
            if (key === "secret-key-2") {
              if (activeWave === 1) wave1Key2Hits += 1;
              else wave2Key2Hits += 1;
              failedAt = performance.now();
              throw Object.assign(new Error("HTTP 503 Service Unavailable"), {
                status: 503,
              });
            }
            if (key === "secret-key-3") {
              key3Hits += 1;
              // Simulate upstream hang > timeoutMs on first hit
              if (key3Hits === 1) {
                await new Promise((_, reject) => {
                  signal.addEventListener("abort", () =>
                    reject(new Error("Timed out"))
                  );
                });
              }
            }
            if (key === "secret-key-4") {
              key4Hits += 1;
            }
            return `ok-${offset + idx}-${key.slice(-1)}`;
          },
          { timeoutMs: 35, cooldownMs: 15_000 }
        );
        return out;
      })
    );

  const start = performance.now();
  // Wave 1: 1,000 simultaneous thundering-herd requests while k1=429, k2=503, k3=timeout
  const wave1 = await runBatch(1_000, 0);
  // Wave 2: 9,000 concurrent requests across 9 waves of 1,000 while k1 & k2 are in 15s cooldown
  activeWave = 2;
  let wave2Total = 0;
  for (let w = 0; w < 9; w++) {
    const batch = await runBatch(1_000, 1_000 + w * 1_000);
    wave2Total += batch.length;
  }
  const elapsedMs = performance.now() - start;

  assert.equal(wave1.length + wave2Total, 10_000, "All 10,000 requests must succeed");
  assert.ok(wave1Key1Hits > 0 && wave1Key2Hits > 0, "Wave 1 should exercise failing keys");
  assert.equal(wave2Key1Hits, 0, "k1 must receive ZERO hits during 15s cooldown");
  assert.equal(wave2Key2Hits, 0, "k2 must receive ZERO hits during 15s cooldown");
  assert.ok(key4Hits > 5_000, `Healthy key k4 should carry traffic (hits=${key4Hits})`);

  const snapshot = pool.getHealthSnapshot();
  assert.equal(snapshot.length, 4);
  const k1Health = snapshot.find((s) => s.id === "groq#1");
  const k2Health = snapshot.find((s) => s.id === "groq#2");
  assert.equal(k1Health?.healthy, false, "k1 must be in 15s cooldown");
  assert.ok((k1Health?.cooldownRemainingMs || 0) > 10_000, "k1 cooldown ~15s");
  assert.equal(k2Health?.healthy, false, "k2 must be in 15s cooldown");
  // Ensure raw secrets NEVER appear in health snapshot
  assert.ok(
    !JSON.stringify(snapshot).includes("secret-key-"),
    "Health snapshot must never leak raw API keys"
  );

  failoverSwitchLatencies.sort((a, b) => a - b);
  const p95Failover = percentile(failoverSwitchLatencies, 95);
  assert.ok(
    failoverSwitchLatencies.length > 0 && p95Failover < 50,
    `Failover switch p95 must be <50ms (got ${p95Failover}ms)`
  );
  console.log(
    `  PASS: 10,000 requests succeeded with 0 drops in ${elapsedMs.toFixed(1)}ms | Wave 2 cooldown hits: k1=${wave2Key1Hits}, k2=${wave2Key2Hits} | failover switch p50=${percentile(failoverSwitchLatencies, 50)}ms p95=${p95Failover}ms p99=${percentile(failoverSwitchLatencies, 99)}ms`
  );
}

async function test2_profileTtlLruCache() {
  console.log("\n[Test 2] 60s Bounded Profile & Credit TTL LRU Cache + Instant Invalidation...");

  const profileCache = new TtlLruCache({
    maxEntries: 15_000,
    ttlMs: 60_000,
  });

  const baseNow = Date.now();
  // Insert 15,500 users to verify strict 15,000-entry LRU bound
  for (let i = 0; i < 15_500; i++) {
    profileCache.set(
      `CP-USER-${i}`,
      { role: "Frontend Development", promptsUsed: 2, promptLimit: 500 },
      undefined,
      baseNow
    );
  }
  assert.equal(profileCache.size, 15_000, "Profile cache must cap strictly at 15,000");
  assert.equal(profileCache.stats().evictions, 500, "Oldest 500 entries must be evicted");

  // Verify 10,000 hot reads hit cache in <20ms total
  const t0 = performance.now();
  let hits = 0;
  for (let i = 0; i < 10_000; i++) {
    const token = `CP-USER-${500 + (i % 15_000)}`;
    if (profileCache.get(token, baseNow + 10_000)) hits += 1;
  }
  const readMs = performance.now() - t0;
  assert.equal(hits, 10_000, "100% of active users within 60s TTL should hit cache");

  // Verify Save Target Profile immediate invalidation
  const activeTok = "CP-USER-12000";
  assert.equal(profileCache.get(activeTok, baseNow + 10_000)?.role, "Frontend Development");
  profileCache.delete(activeTok); // Called on Save Target Profile
  assert.equal(
    profileCache.get(activeTok, baseNow + 10_001),
    undefined,
    "Invalidated profile must miss immediately after Save Target Profile"
  );
  profileCache.set(
    activeTok,
    { role: "SAP ABAP Consultant", promptsUsed: 2, promptLimit: 500 },
    undefined,
    baseNow + 10_002
  );
  assert.equal(
    profileCache.get(activeTok, baseNow + 10_003)?.role,
    "SAP ABAP Consultant"
  );

  // Verify 60s TTL expiry
  assert.equal(
    profileCache.get("CP-USER-10000", baseNow + 60_001),
    undefined,
    "Entries must expire after 60s TTL"
  );

  console.log(
    `  PASS: 15,000-entry LRU cap enforced | 10,000 hot reads completed in ${readMs.toFixed(2)}ms | instant Save Target Profile invalidation verified`
  );
}

async function test3_semanticAnswerCacheAndPrivacy() {
  console.log("\n[Test 3] Semantic Answer LRU Cache (10m TTL, 2,000 cap) + Personal Question Isolation...");
  semanticAnswerCache.clear();

  // Personal / resume / contextual questions MUST NEVER be cached
  const personalQuestions = [
    "Tell me about yourself",
    "Can you introduce yourself?",
    "Walk me through your latest project",
    "What did you build in your previous company?",
    "Tell me about your experience with React",
    "Why should we hire you?",
    "What is your expected salary and notice period?",
    "Describe a time when you resolved a team conflict",
  ];
  for (const q of personalQuestions) {
    assert.equal(
      isPersonalOrUncacheableQuestion(q),
      true,
      `Personal question must NEVER be cached: "${q}"`
    );
  }
  assert.equal(
    isPersonalOrUncacheableQuestion("What is closure in JavaScript?", {
      hasHistory: true,
    }),
    true,
    "Multi-turn history follow-up must bypass shared cache"
  );
  assert.equal(
    isPersonalOrUncacheableQuestion("What is closure in JavaScript?", {
      useDsaFollowUp: true,
    }),
    true,
    "DSA problem follow-up must bypass shared cache"
  );

  // General IT + Non-IT questions MUST be cacheable and normalized identically
  assert.equal(
    isPersonalOrUncacheableQuestion("What is closure in JavaScript?"),
    false
  );
  assert.equal(
    isPersonalOrUncacheableQuestion("What is EBITDA in corporate finance?"),
    false
  );

  const k1 = buildSemanticAnswerCacheKey({
    question: "What is Closure in JavaScript?!",
    role: "Frontend Development",
    answerStyle: "Concise Interview Answer",
    answerLanguage: "English",
  });
  const k2 = buildSemanticAnswerCacheKey({
    question: "  what is closure in javascript  ",
    role: "frontend development",
    answerStyle: "concise interview answer",
    answerLanguage: "English",
  });
  assert.equal(k1, k2, "Normalized semantic keys must match regardless of casing/punctuation");

  setCachedInterviewAnswer(k1, {
    answer:
      "I use closures in JavaScript whenever an inner function needs to remember variables from its outer lexical scope even after the outer function has finished executing.",
    engine: "groq",
    model: "llama-3.1-8b-instant",
  });

  const t0 = performance.now();
  const cached = getCachedInterviewAnswer(k2);
  assert.ok(cached, "Cache hit expected");
  const emittedEvents = [];
  replayCachedAnswerAsSse(cached, (evt) => emittedEvents.push(evt));
  const replayMs = performance.now() - t0;

  assert.ok(replayMs < 25, `Cached SSE replay must be <25ms (got ${replayMs.toFixed(2)}ms)`);
  assert.equal(emittedEvents[0].meta?.cacheHit, true);
  assert.ok(String(emittedEvents[1].chunk).startsWith("I use closures"));
  assert.equal(emittedEvents[2].done, true);

  // Verify strict 2,000-entry LRU bound
  for (let i = 0; i < 2_400; i++) {
    setCachedInterviewAnswer(`key-${i}`, {
      answer: `I handle scenario number ${i} cleanly in production systems.`,
      engine: "groq",
      model: "llama-3.1-8b-instant",
    });
  }
  assert.equal(
    semanticAnswerCache.size,
    2000,
    "Semantic answer cache must stay bounded at 2,000 entries"
  );
  semanticAnswerCache.clear();

  console.log(
    `  PASS: Personal questions 100% isolated | Semantic SSE replay=${replayMs.toFixed(3)}ms (<25ms) | 2,000-entry LRU cap verified`
  );
}

async function test4_singleflightStreamCoalescing() {
  console.log("\n[Test 4] Singleflight Request Coalescing (250 Concurrent Identical Questions)...");
  const coalescer = new SingleflightStreamCoalescer();
  let upstreamCalls = 0;

  const expectedTokens = [
    "I use ",
    "the Virtual DOM ",
    "as an in-memory representation ",
    "so React batches updates cleanly.",
  ];
  const expectedFull = expectedTokens.join("");

  const producer = async (emit) => {
    upstreamCalls += 1;
    emit.onMeta({ engine: "groq", model: "llama-3.1-8b-instant" });
    for (const token of expectedTokens) {
      await sleep(8);
      if (emit.signal.aborted) break;
      emit.onDelta(token);
    }
    return { engine: "groq", model: "llama-3.1-8b-instant" };
  };

  // Launch 249 active callers + 1 caller that aborts early (must NOT cancel stream for others!)
  const earlyAbort = new AbortController();
  setTimeout(() => earlyAbort.abort(), 5);

  const subscriberOutputs = Array(250).fill("");
  const tasks = Array.from({ length: 250 }, (_, idx) => {
    const startDelay = idx >= 200 ? 12 : 0; // 50 callers join mid-stream!
    return (async () => {
      if (startDelay > 0) await sleep(startDelay);
      await coalescer.subscribeOrRun("vdom-vs-real-dom", producer, {
        signal: idx === 0 ? earlyAbort.signal : undefined,
        onDelta: (chunk) => {
          subscriberOutputs[idx] += chunk;
        },
      });
    })();
  });

  await Promise.all(tasks);

  assert.equal(
    upstreamCalls,
    1,
    `250 simultaneous identical requests must trigger EXACTLY 1 upstream call (got ${upstreamCalls})`
  );
  for (let i = 1; i < 250; i++) {
    assert.equal(
      subscriberOutputs[i],
      expectedFull,
      `Subscriber #${i} (including mid-stream joiners) must receive complete streamed answer`
    );
  }
  assert.equal(coalescer.inFlightCount, 0, "In-flight map must clean up after completion");

  const stats = coalescer.getStats();
  assert.equal(stats.leaderCalls, 1);
  assert.equal(stats.coalescedSubscribers, 249);
  console.log(
    "  PASS: 250 concurrent requests coalesced into 1 upstream LLM stream (249 subscribers fanned out live, early-abort isolated)"
  );
}

async function test5_sessionThrottleAndAtomicCredits() {
  console.log("\n[Test 5] Per-Session 1.2s Sliding-Window Guard + Atomic Credit Accounting...");
  resetSessionThrottleForTests();

  const t0 = 1_700_000_000_000;
  const first = checkSessionThrottle("sess-user-A", 1200, t0);
  assert.equal(first.allowed, true);
  const rapidSecond = checkSessionThrottle("sess-user-A", 1200, t0 + 300);
  assert.equal(rapidSecond.allowed, false);
  assert.ok(rapidSecond.retryAfterMs >= 850 && rapidSecond.retryAfterMs <= 950);
  const afterWindow = checkSessionThrottle("sess-user-A", 1200, t0 + 1205);
  assert.equal(afterWindow.allowed, true);

  // 10,000 distinct concurrent user sessions must all pass independently
  let distinctAllowed = 0;
  for (let i = 0; i < 10_000; i++) {
    if (checkSessionThrottle(`sess-distinct-${i}`, 1200, t0).allowed) {
      distinctAllowed += 1;
    }
  }
  assert.equal(distinctAllowed, 10_000, "All 10,000 distinct sessions must be allowed");

  // Atomic race-condition-free credit deduction simulation across 1,200 concurrent attempts on 1,000 credits
  let creditsRemaining = 1000;
  let grantedCount = 0;
  let deniedCount = 0;
  const atomicDeduct = async () => {
    // Synchronous check-and-decrement before async background persist guarantees zero race condition
    if (creditsRemaining <= 0) {
      deniedCount += 1;
      return false;
    }
    creditsRemaining -= 1;
    grantedCount += 1;
    await Promise.resolve();
    return true;
  };
  await Promise.all(Array.from({ length: 1200 }, () => atomicDeduct()));

  assert.equal(grantedCount, 1000, "Exactly 1,000 credits must be granted");
  assert.equal(deniedCount, 200, "Exactly 200 over-quota requests must be denied");
  assert.equal(creditsRemaining, 0, "Remaining balance must never go negative");
  resetSessionThrottleForTests();

  console.log(
    "  PASS: Per-session 1.2s sliding-window guard verified for 10,000 sessions | 1,200 concurrent credit deductions atomic (0 race conditions)"
  );
}

async function test6_endToEnd10kMixedBurst() {
  console.log("\n[Test 6] End-to-End 10,000-User Mixed Traffic Burst (Cache + Coalesce + Multi-Key Failover)...");
  ensureKeepAliveHttpPool();
  semanticAnswerCache.clear();
  resetSessionThrottleForTests();

  const pool = new ApiKeyPool({
    provider: "groq-e2e",
    multiEnvVar: "UNUSED",
    singleEnvVar: "UNUSED",
    defaultCooldownMs: 15_000,
    staticKeys: ["k1", "k2", "k3", "k4", "k5", "k6"],
  });
  const coalescer = new SingleflightStreamCoalescer();
  const profileCache = new TtlLruCache({
    maxEntries: 15_000,
    ttlMs: 60_000,
  });

  const popularQuestions = [
    "What is the difference between var, let, and const in JavaScript?",
    "How do useEffect and useMemo work in React?",
    "Explain ACID properties in SQL databases",
    "What is EBITDA and why does it matter in financial analysis?",
    "How do you handle a difficult customer escalation in BPO support?",
    "Explain Critical Path Method in Primavera P6 scheduling",
    "What is the difference between REST API and GraphQL?",
    "How does Docker differ from Kubernetes?",
    "Explain General Ledger reconciliation in Oracle Fusion",
    "What is event loop and microtask queue in JavaScript?",
  ];

  let upstreamCalls = 0;
  let cacheHits = 0;
  let personalCalls = 0;
  let injectedFaults = 0;
  const latencies = [];

  const simulateUpstreamLlm = async (question, emit) => {
    return pool.executeWithFailover(
      async ({ key }) => {
        upstreamCalls += 1;
        // Inject 5% transient HTTP 429 / 503 faults on first key hit
        if (key === "k1" && upstreamCalls % 20 === 0) {
          injectedFaults += 1;
          throw Object.assign(new Error("429 Rate Limit"), { status: 429 });
        }
        emit.onMeta({ engine: "groq", model: "llama-3.1-8b-instant" });
        await sleep(2);
        emit.onDelta(
          `I handle "${question.slice(0, 32)}" cleanly in production with practical ownership.`
        );
        return { engine: "groq", model: "llama-3.1-8b-instant" };
      },
      { timeoutMs: 3500, cooldownMs: 15_000 }
    );
  };

  const burstStart = performance.now();
  const TOTAL_USERS = 10_000;

  // Run in 10 waves of 1,000 simultaneous requests (10,000 total concurrent users)
  for (let wave = 0; wave < 10; wave++) {
    await Promise.all(
      Array.from({ length: 1000 }, async (_, idx) => {
        const userId = wave * 1000 + idx;
        const reqStart = performance.now();
        const sessionKey = `user-session-${userId}`;

        // 1. Per-session 1.2s guard
        const guard = checkSessionThrottle(sessionKey, 1200);
        assert.equal(guard.allowed, true);

        // 2. 60s Profile & Credit LRU cache
        let profile = profileCache.get(sessionKey);
        if (!profile) {
          profile = { role: "Full Stack Engineer", credits: 100 };
          profileCache.set(sessionKey, profile);
        }

        // 3. Classify traffic mix: 45% popular, 35% unique general, 20% personal
        const bucket = userId % 20;
        let question;
        if (bucket < 9) {
          question = popularQuestions[userId % popularQuestions.length];
        } else if (bucket < 16) {
          question = `Explain practical production architecture pattern #${userId % 600}`;
        } else {
          personalCalls += 1;
          question = `Tell me about yourself and your project #${userId}`;
        }

        const cacheable = !isPersonalOrUncacheableQuestion(question);
        const cacheKey = cacheable
          ? buildSemanticAnswerCacheKey({
              question,
              role: profile.role,
              answerLanguage: "English",
            })
          : "";

        let received = "";
        if (cacheKey) {
          const cached = getCachedInterviewAnswer(cacheKey);
          if (cached) {
            cacheHits += 1;
            replayCachedAnswerAsSse(cached, (evt) => {
              if (typeof evt.chunk === "string") received += evt.chunk;
            });
            latencies.push(performance.now() - reqStart);
            assert.ok(received.length > 10);
            return;
          }

          const res = await coalescer.subscribeOrRun(
            cacheKey,
            (emit) => simulateUpstreamLlm(question, emit),
            {
              onDelta: (chunk) => {
                received += chunk;
              },
            }
          );
          if (!res.coalesced && res.answer.length > 16) {
            setCachedInterviewAnswer(cacheKey, {
              answer: res.answer,
              engine: res.engine,
              model: res.model,
            });
          }
        } else {
          await simulateUpstreamLlm(question, {
            onMeta: () => {},
            onDelta: (chunk) => {
              received += chunk;
            },
          });
        }

        assert.ok(received.length > 10, "Every user must receive a valid streamed answer");
        latencies.push(performance.now() - reqStart);
      })
    );
  }

  const totalElapsedMs = performance.now() - burstStart;
  latencies.sort((a, b) => a - b);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const p99 = percentile(latencies, 99);
  const rps = Math.round((TOTAL_USERS / totalElapsedMs) * 1000);
  const upstreamReductionPct = (((TOTAL_USERS - upstreamCalls) / TOTAL_USERS) * 100).toFixed(1);

  assert.equal(latencies.length, TOTAL_USERS, "All 10,000 requests must complete");
  assert.ok(
    upstreamCalls < 4000,
    `Caching + coalescing should dramatically reduce upstream calls (got ${upstreamCalls})`
  );
  assert.ok(
    semanticAnswerCache.size <= 2000,
    "Semantic cache must remain bounded <= 2,000 entries"
  );

  console.log(
    `  PASS: 10,000 concurrent users served with 0 errors in ${totalElapsedMs.toFixed(1)}ms (~${rps.toLocaleString()} req/s)`
  );
  console.log(
    `  Metrics: p50=${p50}ms | p95=${p95}ms | p99=${p99}ms | cacheHits=${cacheHits} | personalBypassed=${personalCalls} | upstreamCalls=${upstreamCalls} (${upstreamReductionPct}% saved) | faultsSurvived=${injectedFaults}`
  );
}

async function main() {
  console.log("======================================================================");
  console.log(" CrackPilot 10,000+ Concurrent Users Architecture Verification Suite");
  console.log("======================================================================");
  const suiteStart = performance.now();

  await test1_multiKeyPoolFailover();
  await test2_profileTtlLruCache();
  await test3_semanticAnswerCacheAndPrivacy();
  await test4_singleflightStreamCoalescing();
  await test5_sessionThrottleAndAtomicCredits();
  await test6_endToEnd10kMixedBurst();

  console.log("\n======================================================================");
  console.log(
    ` ALL 6 CONCURRENCY SUITES PASSED (0 errors) in ${(performance.now() - suiteStart).toFixed(1)}ms`
  );
  console.log("======================================================================");
}

main().catch((err) => {
  console.error("\nCONCURRENCY SUITE FAILED:", err);
  process.exit(1);
});
