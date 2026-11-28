import { sanitizePhoneticQuestion } from "./phoneticSanitizer.ts";

export interface MatchableKnowledgeEntry {
  id: string;
  question: string;
  answer: string;
  category?: string;
  active?: boolean;
}

export interface KnowledgeMatchResult {
  entry: MatchableKnowledgeEntry;
  score: number;
  matchType: "exact" | "semantic";
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
  "can", "could", "did", "do", "does", "doing", "done", "explain", "for",
  "from", "get", "give", "had", "has", "have", "having", "he", "her", "here",
  "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just",
  "kind", "like", "make", "me", "more", "most", "my", "of", "on", "or",
  "our", "out", "please", "really", "say", "she", "should", "so", "some",
  "tell", "than", "that", "the", "their", "them", "then", "there", "these",
  "they", "this", "those", "to", "us", "very", "walk", "was", "way", "we",
  "were", "what", "when", "where", "which", "who", "why", "will", "with",
  "would", "you", "your", "yourself", "between", "difference", "differences",
  "versus", "vs", "about", "describe", "discuss", "define", "meaning",
]);

const SYNONYM_MAP: Record<string, string> = {
  optimise: "optim",
  optimize: "optim",
  optimizing: "optim",
  optimization: "optim",
  improve: "optim",
  improving: "optim",
  improvement: "optim",
  speedup: "optim",
  faster: "optim",
  fast: "optim",
  large: "big",
  huge: "big",
  massive: "big",
  complex: "big",
  enterprise: "big",
  scale: "scal",
  scaling: "scal",
  scalable: "scal",
  application: "app",
  applications: "app",
  apps: "app",
  app: "app",
  project: "app",
  projects: "app",
  performance: "perf",
  perf: "perf",
  slow: "perf",
  lag: "perf",
  laggy: "perf",
  rerender: "rerender",
  rerenders: "rerender",
  rerendering: "rerender",
  render: "rerender",
  rendering: "rerender",
  renders: "rerender",
  reactjs: "react",
  nextjs: "next",
  nodejs: "node",
  javascript: "js",
  typescript: "ts",
  vdom: "virtualdom",
  microservices: "microservic",
  microservice: "microservic",
  database: "db",
  databases: "db",
  postgres: "postgresql",
  mongo: "mongodb",
  auth: "authent",
  authentication: "authent",
  authorization: "authoriz",
  memoization: "memo",
  memoize: "memo",
  usememo: "memo",
  usecallback: "memo",
  state: "stat",
  management: "manag",
  manage: "manag",
  managing: "manag",
  handle: "handl",
  handling: "handl",
  debug: "debug",
  debugging: "debug",
  troubleshoot: "debug",
  troubleshooting: "debug",
  fix: "debug",
  fixing: "debug",
  issue: "bug",
  issues: "bug",
  problem: "bug",
  problems: "bug",
  error: "bug",
  errors: "bug",
  architecture: "architectur",
  design: "architectur",
  system: "system",
  systems: "system",
  hiring: "hire",
  hired: "hire",
  hire: "hire",
  strengths: "strength",
  weaknesses: "weak",
  weakness: "weak",
  challenge: "challeng",
  challenging: "challeng",
  difficult: "challeng",
  conflict: "conflict",
  disagreement: "conflict",
};

function stemToken(raw: string): string {
  const mapped = SYNONYM_MAP[raw];
  if (mapped) return mapped;
  let w = raw;
  if (w.length > 5) {
    w = w.replace(/(ations|ation|ition|ments|ment|ings|ing|ness|ities|ity|ies|ied|ers|est|ful|ous|ive|ize|ise|ed|es|s)$/, "");
  } else if (w.length > 4) {
    w = w.replace(/(ing|ed|es|s)$/, "");
  }
  return SYNONYM_MAP[w] || w;
}

function normalizeText(input: string): string {
  const sanitized = sanitizePhoneticQuestion(input || "");
  return sanitized
    .toLowerCase()
    .replace(/virtual\s+dom/g, "virtualdom")
    .replace(/real\s+dom/g, "realdom")
    .replace(/re-?renders?/g, "rerender")
    .replace(/next\.?js/g, "nextjs")
    .replace(/node\.?js/g, "nodejs")
    .replace(/react\.?js/g, "reactjs")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractKeyTokens(normalized: string): string[] {
  const rawTokens = normalized.split(" ").filter(Boolean);
  const meaningful: string[] = [];
  for (const t of rawTokens) {
    if (t.length <= 1) continue;
    if (STOPWORDS.has(t)) continue;
    const stemmed = stemToken(t);
    if (stemmed && stemmed.length > 1) {
      meaningful.push(stemmed);
    }
  }
  return Array.from(new Set(meaningful));
}

function buildTrigrams(text: string): Set<string> {
  const padded = `  ${text}  `;
  const grams = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    grams.add(padded.slice(i, i + 3));
  }
  return grams;
}

function trigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  const ga = buildTrigrams(a);
  const gb = buildTrigrams(b);
  let overlap = 0;
  for (const g of ga) {
    if (gb.has(g)) overlap++;
  }
  const denom = ga.size + gb.size;
  return denom > 0 ? (2 * overlap) / denom : 0;
}

/**
 * Matches an incoming live interview question against the user's active Knowledge Engine Q&As.
 * Supports exact matches, phonetic variations, and paraphrased technical questions while
 * keeping precision strict enough to avoid unrelated false positives.
 */
export function matchKnowledgeEntry(
  incomingQuestion: string,
  entries: MatchableKnowledgeEntry[] | undefined | null
): KnowledgeMatchResult | null {
  if (!incomingQuestion || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const activeEntries = entries.filter(
    (e) =>
      e &&
      e.active !== false &&
      typeof e.question === "string" &&
      e.question.trim().length > 0 &&
      typeof e.answer === "string" &&
      e.answer.trim().length > 0
  );
  if (activeEntries.length === 0) return null;

  const qNorm = normalizeText(incomingQuestion);
  if (qNorm.length < 3) return null;
  const qTokens = extractKeyTokens(qNorm);

  let best: KnowledgeMatchResult | null = null;

  for (const entry of activeEntries) {
    const eNorm = normalizeText(entry.question);
    if (!eNorm) continue;

    // 1. Exact normalized match
    if (qNorm === eNorm) {
      return { entry, score: 1.0, matchType: "exact" };
    }

    const eTokens = extractKeyTokens(eNorm);

    // 2. Direct phrase containment for multi-word questions
    if (
      qTokens.length >= 2 &&
      eTokens.length >= 2 &&
      (qNorm.includes(eNorm) || eNorm.includes(qNorm))
    ) {
      const lengthRatio = Math.min(qNorm.length, eNorm.length) / Math.max(qNorm.length, eNorm.length);
      if (lengthRatio >= 0.48) {
        const score = Math.min(0.98, 0.86 + lengthRatio * 0.12);
        if (!best || score > best.score) {
          best = { entry, score, matchType: "semantic" };
        }
        continue;
      }
    }

    // 3. Semantic stemmed keyword F1 + trigram similarity
    if (qTokens.length === 0 || eTokens.length === 0) continue;

    const eSet = new Set(eTokens);
    let shared = 0;
    for (const tok of qTokens) {
      if (eSet.has(tok)) {
        shared++;
      } else if (tok.length >= 4) {
        // Prefix match for slight inflection/stem differences (e.g. "optim" vs "optimiz")
        for (const et of eTokens) {
          if (et.length >= 4 && (et.startsWith(tok) || tok.startsWith(et))) {
            shared += 0.85;
            break;
          }
        }
      }
    }

    const precision = shared / qTokens.length;
    const recall = shared / eTokens.length;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const tri = trigramDice(qTokens.join(" "), eTokens.join(" "));
    const combinedScore = f1 * 0.78 + tri * 0.22;

    // Require strong semantic overlap (>= 2 shared concepts or high overlap on concise 1-2 keyword questions)
    const minSharedNeeded = Math.min(qTokens.length, eTokens.length) >= 3 ? 2 : 1;
    if (shared >= minSharedNeeded && combinedScore >= 0.54) {
      if (!best || combinedScore > best.score) {
        best = { entry, score: combinedScore, matchType: "semantic" };
      }
    }
  }

  return best;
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
