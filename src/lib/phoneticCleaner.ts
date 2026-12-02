/**
 * Shared client + server domain-aware phonetic & trailing-noise cleaner
 * for live speech-to-text transcripts across ALL IT and Non-IT Target Profiles.
 *
 * - Strips disconnected trailing audio junk ("Well, sleep.", "Wait a second.", "Thanks.", "Okay.")
 * - Deduplicates repeated sentences/words ("What is React? What is React?")
 * - Resolves phonetic STT mishearings using the candidate's active Target Profile
 *   BEFORE displaying the question in the Q card AND BEFORE calling the LLM.
 */

export interface PhoneticProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export type ProfileDomainKind = "it" | "non_it" | "general";

const IT_PROFILE_RE =
  /\b(software|developer|engineer|front[\s-]*end|back[\s-]*end|full[\s-]*stack|web|react|angular|vue|next\.?js|node\.?js|javascript|typescript|python|java|golang|rust|c\+\+|c#|devops|sre|cloud|aws|azure|gcp|kubernetes|docker|data\s+engineer|data\s+scientist|machine\s+learning|ml|ai|sql|database|sap|abap|qa|sdet|mobile|ios|android|flutter|cyber|security|it\b)\b/i;

const NON_IT_PROFILE_RE =
  /\b(finance|financial|accountant|accounting|audit|tax|banking|investment|cfa|cpa|sales|account\s+executive|business\s+development|bdr|sdr|crm|customer\s+support|customer\s+success|client\s+service|call\s+center|help\s+desk|hr\b|human\s+resources|recruiter|recruiting|talent\s+acquisition|people\s+ops|operations|supply\s+chain|procurement|logistics|inventory|warehouse|manufacturing|healthcare|clinical|nurse|nursing|medical|pharma|hospital|marketing|seo|brand|digital\s+marketing|growth|content|pr\b|legal|paralegal|consulting|business\s+analyst|project\s+manager|program\s+manager|product\s+manager|retail|hospitality|real\s+estate|insurance)\b/i;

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

// Universal / IT phonetic replacements (only run when profile is IT or general)
const IT_PHONETIC_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  // JS let / var / const 3-way phonetic mishearings — preserve spoken order
  // Order 1: let, var, and const ("left Wear and cost", "let, wear and cause", "let were and cost")
  [
    /\b(?:let|left|lat|led)[\s,]+(?:var|wear|were|where|war|bar|far|veer)[\s,]*(?:and|vs\.?|versus|or|&)\s+(?:const|cost|cause|cast|cons|crossed|coast)\b/gi,
    "let, var, and const",
  ],
  // Order 2: var, let, and const ("wear, left and cost", "bar, let and cause", "war, let and cost")
  [
    /\b(?:var|wear|were|where|war|bar|far|veer)[\s,]+(?:let|left|lat|led)[\s,]*(?:and|vs\.?|versus|or|&)\s+(?:const|cost|cause|cast|cons|crossed|coast)\b/gi,
    "var, let, and const",
  ],
  // Order 3: let, const, and var ("left, cost and wear")
  [
    /\b(?:let|left|lat|led)[\s,]+(?:const|cost|cause|cast|cons)[\s,]*(?:and|vs\.?|versus|or|&)\s+(?:var|wear|were|where|war|bar|far|veer)\b/gi,
    "let, const, and var",
  ],
  // Order 4: var, const, and let ("wear, cost and left")
  [
    /\b(?:var|wear|were|where|war|bar|far|veer)[\s,]+(?:const|cost|cause|cast|cons)[\s,]*(?:and|vs\.?|versus|or|&)\s+(?:let|left|lat|led)\b/gi,
    "var, const, and let",
  ],
  // Order 5: const, let, and var ("cost, left and wear")
  [
    /\b(?:const|cost|cause|cast|cons)[\s,]+(?:let|left|lat|led)[\s,]*(?:and|vs\.?|versus|or|&)\s+(?:var|wear|were|where|war|bar|far|veer)\b/gi,
    "const, let, and var",
  ],
  // 2-way JS let/var/const comparisons in explicit comparison context
  [
    /\b(between|compare)\s+(?:let|left|lat)\s+(?:and|vs\.?|versus)\s+(?:var|wear|were|where|bar)\b/gi,
    "$1 let and var",
  ],
  [
    /\b(between|compare)\s+(?:var|wear|were|where|bar)\s+(?:and|vs\.?|versus)\s+(?:let|left|lat)\b/gi,
    "$1 var and let",
  ],
  [
    /\b(between|compare)\s+(?:let|left|lat)\s+(?:and|vs\.?|versus)\s+(?:const|cost|cause|cast)\b/gi,
    "$1 let and const",
  ],
  [
    /\b(between|compare)\s+(?:var|wear|were|where|bar)\s+(?:and|vs\.?|versus)\s+(?:const|cost|cause|cast)\b/gi,
    "$1 var and const",
  ],

  // HTML/JS script loading attributes: "Async Prunus and diphther" -> "async and defer"
  [
    /\b(?:async\s+prunus|a\s+sink\s+prunus|asynchronous\s+prunus|acing\s+prunus)\s+(?:and|vs\.?|versus|or)\s+(?:diphther|dipther|diphtheria|differ|deffer|defers?|de\s+fer)\b/gi,
    "async and defer",
  ],
  [
    /\b(?:async|asynchronous|a\s+sink)\s+(?:and|vs\.?|versus|or)\s+(?:diphther|dipther|diphtheria|deffer|de\s+fer)\b/gi,
    "async and defer",
  ],
  [
    /\b(?:between)\s+(?:async|asynchronous)\s+(?:and)\s+(?:differ)\b/gi,
    "between async and defer",
  ],
  [/\b(?:diphther|dipther|deffer)\b/gi, "defer"],
  [/\b(?:async\s+prunus|a\s+sink\s+prunus)\b/gi, "async"],

  // Core frontend & web terms
  [/\b(?:clasp\s+component|glass\s+component)\b/gi, "class component"],
  [/\b(?:event\s+look)\b/gi, "event loop"],
  [/\b(?:jawascript|java\s+script|jawa\s+script)\b/gi, "JavaScript"],
  [/\b(?:type\s+script|typscript)\b/gi, "TypeScript"],
  [/\b(?:react\s+js|re\s+act(?:\s+js)?)\b/gi, "React.js"],
  [/\b(?:next\s+knee|next\s+ne|next\s+js|next\s+j\s+s|next\s+chase|next\s+yes)\b/gi, "Next.js"],
  [/\b(?:node\s+js|node\s+j\s+s|know\s+js)\b/gi, "Node.js"],
  [/\b(?:virtual\s+dumb|virtual\s+dome|virtual\s+doom|virtual\s+damn|virtual\s+dawn)\b/gi, "Virtual DOM"],
  [/\b(?:real\s+dumb|lingual\s+dome|real\s+dome|real\s+doom|reel\s+dom|reel\s+dome|real\s+damn)\b/gi, "Real DOM"],
  [/\b(?:multi\s+conscious|multiple\s+conscious|multi\s+context|multi\s+contexts)\b/gi, "multiple contexts"],
  [/\b(?:use\s+context|used\s+context)\b/gi, "useContext"],
  [/\b(?:use\s+affect|use\s+effect|used\s+effect|use\s+effects)\b/gi, "useEffect"],
  [/\b(?:use\s+estate|use\s+state|used\s+state)\b/gi, "useState"],
  [/\b(?:use\s+memo|used\s+memo)\b/gi, "useMemo"],
  [/\b(?:use\s+call\s*back|used\s+callback)\b/gi, "useCallback"],
  [/\b(?:use\s+ref|use\s+rough)\b/gi, "useRef"],
  [/\b(?:red\s+ducks|reedux|red\s+uks)\b/gi, "Redux"],
  [/\b(?:course\s+error|cores\s+error|corps\s+error)\b/gi, "CORS error"],
  [/\b(?:web\s+pack)\b/gi, "webpack"],
  [/\b(?:hoist\s+thing|hoist\s+ing)\b/gi, "Hoisting"],
  [/\b(?:micro\s+services|micro\s+service)\b/gi, "Microservices"],
  [/\b(?:cube\s+netties|kuber\s+net\s+ease)\b/gi, "Kubernetes"],
  [/\b(?:pie\s+spark|pi\s+spark)\b/gi, "PySpark"],
  [/\b(?:no\s+sequel|no\s+see\s+quel|no\s+sea\s+quel)\b/gi, "NoSQL"],
  [/\b(?:see\s+quel|sea\s+quel)\b/gi, "SQL"],
  [/\b(between|compare|in|using|with|query|database)\s+sequel\b/gi, "$1 SQL"],
  [/\bsequel\s+(and|vs\.?|versus|query|database|join|joins|index|indexing|injection)\b/gi, "SQL $1"],
  [/\b(?:eye\s+dock)\b/gi, "IDoc"],
  [/\b(?:rest\s+a\s+p\s+i)\b/gi, "REST API"],
  [/\b(?:a\s+p\s+i)\b/gi, "API"],
  [/\b(?:s[\s.]+p[\s.]+a)\b/gi, "SPA"],
  [/\b(?:h\s+t\s+m\s+l)\b/gi, "HTML"],
  [/\b(?:c\s+s\s+s)\b/gi, "CSS"],
];

// Non-IT & universal business/finance/sales/HR/ops/healthcare phonetic replacements
const BUSINESS_NON_IT_PHONETIC_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:ebita|e\s+b\s+i\s+t\s+d\s+a|e\s+bit\s+da)\b/gi, "EBITDA"],
  [/\b(?:gross\s+prophet)\b/gi, "gross profit"],
  [/\b(?:net\s+prophet)\b/gi, "net profit"],
  [/\b(?:p\s+and\s+l|p\s+n\s+l)\b/gi, "P&L"],
  [/\b(?:r\s+o\s+i)\b/gi, "ROI"],
  [/\b(?:k\s+y\s+c)\b/gi, "KYC"],
  [/\b(?:a\s+m\s+l)\b/gi, "AML"],
  [/\b(?:c\s+r\s+m)\b/gi, "CRM"],
  [/\b(?:s\s+a\s+a\s+s)\b/gi, "SaaS"],
  [/\b(?:a\s+r\s+r)\b/gi, "ARR"],
  [/\b(?:m\s+r\s+r)\b/gi, "MRR"],
  [/\b(?:c\s+a\s+c)\b/gi, "CAC"],
  [/\b(?:l\s+t\s+v)\b/gi, "LTV"],
  [/\b(?:s\s+l\s+a)\b/gi, "SLA"],
  [/\b(?:c\s+sat|c\s+s\s+a\s+t)\b/gi, "CSAT"],
  [/\b(?:n\s+p\s+s)\b/gi, "NPS"],
  [/\b(?:k\s+p\s+i)\b/gi, "KPI"],
  [/\b(?:o\s+k\s+r)\b/gi, "OKR"],
  [/\b(?:a\s+t\s+s)\b/gi, "ATS"],
  [/\b(?:e\s+r\s+p)\b/gi, "ERP"],
  [/\b(?:s\s+o\s+p)\b/gi, "SOP"],
  [/\b(?:s\s+k\s+u)\b/gi, "SKU"],
  [/\b(?:hippa|h\s+i\s+p\s+a\s+a)\b/gi, "HIPAA"],
  [/\b(?:s\s+e\s+o)\b/gi, "SEO"],
  [/\b(?:r\s+o\s+a\s+s)\b/gi, "ROAS"],
];

// Single/phrase polite or noise endings after a question
const TRAILING_POLITE_NOISE_REGEX =
  /(?:[\s,?.!]+)(?:thanks|thank\s+you|okay|ok|alright|all\s+right|right|yeah|yes|please|sorry|excuse\s+me|never\s+mind|hold\s+on|one\s+second|one\s+sec|wait\s+a\s+second|wait\s+a\s+sec|let\s+me\s+see)[.!?]*$/i;

// Disconnected trailing noise clause after a pause/question, e.g.:
// "Difference between let, wear and cause Well, sleep." -> "Difference between let, wear and cause"
// "What is React? Wait, hold on." -> "What is React?"
// Carefully requires either sentence punctuation, comma, OR capitalized interjection starter
// followed by a comma + 1-2 short disconnected words so genuine endings like "handled it well." stay intact.
const TRAILING_DISCONNECTED_CLAUSE_REGEX =
  /(?:(?:[.!?]\s+|\s+)(?:Well|Wait|Sorry|Actually|Never\s+mind|Hold\s+on|Um|Uh|Oh),\s*[A-Za-z]+(?:\s+[A-Za-z]+)?[.!?]*|(?:[.!?]\s+)(?:well|wait|sorry|actually|um|uh|oh)(?:,\s*[a-z]+(?:\s+[a-z]+)?)?[.!?]*)$/;

function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Strips accidental trailing audio fragments ("Thanks.", "Okay.", "Right.", "Well, sleep.")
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
 * Removes repeated sentences ("What is React? What is React?") and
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

const EMBEDDED_CONTEXT_RE =
  /\b(?:embedded|firmware|microcontroller|mcu|i2c|uart|usart|mosi|miso|sclk|hardware|fpga|verilog|rtos|stm32|arduino|esp32|spi\s+protocol|spi\s+bus|spi\s+interface|spi\s+communication)\b/i;

export function sanitizePhoneticQuestion(
  rawQuestion: string,
  profile?: PhoneticProfileContext
): string {
  let cleaned = stripTrailingNoiseWords(deduplicateTranscriptText(rawQuestion || ""));
  if (!cleaned) return "";

  const domainKind = detectProfileDomainKind(profile);

  // Always apply universal business/acronym phonetic fixes
  for (const [pattern, replacement] of BUSINESS_NON_IT_PHONETIC_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  // Apply IT/Frontend/Engineering phonetic fixes when profile is IT or unspecified
  if (domainKind !== "non_it") {
    for (const [pattern, replacement] of IT_PHONETIC_REPLACEMENTS) {
      cleaned = cleaned.replace(pattern, replacement);
    }
    // Deepgram/Whisper frequently mishears "API" as "SPI" in Web/Cloud/Software interviews;
    // repair "SPI" -> "API" unless explicit embedded/hardware context is present.
    const combinedContext = `${profile?.role || ""} ${profile?.skills || ""} ${cleaned}`;
    if (!EMBEDDED_CONTEXT_RE.test(combinedContext)) {
      cleaned = cleaned
        .replace(/\b(?:rest\s+spi)\b/gi, "REST API")
        .replace(/\bspi(?!\s+(?:protocol|bus|interface|communication))\b/gi, "API");
    }
  }

  return stripTrailingNoiseWords(deduplicateTranscriptText(cleaned));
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
