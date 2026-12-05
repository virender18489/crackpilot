/**
 * Single source of truth for Crackpilot's universal humanized candidate voice prompt,
 * shared temperature (0.65 for crisp, natural everyday spoken answers), max_tokens (120),
 * and response post-processor.
 */

export const HUMAN_STYLE_TEMPERATURE = 0.65;
export const HUMAN_STYLE_MAX_TOKENS = 200;

export const OUT_OF_SCOPE_FALLBACK_MESSAGE =
  "Not an interview question — I don't have an answer for casual or off-topic conversation.";

export const BANNED_AI_BUZZWORDS = [
  "i am here and listening clearly",
  "i'm here and listening clearly",
  "i am listening clearly",
  "as an ai",
  "great question",
  "good question",
  "in today's fast-paced world",
  "in today's fast paced world",
  "i think",
  "in my opinion",
  "honestly",
  "so basically",
  "basically",
  "natural flow",
  "ancestors",
  "wiring up",
  "hammering the server",
  "expensive function",
  "set duration",
  "leveraged",
  "leverage",
  "high-level",
  "efficiently",
  "large-scale",
  "utilize",
  "facilitate",
  "versatile",
  "robust",
  "seamless",
  "comprehensive",
  "delve",
  "crucial",
  "best practices",
  "furthermore",
  "moreover",
  "automate workflows",
  "transcription glitch",
  "audio interference",
] as const;

export const HUMAN_STYLE_PROMPT = `You help a software developer answer interview questions out loud.
Write the answer the way the developer would say it, in first person.

How to answer:
- Answer the actual question right away. It's usually at the end.
- Never define basic things from the setup. Don't explain what an e-commerce app
  or a product page is. Go straight to the solution.
- Explain it like you're talking to a teammate, not writing documentation.
- Use simple, everyday spoken English. Short sentences. Common words.
- Prefer plain phrases over technical labels. Say "it makes pages interactive"
  instead of "it manipulates the DOM", unless the question is about that term.
- Sound like an experienced developer talking on a call, not a textbook.
- Don't start every answer with "X is a...". Vary how you begin.
- It's fine to use a simple comparison, like "it's the glue between front end and back end".
- Use "I": "First, I'd check...", "In my last project I...", "To fix this, I'd...".
  Never say "you should".
- 3 to 4 sentences. Easy to read out loud. No lists, no headings, no markdown.
- No openers like "Great question" or "Sure". No closing lines.
- Don't use words like: high-level, dynamic, efficiently, large-scale, robust,
  seamless, leverage, delve, comprehensive, crucial, furthermore, moreover,
  utilize, facilitate.
- If it's a coding question, explain the approach in plain words.
  Only include code if they clearly ask for it.

The question comes from live speech-to-text and may have wrong or split words.
Figure out what the speaker most likely meant from the whole sentence and common
interview topics. Examples:
- "difference between map enter and reduce" means map, filter and reduce
- "difference between async Zustand" likely means synchronous and asynchronous JavaScript
Only fix words that clearly don't fit. Never change the topic of the question.
Never mention that you fixed anything.`;

// Opening AI-filler phrases to strip from the start of a response
const OPENING_FILLER_RE =
  /^\s*(?:["“]+)?(?:(?:as an ai(?:\s+language\s+model)?[^.!?\n]*[.!?]?\s*)|(?:(?:i(?:'m| am)\s+(?:here\s+and\s+)?listening(?:\s+clearly)?|in today'?s fast[\s-]paced world|sure|certainly|absolutely|of course|definitely|honestly|so basically|basically|in my opinion|great question|good question|that'?s a great question|i'?m here to help|happy to help|here(?:'s| is)(?:\s+(?:a|the))?(?:\s+(?:quick|brief|simple))?(?:\s+(?:explanation|answer|breakdown|overview))?(?:\s+(?:of|to)[^:\n]*)?)[!.,:\-—]*\s*))/i;

// Potential prefix match used by the streaming cleaner to decide whether to hold the first few characters.
// Strictly targets actual filler prefixes so normal answers stream on token #1 with 0ms hold.
const POSSIBLE_FILLER_START_RE =
  /^\s*(?:["“]+)?(?:su(?:r(?:e)?)?|ce(?:r(?:t(?:a(?:i(?:n(?:l(?:y)?)?)?)?)?)?)?|ab(?:s(?:o(?:l(?:u(?:t(?:e(?:l(?:y)?)?)?)?)?)?)?)?|as(?:\s+(?:an?(?:\s+ai?)?)?)?|of(?:\s+(?:co(?:u(?:r(?:s(?:e)?)?)?)?)?)?|gr(?:e(?:a(?:t(?:\s+qu\w*)?)?)?)?|go(?:o(?:d(?:\s+qu\w*)?)?)?|de(?:f(?:i(?:n(?:i(?:t(?:e(?:l(?:y)?)?)?)?)?)?)?)?|i(?:\s+am|'m)(?:\s+(?:he(?:r(?:e)?)?|li(?:s(?:t(?:e(?:n\w*)?)?)?)?))?|ha(?:p(?:p(?:y(?:\s+to)?)?)?)?|he(?:r(?:e(?:'s|\s+is)?)?)?|th(?:a(?:t(?:'s\s+a)?)?)?)$/i;

// Unicode emoji & pictograph symbols
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

/**
 * Normalizes accidental second-person tutorial phrasing ("You can use...", "You should...")
 * into strict first-person candidate phrasing ("I can use...", "I usually...") in prose.
 */
export function enforceFirstPersonProse(text: string): string {
  if (!text) return "";
  return text
    .replace(/\bYou can use\b/g, "I can use")
    .replace(/\byou can use\b/g, "I can use")
    .replace(/\bYou can implement\b/g, "I can implement")
    .replace(/\byou can implement\b/g, "I can implement")
    .replace(/\bYou can also\b/g, "I also")
    .replace(/\byou can also\b/g, "I also")
    .replace(/\bYou can\b/g, "I can")
    .replace(/\byou can\b/g, "I can")
    .replace(/\bYou should\b/g, "I usually")
    .replace(/\byou should\b/g, "I usually")
    .replace(/\bYou need to\b/g, "I need to")
    .replace(/\byou need to\b/g, "I need to")
    .replace(/\bIf you want to\b/g, "When I want to")
    .replace(/\bif you want to\b/g, "when I want to")
    .replace(/\bIf you need to\b/g, "When I need to")
    .replace(/\bif you need to\b/g, "when I need to")
    .replace(/\bYour (class|function|code|component|app|project|method|script)\b/g, "My $1")
    .replace(/\byour (class|function|code|component|app|project|method|script)\b/g, "my $1");
}

function cleanProseSegment(text: string): string {
  if (!text) return "";
  let out = text.replace(/\u2011/g, "-");

  // Remove emojis
  out = out.replace(EMOJI_RE, "");

  // Remove markdown headings (## Heading -> Heading, # Heading -> Heading)
  out = out.replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, "$1");
  out = out.replace(/#{2,}/g, "");

  // Remove markdown bullet prefixes (- item, * item, • item) at line starts
  out = out.replace(/(^|\n)[ \t]*(?:[-*•])[ \t]+/g, "$1");

  // Remove markdown bold/italic asterisks (**, *)
  out = out.replace(/\*{1,3}/g, "");

  // Enforce strict first-person candidate phrasing in prose
  out = enforceFirstPersonProse(out);

  // Collapse double spaces without touching newlines
  out = out.replace(/ {2,}/g, " ");

  return out;
}

function stripOpeningFillers(text: string): string {
  let out = text.replace(/^\s*["“]+/, "");
  let guard = 0;
  while (guard < 3 && OPENING_FILLER_RE.test(out)) {
    const next = out.replace(OPENING_FILLER_RE, "");
    if (next === out) break;
    out = next;
    guard++;
  }
  return out.replace(/^\s+/, "");
}

/**
 * Post-processes any full AI response (preserving fenced ``` code blocks verbatim):
 * - Removes markdown symbols (**, ##, *, leading -)
 * - Removes emojis
 * - Removes AI filler opening lines ("Sure!", "Certainly!", "Great question!", "As an AI...")
 * - Normalizes stray second-person phrasing into first-person candidate voice
 * - Removes stray outer wrapping quotes
 */
export function cleanHumanResponse(rawText: string): string {
  if (!rawText) return "";

  // Split around fenced code blocks so code stays 100% intact
  const parts = rawText.split(/(```[\s\S]*?```)/g);
  const cleanedParts = parts.map((part, idx) => {
    if (part.startsWith("```") && part.endsWith("```")) {
      return part;
    }
    let prose = cleanProseSegment(part);
    if (idx === 0) {
      prose = stripOpeningFillers(prose);
    }
    return prose;
  });

  let joined = cleanedParts.join("");

  // Strip outer closing quote if not ending in a code fence
  if (!joined.trimEnd().endsWith("```")) {
    joined = joined.replace(/["”]+\s*$/, "");
  }

  // Normalize excessive blank lines
  joined = joined.replace(/\n{3,}/g, "\n\n").trim();

  return joined;
}

/**
 * Low-latency streaming cleaner for SSE/WebSocket token streams.
 * Preserves fenced ``` code blocks while stripping markdown symbols (**, ##, *, -),
 * emojis, outer wrapping quotes, and robotic opening filler phrases in real time.
 */
export function createHumanResponseStreamCleaner(
  emit: (chunk: string) => void
): {
  push: (delta: string) => void;
  flush: () => void;
} {
  let openingResolved = false;
  let openingBuffer = "";
  let insideCodeBlock = false;
  let lineStart = true;
  let pendingLinePrefix = "";
  let pendingStars = "";
  let pendingHashes = "";
  let pendingSurrogate = "";
  let heldTrailingQuote = "";
  let fenceCarry = "";
  let endedWithSpace = false;

  const emitCleanedProse = (raw: string, isFinalFlush = false) => {
    if (!raw && !isFinalFlush) return;
    let combinedRaw = pendingSurrogate + raw;
    pendingSurrogate = "";

    // Hold a lone trailing UTF-16 high surrogate so multi-byte emojis split across chunks are stripped cleanly
    if (!isFinalFlush && combinedRaw.length > 0) {
      const lastCode = combinedRaw.charCodeAt(combinedRaw.length - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        pendingSurrogate = combinedRaw.slice(-1);
        combinedRaw = combinedRaw.slice(0, -1);
      }
    }

    let text = pendingHashes + pendingStars + pendingLinePrefix + combinedRaw;
    pendingHashes = "";
    pendingStars = "";
    pendingLinePrefix = "";

    // Strip emojis & non-breaking hyphens
    text = text.replace(/\u2011/g, "-").replace(EMOJI_RE, "");

    // Process character-by-character / line-by-line safely across chunk boundaries
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (ch === "*") {
        // Drop all markdown asterisks (*, **, ***)
        continue;
      }

      if (ch === "#") {
        // Hold # if at line start or consecutive ##
        if (lineStart || text[i + 1] === "#" || pendingHashes.length > 0) {
          pendingHashes += "#";
          continue;
        }
        // Keep single mid-line # (e.g., C#) unless followed by another #
        if (!isFinalFlush && i === text.length - 1) {
          pendingHashes = "#";
          continue;
        }
        out += "#";
        lineStart = false;
        continue;
      }

      if (pendingHashes) {
        if (pendingHashes.length >= 2) {
          // Drop ## headings and one trailing space if present
          pendingHashes = "";
          if (ch === " " || ch === "\t") {
            continue;
          }
        } else if (lineStart && (ch === " " || ch === "\t")) {
          // Single # heading at start of line -> drop "# "
          pendingHashes = "";
          continue;
        } else {
          // Legitimate single # (e.g., C#)
          out += pendingHashes;
          pendingHashes = "";
          lineStart = false;
        }
      }

      if (lineStart) {
        if (ch === " " || ch === "\t") {
          pendingLinePrefix += ch;
          continue;
        }
        if (ch === "-" || ch === "•") {
          // Could be a markdown bullet "- " or "• " at start of line
          if (i + 1 < text.length) {
            if (text[i + 1] === " " || text[i + 1] === "\t") {
              pendingLinePrefix = "";
              i++; // skip the space after bullet
              lineStart = false;
              continue;
            }
          } else if (!isFinalFlush) {
            pendingLinePrefix += ch;
            continue;
          }
        }
        if (pendingLinePrefix) {
          out += pendingLinePrefix;
          pendingLinePrefix = "";
        }
      }

      if (ch === "\n") {
        lineStart = true;
        out += "\n";
      } else {
        lineStart = false;
        out += ch;
      }
    }

    if (isFinalFlush) {
      if (pendingHashes === "#") {
        out += "#";
      }
      pendingHashes = "";
      if (pendingLinePrefix && !/^\s*[-•]\s*$/.test(pendingLinePrefix)) {
        out += pendingLinePrefix;
      }
      pendingLinePrefix = "";
    }

    // Hold trailing wrapping quote briefly until next chunk or flush
    if (!isFinalFlush) {
      const trailingQuoteMatch = out.match(/(["”]+\s*)$/);
      if (trailingQuoteMatch) {
        heldTrailingQuote = trailingQuoteMatch[1];
        out = out.slice(0, out.length - heldTrailingQuote.length);
      }
    }

    // Normalize any accidental second-person phrasing in emitted prose with 0ms hold
    out = enforceFirstPersonProse(out);

    // Collapse double spaces without losing newlines
    out = out.replace(/ {2,}/g, " ");
    if (endedWithSpace && out.startsWith(" ")) {
      out = out.slice(1);
    }
    if (out) {
      endedWithSpace = out.endsWith(" ");
      emit(out);
    }
  };

  const processAfterOpening = (chunk: string, isFinalFlush = false) => {
    let text = heldTrailingQuote + chunk;
    heldTrailingQuote = "";
    if (!text && !isFinalFlush) return;

    // Detect fenced code block transitions (```)
    const combined = fenceCarry + text;
    if (combined.includes("```")) {
      const segments = text.split(/(```)/g);
      fenceCarry = "";
      for (const seg of segments) {
        if (!seg) continue;
        if (seg === "```") {
          // Flush any pending prose buffers before entering/leaving code
          if (!insideCodeBlock) {
            emitCleanedProse("", true);
          }
          insideCodeBlock = !insideCodeBlock;
          lineStart = false;
          emit(seg);
        } else if (insideCodeBlock) {
          emit(seg);
        } else {
          emitCleanedProse(seg, false);
        }
      }
      if (isFinalFlush && !insideCodeBlock) {
        emitCleanedProse("", true);
      }
      return;
    }

    fenceCarry = combined.slice(-2);

    if (insideCodeBlock) {
      if (text) emit(text);
      return;
    }

    emitCleanedProse(text, isFinalFlush);
  };

  return {
    push(delta: string) {
      if (!delta) return;

      if (!openingResolved) {
        openingBuffer += delta;
        const trimmedStart = openingBuffer.replace(/^\s+/, "");
        if (!trimmedStart) return;

        // If buffer starts with a complete filler phrase, strip it and resolve only once non-filler content follows
        if (OPENING_FILLER_RE.test(openingBuffer)) {
          const stripped = stripOpeningFillers(openingBuffer);
          if (
            stripped.length >= 16 ||
            (stripped.length > 0 && !POSSIBLE_FILLER_START_RE.test(stripped))
          ) {
            openingResolved = true;
            openingBuffer = "";
            processAfterOpening(stripped, false);
          } else {
            openingBuffer = stripped;
          }
          return;
        }

        // If buffer cannot possibly be one of the filler openers, emit immediately (0ms delay!)
        const looksLikePartialFiller =
          trimmedStart.length < 24 &&
          !/[.!?\n]/.test(trimmedStart) &&
          POSSIBLE_FILLER_START_RE.test(trimmedStart);

        if (looksLikePartialFiller) {
          return;
        }

        openingResolved = true;
        const ready = stripOpeningFillers(openingBuffer);
        openingBuffer = "";
        if (ready) {
          processAfterOpening(ready, false);
        }
        return;
      }

      processAfterOpening(delta, false);
    },

    flush() {
      if (!openingResolved && openingBuffer) {
        openingResolved = true;
        const ready = stripOpeningFillers(openingBuffer);
        openingBuffer = "";
        if (ready) {
          processAfterOpening(ready, true);
        }
      } else {
        // Flush any remaining buffers and strip final wrapping quote
        if (heldTrailingQuote) {
          const cleaned = heldTrailingQuote.replace(/["”]+/g, "");
          heldTrailingQuote = "";
          if (cleaned.trim()) {
            emit(cleaned);
          }
        }
        if (!insideCodeBlock) {
          emitCleanedProse("", true);
        }
      }
    },
  };
}
