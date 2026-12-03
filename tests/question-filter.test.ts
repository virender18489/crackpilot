/**
 * Automated Verification Suite for Crackpilot Smart Question Filter,
 * Incomplete-Fragment Guard, Microphone Distance Noise Gate, and
 * Backend /api/incoming-question Fast Intent Gate.
 *
 * Run with: npx tsx tests/question-filter.test.ts
 */

import assert from "node:assert/strict";
import {
  INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS,
  evaluateQuestionGate,
  hasTrailingIncompleteWord,
  shouldBackendIgnoreTranscript,
} from "../src/lib/questionFilter.ts";
import { sanitizePhoneticQuestion } from "../src/lib/phoneticCleaner.ts";
import {
  MicrophoneNoiseGate,
  SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS,
  TranscriptAccumulator,
} from "../src/lib/transcriptionPipeline.ts";

const BASE_URL = process.env.TEST_API_BASE_URL || "http://localhost:3000";

function makeDgResult(
  transcript: string,
  opts: { is_final: boolean; speech_final?: boolean }
) {
  return {
    type: "Results",
    is_final: opts.is_final,
    speech_final: Boolean(opts.speech_final),
    channel: {
      alternatives: [{ transcript }],
    },
  };
}

interface SimulatedOverlayState {
  cards: Array<{ question: string; answer: string }>;
  promptsUsed: number;
}

/**
 * Mirrors SoftwareOverlay's exact TranscriptAccumulator + Question Gate pipeline
 * so all 5 end-to-end overlay behaviors are deterministically verified.
 */
function simulateOverlayUtterance(
  events: Array<{
    atMs: number;
    transcript: string;
    is_final: boolean;
    speech_final?: boolean;
  }>,
  finalSilenceAtMs: number,
  state: SimulatedOverlayState
): {
  triggeredQuestion: string | null;
  waitedExtraForIncomplete: boolean;
  lastSilenceTimerMs: number;
} {
  const acc = new TranscriptAccumulator();
  let lastSilenceTimerMs = 0;
  let waitedExtraForIncomplete = false;

  for (const ev of events) {
    const res = acc.ingestDeepgramEvent(
      makeDgResult(ev.transcript, {
        is_final: ev.is_final,
        speech_final: ev.speech_final,
      }),
      ev.atMs
    );
    if (res.silenceTimerActionMs > 0) {
      lastSilenceTimerMs = res.silenceTimerActionMs;
    }
    if (
      res.silenceTimerActionMs >=
      SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS + INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS
    ) {
      waitedExtraForIncomplete = true;
    }
  }

  // Verify premature silence (1.6s) does NOT trigger if trailing incomplete
  if (!acc.isSilenceReadyToTrigger(finalSilenceAtMs)) {
    return {
      triggeredQuestion: null,
      waitedExtraForIncomplete,
      lastSilenceTimerMs,
    };
  }

  const candidate = acc.getDisplayText();
  const initialGate = evaluateQuestionGate(candidate, {
    isFinalAfterWait: waitedExtraForIncomplete,
  });

  if (initialGate.action === "wait_incomplete") {
    waitedExtraForIncomplete = true;
    const afterExtraGate = evaluateQuestionGate(candidate, {
      isFinalAfterWait: true,
    });
    acc.flushAndReset();
    if (afterExtraGate.action !== "allow") {
      return {
        triggeredQuestion: null,
        waitedExtraForIncomplete,
        lastSilenceTimerMs,
      };
    }
  }

  const finalGate = evaluateQuestionGate(acc.flushAndReset(), {
    isFinalAfterWait: true,
  });
  if (finalGate.action !== "allow") {
    return {
      triggeredQuestion: null,
      waitedExtraForIncomplete,
      lastSilenceTimerMs,
    };
  }

  state.cards.push({ question: finalGate.cleanedText, answer: "" });
  state.promptsUsed += 1;
  return {
    triggeredQuestion: finalGate.cleanedText,
    waitedExtraForIncomplete,
    lastSilenceTimerMs,
  };
}

async function postIncomingQuestion(payload: Record<string, unknown>): Promise<{
  status: number;
  contentType: string;
  ignored: boolean;
  reason?: string;
  answerText: string;
}> {
  const resp = await fetch(`${BASE_URL}/api/incoming-question`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const contentType = (resp.headers.get("content-type") || "").toLowerCase();
  const raw = await resp.text();

  if (contentType.includes("application/json")) {
    const parsed = JSON.parse(raw) as { ignored?: boolean; reason?: string };
    return {
      status: resp.status,
      contentType,
      ignored: Boolean(parsed.ignored),
      reason: parsed.reason,
      answerText: "",
    };
  }

  let answerText = "";
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    try {
      const parsed = JSON.parse(trimmed.slice(5).trim()) as { chunk?: string };
      if (parsed.chunk) answerText += parsed.chunk;
    } catch {
      // Ignore partial chunk
    }
  }
  return {
    status: resp.status,
    contentType,
    ignored: false,
    answerText: answerText.trim(),
  };
}

async function testCase1CasualRoomChatter(): Promise<void> {
  console.log('\n[CASE 1] "Twenty minute." -> Silently ignored (0 cards, 0 prompts)...');

  const state: SimulatedOverlayState = { cards: [], promptsUsed: 0 };
  const t0 = 1_700_000_000_000;

  const sim = simulateOverlayUtterance(
    [{ atMs: t0, transcript: "Twenty minute.", is_final: true, speech_final: true }],
    t0 + 2000,
    state
  );

  assert.equal(sim.triggeredQuestion, null);
  assert.equal(state.cards.length, 0, "0 Q&A cards must be created for casual chatter");
  assert.equal(state.promptsUsed, 0, "0 prompts must be deducted for casual chatter");

  // Also verify common casual utterances & greetings are silently ignored
  const casualSamples = [
    "Okay",
    "Hello",
    "One second",
    "Wait a minute",
    "Let me check",
    "Can you hear me?",
    "Thank you",
    "Alright",
    "Five minutes.",
  ];
  for (const phrase of casualSamples) {
    const dec = evaluateQuestionGate(phrase, { isFinalAfterWait: true });
    assert.equal(dec.action, "ignore", `Expected "${phrase}" to be ignored`);
  }

  // Verify backend /api/incoming-question returns { ignored: true } and deducts 0 prompts
  const apiRes = await postIncomingQuestion({ question: "Twenty minute." });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.ignored, true, 'Backend must return { ignored: true } for "Twenty minute."');
  assert.equal(apiRes.answerText, "", "Must not stream any AI reply for ignored chatter");

  console.log(
    `  PASS — "Twenty minute." silently ignored (cards=0, prompts=0, backend={ ignored: true, reason: "${apiRes.reason}" }).`
  );
}

async function testCase2UnfinishedFragmentHowCanWeCreate(): Promise<void> {
  console.log('\n[CASE 2] "How can we create" -> Waits +2.2s; if abandoned, silently discarded...');

  const t0 = 1_700_000_000_000;
  assert.equal(hasTrailingIncompleteWord("How can we create"), true);

  const initialDecision = evaluateQuestionGate("How can we create", {
    isFinalAfterWait: false,
  });
  assert.equal(initialDecision.action, "wait_incomplete");
  assert.equal(initialDecision.extraWaitMs, INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS);

  // Confirm accumulator refuses to trigger at 1.6s or 3.0s (still waiting extra 2.2s)
  const acc = new TranscriptAccumulator();
  const res = acc.ingestDeepgramEvent(
    makeDgResult("How can we create", { is_final: true, speech_final: true }),
    t0
  );
  assert.equal(
    res.silenceTimerActionMs,
    SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS + INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS,
    "Must wait 1.6s + 2.2s = 3.8s for trailing incomplete word"
  );
  assert.equal(acc.isSilenceReadyToTrigger(t0 + 1600), false, "Must NOT fire at 1.6s");
  assert.equal(acc.isSilenceReadyToTrigger(t0 + 3000), false, "Must NOT fire before +2.2s extra wait");
  assert.equal(acc.isSilenceReadyToTrigger(t0 + 3800), true, "Wait window completes after 3.8s");

  // If abandoned after the wait, silently discard (0 cards, 0 prompts, no empty A stream)
  const state: SimulatedOverlayState = { cards: [], promptsUsed: 0 };
  const sim = simulateOverlayUtterance(
    [{ atMs: t0, transcript: "How can we create", is_final: true, speech_final: true }],
    t0 + 3900,
    state
  );
  assert.equal(sim.waitedExtraForIncomplete, true);
  assert.equal(sim.triggeredQuestion, null);
  assert.equal(state.cards.length, 0);
  assert.equal(state.promptsUsed, 0);

  // Backend second-layer protection
  const apiRes = await postIncomingQuestion({ question: "How can we create" });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.ignored, true, 'Backend must return { ignored: true } for "How can we create"');

  console.log(
    `  PASS — "How can we create" waited ${res.silenceTimerActionMs}ms (+2.2s extra) then silently discarded (cards=0, prompts=0, backend={ ignored: true }).`
  );
}

async function testCase3UnfinishedFragmentWhatIs(): Promise<void> {
  console.log('\n[CASE 3] "What is..." -> Silently discarded without creating a card...');

  const t0 = 1_700_000_000_000;
  assert.equal(hasTrailingIncompleteWord("What is..."), true);

  const state: SimulatedOverlayState = { cards: [], promptsUsed: 0 };
  const sim = simulateOverlayUtterance(
    [{ atMs: t0, transcript: "What is...", is_final: true, speech_final: true }],
    t0 + 3900,
    state
  );
  assert.equal(sim.waitedExtraForIncomplete, true);
  assert.equal(sim.triggeredQuestion, null);
  assert.equal(state.cards.length, 0);
  assert.equal(state.promptsUsed, 0);

  const backendCheck = shouldBackendIgnoreTranscript("What is...");
  assert.equal(backendCheck.ignored, true);

  const apiRes = await postIncomingQuestion({ question: "What is..." });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.ignored, true, 'Backend must return { ignored: true } for "What is..."');

  console.log(
    `  PASS — "What is..." silently discarded (cards=0, prompts=0, backend={ ignored: true, reason: "${apiRes.reason}" }).`
  );
}

async function testCase4ValidCompleteQuestionPowerBI(): Promise<void> {
  console.log('\n[CASE 4] "What is Power BI?" -> Valid complete question + crisp human-spoken answer...');

  const t0 = 1_700_000_000_000;
  assert.equal(hasTrailingIncompleteWord("What is Power BI?"), false);

  // Also verify complete 3-word technical command exception works
  const shortCmd = evaluateQuestionGate("Explain React hooks", { isFinalAfterWait: true });
  assert.equal(shortCmd.action, "allow");

  const state: SimulatedOverlayState = { cards: [], promptsUsed: 0 };
  const sim = simulateOverlayUtterance(
    [{ atMs: t0, transcript: "What is Power BI?", is_final: true, speech_final: true }],
    t0 + 1700,
    state
  );
  assert.equal(sim.triggeredQuestion, "What is Power BI?");
  assert.equal(state.cards.length, 1);
  assert.equal(state.promptsUsed, 1);

  const apiRes = await postIncomingQuestion({
    question: "What is Power BI?",
    role: "Data Analyst (Power BI, SQL, Excel)",
    experience: "Mid-Level (3-5 Years)",
    skills: "Power BI, DAX, SQL, Power Query, Data Modeling",
    answerLanguage: "English",
    answerStyle: "Point-to-Point (Direct Human Answer)",
  });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.ignored, false);
  assert.ok(apiRes.answerText.length > 35, "Expected crisp human-spoken answer for Power BI");
  assert.match(apiRes.answerText, /power\s*bi/i);
  assert.equal(
    /sorry,\s*i didn't catch|certainly|great question|as an ai/i.test(apiRes.answerText),
    false,
    `Expected natural human tone without AI filler, got: ${apiRes.answerText}`
  );

  console.log(`  PASS — "What is Power BI?" created 1 Q&A card and streamed live answer:`);
  console.log(`  "${apiRes.answerText}"`);
}

async function testCase5PausedCompleteSentenceWithCode(): Promise<void> {
  console.log(
    '\n[CASE 5] "How can we create" -> [2.0s pause] -> "a custom hook in React for API fetching?" -> ONE clean Q&A card + human answer & code...'
  );

  const t0 = 1_700_000_000_000;
  const state: SimulatedOverlayState = { cards: [], promptsUsed: 0 };

  // Speaker says "How can we create", pauses 2.0s (well beyond normal 1.6s pause, inside +2.2s extension),
  // then finishes "a custom hook in React for API fetching?"
  const sim = simulateOverlayUtterance(
    [
      {
        atMs: t0,
        transcript: "How can we create",
        is_final: true,
        speech_final: true,
      },
      {
        atMs: t0 + 2000,
        transcript: "a custom hook in React for API fetching?",
        is_final: true,
        speech_final: true,
      },
    ],
    t0 + 2000 + 1700,
    state
  );

  assert.equal(sim.waitedExtraForIncomplete, true, "Must have extended wait during the 2.0s pause");
  assert.equal(
    sim.triggeredQuestion,
    "How can we create a custom hook in React for API fetching?"
  );
  assert.equal(state.cards.length, 1, "Must create exactly ONE combined Q&A card");
  assert.equal(state.promptsUsed, 1, "Must deduct exactly ONE prompt");

  const apiRes = await postIncomingQuestion({
    question: sim.triggeredQuestion,
    role: "Frontend Developer",
    experience: "Mid-Level (3-5 Years)",
    skills: "React, TypeScript, JavaScript, REST API",
    answerLanguage: "English",
    answerStyle: "Point-to-Point (Direct Human Answer)",
  });
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.ignored, false);
  assert.ok(apiRes.answerText.length > 80, "Expected human-spoken explanation + code");
  assert.match(apiRes.answerText, /```[a-z]*\n[\s\S]+```/, "Expected runnable fenced code block for custom hook");
  assert.match(apiRes.answerText, /useEffect|useState|fetch/i);

  console.log(`  PASS — Waited across 2.0s mid-sentence pause, created 1 combined Q&A card, and returned human summary + React custom hook code.`);
}

async function testCase6MicrophoneNoiseGateAndZeroQuotaDeduction(): Promise<void> {
  console.log("\n[CASE 6] RMS/dBFS Microphone Noise Gate & Live Quota Protection Check...");

  const gate = new MicrophoneNoiseGate({
    openThresholdDb: -34,
    closeThresholdDb: -40,
  });
  const t0 = 1_700_000_000_000;

  // Soft distant room voice (~0.005 RMS -> -46 dBFS, well below -34 dBFS threshold)
  const distantRoomFrame = new Float32Array(1024).fill(0.005);
  const d1 = gate.processFrame(distantRoomFrame, t0);
  assert.equal(d1.isOpen, false);
  assert.equal(d1.shouldStreamToStt, false, "Distant room voice must NOT be streamed to Deepgram");

  // Close laptop/speaker voice (~0.14 RMS -> -17 dBFS, clearly above -34 dBFS threshold)
  const closeVoiceFrame = new Float32Array(1024).fill(0.14);
  const d2 = gate.processFrame(closeVoiceFrame, t0 + 100);
  assert.equal(d2.isOpen, true);
  assert.equal(d2.shouldStreamToStt, true, "Close speaker voice must open the gate immediately");
  assert.equal(d2.sendDigitalSilence, false);
  assert.equal(d2.preRollFrames.length, 1, "Pre-roll frame must flush on open so opening consonant isn't clipped");

  // Verify live server does NOT deduct prompt credits for ignored chatter when a token is passed
  const tokResp = await fetch(`${BASE_URL}/api/token/generate`, { method: "POST" });
  assert.equal(tokResp.ok, true);
  const tokData = (await tokResp.json()) as {
    token: { token: string; quota: { promptsUsed: number } };
  };
  const testToken = tokData.token.token;
  const beforePrompts = tokData.token.quota.promptsUsed;

  const ignoredCall = await postIncomingQuestion({
    token: testToken,
    question: "Twenty minute.",
  });
  assert.equal(ignoredCall.ignored, true);

  const afterQuotaResp = await fetch(
    `${BASE_URL}/api/token/quota?token=${encodeURIComponent(testToken)}`
  );
  const afterQuotaData = (await afterQuotaResp.json()) as {
    quota: { promptsUsed: number };
  };
  assert.equal(
    afterQuotaData.quota.promptsUsed,
    beforePrompts,
    "Server prompt quota must NOT increment for ignored background chatter"
  );

  console.log(
    `  PASS — Distant voice (${d1.db.toFixed(1)} dBFS) blocked, close voice (${d2.db.toFixed(1)} dBFS) passed, server promptsUsed unchanged (${beforePrompts} -> ${afterQuotaData.quota.promptsUsed}).`
  );
}

async function testCase7CybersecuritySpiReactShortQuestions(): Promise<void> {
  console.log("\n[CASE 7] Cybersecurity, SPI->API & React Short/Spoken Questions Allowed...");
  const spiFixed = sanitizePhoneticQuestion("What is SPI?", {
    role: "Frontend Developer",
    skills: "React, REST API",
  });
  assert.equal(spiFixed, "What is API?", `Expected "What is SPI?" -> "What is API?", got "${spiFixed}"`);

  const spiHardwarePreserved = sanitizePhoneticQuestion("What is SPI protocol?", {
    role: "Embedded Systems Engineer",
    skills: "I2C, UART, SPI",
  });
  assert.equal(
    spiHardwarePreserved,
    "What is SPI protocol?",
    "Explicit embedded hardware SPI context must remain SPI"
  );

  for (const noise of ["What happened?", "Hi, Nancy.", "What is Yes.", "I need to go."]) {
    const dec = evaluateQuestionGate(noise, { isFinalAfterWait: true });
    assert.equal(dec.action, "ignore", `Expected background noise "${noise}" to be ignored`);
  }

  const allowedQueries = [
    "What is SPA?",
    "What is cybersecurity?",
    "What is an API?",
    "Explain SPI",
    "What is SPI protocol?",
    "Explain React",
    "Explain React?",
    "Cyber security basics",
    "REST API vs GraphQL",
  ];
  for (const q of allowedQueries) {
    const decision = evaluateQuestionGate(q, { isFinalAfterWait: true });
    assert.equal(
      decision.action,
      "allow",
      `Expected spoken interview question "${q}" to be allowed, got ${decision.action} (${decision.reason})`
    );
    const backend = shouldBackendIgnoreTranscript(q);
    assert.equal(backend.ignored, false, `Backend should not ignore "${q}"`);
  }
  console.log("  PASS — All cybersecurity, SPI->API, API, and React spoken questions pass cleanly.");
}

async function main(): Promise<void> {
  console.log("=== Crackpilot Smart Question Filter & Noise Gate Automated Tests ===");
  await testCase1CasualRoomChatter();
  await testCase2UnfinishedFragmentHowCanWeCreate();
  await testCase3UnfinishedFragmentWhatIs();
  await testCase4ValidCompleteQuestionPowerBI();
  await testCase5PausedCompleteSentenceWithCode();
  await testCase6MicrophoneNoiseGateAndZeroQuotaDeduction();
  await testCase7CybersecuritySpiReactShortQuestions();
  console.log("\nALL 7 AUTOMATED TEST CASES PASSED (0 errors).");
}

main().catch((err) => {
  console.error("\nQUESTION FILTER TEST SUITE FAILED:", err);
  process.exit(1);
});
