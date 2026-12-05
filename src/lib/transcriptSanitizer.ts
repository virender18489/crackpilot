/**
 * Client-side zero-mutation transcript sanitizer for live interview speech recognition.
 * - Strips accidental duplicate sentences/phrases ("What is X? What is X?" -> "What is X?")
 * - Collapses consecutive repeated words/phrases ("Difference difference..." -> "Difference...")
 * - NEVER mutates, substitutes, or rewrites spoken words into unrelated technical terms
 * - Rejects 1-2 word noise fragments/mumbles so accidental background audio never triggers cards
 */

function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function deduplicateSpokenText(input: string): string {
  let text = (input || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  // Deduplicate repeated sentences (e.g. "What is Python? What is Python?")
  const sentenceParts = text
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentenceParts.length > 1) {
    const kept: string[] = [];
    const seen = new Set<string>();
    for (const part of sentenceParts) {
      const key = normalizeKey(part);
      if (!key || seen.has(key)) continue;
      const prevKey = kept.length > 0 ? normalizeKey(kept[kept.length - 1]) : "";
      if (prevKey && (prevKey === key || prevKey.endsWith(key))) continue;
      seen.add(key);
      kept.push(part);
    }
    text = kept.join(" ");
  }

  // Collapse repeated adjacent n-grams (6 words down to 1 word)
  const normWord = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, "");
  let current = text.split(/\s+/).filter(Boolean);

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

export function sanitizeSpokenTranscript(raw: string): string {
  return deduplicateSpokenText(raw || "");
}

/**
 * Rejects short noise fragments/mumbles (< 3 meaningful words or < 8 chars) so accidental
 * background speech never creates wasted cards.
 */
export function isMeaningfulSpokenQuestion(raw: string): boolean {
  const cleaned = sanitizeSpokenTranscript(raw);
  if (cleaned.length < 8) return false;
  const words = cleaned
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9.#+]/g, ""))
    .filter((w) => w.length > 0);
  return words.length >= 3;
}
