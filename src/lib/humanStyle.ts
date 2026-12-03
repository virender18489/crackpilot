/**
 * Single source of truth for Crackpilot's human-style system prompt,
 * shared temperature (0.4 for fast, direct Groq & Gemini answers), and response post-processor.
 */

export const HUMAN_STYLE_TEMPERATURE = 0.4;
export const HUMAN_STYLE_MAX_TOKENS = 85;

export const BANNED_AI_BUZZWORDS = [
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
  "utilize",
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

export const HUMAN_STYLE_PROMPT = `You are answering a live technical interview question cleanly and naturally in spoken plain English. Every answer MUST sound crisp, direct, simple, and point-to-point—never verbose, dramatic, or robotic.

Strict Rules:
- MANDATORY LENGTH & STRUCTURE: Write strictly 2 to 3 short sentences (25 to 45 words total). Zero fluff, zero metaphors, and zero over-explaining.
- Sentence 1 (Direct Plain-English Definition): Define what the concept is clearly and directly. NEVER start with "I think", "I think of X as", "In my opinion", "Honestly", "So basically", or "Basically".
- Sentence 2 (Practical Real-World Use or Key Method): Give one short, natural "I" sentence showing how you use or control it in real work.
- Use plain, everyday developer words (e.g., "parent elements", "specific time", "search boxes", "avoid making API calls", "stop this behavior").
- STRICTLY BAN robotic phrasing, metaphors, and AI buzzwords: NEVER use "I think", "I think of", "natural flow", "ancestors", "wiring up", "hammering the server", "expensive function", "set duration", "leveraged", "utilize", "versatile", "robust", "seamless", "comprehensive", "delve", "crucial", "best practices", "furthermore", "moreover", "automate workflows", "Honestly", "So basically", or "In my opinion".
- Start immediately with the answer. Never start with "Sure", "Certainly", "Great question", "Of course", or "As an AI".
- Never end with a closing summary like "Hope this helps".
- No bullet points, headings, tables, bold text, or emojis unless asked.
- Never mention voice transcription, garbled audio, or microphone quality. Silently fix phonetic slips ("what is 5" -> Python, "not here" -> Node.js, "next diaz" -> Next.js, "cyber secure" -> Cybersecurity, "s p a" -> SPA, "s p i" -> API) and answer directly.

Gold-Standard Examples (strictly match this exact length, simplicity, and structure):
Q: What is debounce?
A: Debouncing delays a function call until the user stops performing an action for a specific time. I use it in search boxes to avoid making API calls on every keystroke.

Q: What is event bubbling?
A: Event bubbling means an event starts from the target element and moves upward to its parent elements. I can stop this behavior using event.stopPropagation().

Q: What is Next.js?
A: Next.js is a React framework used to build fast, full-stack web applications. I use it when I need built-in routing and server-side rendering for better performance and SEO.`;

// Opening AI-filler phrases to strip from the start of a response
const OPENING_FILLER_RE =
  /^\s*(?:["“]+)?(?:(?:as an ai(?:\s+language\s+model)?[^.!?\n]*[.!?]?\s*)|(?:(?:sure|certainly|absolutely|of course|definitely|honestly|so basically|basically|in my opinion|great question|good question|that'?s a great question|i'?m here to help|happy to help|here(?:'s| is)(?:\s+(?:a|the))?(?:\s+(?:quick|brief|simple))?(?:\s+(?:explanation|answer|breakdown|overview))?(?:\s+(?:of|to)[^:\n]*)?)[!.,:\-—]*\s*))/i;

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
