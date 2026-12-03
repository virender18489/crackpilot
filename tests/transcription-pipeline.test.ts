/**
 * Automated Verification Suite for Crackpilot Audio, Deepgram STT,
 * Zero-Repetition Transcript Accumulator, 5-Minute Long-Question Support,
 * and Human-Spoken AI Answer Pipeline.
 *
 * Run with: npx tsx tests/transcription-pipeline.test.ts
 */

import assert from "node:assert/strict";
import {
  DEEPGRAM_ENDPOINTING_MS,
  DEEPGRAM_KEEPALIVE_INTERVAL_MS,
  DEEPGRAM_UTTERANCE_END_MS,
  INSTANT_FINAL_DISPATCH_MS,
  MAX_QUESTION_DURATION_MS,
  MAX_UTTERANCE_DISPATCH_MS,
  MIN_DEEPGRAM_CONFIDENCE,
  QUESTION_MARK_DISPATCH_MS,
  TranscriptAccumulator,
  deduplicateSegmentAgainstCommitted,
  downmixToMonoFloat32,
  downsampleFloat32ToInt16,
} from "../src/lib/transcriptionPipeline.ts";
import { buildDeepgramLiveWsUrl } from "../server/sttConfig.ts";
import { sanitizePhoneticQuestion } from "../server/phoneticSanitizer.ts";

function makeDgResult(
  transcript: string,
  opts: { is_final: boolean; speech_final?: boolean; confidence?: number }
) {
  return {
    type: "Results",
    is_final: opts.is_final,
    speech_final: Boolean(opts.speech_final),
    channel: {
      alternatives: [
        typeof opts.confidence === "number"
          ? { transcript, confidence: opts.confidence }
          : { transcript },
      ],
    },
  };
}

function assertNoConsecutiveDuplicateWords(text: string): void {
  const words = text
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    assert.notEqual(
      words[i],
      words[i - 1],
      `Found repeated adjacent word "${words[i]}" in: "${text}"`
    );
  }
}

async function runTest1ZeroRepetitionAndAudioPcm(): Promise<void> {
  console.log("\n[TEST 1] Zero-Repetition Transcript & 16kHz Linear16 PCM Pipeline...");

  // 1A. Simulated streaming Deepgram interim frames followed by single is_final=true
  const acc = new TranscriptAccumulator();
  const t0 = 1_700_000_000_000;

  const r1 = acc.ingestDeepgramEvent(
    makeDgResult("Difference", { is_final: false }),
    t0
  );
  assert.equal(r1.displayText, "Difference");
  assert.equal(acc.getCommittedSegments().length, 0);

  const r2 = acc.ingestDeepgramEvent(
    makeDgResult("Difference between", { is_final: false }),
    t0 + 200
  );
  assert.equal(r2.displayText, "Difference between");
  assert.equal(acc.getCommittedSegments().length, 0);

  const r3 = acc.ingestDeepgramEvent(
    makeDgResult("Difference between Virtual DOM", { is_final: false }),
    t0 + 450
  );
  assert.equal(r3.displayText, "Difference between Virtual DOM");
  assert.equal(acc.getCommittedSegments().length, 0);

  const r4 = acc.ingestDeepgramEvent(
    makeDgResult("Difference between Virtual DOM and Real DOM.", {
      is_final: true,
      speech_final: true,
    }),
    t0 + 900
  );
  assert.equal(
    r4.displayText,
    "Difference between Virtual DOM and Real DOM."
  );
  assert.equal(
    acc.getCurrentUtteranceBuffer(),
    "Difference between Virtual DOM and Real DOM."
  );
  assert.equal(acc.getCommittedSegments().length, 1);
  assert.equal(acc.getInterimText(), "");
  // Must NOT trigger answer on speech_final / short pause — wait for Deepgram UtteranceEnd
  assert.equal(r4.shouldFinalizeNow, false);
  assert.equal(r4.silenceTimerActionMs, -1);
  assertNoConsecutiveDuplicateWords(r4.displayText);

  // 1B. Duplicate re-emission & overlapping boundary deduplication check
  const dup = acc.ingestDeepgramEvent(
    makeDgResult("Difference between Virtual DOM and Real DOM.", {
      is_final: true,
    }),
    t0 + 1000
  );
  assert.equal(
    dup.displayText,
    "Difference between Virtual DOM and Real DOM.",
    "Exact duplicate final segment must never be appended twice"
  );
  assert.equal(dup.shouldFinalizeNow, false);

  // Deepgram UtteranceEnd flushes the buffered utterance cleanly
  const onUtteranceEnd = acc.ingestDeepgramEvent(
    { type: "UtteranceEnd" },
    t0 + 3000
  );
  assert.equal(
    onUtteranceEnd.shouldFinalizeNow,
    true,
    "UtteranceEnd must flush currentUtteranceBuffer and trigger one answer"
  );

  const overlapDeduped = deduplicateSegmentAgainstCommitted(
    "Difference between Virtual DOM",
    "Virtual DOM and Real DOM."
  );
  assert.equal(overlapDeduped, "and Real DOM.");

  // 1C. Clean flushAndReset guarantees zero bleed & prevents duplicate UtteranceEnd answers
  const lockedQuestion = acc.flushAndReset();
  assert.equal(lockedQuestion, "Difference between Virtual DOM and Real DOM.");
  assert.equal(acc.getCurrentUtteranceBuffer(), "");
  assert.equal(acc.hasContent(), false);
  assert.equal(acc.getDisplayText(), "");

  const duplicateUtteranceEnd = acc.ingestDeepgramEvent(
    { type: "UtteranceEnd" },
    t0 + 3500
  );
  assert.equal(
    duplicateUtteranceEnd.shouldFinalizeNow,
    false,
    "A second UtteranceEnd after buffer flush must never trigger a duplicate answer"
  );

  // 1C-2. Manual Force Answer flushes buffered utterance immediately and blocks trailing UtteranceEnd
  const forceAcc = new TranscriptAccumulator();
  forceAcc.ingestDeepgramEvent(
    makeDgResult("Walk me through how React reconciliation works", {
      is_final: true,
      speech_final: true,
    }),
    t0
  );
  forceAcc.ingestDeepgramEvent(
    makeDgResult("with fiber trees and keys.", { is_final: false }),
    t0 + 600
  );
  const forcedQuestion = forceAcc.flushAndReset();
  assert.equal(
    forcedQuestion,
    "Walk me through how React reconciliation works with fiber trees and keys."
  );
  assert.equal(forceAcc.getCurrentUtteranceBuffer(), "");
  const trailingEndAfterForce = forceAcc.ingestDeepgramEvent(
    { type: "UtteranceEnd" },
    t0 + 2700
  );
  assert.equal(
    trailingEndAfterForce.shouldFinalizeNow,
    false,
    "Trailing UtteranceEnd after manual Force Answer must NOT fire duplicate answer"
  );

  // 1D. Verify exact 16kHz Linear16 PCM downsampling from 48kHz & 44.1kHz + stereo downmix
  const sine48k = new Float32Array(4800); // 100ms @ 48kHz
  for (let i = 0; i < sine48k.length; i++) {
    sine48k[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const pcmFrom48k = downsampleFloat32ToInt16(sine48k, 48000, 16000);
  assert.equal(pcmFrom48k.length, 1600, "48kHz 100ms must downsample to exactly 1600 samples @ 16kHz");

  const sine44k = new Float32Array(4410); // 100ms @ 44.1kHz
  for (let i = 0; i < sine44k.length; i++) {
    sine44k[i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / 44100);
  }
  const pcmFrom44k = downsampleFloat32ToInt16(sine44k, 44100, 16000);
  assert.equal(pcmFrom44k.length, 1600, "44.1kHz 100ms must downsample to exactly 1600 samples @ 16kHz");

  // Verify stereo downmix prevents clipping
  const left = new Float32Array([0.9, -0.8, 0.5]);
  const right = new Float32Array([0.9, -0.8, -0.5]);
  const mono = downmixToMonoFloat32([left, right]);
  assert.ok(Math.abs(mono[0] - 0.9) < 1e-6);
  assert.ok(Math.abs(mono[1] - -0.8) < 1e-6);
  assert.ok(Math.abs(mono[2] - 0.0) < 1e-6);

  // 1E. Verify Deepgram Nova-2 URL configuration & 5-second KeepAlive constant
  assert.equal(DEEPGRAM_ENDPOINTING_MS, 350);
  assert.equal(DEEPGRAM_UTTERANCE_END_MS, 900);
  assert.equal(DEEPGRAM_KEEPALIVE_INTERVAL_MS, 5000);

  const dgUrl = new URL(
    buildDeepgramLiveWsUrl("en-IN", true, {
      role: "Frontend Developer",
      skills: "React, TypeScript, Next.js, JavaScript, Node.js, SQL",
    })
  );
  assert.equal(dgUrl.searchParams.get("model"), "nova-2");
  assert.equal(dgUrl.searchParams.get("encoding"), "linear16");
  assert.equal(dgUrl.searchParams.get("sample_rate"), "16000");
  assert.equal(dgUrl.searchParams.get("channels"), "1");
  assert.equal(dgUrl.searchParams.get("smart_format"), "true");
  assert.equal(dgUrl.searchParams.get("punctuate"), "true");
  assert.equal(dgUrl.searchParams.get("interim_results"), "true");
  assert.equal(dgUrl.searchParams.get("vad_events"), "true");
  assert.equal(dgUrl.searchParams.get("endpointing"), "350");
  assert.equal(dgUrl.searchParams.get("utterance_end_ms"), "900");
  const boosted = dgUrl.searchParams
    .getAll("keywords")
    .map((k) => k.split(":")[0].toLowerCase());
  for (const mustHave of ["next.js", "node.js", "react.js", "javascript", "api", "virtual dom", "real dom", "react", "typescript", "async", "defer", "useeffect"]) {
    assert.ok(boosted.includes(mustHave), `Expected Deepgram keyword "${mustHave}" to be boosted`);
  }

  console.log(
    `  PASS — Exact Q="${lockedQuestion}" (0 repeated words), UtteranceEnd & Force Answer verified, KeepAlive=${DEEPGRAM_KEEPALIVE_INTERVAL_MS}ms, Deepgram endpointing=${DEEPGRAM_ENDPOINTING_MS}ms & utterance_end=${DEEPGRAM_UTTERANCE_END_MS}ms verified.`
  );
}

async function runTest2FiveMinuteLongQuestion(): Promise<void> {
  console.log("\n[TEST 2] 5-Minute Long Question Continuous Accumulation (25 sentences / 4.5 min)...");

  const acc = new TranscriptAccumulator();
  const sentences: string[] = Array.from({ length: 25 }, (_, idx) => {
    const n = idx + 1;
    return `Part ${n} of the architecture scenario describes how our checkout service handles event retries cleanly.`;
  });

  // 25 sentences over 4.5 minutes (270 seconds = 270,000 ms), ~10.8s per sentence
  // including a 1-second mid-thought pause after speech_final before the next sentence begins.
  const startTime = 1_700_000_000_000;
  let now = startTime;
  let prematureFinalizations = 0;

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const words = sentence.split(" ");

    // Stream two interim partials before finalizing the sentence
    const interim1 = words.slice(0, 4).join(" ");
    const interim2 = words.slice(0, 9).join(" ");
    acc.ingestDeepgramEvent(makeDgResult(interim1, { is_final: false }), now);
    now += 3500;
    acc.ingestDeepgramEvent(makeDgResult(interim2, { is_final: false }), now);
    now += 3500;

    // Finalize sentence with speech_final=true
    const res = acc.ingestDeepgramEvent(
      makeDgResult(sentence, { is_final: true, speech_final: true }),
      now
    );
    if (res.shouldFinalizeNow) {
      prematureFinalizations += 1;
    }

    // Simulate a 1-second natural mid-sentence pause (1000ms < 1600ms silence trigger)
    now += 1000;
    assert.equal(
      acc.isSilenceReadyToTrigger(now),
      false,
      `1-second pause after sentence ${i + 1} must NOT prematurely cut off the long question`
    );

    // Advance remaining pacing time to reach 4.5 minutes total across 25 sentences
    if (i < sentences.length - 1) {
      // Simulate speaker continuing within the 1.6s silence window (next word starts at +1000ms)
      // plus speaking duration of next sentence (~2.8s lead-in)
      acc.ingestDeepgramEvent(makeDgResult("And next", { is_final: false }), now);
      now += 2800;
    }
  }

  const totalDurationSec = Math.round((now - startTime) / 1000);
  assert.equal(prematureFinalizations, 0, "Zero premature cutoffs during 4.5-minute continuous question");
  assert.ok(totalDurationSec >= 250 && totalDurationSec <= 295, `Expected ~4.5min duration, got ${totalDurationSec}s`);
  assert.equal(acc.getCommittedSegments().length, 25, "All 25 finalized sentences must accumulate in ONE single Q card");

  // Now simulate true completion silence (Deepgram UtteranceEnd after 2000ms silence)
  const afterTrueSilence = now + 1100; // already waited 1000ms + 1100ms = 2100ms >= 2000ms
  assert.equal(
    acc.isSilenceReadyToTrigger(afterTrueSilence),
    true,
    "True silence >= 2.0s after final sentence must be ready to trigger"
  );
  const utteranceEnd = acc.ingestDeepgramEvent(
    { type: "UtteranceEnd" },
    afterTrueSilence
  );
  assert.equal(
    utteranceEnd.shouldFinalizeNow,
    true,
    "Deepgram UtteranceEnd after final sentence must flush the single complete answer"
  );

  const completeQuestion = acc.flushAndReset();
  const expectedFull = sentences.join(" ");
  assert.equal(completeQuestion, expectedFull, "All 25 sentences must appear in exact order with zero drops or duplicates");
  assert.equal(acc.hasContent(), false, "Buffer must reset cleanly after locking in the answer");

  // Also verify hard 5-minute ceiling triggers shouldFinalizeNow=true
  const ceilingAcc = new TranscriptAccumulator();
  ceilingAcc.ingestDeepgramEvent(
    makeDgResult("Starting a very long architecture question.", { is_final: true }),
    startTime
  );
  const at5Min = ceilingAcc.ingestDeepgramEvent(
    makeDgResult("Wrapping up at five minutes.", { is_final: true }),
    startTime + MAX_QUESTION_DURATION_MS
  );
  assert.equal(at5Min.shouldFinalizeNow, true, "5-minute hard ceiling must finalize cleanly");

  console.log(
    `  PASS — 25/25 sentences accumulated in order over ${totalDurationSec}s (4.5 min) inside ONE currentUtteranceBuffer with 0 premature cutoffs, then flushed cleanly on UtteranceEnd.`
  );
}

async function runTest3HumanToneAndVirtualDomAccuracy(): Promise<void> {
  console.log("\n[TEST 3] Human Tone, Virtual DOM Accuracy & Silent Phonetic Repair...");

  // 3A. Verify phonetic sanitizer repairs "virtual dumb and real dumb" silently
  const repaired = sanitizePhoneticQuestion(
    "Difference between virtual dumb and real dumb"
  );
  assert.match(repaired, /Virtual DOM/i);
  assert.match(repaired, /Real DOM/i);

  // 3B. Verify live /api/incoming-question endpoint returns simple human-spoken answer
  const baseUrl = process.env.TEST_API_BASE_URL || "http://localhost:3000";
  const askLive = async (question: string) => {
    const resp = await fetch(`${baseUrl}/api/incoming-question`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        role: "Frontend Developer",
        experience: "Mid-Level (3-5 Years)",
        skills: "React, TypeScript, Next.js, JavaScript, HTML, CSS",
        answerLanguage: "English",
        answerStyle: "natural",
      }),
    });
    assert.equal(resp.ok, true, `/api/incoming-question failed with status ${resp.status}`);
    const raw = await resp.text();
    let answer = "";
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      try {
        const parsed = JSON.parse(trimmed.slice(5).trim()) as { chunk?: string };
        if (parsed.chunk) answer += parsed.chunk;
      } catch {
        // Ignore partial chunk
      }
    }
    return answer.trim();
  };

  const directAnswer = await askLive("Difference between Virtual DOM and Real DOM");
  assert.ok(directAnswer.length > 40, "Expected non-empty answer for Virtual DOM vs Real DOM");
  assert.match(directAnswer, /virtual dom/i);
  assert.match(directAnswer, /real dom/i);

  const aiCliches = [
    "certainly",
    "great question",
    "here's a breakdown",
    "here is a breakdown",
    "delve into",
    "as an ai",
    "costly reflows",
  ];
  for (const cliche of aiCliches) {
    assert.equal(
      directAnswer.toLowerCase().includes(cliche),
      false,
      `Answer must sound like a natural human candidate, not contain "${cliche}": ${directAnswer}`
    );
  }

  const phoneticAnswer = await askLive("Difference between virtual dumb and real dumb");
  assert.match(phoneticAnswer, /virtual dom/i);
  assert.match(phoneticAnswer, /real dom/i);
  assert.equal(phoneticAnswer.toLowerCase().includes("typo"), false);
  assert.equal(phoneticAnswer.toLowerCase().includes("virtual dumb"), false);

  console.log(`  PASS — Live Answer ("Difference between Virtual DOM and Real DOM"):`);
  console.log(`  "${directAnswer}"`);
  console.log(`  PASS — Silent Phonetic Repair ("virtual dumb and real dumb") verified with 0 typo mentions.`);
}

async function runTest4InstantDispatchAndNoiseIsolation(): Promise<void> {
  console.log("\n[TEST 4] Instant 250ms/350ms Dispatch, 1.8s Cap, Noise Extraction & Zero Question Merging...");

  assert.equal(QUESTION_MARK_DISPATCH_MS, 250);
  assert.equal(INSTANT_FINAL_DISPATCH_MS, 350);
  assert.equal(MAX_UTTERANCE_DISPATCH_MS, 1800);
  assert.equal(MIN_DEEPGRAM_CONFIDENCE, 0.45);
  assert.equal(
    sanitizePhoneticQuestion("What is S p a?", { role: "Frontend Developer" }),
    "What is SPA?"
  );
  assert.equal(
    sanitizePhoneticQuestion("My mom dad what is going on What is Node"),
    "What is Node.js?"
  );
  assert.equal(
    sanitizePhoneticQuestion("Do it bully What is Difference between QA testing And manual testing."),
    "What is the difference between QA testing and manual testing?"
  );

  const acc = new TranscriptAccumulator();
  const t0 = 1_760_000_000_000;

  // 1) Noise phrases arriving BEFORE a question must never buffer or trigger
  for (const noise of ["What happened?", "Hi, Nancy.", "What is Yes.", "I need to go.", "Thank you"]) {
    const res = acc.ingestDeepgramEvent(
      makeDgResult(noise, { is_final: true, confidence: 0.92 }),
      t0,
      { fastCompleteTrigger: true }
    );
    assert.equal(res.didUpdate, false, `Noise "${noise}" must not update display`);
    assert.equal(res.silenceTimerActionMs, 0);
    assert.equal(acc.hasContent(), false);
  }

  // 2) Question 1: "What is SPA?" (is_final: true ending with '?') MUST schedule 250ms dispatch
  const q1Res = acc.ingestDeepgramEvent(
    makeDgResult("What is SPA?", { is_final: true, speech_final: false, confidence: 0.96 }),
    t0 + 100,
    { fastCompleteTrigger: true }
  );
  assert.equal(q1Res.displayText, "What is SPA?");
  assert.equal(
    q1Res.silenceTimerActionMs,
    250,
    "Any >=2-word is_final chunk ending with '?' must schedule 250ms dispatch"
  );

  // 3) Low-confidence (< 0.45) or stray noise arriving during countdown MUST NOT append or reset timer
  const lowConf = acc.ingestDeepgramEvent(
    makeDgResult("maybe something else", { is_final: false, confidence: 0.3 }),
    t0 + 200,
    { fastCompleteTrigger: true }
  );
  assert.equal(lowConf.silenceTimerActionMs, 0);
  assert.equal(acc.getDisplayText(), "What is SPA?");

  const strayMidTimer = acc.ingestDeepgramEvent(
    makeDgResult("Hi, Nancy.", { is_final: true, confidence: 0.9 }),
    t0 + 300,
    { fastCompleteTrigger: true }
  );
  assert.equal(strayMidTimer.silenceTimerActionMs, 0);
  assert.equal(acc.getDisplayText(), "What is SPA?");

  const flushedQ1 = acc.flushAndReset();
  assert.equal(flushedQ1, "What is SPA?");
  assert.equal(acc.getCurrentUtteranceBuffer(), "");
  assert.equal(acc.getInterimText(), "");

  // 4) Question 2: "What is cybersecurity?" immediately starts a fresh separate buffer
  const q2Res = acc.ingestDeepgramEvent(
    makeDgResult("What is cybersecurity?", { is_final: true, speech_final: false, confidence: 0.94 }),
    t0 + 600,
    { fastCompleteTrigger: true }
  );
  assert.equal(q2Res.displayText, "What is cybersecurity?");
  assert.equal(q2Res.silenceTimerActionMs, 250);
  assert.equal(acc.flushAndReset(), "What is cybersecurity?");

  // 5) Sequential live endpoint check: SPA ("S p a") & Cybersecurity clean direct answers with 0 audio complaints
  const baseUrl = process.env.TEST_API_BASE_URL || "http://localhost:3000";
  const askStream = async (question: string) => {
    const start = performance.now();
    const resp = await fetch(`${baseUrl}/api/incoming-question`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        role: "Frontend Developer",
        skills: "React, TypeScript, SPA, Cybersecurity",
        fastMode: true,
      }),
    });
    assert.equal(resp.ok, true);
    const raw = await resp.text();
    let answer = "";
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      try {
        const parsed = JSON.parse(trimmed.slice(5).trim()) as { chunk?: string };
        if (parsed.chunk) answer += parsed.chunk;
      } catch {
        // ignore partial
      }
    }
    return { answer: answer.trim(), totalMs: Math.round(performance.now() - start) };
  };

  const spaAns = await askStream("What is S p a?");
  const cyberAns = await askStream("What is cybersecurity?");
  for (const [label, res] of [
    ["SPA", spaAns],
    ["Cybersecurity", cyberAns],
  ] as const) {
    assert.ok(res.answer.length > 25, `Expected substantive answer for ${label}`);
    assert.equal(
      /(jumbled|garbled|microphone|transcription.*error|unclear audio)/i.test(res.answer),
      false,
      `Answer for ${label} must NEVER complain about garbled audio: ${res.answer}`
    );
  }
  assert.match(spaAns.answer, /single[\s-]*page|spa|browser|reload/i);
  assert.match(cyberAns.answer, /security|protect|attack|data|hacker|system/i);

  console.log(
    `  PASS — Separate dispatch verified ("What is SPA?" -> ${spaAns.totalMs}ms, "What is cybersecurity?" -> ${cyberAns.totalMs}ms) with 0 noise leaks & 0 garbled-audio complaints.`
  );
}

async function main(): Promise<void> {
  console.log("=== Crackpilot Transcription & Q&A Pipeline Automated Tests ===");
  await runTest1ZeroRepetitionAndAudioPcm();
  await runTest2FiveMinuteLongQuestion();
  await runTest3HumanToneAndVirtualDomAccuracy();
  await runTest4InstantDispatchAndNoiseIsolation();
  console.log("\nALL 4 AUTOMATED TEST SUITES PASSED (0 errors).");
}

main().catch((err) => {
  console.error("\nTEST SUITE FAILED:", err);
  process.exit(1);
});
