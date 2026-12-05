/**
 * Minimal transcript whitespace & mid-sentence punctuation cleaner.
 * Keeps every spoken word untouched — only trims, collapses spaces, and
 * removes "?" or "." sitting in the middle of the text.
 * No word replacements, no replace maps, no profile-based rewrites.
 */

export interface PhoneticProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export type ProfileDomainKind = "it" | "non_it" | "general";

function cleanTranscriptSpacingAndMidPunctuation(input: string): string {
  const collapsed = (input || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed
    .replace(/[?.]+(?=\s)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectProfileDomainKind(
  _profile?: PhoneticProfileContext
): ProfileDomainKind {
  return "general";
}

export function stripTrailingNoiseWords(input: string): string {
  return cleanTranscriptSpacingAndMidPunctuation(input);
}

export function deduplicateTranscriptText(input: string): string {
  return cleanTranscriptSpacingAndMidPunctuation(input);
}

export function extractCleanInterviewQuestion(
  rawText: string,
  _profile?: PhoneticProfileContext,
  _opts?: { finalizePunctuation?: boolean }
): string {
  return cleanTranscriptSpacingAndMidPunctuation(rawText);
}

export function sanitizePhoneticQuestion(
  rawQuestion: string,
  _profile?: PhoneticProfileContext
): string {
  return cleanTranscriptSpacingAndMidPunctuation(rawQuestion);
}

export function isValidSpokenQuestion(
  rawText: string,
  _profile?: PhoneticProfileContext
): boolean {
  const cleaned = sanitizePhoneticQuestion(rawText);
  if (cleaned.length < 8) return false;
  const meaningfulWords = cleaned
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9.#+]/g, ""))
    .filter((w) => w.length > 0);
  return meaningfulWords.length >= 2;
}
