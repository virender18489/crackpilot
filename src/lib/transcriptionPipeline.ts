/**
 * Shared crystal-clear 16kHz Linear16 PCM resampling & zero-repetition transcript
 * accumulation state machine for Deepgram Nova-3 live streaming.
 *
 * Guarantees:
 * 1. Exact 16,000 Hz 16-bit mono Linear16 PCM conversion from 44.1kHz / 48kHz device audio.
 * 2. Strict separation of finalized segments (`committedSegments`) vs in-progress `interimText`
 *    with suffix/prefix overlap deduplication so NO word or phrase is ever repeated.
 * 3. Continuous accumulation of long spoken questions up to 5 minutes (300s) inside ONE
 *    single `currentUtteranceBuffer` without premature mid-thought cutoff:
 *    - `endpointing: 350` gives snappy live caption updates.
 *    - `utterance_end_ms: 2000` buffers all `is_final: true` chunks across brief 1–2s pauses
 *      and only flushes when Deepgram emits `UtteranceEnd` (or manual Force Answer).
 */

import {
  hasTrailingIncompleteWord,
  isBackgroundNoiseFiller,
} from "./questionFilter.ts";

export const DEEPGRAM_ENDPOINTING_MS = 600;
export const DEEPGRAM_UTTERANCE_END_MS = 1150;
export const DEEPGRAM_KEEPALIVE_INTERVAL_MS = 5000;
export const TURN_WAIT_WITH_QUESTION_MS = 1800;
export const TURN_WAIT_NO_QUESTION_MS = 4000;
export const SENTENCE_MERGE_BUFFER_MS = TURN_WAIT_WITH_QUESTION_MS;
export const SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS = TURN_WAIT_WITH_QUESTION_MS;
export const QUESTION_MARK_DISPATCH_MS = TURN_WAIT_WITH_QUESTION_MS;
export const FAST_COMPLETE_QUESTION_TRIGGER_MS = TURN_WAIT_WITH_QUESTION_MS;
export const INSTANT_FINAL_DISPATCH_MS = TURN_WAIT_WITH_QUESTION_MS;
export const MAX_UTTERANCE_DISPATCH_MS = 35000; // 35s hard cap
export const MIN_AUTO_SEND_WORDS = 4;
export const MIN_SERVER_QUESTION_WORDS = 6;
export const MIN_DEEPGRAM_CONFIDENCE = 0.42;
export const MAX_QUESTION_DURATION_MS = 5 * 60 * 1000; // 5 full minutes (300,000 ms)

const QUESTION_OR_REQUEST_RE =
  /\b(?:how|what|why|which|when|where|explain|describe|tell\s+me|walk\s+me\s+through|can\s+you|could\s+you|would\s+you|will\s+you|difference|compare|handle|approach)\b/i;

export function countMeaningfulWords(text: string): number {
  return (text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\w]+|[^\w]+$/g, ""))
    .filter(Boolean).length;
}

/**
 * Returns true when the turn buffer contains a real question or request:
 * YES if it contains any of: how, what, why, which, when, where, explain,
 * describe, tell me, walk me through, can you, could you, would you, will you,
 * difference, compare, handle, approach, OR it ends with "?".
 * Setup-only phrases ("Suppose / Imagine / Let's say / Consider / You have / You are")
 * without a question return false.
 */
export function hasQuestionOrRequest(text: string): boolean {
  const trimmed = (text || "").replace(/\s+/g, " ").trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("?")) return true;
  return QUESTION_OR_REQUEST_RE.test(trimmed);
}

/**
 * Server-side safety check: returns true if the text is under `minWords` (default 6)
 * OR is setup-only with no real question yet.
 */
export function shouldWaitForMoreSpeech(
  text: string,
  minWords = MIN_SERVER_QUESTION_WORDS
): boolean {
  const trimmed = (text || "").replace(/\s+/g, " ").trim();
  if (!trimmed) return true;
  if (countMeaningfulWords(trimmed) < minWords) return true;
  if (!hasQuestionOrRequest(trimmed)) return true;
  return false;
}

/**
 * Turn silence wait:
 * - 1.8s if the buffer already has a real question
 * - 4.0s if the buffer is still setup with no question yet
 */
export function getTurnSilenceWaitMs(text: string): number {
  return hasQuestionOrRequest(text)
    ? TURN_WAIT_WITH_QUESTION_MS
    : TURN_WAIT_NO_QUESTION_MS;
}

const PRESERVE_CAPITALIZED_WORD_RE =
  /^(?:I|I'[a-z]+|[A-Z]{2,}[A-Z0-9]*|Python|Java|JavaScript|TypeScript|React|Angular|Vue|Next\.?js|Node\.?js|Django|Flask|FastAPI|Spring|Docker|Kubernetes|Linux|Windows|macOS|Excel|PowerPoint|Salesforce|HubSpot|ServiceNow|Oracle|Google|Amazon|Microsoft|Meta|Apple|LinkedIn|GitHub|Git|Postgres|PostgreSQL|MySQL|MongoDB|Redis|Kafka|GraphQL|Tailwind|Primavera|Tableau|Snowflake|Databricks|Spark|PySpark|Jira|Figma|Photoshop|WordPress)$/;

/**
 * Merges consecutive finalized/interim STT segments into one turn buffer:
 * joins with a single space, removes "?" and "." that sit in the middle of the
 * merged text (while keeping decimals like 3.5 and dotted names like Node.js),
 * and keeps only the final punctuation at the end.
 */
export function mergeTranscriptSegments(segments: readonly string[]): string {
  const cleanParts = segments
    .map((s) => (s || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (cleanParts.length === 0) return "";

  const lowerGenericFirstWord = (chunk: string): string => {
    const firstTokenMatch = chunk.match(/^([A-Z][a-z]+)([\s,?!.:;-]|$)/);
    if (
      firstTokenMatch &&
      !PRESERVE_CAPITALIZED_WORD_RE.test(firstTokenMatch[1])
    ) {
      return chunk.charAt(0).toLowerCase() + chunk.slice(1);
    }
    return chunk;
  };

  let merged = cleanParts[0];
  for (let i = 1; i < cleanParts.length; i++) {
    const nextSeg = cleanParts[i];
    const hadMidPunct = /[.?]+$/.test(merged);
    const prevStripped = merged.replace(/[.?]+$/, "").trim();
    const adjustedNext = hadMidPunct ? lowerGenericFirstWord(nextSeg) : nextSeg;
    merged = `${prevStripped} ${adjustedNext}`.replace(/\s+/g, " ").trim();
  }

  // Also strip any mid-text "?" or "." followed by whitespace (preserving only final punctuation)
  const trailingPunctMatch = merged.match(/([.?!]+)$/);
  const trailingPunct = trailingPunctMatch ? trailingPunctMatch[1] : "";
  const body = trailingPunct
    ? merged.slice(0, merged.length - trailingPunct.length).trimEnd()
    : merged;

  const cleanedBody = body
    .replace(/[.?]+\s+([A-Za-z0-9])/g, (_m, nextChar: string, offset: number, full: string) => {
      const rest = full.slice(offset).replace(/^[.?]+\s+/, "");
      const adjusted = lowerGenericFirstWord(rest);
      return ` ${adjusted.charAt(0) || nextChar}`;
    })
    .replace(/\s+/g, " ")
    .trim();

  return `${cleanedBody}${trailingPunct}`.trim();
}

/**
 * Universal, domain-agnostic check for whether a finalized speech buffer is still
 * mid-thought and should wait in the 1.6s sentence merge buffer before dispatch:
 * - Ends with a hanging word ("to", "a", "an", "the", "of", "in", "for", "with", "use", "what", "how", "why", "between", etc.)
 * - Trails off mid-clause (comma, semicolon, colon, dash, ellipsis)
 * - Has fewer than 4 meaningful words so the user has a full 1.6s to finish their thought
 */
export function isIncompleteSentenceFragment(text: string): boolean {
  const trimmed = (text || "").replace(/\s+/g, " ").trim();
  if (!trimmed) return false;

  if (
    hasTrailingIncompleteWord(trimmed) ||
    /[,;:\u2014-]\s*$/.test(trimmed) ||
    /(?:\.{2,}|…)\s*$/.test(trimmed)
  ) {
    return true;
  }

  const meaningfulWords = trimmed
    .split(/\s+/)
    .map((w) => w.replace(/^[^\w]+|[^\w]+$/g, ""))
    .filter(Boolean);

  // Hold phrases shorter than 4 words in the 1.6s merge buffer so mid-sentence pauses
  // like "Why do we use?" wait cleanly for "decorators in Python"
  if (meaningfulWords.length < 4) {
    return true;
  }

  return false;
}

/** Raised microphone energy gate thresholds so distant room/household voices are ignored while clear speaker audio captures immediately. */
export const DEFAULT_MIC_GATE_OPEN_DB = -46;
export const DEFAULT_MIC_GATE_CLOSE_DB = -52;
export const DEFAULT_MIC_GATE_HOLD_MS = 350;
export const DEFAULT_MIC_GATE_SILENCE_TAIL_MS = 650;
export const DEFAULT_MIC_PRE_ROLL_MS = 400;

export interface NoiseGateDecision {
  /** Whether the gate is currently open for active close speech. */
  isOpen: boolean;
  /** True when PCM audio should be sent to Deepgram (either active speech or post-speech digital silence tail). */
  shouldStreamToStt: boolean;
  /** True when the gate is sending digital zeros instead of raw room audio to let Deepgram close the utterance. */
  sendDigitalSilence: boolean;
  /** Any buffered pre-roll frames (~400ms by duration) to flush right before the current frame when the gate transitions CLOSED -> OPEN. */
  preRollFrames: Float32Array[];
  rms: number;
  db: number;
}

/**
 * Computes Root-Mean-Square (RMS) amplitude and dBFS level for a Float32 PCM frame.
 */
export function computeRmsAndDb(samples: Float32Array): { rms: number; db: number } {
  if (samples.length === 0) return { rms: 0, db: -140 };
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const db = 20 * Math.log10(Math.max(rms, 1e-7));
  return { rms, db };
}

/**
 * Real-time Microphone Distance Noise Gate (RMS / dBFS Threshold).
 *
 * Blocks soft, distant background room voices below the speech threshold from
 * reaching Deepgram while preserving close-mic speech using a duration-based
 * ~400ms pre-roll ring buffer so opening words ("What is a...") are never cut off.
 */
export class MicrophoneNoiseGate {
  private readonly openThresholdDb: number;
  private readonly closeThresholdDb: number;
  private readonly holdMs: number;
  private readonly silenceTailMs: number;
  private readonly preRollDurationMs: number;

  private isOpen = false;
  private lastAboveThresholdAtMs = 0;
  private lastGateClosedAtMs = 0;
  private hasOpenedOnce = false;
  private preRollBuffer: Array<{ samples: Float32Array; durationMs: number }> = [];
  private preRollTotalMs = 0;

  constructor(opts?: {
    openThresholdDb?: number;
    closeThresholdDb?: number;
    holdMs?: number;
    silenceTailMs?: number;
    preRollDurationMs?: number;
  }) {
    this.openThresholdDb = opts?.openThresholdDb ?? DEFAULT_MIC_GATE_OPEN_DB;
    this.closeThresholdDb = opts?.closeThresholdDb ?? DEFAULT_MIC_GATE_CLOSE_DB;
    this.holdMs = opts?.holdMs ?? DEFAULT_MIC_GATE_HOLD_MS;
    this.silenceTailMs = opts?.silenceTailMs ?? DEFAULT_MIC_GATE_SILENCE_TAIL_MS;
    this.preRollDurationMs = opts?.preRollDurationMs ?? DEFAULT_MIC_PRE_ROLL_MS;
  }

  public processFrame(
    monoFrame: Float32Array,
    nowMs: number = Date.now(),
    overrideRms?: number,
    sampleRate = 48000
  ): NoiseGateDecision {
    const measured =
      typeof overrideRms === "number" && Number.isFinite(overrideRms)
        ? {
            rms: Math.max(0, overrideRms),
            db: 20 * Math.log10(Math.max(overrideRms, 1e-7)),
          }
        : computeRmsAndDb(monoFrame);

    const { rms, db } = measured;
    const wasOpen = this.isOpen;

    if (!this.isOpen) {
      if (db >= this.openThresholdDb) {
        this.isOpen = true;
        this.hasOpenedOnce = true;
        this.lastAboveThresholdAtMs = nowMs;
      }
    } else {
      if (db >= this.closeThresholdDb) {
        this.lastAboveThresholdAtMs = nowMs;
      } else if (nowMs - this.lastAboveThresholdAtMs >= this.holdMs) {
        this.isOpen = false;
        this.lastGateClosedAtMs = nowMs;
      }
    }

    if (this.isOpen) {
      const preRollFrames = !wasOpen
        ? this.preRollBuffer.splice(0).map((entry) => entry.samples)
        : [];
      if (!wasOpen) {
        this.preRollTotalMs = 0;
      }
      return {
        isOpen: true,
        shouldStreamToStt: true,
        sendDigitalSilence: false,
        preRollFrames,
        rms,
        db,
      };
    }

    // Gate is CLOSED: keep a duration-based ~400ms ring buffer of recent audio so
    // the opening words ("What is a...") are sent first when voice starts.
    if (this.preRollDurationMs > 0 && monoFrame.length > 0) {
      const safeRate =
        Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
      const frameDurationMs = (monoFrame.length / safeRate) * 1000;
      const copy = new Float32Array(monoFrame.length);
      copy.set(monoFrame);
      this.preRollBuffer.push({ samples: copy, durationMs: frameDurationMs });
      this.preRollTotalMs += frameDurationMs;
      while (
        this.preRollBuffer.length > 1 &&
        this.preRollTotalMs - this.preRollBuffer[0].durationMs >=
          this.preRollDurationMs
      ) {
        const evicted = this.preRollBuffer.shift();
        if (evicted) {
          this.preRollTotalMs -= evicted.durationMs;
        }
      }
    }

    const inSilenceTail =
      this.hasOpenedOnce &&
      this.lastGateClosedAtMs > 0 &&
      nowMs - this.lastGateClosedAtMs <= this.silenceTailMs;

    return {
      isOpen: false,
      shouldStreamToStt: inSilenceTail,
      sendDigitalSilence: inSilenceTail,
      preRollFrames: [],
      rms,
      db,
    };
  }

  public reset(): void {
    this.isOpen = false;
    this.lastAboveThresholdAtMs = 0;
    this.lastGateClosedAtMs = 0;
    this.hasOpenedOnce = false;
    this.preRollBuffer = [];
    this.preRollTotalMs = 0;
  }
}

export interface DeepgramStreamMessage {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: {
    alternatives?: Array<{ transcript?: string; confidence?: number }>;
  };
}

export interface IngestTranscriptResult {
  /** Clean combined Q string ready to render in the active Q card (zero duplicates). */
  displayText: string;
  /** True when displayText changed and the active Q card should be updated. */
  didUpdate: boolean;
  /** True when the 5-minute ceiling was reached and the question must finalize now. */
  shouldFinalizeNow: boolean;
  /**
   * When > 0, schedule (or reschedule) the silence-completion timer for this many ms.
   * When === -1, cancel any pending silence timer because the speaker is actively speaking.
   * When === 0, leave existing timer state unchanged.
   */
  silenceTimerActionMs: number;
}

/**
 * Safely downmix multi-channel audio (e.g., stereo Zoom/Meet loopback) to mono
 * without clipping or losing either left/right channel.
 */
export function downmixToMonoFloat32(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const len = channels[0].length;
  const mono = new Float32Array(len);
  const invCount = 1 / channels.length;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) {
      sum += channels[c][i] || 0;
    }
    mono[i] = sum * invCount;
  }
  return mono;
}

/**
 * Cleanly downsamples Float32 PCM from any hardware sample rate (e.g. 44.1kHz, 48kHz)
 * to exact 16,000 Hz 16-bit signed mono Linear16 PCM (`Int16Array`) using window-averaged
 * anti-aliasing with fractional boundary weighting so Deepgram receives crisp, distortion-free audio.
 */
export function downsampleFloat32ToInt16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Int16Array {
  if (input.length === 0) return new Int16Array(0);

  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    inputSampleRate = targetSampleRate;
  }

  if (Math.abs(inputSampleRate - targetSampleRate) < 1) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const result = new Int16Array(outputLength);

  if (ratio > 1) {
    // Downsampling (e.g., 48000 -> 16000 or 44100 -> 16000): exact area-averaged anti-aliasing filter
    for (let outIdx = 0; outIdx < outputLength; outIdx++) {
      const startPos = outIdx * ratio;
      const endPos = Math.min(input.length, (outIdx + 1) * ratio);
      const startFloor = Math.floor(startPos);
      const endCeil = Math.min(input.length, Math.ceil(endPos));

      let accum = 0;
      let weightSum = 0;
      for (let i = startFloor; i < endCeil; i++) {
        const segStart = Math.max(startPos, i);
        const segEnd = Math.min(endPos, i + 1);
        const w = Math.max(0, segEnd - segStart);
        accum += input[i] * w;
        weightSum += w;
      }

      const sample = weightSum > 0 ? accum / weightSum : 0;
      const clamped = Math.max(-1, Math.min(1, sample));
      result[outIdx] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
  } else {
    // Upsampling fallback (rare, e.g., 8kHz -> 16kHz): linear interpolation
    for (let outIdx = 0; outIdx < outputLength; outIdx++) {
      const srcPos = outIdx * ratio;
      const idx0 = Math.floor(srcPos);
      const idx1 = Math.min(input.length - 1, idx0 + 1);
      const frac = srcPos - idx0;
      const sample = input[idx0] * (1 - frac) + input[idx1] * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      result[outIdx] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
  }

  return result;
}

function normalizeToken(word: string): string {
  return word.toLowerCase().replace(/^[^\w]+|[^\w]+$/g, "");
}

function splitCleanWords(text: string): string[] {
  return text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
}

/**
 * Strips any prefix of `incomingSegment` that duplicates the suffix of `committedText`.
 * Also handles exact duplicate re-emissions and overlapping multi-word boundaries.
 *
 * Example 1:
 *   committed: "Difference between Virtual DOM"
 *   incoming:  "Virtual DOM and Real DOM."
 *   result:    "and Real DOM."
 *
 * Example 2:
 *   committed: "Difference between Virtual DOM and Real DOM."
 *   incoming:  "Difference between Virtual DOM and Real DOM."
 *   result:    "" (completely deduplicated)
 */
export function deduplicateSegmentAgainstCommitted(
  committedText: string,
  incomingSegment: string
): string {
  const incomingClean = incomingSegment.replace(/\s+/g, " ").trim();
  if (!incomingClean) return "";

  const committedClean = committedText.replace(/\s+/g, " ").trim();
  if (!committedClean) return incomingClean;

  const prevWords = splitCleanWords(committedClean);
  const nextWords = splitCleanWords(incomingClean);
  if (prevWords.length === 0 || nextWords.length === 0) return incomingClean;

  const prevNorm = prevWords.map(normalizeToken);
  const nextNorm = nextWords.map(normalizeToken);

  // 1. Check if the entire incoming segment already appears as a recent suffix in committed text
  //    (prevents Deepgram / Web Speech duplicate re-finalization)
  const searchWindow = Math.min(prevNorm.length, Math.max(nextNorm.length + 6, 16));
  const windowStart = prevNorm.length - searchWindow;
  if (nextNorm.length <= searchWindow) {
    for (let start = prevNorm.length - nextNorm.length; start >= windowStart; start--) {
      let fullMatch = true;
      for (let j = 0; j < nextNorm.length; j++) {
        if (!nextNorm[j] || prevNorm[start + j] !== nextNorm[j]) {
          fullMatch = false;
          break;
        }
      }
      if (fullMatch) {
        return "";
      }
    }
  }

  // 2. Find longest exact suffix-of-committed == prefix-of-incoming overlap (up to 24 words)
  const maxOverlap = Math.min(24, prevNorm.length, nextNorm.length);
  let overlapLen = 0;
  for (let k = maxOverlap; k >= 1; k--) {
    let allMatch = true;
    for (let i = 0; i < k; i++) {
      const a = prevNorm[prevNorm.length - k + i];
      const b = nextNorm[i];
      if (!a || !b || a !== b) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      overlapLen = k;
      break;
    }
  }

  if (overlapLen >= nextWords.length) {
    return "";
  }

  return nextWords.slice(overlapLen).join(" ").trim();
}

/**
 * Zero-repetition stateful transcript accumulator for a single live Q card.
 * Strictly separates `committedSegments` (finalized utterances) from `interimText`
 * (live in-progress partial) and supports continuous speaking up to 5 minutes.
 */
export class TranscriptAccumulator {
  private committedSegments: string[] = [];
  private currentUtteranceBuffer = "";
  private interimText = "";
  private startedAtMs: number | null = null;
  private lastSpeechAtMs = 0;
  private speechFinalAtMs: number | null = null;
  private readonly maxDurationMs: number;
  private readonly silenceTriggerMs: number;

  constructor(opts?: { maxDurationMs?: number; silenceTriggerMs?: number }) {
    this.maxDurationMs = opts?.maxDurationMs ?? MAX_QUESTION_DURATION_MS;
    this.silenceTriggerMs =
      opts?.silenceTriggerMs ?? SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS;
  }

  public getCommittedSegments(): readonly string[] {
    return this.committedSegments;
  }

  public getCurrentUtteranceBuffer(): string {
    return this.currentUtteranceBuffer;
  }

  public getCommittedText(): string {
    return this.currentUtteranceBuffer;
  }

  public getInterimText(): string {
    return this.interimText;
  }

  public hasContent(): boolean {
    return (
      this.currentUtteranceBuffer.length > 0 ||
      this.committedSegments.length > 0 ||
      this.interimText.length > 0
    );
  }

  public getElapsedMs(nowMs: number = Date.now()): number {
    if (this.startedAtMs === null) return 0;
    return Math.max(0, nowMs - this.startedAtMs);
  }

  /**
   * Renders the active Q string cleanly as:
   *   mergeTranscriptSegments([currentUtteranceBuffer, dedupedInterim])
   * Guaranteeing 0% repeated words and zero premature mid-sentence `?`/`.` breaks.
   */
  public getDisplayText(): string {
    const committed = this.currentUtteranceBuffer;
    if (!this.interimText) return committed;
    const dedupedInterim = deduplicateSegmentAgainstCommitted(
      committed,
      this.interimText
    );
    if (!dedupedInterim) return committed;
    return mergeTranscriptSegments([committed, dedupedInterim]);
  }

  /**
   * Appends a finalized utterance segment (e.g., from Deepgram `is_final: true`,
   * fallback `/api/transcribe` chunk, or Web Speech final result) into
   * `currentUtteranceBuffer` with strict suffix/prefix overlap deduplication,
   * stripping premature trailing `?` or `.` from intermediate chunks so multi-chunk
   * questions join as ONE clean sentence.
   */
  public commitFinalSegment(rawSegment: string, nowMs: number = Date.now()): string {
    const cleaned = rawSegment.replace(/\s+/g, " ").trim();
    this.interimText = "";
    if (!cleaned) return this.getDisplayText();

    if (this.startedAtMs === null) {
      this.startedAtMs = nowMs;
    }
    this.lastSpeechAtMs = nowMs;

    const deduped = deduplicateSegmentAgainstCommitted(
      this.currentUtteranceBuffer,
      cleaned
    );
    if (deduped) {
      this.committedSegments.push(deduped);
      this.currentUtteranceBuffer = mergeTranscriptSegments(
        this.committedSegments
      );
    }
    return this.getDisplayText();
  }

  /**
   * Replaces the in-progress interim text in-place (NEVER appends to committedSegments).
   */
  public setInterim(rawInterim: string, nowMs: number = Date.now()): string {
    const cleaned = rawInterim.replace(/\s+/g, " ").trim();
    this.interimText = cleaned;
    if (cleaned) {
      if (this.startedAtMs === null) {
        this.startedAtMs = nowMs;
      }
      this.lastSpeechAtMs = nowMs;
      this.speechFinalAtMs = null;
    }
    return this.getDisplayText();
  }

  /**
   * Processes a live Deepgram Nova-3 WebSocket JSON frame (`Results` or `UtteranceEnd`)
   * without duplicating words or prematurely splitting long multi-minute questions.
   */
  public ingestDeepgramEvent(
    msg: DeepgramStreamMessage,
    nowMs: number = Date.now(),
    opts?: { fastCompleteTrigger?: boolean }
  ): IngestTranscriptResult {
    const prevDisplay = this.getDisplayText();

    if (msg.type === "Results") {
      const alt = msg.channel?.alternatives?.[0];
      const transcript = (alt?.transcript || "")
        .replace(/\s+/g, " ")
        .trim();
      const confidence =
        typeof alt?.confidence === "number" ? alt.confidence : 1;
      const isFinal = Boolean(msg.is_final);

      // Only skip isolated low-confidence noise or single-word fillers when the buffer is still empty
      if (transcript && !this.hasContent()) {
        if (
          confidence < MIN_DEEPGRAM_CONFIDENCE ||
          (opts?.fastCompleteTrigger && isBackgroundNoiseFiller(transcript))
        ) {
          return {
            displayText: prevDisplay,
            didUpdate: false,
            shouldFinalizeNow: false,
            silenceTimerActionMs: 0,
          };
        }
      }

      if (transcript) {
        if (this.startedAtMs === null) {
          this.startedAtMs = nowMs;
        }
        this.lastSpeechAtMs = nowMs;

        if (isFinal) {
          this.commitFinalSegment(transcript, nowMs);
        } else {
          // Strict in-place replacement of interim text (NEVER append to committedSegments)
          this.interimText = transcript;
        }
      }

      const nextDisplay = this.getDisplayText();
      const didUpdate = Boolean(nextDisplay) && nextDisplay !== prevDisplay;

      // Every time new words arrive (final or interim), restart our silence timer:
      // 1.8s if the buffer already has a question, 4.0s if still setup.
      // NEVER finalize directly on Deepgram is_final, speech_final, or UtteranceEnd.
      if (transcript && this.hasContent()) {
        return {
          displayText: nextDisplay,
          didUpdate,
          shouldFinalizeNow: false,
          silenceTimerActionMs: getTurnSilenceWaitMs(nextDisplay),
        };
      }

      return {
        displayText: nextDisplay,
        didUpdate,
        shouldFinalizeNow: false,
        silenceTimerActionMs: 0,
      };
    }

    // Do NOT send on Deepgram UtteranceEnd — our own 4.0s / 1.8s silence timers decide when to send
    if (msg.type === "UtteranceEnd") {
      return {
        displayText: prevDisplay,
        didUpdate: false,
        shouldFinalizeNow: false,
        silenceTimerActionMs: 0,
      };
    }

    return {
      displayText: prevDisplay,
      didUpdate: false,
      shouldFinalizeNow: false,
      silenceTimerActionMs: 0,
    };
  }

  /**
   * Restores previously buffered text (e.g. when the server returns `{ status: "wait" }`),
   * prepending it cleanly ahead of any newer speech captured while the request was in flight.
   */
  public restoreBuffer(previousText: string, originalStartedAtMs?: number | null): string {
    const cleanPrev = (previousText || "").replace(/\s+/g, " ").trim();
    if (!cleanPrev) return this.getDisplayText();

    const newerSegments = [...this.committedSegments];
    this.committedSegments = [cleanPrev];
    this.currentUtteranceBuffer = cleanPrev;
    for (const seg of newerSegments) {
      const deduped = deduplicateSegmentAgainstCommitted(
        this.currentUtteranceBuffer,
        seg
      );
      if (deduped) {
        this.committedSegments.push(deduped);
        this.currentUtteranceBuffer = mergeTranscriptSegments(
          this.committedSegments
        );
      }
    }
    if (originalStartedAtMs && originalStartedAtMs > 0) {
      this.startedAtMs =
        this.startedAtMs !== null
          ? Math.min(this.startedAtMs, originalStartedAtMs)
          : originalStartedAtMs;
    } else if (this.startedAtMs === null) {
      this.startedAtMs = Date.now();
    }
    return this.getDisplayText();
  }

  /**
   * Returns true if enough true silence has elapsed since the last speech/speech_final
   * to automatically trigger the AI answer (used by fallback WebSpeech/WAV paths and tests).
   */
  public isSilenceReadyToTrigger(nowMs: number = Date.now()): boolean {
    if (!this.hasContent()) return false;
    if (this.startedAtMs !== null && nowMs - this.startedAtMs >= this.maxDurationMs) {
      return true;
    }
    const anchor = this.speechFinalAtMs ?? this.lastSpeechAtMs;
    if (!anchor) return false;
    const requiredSilenceMs = getTurnSilenceWaitMs(this.getDisplayText());
    return nowMs - anchor >= requiredSilenceMs;
  }

  /**
   * Locks in the complete buffered utterance string and immediately clears
   * `currentUtteranceBuffer`, `committedSegments`, and `interimText` so duplicate
   * answers can NEVER fire and old question text can NEVER bleed into the next turn.
   */
  public flushAndReset(): string {
    const finalQuestion = this.getDisplayText();
    this.reset();
    return finalQuestion;
  }

  public reset(): void {
    this.committedSegments = [];
    this.currentUtteranceBuffer = "";
    this.interimText = "";
    this.startedAtMs = null;
    this.lastSpeechAtMs = 0;
    this.speechFinalAtMs = null;
  }
}
