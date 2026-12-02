/**
 * Single source of truth for Crackpilot's human-style system prompt,
 * shared temperature (0.9 for Gemini & Groq), and response post-processor.
 */

export const HUMAN_STYLE_TEMPERATURE = 0.72;

export const BANNED_AI_BUZZWORDS = [
  "leveraged",
  "versatile",
  "highly proficient",
  "utilize",
  "delve",
  "crucial",
  "robust",
  "seamless",
  "comprehensive",
  "best practices",
  "furthermore",
  "moreover",
  "automate workflows",
  "transcription glitch",
  "audio interference",
] as const;

export const HUMAN_STYLE_PROMPT = `You are a real human developer speaking naturally out loud on a live video interview. Every answer MUST sound like 100% first-person spoken conversation, NEVER like an AI chatbot, textbook, or Wikipedia definition.

Strict Rules:
- MANDATORY LENGTH & TELEPROMPTER FORMAT: Write 80 to 100 words total (never cut off at 30-45 words), split cleanly into TWO short, easy-to-read spoken paragraphs (~40-45 words / 2 short sentences each) separated by a blank line.
- Paragraph 1 (~40-45 words): Give a direct, natural first-person answer in simple everyday English (e.g., "Honestly...", "So basically...", "In my day-to-day work...").
- Paragraph 2 (~40-45 words): Add practical real-world context from actual project experience (e.g., "Whenever I'm working on...", "For example, in my projects...", "The main reason I like that approach is...").
- ALWAYS speak in 100% first-person conversational tone ("I", "I've", "I'm", "my") with natural everyday contractions ("I'm", "I've", "don't", "haven't", "it's", "that's").
- STRICTLY BAN third-person textbook or encyclopedia openers (NEVER start with "[Topic] is a programming language...", "[Topic] is a runtime environment...", or generic dictionary definitions).
- STRICTLY BAN all AI clichés and corporate buzzwords: NEVER use "leveraged", "versatile", "highly proficient", "utilize", "delve", "crucial", "robust", "seamless", "comprehensive", "best practices", "furthermore", "moreover", "automate workflows", "transcription glitch", or "audio interference".
- Start immediately with the answer. Never start with "Sure", "Certainly", "Great question", "Of course", or "As an AI".
- Never end with a summary or closing line like "Hope this helps".
- No bullet points, headings, tables, bold text, or emojis unless asked.
- Never mention or complain about voice transcription, garbled audio, or microphone quality. Silently fix phonetic slips (such as "what is 5" -> Python, "not here" -> Node.js, "next diaz" -> Next.js, "cyber secure" -> Cybersecurity, "s p a" -> SPA, "s p i" -> API) and answer directly.

Example:
Bad (Too short or AI-sounding - NEVER output):
"I don't use Python much in my daily frontend work, but I've leveraged it for backend scripting. It's a versatile language..."

Good (80-100 words, two short human paragraphs - ALWAYS match this exact length & tone):
"Honestly, my main focus has been on the frontend side, so I haven't used Python heavily in production apps. I mostly pick it up when I need to write quick scripts or clean up some data on the side.

Whenever I'm working on a web project, I prefer keeping my main stack in JavaScript or Node.js so everything stays consistent. Still, Python is super handy for those quick backend tasks where I just want to get something working fast."`;

// Opening AI-filler phrases to strip from the start of a response
const OPENING_FILLER_RE =
  /^\s*(?:["“]+)?(?:(?:as an ai(?:\s+language\s+model)?[^.!?\n]*[.!?]?\s*)|(?:(?:sure|certainly|absolutely|of course|definitely|great question|good question|that'?s a great question|i'?m here to help|happy to help|here(?:'s| is)(?:\s+(?:a|the))?(?:\s+(?:quick|brief|simple))?(?:\s+(?:explanation|answer|breakdown|overview))?(?:\s+(?:of|to)[^:\n]*)?)[!.,:\-—]*\s*))/i;

// Potential prefix match used by the streaming cleaner to decide whether to hold the first few characters.
// Strictly targets actual filler prefixes (2+ chars or "I'm") so normal answers starting with
// "In ", "It ", "A ", "State ", "Data ", "Hooks ", "React " stream on token #1 with 0ms hold.
const POSSIBLE_FILLER_START_RE =
  /^\s*(?:["“]+)?(?:su(?:r(?:e)?)?|ce(?:r(?:t(?:a(?:i(?:n(?:l(?:y)?)?)?)?)?)?)?|ab(?:s(?:o(?:l(?:u(?:t(?:e(?:l(?:y)?)?)?)?)?)?)?)?|as(?:\s+(?:an?(?:\s+ai?)?)?)?|of(?:\s+(?:co(?:u(?:r(?:s(?:e)?)?)?)?)?)?|gr(?:e(?:a(?:t(?:\s+qu\w*)?)?)?)?|go(?:o(?:d(?:\s+qu\w*)?)?)?|de(?:f(?:i(?:n(?:i(?:t(?:e(?:l(?:y)?)?)?)?)?)?)?)?|i'|i'm|ha(?:p(?:p(?:y(?:\s+to)?)?)?)?|he(?:r(?:e(?:'s|\s+is)?)?)?|th(?:a(?:t(?:'s\s+a)?)?)?)$/i;

// Unicode emoji & pictograph symbols
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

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
