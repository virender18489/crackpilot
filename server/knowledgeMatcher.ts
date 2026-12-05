import { sanitizePhoneticQuestion } from "./phoneticSanitizer.ts";

export const MAX_KNOWLEDGE_ENTRIES = 300;

export interface MatchableKnowledgeEntry {
  id: string;
  question: string;
  answer: string;
  category?: string;
  active?: boolean;
  promptVersion?: string;
}

export interface KnowledgeMatchResult {
  entry: MatchableKnowledgeEntry;
  score: number;
  matchType: "exact";
}

const LEAD_IN_PATTERNS: RegExp[] = [
  /^(?:ok|okay|alright|right|so|well|um+|uh+|hmm+|hey|hi|hello|actually|basically|honestly|just)\s+/,
  /^(?:quick\s+question|one\s+question|next\s+question|my\s+next\s+question\s+is|first\s+question|another\s+question)\s+/,
  /^(?:i\s+wanted\s+to\s+ask(?:\s+you)?|i\s+want\s+to\s+ask(?:\s+you)?|i\s+would\s+like\s+to\s+ask(?:\s+you)?|let\s+me\s+ask(?:\s+you)?|can\s+i\s+ask(?:\s+you)?|may\s+i\s+ask(?:\s+you)?)\s+/,
  /^(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell\s+me|explain(?:\s+to\s+me)?|walk\s+me\s+through|describe(?:\s+to\s+me)?|share(?:\s+with\s+me)?|elaborate\s+on)\s+/,
  /^(?:please\s+)?(?:tell\s+me|explain(?:\s+to\s+me)?|walk\s+me\s+through|describe(?:\s+to\s+me)?|share(?:\s+with\s+me)?)\s+/,
];

const TRAILING_FILLER_PATTERNS: RegExp[] = [
  /\s+(?:please|thanks|thank\s+you|briefly|in\s+short|if\s+you\s+can)$/,
];

const MINOR_FILLER_WORDS = new Set([
  "a",
  "an",
  "the",
  "uh",
  "um",
  "please",
  "just",
  "actually",
  "basically",
  "about",
]);

function normalizeBaseText(input: string): string {
  const sanitized = sanitizePhoneticQuestion(input || "");
  return sanitized
    .toLowerCase()
    .replace(/\bwhat's\b/g, "what is")
    .replace(/\bhow's\b/g, "how is")
    .replace(/\bwho's\b/g, "who is")
    .replace(/\bwhere's\b/g, "where is")
    .replace(/\bwhen's\b/g, "when is")
    .replace(/\bwhy's\b/g, "why is")
    .replace(/\bit's\b/g, "it is")
    .replace(/\bthat's\b/g, "that is")
    .replace(/\byou're\b/g, "you are")
    .replace(/\byou've\b/g, "you have")
    .replace(/\bcan't\b/g, "cannot")
    .replace(/\bdon't\b/g, "do not")
    .replace(/\bdidn't\b/g, "did not")
    .replace(/\bdoesn't\b/g, "does not")
    .replace(/\bwon't\b/g, "will not")
    .replace(/\bnext\.?js\b/g, "nextjs")
    .replace(/\bnode\.?js\b/g, "nodejs")
    .replace(/\breact\.?js\b/g, "reactjs")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripSpokenLeadIns(baseNormalized: string): string {
  let current = baseNormalized;
  let changed = true;
  let guard = 0;

  while (changed && guard < 6) {
    changed = false;
    guard++;
    for (const pattern of LEAD_IN_PATTERNS) {
      const next = current.replace(pattern, "").trim();
      if (next && next !== current && next.length >= 3) {
        current = next;
        changed = true;
      }
    }
    for (const pattern of TRAILING_FILLER_PATTERNS) {
      const next = current.replace(pattern, "").trim();
      if (next && next !== current && next.length >= 3) {
        current = next;
        changed = true;
      }
    }
  }

  return current;
}

function lightInflectionNormalize(word: string): string {
  if (word.length <= 4) return word;
  return word.replace(/(ies|ied|ing|ed|es|s)$/, (suffix) =>
    suffix === "ies" || suffix === "ied" ? "y" : ""
  );
}

function toCoreTokens(strippedText: string): string[] {
  return strippedText
    .split(" ")
    .filter((w) => w.length > 0 && !MINOR_FILLER_WORDS.has(w))
    .map(lightInflectionNormalize);
}

/**
 * STRICT DIRECT / EXACT MATCHER FOR KNOWLEDGE ENGINE:
 * 1. Highest priority ONLY when the incoming question directly matches a saved question
 *    (after normalizing case, punctuation, contractions, and minor spoken lead-ins such as
 *    "Can you tell me..." or "Please explain...").
 * 2. Slightly different, twisted, scenario-based, or follow-up variations return `null`
 *    so the caller routes them to the standard AI software answer generator.
 * 3. Unmatched questions return `null` so the caller uses the standard AI pipeline.
 */
export function matchKnowledgeEntry(
  incomingQuestion: string,
  entries: MatchableKnowledgeEntry[] | undefined | null,
  opts?: { requiredPromptVersion?: string }
): KnowledgeMatchResult | null {
  if (!incomingQuestion || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const reqPromptVersion = opts?.requiredPromptVersion?.trim();
  const activeEntries = entries.filter(
    (e) =>
      e &&
      e.active !== false &&
      typeof e.question === "string" &&
      e.question.trim().length > 0 &&
      typeof e.answer === "string" &&
      e.answer.trim().length > 0 &&
      (!reqPromptVersion || e.promptVersion === reqPromptVersion)
  );
  if (activeEntries.length === 0) return null;

  const qBase = normalizeBaseText(incomingQuestion);
  if (qBase.length < 3) return null;
  const qStripped = stripSpokenLeadIns(qBase);
  const qCore = toCoreTokens(qStripped);

  for (const entry of activeEntries) {
    const eBase = normalizeBaseText(entry.question);
    if (!eBase) continue;

    // 1. Exact case/punctuation-normalized match
    if (qBase === eBase) {
      return { entry, score: 1.0, matchType: "exact" };
    }

    // 2. Direct match after stripping minor spoken lead-ins ("Can you tell me...", "Please explain...")
    const eStripped = stripSpokenLeadIns(eBase);
    if (qStripped.length >= 3 && qStripped === eStripped) {
      return { entry, score: 0.99, matchType: "exact" };
    }

    // 3. Exact core-token sequence match (tolerates only minor articles like "a"/"the" or tense inflection,
    //    NEVER matches extra scenario words, follow-up twists, or different concepts)
    const eCore = toCoreTokens(eStripped);
    if (
      qCore.length >= 3 &&
      qCore.length === eCore.length &&
      qCore.every((tok, idx) => tok === eCore[idx])
    ) {
      return { entry, score: 0.97, matchType: "exact" };
    }
  }

  return null;
}

export interface ParsedBulkQA {
  question: string;
  answer: string;
}

/**
 * Parses bulk pasted Q: ... / A: ... blocks into clean question/answer pairs.
 */
export function parseBulkKnowledgeText(raw: string): ParsedBulkQA[] {
  const text = (raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const results: ParsedBulkQA[] = [];
  const lines = text.split("\n");
  let currentQ = "";
  let currentA = "";
  let mode: "none" | "q" | "a" = "none";

  const flush = () => {
    const q = currentQ.trim();
    const a = currentA.trim();
    if (q && a) {
      results.push({ question: q, answer: a });
    }
    currentQ = "";
    currentA = "";
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const qMatch = line.match(/^(?:q\d*|question\s*\d*)\s*[:.-]\s*(.+)$/i);
    const aMatch = line.match(/^(?:a\d*|answer\s*\d*)\s*[:.-]\s*(.+)$/i);

    if (qMatch) {
      if (currentQ && currentA) {
        flush();
      }
      currentQ = qMatch[1].trim();
      currentA = "";
      mode = "q";
      continue;
    }

    if (aMatch) {
      currentA = aMatch[1].trim();
      mode = "a";
      continue;
    }

    if (!line) {
      if (mode === "a" && currentA) {
        currentA += "\n";
      }
      continue;
    }

    if (mode === "q") {
      currentQ = currentQ ? `${currentQ} ${line}` : line;
    } else if (mode === "a") {
      currentA = currentA ? `${currentA}\n${line}` : line;
    }
  }

  flush();
  return results;
}
