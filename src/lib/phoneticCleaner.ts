/**
 * Universal, zero-mutation live transcript cleaner for CrackPilot.
 *
 * Strictly preserves spoken words faithfully across EVERY profession and accent:
 * - Strips accidental trailing polite/noise fragments ("Thanks.", "Okay.", "Wait a second.")
 * - Deduplicates repeated STT chunks/sentences ("What is X? What is X?")
 * - NEVER mutates, rewrites, or substitutes ordinary spoken words into unrelated
 *   technical terms, and NEVER injects "You mean..." into the transcript.
 * - Minor phonetic slips are handled silently from full-sentence context by the LLM.
 */

import {
  isCasualBackgroundChatter,
  isOffTopicHouseholdQuestion,
} from "./questionFilter.ts";

export interface PhoneticProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export type ProfileDomainKind = "it" | "non_it" | "general";

const IT_PROFILE_RE =
  /\b(software|developer|engineer|front[\s-]*end|back[\s-]*end|full[\s-]*stack|web|react|angular|vue|next\.?js|node\.?js|javascript|typescript|python|java|golang|rust|c\+\+|c#|devops|ci\/cd|sre|cloud|aws|azure|gcp|kubernetes|docker|terraform|data\s+engineer|data\s+scientist|data\s+analytics|power\s*bi|tableau|machine\s+learning|deep\s+learning|pytorch|ml|ai|sql|database|sap|abap|qa|sdet|mobile|ios|android|flutter|cyber|security|system\s+design|distributed\s+systems|servicenow|itsm|itom|vlsi|systemverilog|uvm|rtl|asic|fpga|semiconductor|wafer|eda|engineering\s+manager|tech\s+lead|it\b)\b/i;

const NON_IT_PROFILE_RE =
  /\b(finance|financial|accountant|accounting|audit|tax|taxation|banking|investment|cfa|cpa|oracle\s+fusion|fusion\s+finance|general\s+ledger|cash\s+management|planning\s*&\s*schedule|schedule\s+engineering|primavera|ms\s+project|project\s+controls|hubspot|hubl|bpo|kpo|teleperformance|voice\/non-voice|customer\s+experience|knowledge\s+process|market\s+research|legal\s+analytics|general\s+interview|aptitude|sales|account\s+executive|business\s+development|bdr|sdr|crm|customer\s+support|customer\s+success|client\s+service|call\s+center|help\s+desk|hr\b|human\s+resources|recruiter|recruiting|talent\s+acquisition|people\s+ops|behavioral|star\s+method|operations|supply\s+chain|procurement|logistics|inventory|warehouse|manufacturing|healthcare|clinical|nurse|nursing|medical|pharma|hospital|marketing|seo|brand|digital\s+marketing|growth|content|pr\b|legal|paralegal|consulting|business\s+analyst|project\s+manager|program\s+manager|product\s+manager|retail|hospitality|real\s+estate|insurance)\b/i;

export function detectProfileDomainKind(
  profile?: PhoneticProfileContext
): ProfileDomainKind {
  const combined = `${profile?.role || ""} ${profile?.skills || ""}`.trim();
  if (!combined) return "general";
  const hasIt = IT_PROFILE_RE.test(combined);
  const hasNonIt = NON_IT_PROFILE_RE.test(combined);
  if (hasNonIt && !hasIt) return "non_it";
  if (hasIt) return "it";
  return "general";
}

// Single/phrase polite or noise endings after a question
const TRAILING_POLITE_NOISE_REGEX =
  /(?:[\s,?.!]+)(?:thanks|thank\s+you|okay|ok|alright|all\s+right|right|yeah|yes|please|sorry|excuse\s+me|never\s+mind|hold\s+on|one\s+second|one\s+sec|wait\s+a\s+second|wait\s+a\s+sec|let\s+me\s+see)[.!?]*$/i;

// Disconnected trailing noise clause after a pause/question
const TRAILING_DISCONNECTED_CLAUSE_REGEX =
  /(?:(?:[.!?]\s+|\s+)(?:Well|Wait|Sorry|Actually|Never\s+mind|Hold\s+on|Um|Uh|Oh),\s*[A-Za-z]+(?:\s+[A-Za-z]+)?[.!?]*|(?:[.!?]\s+)(?:well|wait|sorry|actually|um|uh|oh)(?:,\s*[a-z]+(?:\s+[a-z]+)?)?[.!?]*)$/;

function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Strips accidental trailing audio fragments ("Thanks.", "Okay.", "Right.")
 * ONLY when preceded by an actual multi-word question (>= 3 words).
 */
export function stripTrailingNoiseWords(input: string): string {
  let text = (input || "").trim();
  if (!text) return "";

  let guard = 0;
  while (guard < 4) {
    let changed = false;

    if (TRAILING_DISCONNECTED_CLAUSE_REGEX.test(text)) {
      const candidate = text
        .replace(TRAILING_DISCONNECTED_CLAUSE_REGEX, "")
        .trim();
      const wordCount = candidate.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 3) {
        text = candidate;
        changed = true;
      }
    }

    if (TRAILING_POLITE_NOISE_REGEX.test(text)) {
      const candidate = text.replace(TRAILING_POLITE_NOISE_REGEX, "").trim();
      const wordCount = candidate.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 3) {
        text = candidate;
        changed = true;
      }
    }

    if (!changed) break;
    guard++;
  }

  return text;
}

/**
 * Removes repeated sentences ("What is X? What is X?") and
 * consecutive repeated words/phrases ("Difference difference between...").
 */
export function deduplicateTranscriptText(input: string): string {
  let text = (input || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  // 1. Deduplicate identical or near-identical sentences
  const sentenceParts = text
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentenceParts.length > 1) {
    const kept: string[] = [];
    const seen = new Set<string>();
    for (const part of sentenceParts) {
      const key = normalizeKey(part);
      if (!key) continue;
      if (seen.has(key)) continue;
      const prevKey = kept.length > 0 ? normalizeKey(kept[kept.length - 1]) : "";
      if (prevKey && (prevKey === key || prevKey.endsWith(key))) continue;
      seen.add(key);
      kept.push(part);
    }
    text = kept.join(" ");
  }

  // 2. Collapse consecutive repeated n-grams (length 6 down to 1 word)
  const words = text.split(/\s+/).filter(Boolean);
  const normWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, "");
  let current = words;

  for (let n = 6; n >= 1; n--) {
    const next: string[] = [];
    let i = 0;
    while (i < current.length) {
      if (i + n * 2 <= current.length) {
        let same = true;
        for (let k = 0; k < n; k++) {
          const a = normWord(current[i + k]);
          const b = normWord(current[i + n + k]);
          if (!a || a !== b) {
            same = false;
            break;
          }
        }
        if (same) {
          for (let k = 0; k < n; k++) {
            next.push(current[i + k]);
          }
          i += n * 2;
          continue;
        }
      }
      next.push(current[i]);
      i += 1;
    }
    current = next;
  }

  return current.join(" ").replace(/\s+/g, " ").trim();
}

const QUESTION_START_FINDER_RE =
  /\b(what(?:'s|\s+is|\s+are|\s+was|\s+were|\s+do|\s+does|\s+did)\s+(?:(?:the\s+)?difference\s+between\b|[a-z0-9.#+])|difference\s+between\b|how\s+(?:do|does|can|would|to|did)\b|why\s+(?:is|are|do|does|did|would)\b|explain\s+(?:the\s+)?[a-z0-9.#+]|describe\s+[a-z0-9.#+]|tell\s+me\s+(?:about|the\s+difference)\b|compare\s+[a-z0-9.#+]|define\s+[a-z0-9.#+]|can\s+you\s+(?:explain|tell|describe|compare|write|implement|walk)\b|walk\s+me\s+through\b)/gi;

const LEADING_DOMESTIC_NOISE_RE =
  /(?:^|\b)(?:my\s+mom|my\s+dad|mom|dad|what\s+is\s+going\s+on|what\s+happened|i\s+need\s+to\s+go|turn\s+on|turn\s+off|excuse\s+me|hold\s+on|one\s+sec(?:ond)?|wait\s+a\s+(?:sec|minute)|hello|hi\b|hey\b)\b/i;

const INTERROGATIVE_START_RE =
  /^(?:what|how|why|when|where|who|which|can|could|would|do|does|did|is|are|was|were|difference\s+between|what\s+is\s+the\s+difference)\b/i;

const HANGING_CLAUSE_WORD_RE =
  /\b(?:to|a|an|the|of|in|on|for|with|about|between|use|using|explain|describe|define|is|are|was|were|do|does|did|what|how|why|when|where|which|who|and|or)\s*$/i;

const KEEP_CAP_PROPER_RE =
  /^(?:I|I'[a-z]+|[A-Z]{2,}[A-Z0-9]*|Python|Java|JavaScript|TypeScript|React|Angular|Vue|Next\.?js|Node\.?js|Django|Flask|FastAPI|Spring|Docker|Kubernetes|Linux|Windows|macOS|Excel|Salesforce|HubSpot|ServiceNow|Oracle|Google|Amazon|Microsoft|Meta|Apple|GitHub|Git|Postgres|PostgreSQL|MySQL|MongoDB|Redis|Kafka|GraphQL|Tableau|Snowflake|Databricks|Spark|PySpark|Jira|Figma)$/;

/**
 * Joins premature mid-sentence `?` / `.` splits (e.g. "Why do we use? Decorators?" -> "Why do we use decorators?")
 * without changing any actual spoken words.
 */
function repairSplitMidSentencePunctuation(input: string): string {
  const parts = input.split(/(?<=[.?])\s+/).filter(Boolean);
  if (parts.length <= 1) return input;

  let merged = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const nextPart = parts[i];
    const prevStripped = merged.replace(/[.?]+$/, "").trim();
    const prevWordCount = prevStripped.split(/\s+/).filter(Boolean).length;
    if (prevWordCount < 5 || HANGING_CLAUSE_WORD_RE.test(prevStripped)) {
      let adjustedNext = nextPart;
      const firstWord = nextPart.match(/^([A-Z][a-z]+)([\s,?!.:;-]|$)/);
      if (firstWord && !KEEP_CAP_PROPER_RE.test(firstWord[1])) {
        adjustedNext = nextPart.charAt(0).toLowerCase() + nextPart.slice(1);
      }
      merged = `${prevStripped} ${adjustedNext}`.replace(/\s+/g, " ").trim();
    } else {
      merged = `${merged} ${nextPart}`.replace(/\s+/g, " ").trim();
    }
  }
  return merged;
}

/**
 * Strips stray leading room/call-check noise while preserving EVERY spoken word
 * in the actual question completely faithfully (zero word distortion).
 */
export function extractCleanInterviewQuestion(
  rawText: string,
  _profile?: PhoneticProfileContext,
  opts?: { finalizePunctuation?: boolean }
): string {
  const finalizePunctuation = opts?.finalizePunctuation !== false;
  let text = (rawText || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  text = repairSplitMidSentencePunctuation(text);

  // Strip stray leading domestic/call-check chatter only when clearly separated before a question starter
  const matches: Array<{ index: number; phrase: string }> = [];
  QUESTION_START_FINDER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = QUESTION_START_FINDER_RE.exec(text)) !== null) {
    matches.push({ index: m.index, phrase: m[0] });
  }

  if (matches.length > 0) {
    for (let i = matches.length - 1; i >= 0; i--) {
      const idx = matches[i].index;
      if (idx === 0) break;
      const prefix = text.slice(0, idx).trim();
      const tail = text.slice(idx).trim();
      if (tail.split(/\s+/).filter(Boolean).length < 2) continue;

      if (LEADING_DOMESTIC_NOISE_RE.test(prefix)) {
        text = tail;
        break;
      }
    }
  }

  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";

  // Capitalize opening letter
  text = text.charAt(0).toUpperCase() + text.slice(1);

  // Convert trailing period on a clear interrogative into "?" when finalizing
  if (finalizePunctuation && INTERROGATIVE_START_RE.test(text)) {
    text = text.replace(/[.]+$/, "").trim();
    if (!text.endsWith("?") && !/[,;:\u2014-]$/.test(text)) {
      text = `${text}?`;
    }
  }

  return text;
}

/**
 * Zero-mutation transcript sanitizer:
 * Deduplicates repeated STT segments and cleans stray leading/trailing call noise
 * WITHOUT rewriting, substituting, or distorting ANY spoken word.
 */
export function sanitizePhoneticQuestion(
  rawQuestion: string,
  profile?: PhoneticProfileContext
): string {
  const cleaned = stripTrailingNoiseWords(deduplicateTranscriptText(rawQuestion || ""));
  if (!cleaned) return "";

  if (
    isCasualBackgroundChatter(cleaned) ||
    isOffTopicHouseholdQuestion(cleaned, profile)
  ) {
    return cleaned;
  }

  return extractCleanInterviewQuestion(cleaned, profile, {
    finalizePunctuation: true,
  });
}

/**
 * Ignores 1-word noise fragments (< 2 words or < 8 characters) such as "What?", "Okay", "Yeah".
 */
export function isValidSpokenQuestion(
  rawText: string,
  profile?: PhoneticProfileContext
): boolean {
  const cleaned = sanitizePhoneticQuestion(rawText, profile);
  if (cleaned.length < 8) return false;
  const meaningfulWords = cleaned
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9.#+]/g, ""))
    .filter((w) => w.length > 0);
  return meaningfulWords.length >= 2;
}
