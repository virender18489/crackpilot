/**
 * Shared client + server domain-aware phonetic & trailing-noise cleaner
 * for live speech-to-text transcripts across ALL IT and Non-IT Target Profiles.
 *
 * - Strips disconnected trailing audio junk ("Well, sleep.", "Wait a second.", "Thanks.", "Okay.")
 * - Deduplicates repeated sentences/words ("What is React? What is React?")
 * - Resolves phonetic STT mishearings using the candidate's active Target Profile
 *   BEFORE displaying the question in the Q card AND BEFORE calling the LLM.
 * - Never mutates casual/household chatter into unrelated technical terms.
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

  // Core frontend & web terms + Indian-accent tech phonetic repair (never clobber common English)
  [/\b(?:not\s+js|no\s+js)\b/gi, "Node.js"],
  [/\bnext\s+diaz\b/gi, "Next.js"],
  [/\bcyber\s+secure\b/gi, "Cybersecurity"],
  [/\b(?:clasp\s+component|glass\s+component)\b/gi, "class component"],
  [/\b(?:event\s+look)\b/gi, "event loop"],
  [/\b(?:jawascript|java\s+script|jawa\s+script)\b/gi, "JavaScript"],
  [/\b(?:type\s+script|typscript)\b/gi, "TypeScript"],
  [/\b(?:react\s+js)\b/gi, "React.js"],
  [/\b(?:next\s+knee|next\s+ne|next\s+js|next\s+j\s+s)\b/gi, "Next.js"],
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
  // Specialized enterprise, engineering, BPO/KPO, CRM & planning phonetic repairs
  [/\b(?:prime\s*a\s*vera|prima\s+vera|primera|primavera)\s+p\s*6\b/gi, "Primavera P6"],
  [/\b(?:prime\s*a\s*vera|prima\s+vera)\b/gi, "Primavera"],
  [/\b(?:oracle\s+fushion|oral\s+fusion|auricle\s+fusion)\b/gi, "Oracle Fusion"],
  [/\b(?:service\s+now)\b/gi, "ServiceNow"],
  [/\b(?:i\s+t\s+s\s+m)\b/gi, "ITSM"],
  [/\b(?:i\s+t\s+o\s+m)\b/gi, "ITOM"],
  [/\b(?:c\s+m\s+d\s+b)\b/gi, "CMDB"],
  [/\b(?:hub\s+spot)\b/gi, "HubSpot"],
  [/\b(?:hub\s+l|hubble\s+template)\b/gi, "HubL"],
  [/\b(?:tele\s+performance|telly\s+performance)\b/gi, "Teleperformance"],
  [/\b(?:b\s+p\s+o)\b/gi, "BPO"],
  [/\b(?:k\s+p\s+o)\b/gi, "KPO"],
  [/\b(?:a\s+h\s+t)\b/gi, "AHT"],
  [/\b(?:f\s+c\s+r)\b/gi, "FCR"],
  [/\b(?:w\s+b\s+s)\b/gi, "WBS"],
  [/\b(?:e\s+v\s+m)\b/gi, "EVM"],
  [/\b(?:power\s+be\s+eye|power\s+b\s+i)\b/gi, "Power BI"],
  [/\b(?:tab\s+low|tablo)\b/gi, "Tableau"],
  [/\b(?:system\s+very\s+log|system\s+verilog)\b/gi, "SystemVerilog"],
  [/\b(?:u\s+v\s+m)\b/gi, "UVM"],
  [/\b(?:r\s+t\s+l)\b/gi, "RTL"],
  [/\b(?:f\s+p\s+g\s+a)\b/gi, "FPGA"],
  [/\b(?:a\s+s\s+i\s+c)\b/gi, "ASIC"],
  [/\b(?:v\s+l\s+s\s+i)\b/gi, "VLSI"],
  [/\b(?:e\s+d\s+a)\b/gi, "EDA"],
  [/\b(?:f\s+b\s+d\s+i)\b/gi, "FBDI"],
  [/\b(?:o\s+t\s+b\s+i)\b/gi, "OTBI"],
];

/**
 * Context-aware phonetic repair using the candidate's active Target Role, Core Skills,
 * and Resume so split/misheard domain terms (e.g. "service now" -> "ServiceNow",
 * "general ledgers" / "oracle fusion" / "power bi" / "react native") repair automatically.
 */
function applyContextAwareProfilePhoneticRepair(
  text: string,
  profile?: PhoneticProfileContext
): string {
  if (!text || !profile) return text;
  const sourceBlob = [
    profile.role || "",
    profile.skills || "",
    (profile.resumeText || "").slice(0, 4000),
  ]
    .join(" ")
    .trim();
  if (!sourceBlob) return text;

  let out = text;

  // Repair split camelCase / compound brand terms that actually appear in the active profile/resume
  const compoundMatches = sourceBlob.match(
    /\b(?:[A-Z][a-z]+[A-Z][a-zA-Z0-9]+|[A-Z][a-z]+\.[jJ][sS])\b/g
  );
  if (compoundMatches) {
    const uniqueTerms = Array.from(new Set(compoundMatches)).slice(0, 30);
    for (const term of uniqueTerms) {
      const splitForm = term
        .replace(/\.js$/i, " js")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const splitRe = new RegExp(`\\b${splitForm}\\b`, "gi");
      out = out.replace(splitRe, term);
    }
  }

  // Repair spaced acronyms only when that exact acronym exists in the active role/skills/resume
  const acronymMatches = sourceBlob.match(/\b[A-Z]{2,5}\b/g);
  if (acronymMatches) {
    const uniqueAcronyms = Array.from(new Set(acronymMatches)).slice(0, 25);
    for (const acr of uniqueAcronyms) {
      if (acr.length < 2) continue;
      const spaced = acr.split("").join("\\s+");
      const re = new RegExp(`\\b${spaced}\\b`, "gi");
      out = out.replace(re, acr);
    }
  }

  return out;
}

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

const QUESTION_START_FINDER_RE =
  /\b(what(?:'s|\s+is|\s+are|\s+was|\s+were|\s+do|\s+does|\s+did)\s+(?:(?:the\s+)?difference\s+between\b|[a-z0-9.#+])|difference\s+between\b|how\s+(?:do|does|can|would|to|did)\b|why\s+(?:is|are|do|does|did|would)\b|explain\s+(?:the\s+)?[a-z0-9.#+]|describe\s+[a-z0-9.#+]|tell\s+me\s+(?:about|the\s+difference)\b|compare\s+[a-z0-9.#+]|define\s+[a-z0-9.#+]|can\s+you\s+(?:explain|tell|describe|compare|write|implement)\b|write\s+(?:a|an|the)?\s*[a-z0-9.#+])/gi;

const LEADING_DOMESTIC_NOISE_RE =
  /(?:^|\b)(?:my\s+mom|my\s+dad|mom|dad|what\s+is\s+going\s+on|do\s+it|bully|what\s+happened|i\s+need\s+to\s+go|turn\s+on|turn\s+off|excuse\s+me|hold\s+on|one\s+sec(?:ond)?|wait\s+a\s+(?:sec|minute)|hello|hi\b|hey\b|nancy)\b/i;

const INTERROGATIVE_START_RE =
  /^(?:what|how|why|when|where|who|which|can|could|would|do|does|did|is|are|was|were|difference\s+between|what\s+is\s+the\s+difference)\b/i;

/**
 * Strips stray leading room/family chatter from noisy STT transcripts while preserving
 * the core technical/interview question and normalizing framework suffixes (Node -> Node.js).
 */
export function extractCleanInterviewQuestion(
  rawText: string,
  profile?: PhoneticProfileContext,
  opts?: { finalizePunctuation?: boolean }
): string {
  const finalizePunctuation = opts?.finalizePunctuation !== false;
  let text = (rawText || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  // 1. Collect all potential question-starter offsets in the noisy transcript.
  const matches: Array<{ index: number; phrase: string }> = [];
  QUESTION_START_FINDER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = QUESTION_START_FINDER_RE.exec(text)) !== null) {
    matches.push({ index: m.index, phrase: m[0] });
  }

  if (matches.length > 0) {
    // Check from the LAST strong question starter backward so leading chatter
    // (including accidental "what is going on" before "What is Node") is cleanly stripped.
    let chosenIdx: number | null = null;
    for (let i = matches.length - 1; i >= 0; i--) {
      const idx = matches[i].index;
      if (idx === 0) break;
      const prefix = text.slice(0, idx).trim();
      const tail = text.slice(idx).trim();
      const tailWordCount = tail.split(/\s+/).filter(Boolean).length;
      if (tailWordCount < 2) continue;

      // Skip splitting a genuine multi-part question joined by a coordinator unless prefix itself is domestic noise
      const joinedByConjunction = /\b(?:and|or|then|plus)\s*$/i.test(prefix);
      const prefixHasPunctuationBreak = /(?:\.\.\.|[.!?])\s*$/.test(prefix);
      const prefixIsDomesticChatter = LEADING_DOMESTIC_NOISE_RE.test(prefix);

      if (prefixIsDomesticChatter || (prefixHasPunctuationBreak && !joinedByConjunction)) {
        chosenIdx = idx;
        break;
      }
      if (!joinedByConjunction && /^(?:what\s+is|what's|difference\s+between|how\s+do|how\s+does|explain)\b/i.test(matches[i].phrase)) {
        // E.g. "Do it bully What is Difference between..."
        if (prefix.split(/\s+/).length <= 8) {
          chosenIdx = idx;
          break;
        }
      }
    }

    if (chosenIdx !== null) {
      text = text.slice(chosenIdx).trim();
    }
  }

  // 2. Fix awkward STT grammar around comparison starters and connectors
  text = text
    .replace(/^what\s+is\s+difference\s+between\b/i, "What is the difference between")
    .replace(/^difference\s+between\b/i, "Difference between")
    .replace(/\s+\bAnd\b\s+/g, " and ");

  // 3. Normalize standalone tech nouns ("What is Node" -> "What is Node.js", "React JS" -> "React.js")
  const domainKind = detectProfileDomainKind(profile);
  if (domainKind !== "non_it") {
    text = text
      .replace(/\bnode\s*js\b(?!\.js)/gi, "Node.js")
      .replace(/\bnext\s*js\b(?!\.js)/gi, "Next.js")
      .replace(/\breact\s*js\b(?!\.js)/gi, "React.js")
      .replace(/\bvue\s*js\b(?!\.js)/gi, "Vue.js")
      .replace(/\b(is|are|about|explain|use|using|learn|node|vs\.?|and)\s+node\b(?=[?!.,\s]*$)/gi, "$1 Node.js")
      .replace(/^(what\s+is\s+)node\b([?!.,]*)$/i, "$1Node.js$2");
  }

  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";

  // Capitalize opening letter
  text = text.charAt(0).toUpperCase() + text.slice(1);

  // Convert trailing period on an interrogative into "?" (e.g., "What is Node." -> "What is Node.js?")
  if (finalizePunctuation && INTERROGATIVE_START_RE.test(text)) {
    text = text.replace(/[.]+$/, "").trim();
    if (!text.endsWith("?")) {
      text = `${text}?`;
    }
  }

  return text;
}

const GENUINE_INTERVIEW_SIGNAL_RE =
  /\b(?:what|how|why|when|where|which|explain|describe|define|compare|difference|differentiate|implement|write|create|build|design|optimize|debug|tell\s+me|walk\s+me|can\s+you|could\s+you|do\s+you|have\s+you|vs\.?|versus|component|hook|state|props|react|node|next|javascript|typescript|python|java|sql|api|rest|dom|css|html|database|server|cloud|docker|kubernetes|aws|azure|system|architecture|algorithm|array|string|promise|async|defer|closure|redux|graphql|cache|security)\b/i;

export function sanitizePhoneticQuestion(
  rawQuestion: string,
  profile?: PhoneticProfileContext
): string {
  let cleaned = stripTrailingNoiseWords(deduplicateTranscriptText(rawQuestion || ""));
  if (!cleaned) return "";

  // Never mutate casual room/household/Hindi chatter into unrelated technical terms!
  if (
    isCasualBackgroundChatter(cleaned) ||
    isOffTopicHouseholdQuestion(cleaned, profile)
  ) {
    return cleaned;
  }

  cleaned = extractCleanInterviewQuestion(cleaned, profile);

  // Only run domain phonetic repairs when the utterance actually looks like a genuine
  // interview/domain question (prevents garbled random speech from becoming tech jargon).
  if (!GENUINE_INTERVIEW_SIGNAL_RE.test(cleaned)) {
    return cleaned;
  }

  const domainKind = detectProfileDomainKind(profile);

  // Apply business/non-IT acronym repairs when profile is Non-IT or general
  if (domainKind !== "it") {
    for (const [pattern, replacement] of BUSINESS_NON_IT_PHONETIC_REPLACEMENTS) {
      cleaned = cleaned.replace(pattern, replacement);
    }
  }
  cleaned = applyContextAwareProfilePhoneticRepair(cleaned, profile);

  // Apply IT/Frontend/Engineering phonetic fixes ONLY when profile is IT (or general with clear IT signal)
  const hasExplicitItContext =
    domainKind === "it" ||
    /\b(?:react|javascript|typescript|node|next|dom|hook|use\s+state|use\s+effect|sql|rest|api|html|css|async|defer|let|var|const|redux|kubernetes|webpack|microservice)\b/i.test(
      cleaned
    );
  if (domainKind !== "non_it" && hasExplicitItContext) {
    for (const [pattern, replacement] of IT_PHONETIC_REPLACEMENTS) {
      cleaned = cleaned.replace(pattern, replacement);
    }
    // Only repair "rest spi" -> "REST API" or "spi" -> "API" when web/API context is present
    // and embedded/hardware/project-controls context is NOT present.
    const combinedContext = `${profile?.role || ""} ${profile?.skills || ""} ${cleaned}`;
    const hasSpiDomainContext =
      EMBEDDED_CONTEXT_RE.test(combinedContext) ||
      /\b(?:primavera|earned\s+value|evm|schedule\s+performance|project\s+controls|cpi)\b/i.test(
        combinedContext
      );
    const hasWebApiContext =
      /\b(?:rest|http|endpoint|backend|frontend|json|graphql|fetch|axios|request|response|server|web|microservice)\b/i.test(
        combinedContext
      );
    if (!hasSpiDomainContext && hasWebApiContext) {
      cleaned = cleaned
        .replace(/\b(?:rest\s+spi)\b/gi, "REST API")
        .replace(/\bspi(?!\s+(?:protocol|bus|interface|communication))\b/gi, "API");
    }
  }

  return extractCleanInterviewQuestion(
    stripTrailingNoiseWords(deduplicateTranscriptText(cleaned)),
    profile
  );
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
