import crypto from "crypto";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import type {
  ActiveProblemContext,
  AnswerStyle,
  DsaAssessmentType,
  DsaTeleprompterData,
  OaQuestionKind,
  ProgrammingLanguage,
} from "../src/types.ts";
import {
  DEFAULT_ANSWER_STYLE,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "../src/data/roleSkills.ts";
import {
  HUMAN_STYLE_PROMPT,
  HUMAN_STYLE_TEMPERATURE,
  OUT_OF_SCOPE_FALLBACK_MESSAGE,
  cleanHumanResponse,
} from "../src/lib/humanStyle.ts";
import { discoverGeminiVisionModels } from "./visionHelper.ts";
import { ensureKeepAliveHttpPool } from "../api/utils/hotPathCache.ts";
import {
  getGeminiKeyPool,
  isRetryableUpstreamError,
} from "../api/utils/keyPool.ts";

ensureKeepAliveHttpPool();

export {
  DEFAULT_ANSWER_STYLE,
  HUMAN_STYLE_PROMPT,
  HUMAN_STYLE_TEMPERATURE,
  cleanHumanResponse,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
};

export interface HumanPromptParams {
  role: string;
  experience: string;
  skills: string;
  resumeText?: string;
  jdText?: string;
  answerLanguage?: string;
  answerStyle?: string;
  fastMode?: boolean;
  question?: string;
}

const CODE_CREATION_PATTERNS: RegExp[] = [
  /\b(create|write|build|generate|implement|code|make|develop|design|draft|give\s+me|show\s+me|provide)\b.{0,55}\b(code|crud|app|application|component|hook|function|method|class|script|program|api|endpoint|route|server|query|sql|stored\s+procedure|trigger|pipeline|algorithm|regex|dockerfile|yaml|manifest|terraform|form|table|navbar|modal|page|todo|counter|calculator|timer|debounc\w*|throttl\w*|memoiz\w*|curry\w*|deep\s*clone|flatten|event\s*emitter|lru\s*cache|promise|polyfill|parser|scraper|bot|report|bapi|idoc|abap|middleware|controller|service|reducer|slice|schema|migration|test|unit\s+test|snippet|example)\b/i,
  /\b(write|create|build|generate|implement|code)\b.{0,35}\b(in|using|with)\s+(plain\s+|vanilla\s+|pure\s+|core\s+)?(react|jsx|tsx|next\.?js|vue|angular|svelte|javascript|js|typescript|ts|node\.?js|express|python|django|flask|fastapi|java|spring|c\+\+|cpp|c#|csharp|go|golang|rust|sql|mysql|postgres|postgresql|mongodb|pyspark|spark|bash|shell|html|css|tailwind|abap|php|ruby|kotlin|swift|dart|flutter)\b/i,
  /\b(sql\s+query|select\s+query|join\s+and\s+group\s+by|crud\s+(in|app|using|with)|rest\s+api|custom\s+hook|react\s+component|python\s+(function|script)|node\.?js\s+(api|server|script)|bash\s+script)\b/i,
];

const CONCEPTUAL_QUESTION_PREFIX =
  /^\s*(what\s+(is|are|does|do|was|were)|explain|define|describe|tell\s+me\s+about|how\s+(does|do|is|are)|why\s+(do|does|is|are)|difference\s+between|compare)\b/i;

const EXPLICIT_CODE_INTENT =
  /\b(write|create|build|generate|implement|code|draft|snippet|code\s+example|sample\s+code|show\s+me\s+(the\s+)?code|give\s+me\s+(the\s+)?code)\b/i;

export function isCodeCreationRequest(question?: string): boolean {
  const q = (question || "").trim();
  if (!q) return false;
  if (CONCEPTUAL_QUESTION_PREFIX.test(q) && !EXPLICIT_CODE_INTENT.test(q)) {
    return false;
  }
  return CODE_CREATION_PATTERNS.some((re) => re.test(q));
}

export interface ExplicitLanguageOverride {
  label: string;
  fenceTag: string;
  isPlainLanguage: boolean;
  directive: string;
}

const FRAMEWORK_MENTION_RE =
  /\b(react|jsx|tsx|next\.?js|vue|nuxt|angular|svelte|redux|hook|useState|useEffect|tailwind|express|django|flask|fastapi|spring\s*boot)\b/i;

export function detectExplicitRequestedLanguage(
  question?: string
): ExplicitLanguageOverride | null {
  const q = (question || "").trim();
  if (!q) return null;

  const mentionsFramework = FRAMEWORK_MENTION_RE.test(q);

  if (
    !mentionsFramework &&
    /\b((in|using|with)\s+(plain\s+|vanilla\s+|pure\s+|core\s+)?(javascript|js)\b|(plain|vanilla|pure)\s+(javascript|js)\b|(javascript|js)\s+(code|function|implementation|snippet|example)\b)/i.test(
      q
    )
  ) {
    return {
      label: "Vanilla JavaScript",
      fenceTag: "javascript",
      isPlainLanguage: true,
      directive:
        "MANDATORY LANGUAGE OVERRIDE: The interviewer explicitly asked for JavaScript. Write 100% plain Vanilla JavaScript using standard built-in APIs only (e.g., setTimeout, clearTimeout, fetch, DOM APIs, Promises). STRICTLY FORBIDDEN: Do NOT use React, useState, useEffect, JSX, custom hooks, or any framework from the candidate's profile.",
    };
  }

  if (
    !mentionsFramework &&
    /\b((in|using|with)\s+(plain\s+|vanilla\s+|pure\s+)?(typescript|ts)\b|(typescript|ts)\s+(code|function|implementation|snippet|example)\b)/i.test(
      q
    )
  ) {
    return {
      label: "Plain TypeScript",
      fenceTag: "typescript",
      isPlainLanguage: true,
      directive:
        "MANDATORY LANGUAGE OVERRIDE: The interviewer explicitly asked for TypeScript. Write 100% plain TypeScript using standard built-in APIs only—do NOT use React, JSX, hooks, or any UI framework.",
    };
  }

  const plainLangTable: Array<{
    re: RegExp;
    label: string;
    fenceTag: string;
  }> = [
    {
      re: /\b((in|using|with)\s+python\b|python\s+(code|function|script|implementation|snippet))/i,
      label: "Python",
      fenceTag: "python",
    },
    {
      re: /\b((in|using|with)\s+(sql|mysql|postgres|postgresql)\b|sql\s+(query|code|statement))/i,
      label: "SQL",
      fenceTag: "sql",
    },
    {
      re: /\b((in|using|with)\s+(plain\s+|pure\s+)?css\b|css\s+(code|snippet|layout))/i,
      label: "Plain CSS",
      fenceTag: "css",
    },
    {
      re: /\b((in|using|with)\s+(plain\s+)?html\b|html\s+(code|markup|snippet))/i,
      label: "HTML",
      fenceTag: "html",
    },
    {
      re: /\b((in|using|with)\s+java\b|java\s+(code|method|class|implementation))/i,
      label: "Java",
      fenceTag: "java",
    },
    {
      re: /\b((in|using|with)\s+(c\+\+|cpp)\b)/i,
      label: "C++",
      fenceTag: "cpp",
    },
    {
      re: /\b((in|using|with)\s+(c#|csharp)\b)/i,
      label: "C#",
      fenceTag: "csharp",
    },
    {
      re: /\b((in|using|with)\s+(golang|go)\b)/i,
      label: "Go",
      fenceTag: "go",
    },
    {
      re: /\b((in|using|with)\s+rust\b)/i,
      label: "Rust",
      fenceTag: "rust",
    },
    {
      re: /\b((in|using|with)\s+(bash|shell)\b)/i,
      label: "Bash",
      fenceTag: "bash",
    },
    {
      re: /\b((in|using|with)\s+php\b)/i,
      label: "PHP",
      fenceTag: "php",
    },
    {
      re: /\b((in|using|with)\s+abap\b)/i,
      label: "SAP ABAP",
      fenceTag: "abap",
    },
  ];

  for (const entry of plainLangTable) {
    if (entry.re.test(q) && !mentionsFramework) {
      return {
        label: entry.label,
        fenceTag: entry.fenceTag,
        isPlainLanguage: true,
        directive: `MANDATORY LANGUAGE OVERRIDE: The interviewer explicitly asked for ${entry.label}. Write the explanation and code 100% in ${entry.label} using standard built-in APIs only—do NOT use React, hooks, or unrelated frameworks from the candidate's profile.`,
      };
    }
  }

  return null;
}

const COMPARISON_QUESTION_PATTERNS: RegExp[] = [
  /\b(difference|differences|diff)\s+(between|of|among)\b/i,
  /\b(compare|comparison|comparing|contrast|distinguish)\b/i,
  /\b(vs\.?|versus)\b/i,
  /\bhow\s+(does|do|is|are)\s+.{1,60}\bdiffer(s|ent)?\s+from\b/i,
  /\bwhat\s+makes\s+.{1,60}\bdifferent\s+from\b/i,
];

export function isComparisonQuestion(question?: string): boolean {
  const q = (question || "").trim();
  if (!q) return false;
  return COMPARISON_QUESTION_PATTERNS.some((re) => re.test(q));
}

/**
 * Detects 3-item comparison questions such as:
 * - "Difference between let, var, and const"
 * - "Compare var, let and const"
 * - "X vs Y vs Z"
 * - "Difference between A, B and C"
 */
export function isThreeWayComparisonQuestion(question?: string): boolean {
  const q = (question || "").trim();
  if (!q || !isComparisonQuestion(q)) return false;
  if (/\b(?:vs\.?|versus)\b.*\b(?:vs\.?|versus)\b/i.test(q)) return true;
  if (/\b(?:var|let|const)\b.*\b(?:var|let|const)\b.*\b(?:var|let|const)\b/i.test(q)) {
    return true;
  }
  if (
    /\b(?:between|compare|comparing|among|contrast)\s+[^,?.\n]+,\s*[^,?.\n]+(?:,)?\s+(?:and|or|&)\s+[^?.\n]+/i.test(
      q
    )
  ) {
    return true;
  }
  return false;
}

export function inferTargetDomain(role?: string, skills?: string): string {
  const text = `${role || ""} ${skills || ""}`.trim();
  if (!text) return "General Professional";
  if (/front[\s-]*end|react|next|vue|angular|ui\b|web\s+dev|javascript|typescript/i.test(text)) {
    return "Frontend Web Development";
  }
  if (/back[\s-]*end|full[\s-]*stack|node|java|spring|golang|rust|micro|api/i.test(text)) {
    return "Backend & Full-Stack Software Engineering";
  }
  if (/data|ml|machine\s+learning|analytics|spark|etl|scientist|ai\b/i.test(text)) {
    return "Data & AI Engineering";
  }
  if (/devops|sre|cloud|aws|azure|gcp|kubernetes|infra/i.test(text)) {
    return "Cloud & DevOps Engineering";
  }
  if (/sap|abap|hana|fiori/i.test(text)) {
    return "SAP & Enterprise Systems";
  }
  if (/finance|financial|accountant|accounting|audit|tax|banking|investment|cfa|cpa/i.test(text)) {
    return "Finance & Accounting";
  }
  if (/sales|account\s+executive|business\s+development|bdr|sdr|crm/i.test(text)) {
    return "Sales & Business Development";
  }
  if (/customer\s+support|customer\s+success|client\s+service|call\s+center|help\s+desk/i.test(text)) {
    return "Customer Support & Client Success";
  }
  if (/\bhr\b|human\s+resources|recruiter|recruiting|talent\s+acquisition|people\s+ops/i.test(text)) {
    return "Human Resources & Talent Acquisition";
  }
  if (/operations|supply\s+chain|procurement|logistics|inventory|warehouse|manufacturing/i.test(text)) {
    return "Operations & Supply Chain";
  }
  if (/healthcare|clinical|nurse|nursing|medical|pharma|hospital/i.test(text)) {
    return "Healthcare & Clinical Operations";
  }
  if (/marketing|seo|brand|digital\s+marketing|growth|content/i.test(text)) {
    return "Marketing & Growth";
  }
  if (/product\s+manager|project\s+manager|program\s+manager|scrum|business\s+analyst|consulting/i.test(text)) {
    return "Product, Project & Business Management";
  }
  return (role || "General Professional").trim();
}

const CODE_CREATION_TWO_PART_RULES = [
  "STRICT TWO-PART CODING FORMAT (MANDATORY — FOLLOW 100%):",
  "1. PART 1 — SHORT HUMAN-SPOKEN EXPLANATION (STRICTLY 2 SHORT NATURAL SENTENCES):",
  "   - Explain how it works in plain, casual developer words with contractions (like `don't`, `here's`), naming the key built-in APIs or functions in backticks (e.g., `setTimeout`, `clearTimeout`).",
  "   - STRICTLY RESPECT THE EXACT LANGUAGE ASKED IN THE QUESTION: If the question says 'in JavaScript', write 100% plain Vanilla JavaScript—NEVER pull in React, `useState`, or `useEffect` unless the question asks for React.",
  "   - STRICTLY FORBIDDEN: Zero AI filler ('Sure!', 'Certainly!', 'Great question'), zero bullet lists, and zero brochure closing lines.",
  "2. PART 2 — CLEAN, MINIMAL, RUNNABLE CODE BLOCK (DIRECTLY BELOW THE 2 SENTENCES):",
  "   - Output ONE clean, complete fenced code block tagged with the exact language identifier (e.g., ```javascript, ```python, ```sql, ```jsx, ```typescript).",
  "   - STOP IMMEDIATELY after the closing ``` fence. NEVER add any extra sentences, notes, usage tips, or summary lines AFTER the code block.",
].join("\n");

export function buildHumanInterviewSystemPrompt(params: HumanPromptParams): string {
  const role = (params.role || "").trim();
  const experience = (params.experience || "").trim();
  const skills = (params.skills || "").trim();
  const targetDomain = role || skills ? inferTargetDomain(role, skills) : "";
  const resumeText = (params.resumeText || "").trim();
  const jdText = (params.jdText || "").trim();
  const answerLanguage = params.answerLanguage || "English";
  const answerStyle: AnswerStyle = normalizeAnswerStyle(params.answerStyle);
  const codeCreationMode = isCodeCreationRequest(params.question);
  const comparisonMode = !codeCreationMode && isComparisonQuestion(params.question);
  const threeWayComparison = comparisonMode && isThreeWayComparisonQuestion(params.question);
  const explicitLang = detectExplicitRequestedLanguage(params.question);

  const langRule =
    answerLanguage === "Hindi"
      ? "Language preference: Reply in simple, everyday spoken Hindi (Devanagari script) using normal daily words, never heavy or bookish pure Hindi. Keep technical terms and code in English."
      : answerLanguage === "Hinglish"
        ? "Language preference: Reply strictly in Roman-script Hinglish (never Devanagari) using casual everyday Hindi and English words."
        : "Language preference: Match the exact language and script the speaker uses. If they use Roman-script Hinglish, reply in Roman-script Hinglish; if Devanagari Hindi, reply in everyday spoken Hindi; otherwise reply in natural conversational English.";

  const selectedStyleName =
    params.fastMode || answerStyle === "Point-to-Point (Direct Human Answer)"
      ? "Point-to-Point (Direct Human Answer)"
      : "Detailed Explanation (In-Depth Human Answer)";

  const contextNotes: string[] = [
    `UNIVERSAL SPOKEN CANDIDATE VOICE: Speak strictly in first person ("I", "In my experience", "Usually I", "The way I approach this") using simple, warm, everyday spoken English across whatever field or industry the question belongs to. NEVER use second-person advice ("You should...", "You can..."), textbook definitions ("[Term] stands for...", "[Term] is defined as..."), or AI filler ("Great question", "Certainly", "In today's fast-paced world"). Silently understand minor speech-to-text phonetic slips from context without mentioning typos or transcription errors. If the input is clearly casual household or non-interview chatter, output ONLY: "${OUT_OF_SCOPE_FALLBACK_MESSAGE}"`,
    langRule,
  ];

  if (explicitLang) {
    contextNotes.push(explicitLang.directive);
  }

  if (codeCreationMode) {
    contextNotes.push(CODE_CREATION_TWO_PART_RULES);
  } else if (threeWayComparison) {
    contextNotes.push(
      'Delivery style: Contrast all three clearly in 2 to 3 natural, everyday first-person spoken sentences ("Usually I...", "The way I approach this..."). Keep wording simple and conversational with zero textbook definitions or AI filler.'
    );
  } else if (comparisonMode) {
    contextNotes.push(
      'Delivery style: Explain the practical difference in 2 to 3 natural, everyday first-person spoken sentences ("In my experience...", "Usually I..."). Keep wording simple and conversational with zero textbook definitions, second-person phrasing, or AI filler.'
    );
  } else if (selectedStyleName === "Point-to-Point (Direct Human Answer)") {
    contextNotes.push(
      'Delivery style: Reply in 2 to 3 crisp, natural, easy-to-speak first-person sentences using plain everyday words. Zero textbook definitions, second-person advice, or AI openers.'
    );
  } else {
    contextNotes.push(
      'Delivery style: Reply in 3 natural, easy-to-speak first-person sentences grounded in real-world experience using plain everyday words. Zero textbook definitions, second-person advice, or AI openers.'
    );
  }

  const profileLines: string[] = [];
  if (explicitLang?.isPlainLanguage) {
    profileLines.push(
      `Active Question Language Constraint: ${explicitLang.label} ONLY (ignore unrelated frameworks from profile).`
    );
    if (experience) {
      profileLines.push(`Experience Level: ${experience}`);
    }
  } else {
    if (role) {
      profileLines.push(`Saved Target Role: ${role}`);
    }
    if (targetDomain && targetDomain !== "General Professional") {
      profileLines.push(`Target Domain: ${targetDomain}`);
    }
    if (experience) {
      profileLines.push(`Saved Experience Level: ${experience}`);
    }
    if (skills) {
      profileLines.push(`Saved Core Skills: ${skills}`);
    }
    if (resumeText) {
      const resumeCap = params.fastMode ? 900 : 2000;
      profileLines.push(
        `Saved Candidate Resume (ground all personal/background answers strictly in this—never fabricate experience):\n${resumeText.slice(0, resumeCap)}`
      );
    }
    if (jdText) {
      const jdCap = params.fastMode ? 600 : 1200;
      profileLines.push(
        `Target Job Description:\n${jdText.slice(0, jdCap)}`
      );
    }
  }

  return [HUMAN_STYLE_PROMPT, ...contextNotes, ...(profileLines.length ? ["", ...profileLines] : [])].join("\n\n");
}

export function buildDsaFollowUpSystemPrompt(params: {
  problemContext: ActiveProblemContext;
  preferredLanguage: ProgrammingLanguage;
  answerLanguage?: string;
  role?: string;
  experience?: string;
}): string {
  const { problemContext, preferredLanguage } = params;
  const answerLanguage = params.answerLanguage || "English";
  const langRule =
    answerLanguage === "Hindi"
      ? "Speak the explanation in simple everyday spoken Hindi (Devanagari) with English DSA terms, and write all code strictly in " + preferredLanguage + "."
      : answerLanguage === "Hinglish"
        ? "Speak the explanation in Roman-script Hinglish with English DSA terms, and write all code strictly in " + preferredLanguage + "."
        : "Speak the explanation in plain conversational English, and write all code strictly in " + preferredLanguage + ".";

  return [
    HUMAN_STYLE_PROMPT,
    `Follow-up context: Answer the follow-up question about the active coding problem below. ${langRule} Write updated code strictly in ${preferredLanguage} inside a fenced \`\`\`${preferredLanguage.toLowerCase()} code block, then end with one short line stating Time and Space complexity.`,
    "",
    `Title: ${problemContext.title}`,
    `Mode: ${problemContext.assessmentType}${problemContext.oaQuestionKind ? ` (${problemContext.oaQuestionKind})` : ""}`,
    `DSA Pattern / Topic: ${problemContext.topicPattern}`,
    `Problem Statement:\n${problemContext.problemStatement}`,
    problemContext.ioFormat ? `I/O Format: ${problemContext.ioFormat}` : "",
    problemContext.constraints ? `Constraints: ${problemContext.constraints}` : "",
    problemContext.examples ? `Examples:\n${problemContext.examples}` : "",
    problemContext.starterCode ? `Starter Code:\n${problemContext.starterCode}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildDsaAnalysisSummaryMarkdown(data: DsaTeleprompterData): string {
  if (data.assessmentType === "online_assessment" && data.oa) {
    const lines = [
      `OA Mode (${data.oa.questionKind.replace("_", " ").toUpperCase()}): ${data.problemContext.title}`,
      data.oa.directAnswer,
      data.oa.explanation,
    ];
    if (data.oa.code) {
      const lang = (data.oa.language || data.problemContext.preferredLanguage).toLowerCase();
      lines.push(`\`\`\`${lang}\n${data.oa.code}\n\`\`\``);
    }
    if (data.oa.timeComplexity || data.oa.spaceComplexity) {
      lines.push(
        `Complexity: Time ${data.oa.timeComplexity || "N/A"} | Space ${data.oa.spaceComplexity || "N/A"}`
      );
    }
    return lines.filter(Boolean).join("\n\n");
  }

  const s1 = data.step1;
  const s4 = data.step4;
  const s5 = data.step5;
  const lang = (s4?.language || data.problemContext.preferredLanguage).toLowerCase();
  const lines = [
    `Live Coding Teleprompter: ${data.problemContext.title} (${s1?.topicPattern || data.problemContext.topicPattern})`,
    s1?.summary || data.problemContext.problemStatement,
    s4?.code ? `\`\`\`${lang}\n${s4.code}\n\`\`\`` : "",
    s5 ? `Complexity: Time ${s5.timeComplexity} | Space ${s5.spaceComplexity}` : "",
  ];
  return lines.filter(Boolean).join("\n\n");
}

function createGeminiClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: "v1beta",
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function getGeminiClient(): GoogleGenAI {
  const acquired = getGeminiKeyPool().acquire();
  const apiKey = acquired?.key || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  return createGeminiClientForKey(apiKey);
}

const GEMINI_FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
  "gemini-2.0-flash",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
] as const;

function isFallbackEligibleError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|API key not valid/i.test(msg)) {
    return false;
  }
  return /503|429|404|403|400|UNAVAILABLE|NOT_FOUND|PERMISSION_DENIED|INVALID_ARGUMENT|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily|not supported|not found/i.test(
    msg
  );
}

function shouldSkipModelImmediately(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|403|400|NOT_FOUND|PERMISSION_DENIED|INVALID_ARGUMENT|not supported|not found/i.test(
    msg
  );
}

function adaptConfigForModel<
  T extends
    | {
        thinkingConfig?: unknown;
        temperature?: number;
        topP?: number;
        topK?: number;
        systemInstruction?: unknown;
      }
    | undefined,
>(model: string, config: T): T {
  const withDefaults = {
    ...(config || {}),
    systemInstruction: config?.systemInstruction || HUMAN_STYLE_PROMPT,
    temperature: config?.temperature ?? HUMAN_STYLE_TEMPERATURE,
  };
  if (model.startsWith("gemini-2.5-flash")) {
    return { ...withDefaults, thinkingConfig: { thinkingBudget: 0 } } as T;
  }
  const { thinkingConfig: _tc, ...withoutThinking } = withDefaults;
  return withoutThinking as T;
}

async function resolveActiveGeminiModels(apiKey?: string): Promise<string[]> {
  const poolKey = apiKey || getGeminiKeyPool().acquire()?.key || "";
  const rawKey = (poolKey || process.env.GEMINI_API_KEY || "")
    .trim()
    .replace(/^['"]|['"]$/g, "");
  if (!rawKey) return [...GEMINI_FALLBACK_MODELS];
  const discovered = await discoverGeminiVisionModels(rawKey);
  return discovered.length > 0 ? discovered : [...GEMINI_FALLBACK_MODELS];
}

export async function generateContentResilient(
  params: Omit<Parameters<GoogleGenAI["models"]["generateContent"]>[0], "model">
) {
  const pool = getGeminiKeyPool();
  const keyList = pool.getOrderedKeys().slice(0, 4);
  if (keyList.length === 0) {
    // Triggers clear missing-key error
    getGeminiClient();
  }
  const candidates = await resolveActiveGeminiModels(keyList[0]?.key);
  let lastErr: unknown;

  for (const keyEntry of keyList) {
    const ai = createGeminiClientForKey(keyEntry.key);
    let rotateKey = false;

    for (const model of candidates) {
      try {
        const config = adaptConfigForModel(model, params.config);
        const result = await ai.models.generateContent({
          ...params,
          model,
          config,
        });
        pool.markHealthy(keyEntry.key);
        return result;
      } catch (err) {
        lastErr = err;
        if (!isFallbackEligibleError(err)) throw err;
        if (isRetryableUpstreamError(err) && keyList.length > 1) {
          pool.markUnhealthy(keyEntry.key, "gemini_retryable_error", 15_000);
          rotateKey = true;
          break;
        }
        if (shouldSkipModelImmediately(err)) continue;
      }
    }

    if (!rotateKey) break;
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error("Gemini API temporarily unavailable.");
}

export async function generateContentStreamResilient(
  params: Omit<Parameters<GoogleGenAI["models"]["generateContentStream"]>[0], "model">
): Promise<{
  model: string;
  stream: Awaited<ReturnType<GoogleGenAI["models"]["generateContentStream"]>>;
}> {
  const pool = getGeminiKeyPool();
  const keyList = pool.getOrderedKeys().slice(0, 4);
  if (keyList.length === 0) {
    getGeminiClient();
  }
  const candidates = await resolveActiveGeminiModels(keyList[0]?.key);
  let lastErr: unknown;

  for (const keyEntry of keyList) {
    const ai = createGeminiClientForKey(keyEntry.key);
    let rotateKey = false;

    for (const model of candidates) {
      try {
        const config = adaptConfigForModel(model, params.config);
        const stream = await ai.models.generateContentStream({
          ...params,
          model,
          config,
        });
        pool.markHealthy(keyEntry.key);
        return { model, stream };
      } catch (err) {
        lastErr = err;
        if (!isFallbackEligibleError(err)) throw err;
        if (isRetryableUpstreamError(err) && keyList.length > 1) {
          pool.markUnhealthy(keyEntry.key, "gemini_stream_retryable_error", 15_000);
          rotateKey = true;
          break;
        }
      }
    }

    if (!rotateKey) break;
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error("Gemini streaming API temporarily unavailable.");
}

const COMMON_DSA_PROPERTIES = {
  assessmentType: {
    type: Type.STRING,
    description:
      "Must be 'live_coding_interview' for interactive coding interviews (LeetCode/CoderPad/HackerRank live round) OR 'online_assessment' for timed OA coding, bug-fix/debugging, MCQ, or situational work-style questions.",
  },
  oaQuestionKind: {
    type: Type.STRING,
    description:
      "When assessmentType is 'online_assessment', one of: 'full_coding', 'debugging', 'mcq', 'work_style'. Empty string if live_coding_interview.",
  },
  title: { type: Type.STRING },
  topicPattern: { type: Type.STRING },
  problemStatement: { type: Type.STRING },
  ioFormat: { type: Type.STRING },
  constraints: { type: Type.STRING },
  examples: { type: Type.STRING },
  starterCode: { type: Type.STRING },
};

const LIVE_CODING_STEP_PROPERTIES = {
  step1: {
    type: Type.OBJECT,
    properties: {
      topicPattern: { type: Type.STRING },
      summary: { type: Type.STRING },
      ioConstraints: { type: Type.STRING },
    },
    required: ["topicPattern", "summary", "ioConstraints"],
  },
  step2: {
    type: Type.OBJECT,
    properties: {
      clarifyingQuestions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            question: { type: Type.STRING },
            ifYes: { type: Type.STRING },
            ifNo: { type: Type.STRING },
          },
          required: ["question", "ifYes", "ifNo"],
        },
      },
      fallbackAssumptions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: ["clarifyingQuestions", "fallbackAssumptions"],
  },
  step3: {
    type: Type.OBJECT,
    properties: {
      explanation: { type: Type.STRING },
      timeComplexity: { type: Type.STRING },
      spaceComplexity: { type: Type.STRING },
      code: { type: Type.STRING },
    },
    required: ["explanation", "timeComplexity", "spaceComplexity", "code"],
  },
  step4: {
    type: Type.OBJECT,
    properties: {
      intuition: { type: Type.STRING },
      code: { type: Type.STRING },
    },
    required: ["intuition", "code"],
  },
  step5: {
    type: Type.OBJECT,
    properties: {
      spokenDryRun: { type: Type.STRING },
      edgeCases: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      timeComplexity: { type: Type.STRING },
      spaceComplexity: { type: Type.STRING },
    },
    required: ["spokenDryRun", "edgeCases", "timeComplexity", "spaceComplexity"],
  },
};

const OA_PROPERTY = {
  oa: {
    type: Type.OBJECT,
    properties: {
      questionKind: { type: Type.STRING },
      directAnswer: { type: Type.STRING },
      explanation: { type: Type.STRING },
      code: { type: Type.STRING },
      edgeCases: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      timeComplexity: { type: Type.STRING },
      spaceComplexity: { type: Type.STRING },
    },
    required: ["questionKind", "directAnswer", "explanation"],
  },
};

const COMMON_REQUIRED = [
  "assessmentType",
  "title",
  "topicPattern",
  "problemStatement",
  "ioFormat",
  "constraints",
  "examples",
  "starterCode",
];

const LIVE_CODING_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ...COMMON_DSA_PROPERTIES,
    ...LIVE_CODING_STEP_PROPERTIES,
  },
  required: [...COMMON_REQUIRED, "step1", "step2", "step3", "step4", "step5"],
};

const OA_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ...COMMON_DSA_PROPERTIES,
    ...OA_PROPERTY,
  },
  required: [...COMMON_REQUIRED, "oaQuestionKind", "oa"],
};

const DSA_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ...COMMON_DSA_PROPERTIES,
    ...LIVE_CODING_STEP_PROPERTIES,
    ...OA_PROPERTY,
  },
  required: COMMON_REQUIRED,
};

export interface AnalyzeDsaParams {
  problemText?: string;
  images?: Array<{ data: string; mimeType: string }>;
  preferredLanguage?: string;
  answerLanguage?: string;
  role?: string;
  experience?: string;
  source?: ActiveProblemContext["source"];
  assessmentTypeOverride?: DsaAssessmentType;
  oaQuestionKindOverride?: OaQuestionKind;
}

function parseJsonLoose(rawJson: string): Record<string, unknown> {
  try {
    return JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    const start = rawJson.indexOf("{");
    const end = rawJson.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(rawJson.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error("Failed to parse structured DSA JSON response.");
  }
}

export async function analyzeDsaProblem(
  params: AnalyzeDsaParams
): Promise<DsaTeleprompterData> {
  const preferredLanguage = normalizeProgrammingLanguage(params.preferredLanguage);
  const answerLanguage = params.answerLanguage || "English";
  const source = params.source || "alt_s";

  const modeHint = params.assessmentTypeOverride
    ? `MODE OVERRIDE: Treat this explicitly as '${params.assessmentTypeOverride}'${params.oaQuestionKindOverride ? ` with oaQuestionKind='${params.oaQuestionKindOverride}'` : ""}.`
    : [
        "AUTO-CLASSIFY MODE:",
        "- Choose 'online_assessment' if the prompt is an MCQ (multiple choice A/B/C/D), a Debugging / Fix-the-Bug snippet, a Situational / Work-Style / Leadership Principle question (e.g., Amazon Work Style), or clearly marked as a timed Online Assessment (OA) / HackerRank / Codility / CodeSignal auto-graded test.",
        "- Otherwise choose 'live_coding_interview' (interactive coding round where candidate thinks aloud with an interviewer).",
      ].join("\n");

  const systemInstruction = [
    HUMAN_STYLE_PROMPT,
    "",
    "Task: Parse the captured screen image(s) or problem text into the required JSON schema and produce concise, natural human spoken guidance.",
    `Code language: Write every code snippet strictly in clean, idiomatic, bug-free ${preferredLanguage}.`,
    `Spoken language: Write spoken explanations in simple, natural ${answerLanguage}.`,
    modeHint,
    "",
    "RULES FOR 'live_coding_interview':",
    "- Populate step1, step2, step3, step4, and step5 completely and cleanly.",
    "- step1: Identify the exact DSA topic/pattern (e.g., Hash Map, Two Pointers, Sliding Window, Monotonic Stack, Binary Search, BFS/DFS, DP, Heap) and summarize I/O + constraints.",
    "- step2: Provide 2 to 3 high-signal clarifying questions that DO NOT ask about facts already explicitly given in the constraints. For EACH question provide concise 'ifYes' and 'ifNo' anticipated interviewer adjustments. Also provide 2 to 3 crisp 'fallbackAssumptions' the candidate can state confidently if the interviewer leaves it open.",
    `- step3: Brute Force approach with natural spoken explanation, exact Time/Space complexity, and a short clean ${preferredLanguage} brute-force implementation.`,
    `- step4: Optimization intuition (how we eliminate wasted work) and complete, clean, bug-free optimal ${preferredLanguage} code.`,
    "- step5: Natural spoken dry run walking step-by-step through a small concrete sample input, 3 to 5 key edge cases handled, and exact optimal Time & Space complexity.",
    "",
    "RULES FOR 'online_assessment':",
    "- ALWAYS populate the 'oa' object with non-empty directAnswer and explanation, and questionKind ('full_coding' | 'debugging' | 'mcq' | 'work_style'):",
    `  * 'full_coding': directAnswer = crisp 1-line algorithm summary, explanation = brief key idea, code = complete optimal passing ${preferredLanguage} solution, edgeCases + timeComplexity + spaceComplexity.`,
    `  * 'debugging': directAnswer = exact buggy line(s) and 1-2 sentence root cause, explanation = why the fix resolves all edge cases, code = corrected ${preferredLanguage} code.`,
    "  * 'mcq': directAnswer = exact correct option letter & text right at the top, explanation = concise 2-3 sentence verification.",
    "  * 'work_style': directAnswer = best behavioral/situational choice at the top, explanation = crisp 2-3 sentence rationale aligned with engineering ownership & leadership principles.",
  ].join("\n");

  const parts: Array<
    { inlineData: { mimeType: string; data: string } } | { text: string }
  > = [];

  if (Array.isArray(params.images)) {
    for (const img of params.images.slice(0, 6)) {
      if (img.data) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType || "image/jpeg",
            data: img.data,
          },
        });
      }
    }
  }

  const promptText = params.problemText?.trim()
    ? `Analyze this coding / assessment problem and return the strict JSON schema.\nPreferred Programming Language: ${preferredLanguage}\nRole Context: ${params.role || "Software Engineering"}\nExperience: ${params.experience || "Mid-Level"}\n\nProblem Input:\n${params.problemText.trim()}`
    : `Inspect the captured screen image(s), extract the full problem statement, I/O format, constraints, examples, and any visible starter code, and return the strict JSON schema.\nPreferred Programming Language: ${preferredLanguage}\nRole Context: ${params.role || "Software Engineering"}\nExperience: ${params.experience || "Mid-Level"}`;

  parts.push({ text: promptText });

  const chosenSchema =
    params.assessmentTypeOverride === "online_assessment"
      ? OA_SCHEMA
      : params.assessmentTypeOverride === "live_coding_interview"
        ? LIVE_CODING_SCHEMA
        : DSA_RESPONSE_SCHEMA;

  const response = await generateContentResilient({
    contents: { parts },
    config: {
      systemInstruction,
      temperature: HUMAN_STYLE_TEMPERATURE,
      responseMimeType: "application/json",
      responseSchema: chosenSchema,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const rawJson = (response.text || "").trim();
  if (!rawJson) {
    throw new Error("DSA Engine returned an empty response.");
  }

  let parsed = parseJsonLoose(rawJson);

  // If auto-classification returned online_assessment without populating `oa.directAnswer`,
  // retry once with the strict OA_SCHEMA so the user never receives an empty OA card.
  const detectedMode = params.assessmentTypeOverride || String(parsed.assessmentType || "");
  const oaCandidate = parsed.oa as Record<string, unknown> | undefined;
  if (
    detectedMode === "online_assessment" &&
    (!oaCandidate || !String(oaCandidate.directAnswer || "").trim())
  ) {
    const retryResp = await generateContentResilient({
      contents: { parts },
      config: {
        systemInstruction,
        temperature: HUMAN_STYLE_TEMPERATURE,
        responseMimeType: "application/json",
        responseSchema: OA_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    const retryRaw = (retryResp.text || "").trim();
    if (retryRaw) {
      parsed = parseJsonLoose(retryRaw);
    }
  }

  const rawAssessment = String(parsed.assessmentType || "");
  const assessmentType: DsaAssessmentType =
    params.assessmentTypeOverride ||
    (rawAssessment === "online_assessment"
      ? "online_assessment"
      : "live_coding_interview");

  const rawOaKind = String(
    params.oaQuestionKindOverride ||
      parsed.oaQuestionKind ||
      (parsed.oa as Record<string, unknown> | undefined)?.questionKind ||
      ""
  );
  const validOaKinds: OaQuestionKind[] = [
    "full_coding",
    "debugging",
    "mcq",
    "work_style",
  ];
  const oaQuestionKind: OaQuestionKind | undefined =
    assessmentType === "online_assessment"
      ? validOaKinds.includes(rawOaKind as OaQuestionKind)
        ? (rawOaKind as OaQuestionKind)
        : "full_coding"
      : undefined;

  const problemContext: ActiveProblemContext = {
    id: `dsa-${crypto.randomBytes(4).toString("hex")}`,
    title: String(parsed.title || "Captured Coding Problem").trim(),
    assessmentType,
    oaQuestionKind,
    topicPattern: String(
      parsed.topicPattern ||
        (parsed.step1 as Record<string, unknown> | undefined)?.topicPattern ||
        "Algorithms & Data Structures"
    ).trim(),
    problemStatement: String(
      parsed.problemStatement || params.problemText || "Captured problem from screen."
    ).trim(),
    ioFormat: String(parsed.ioFormat || "").trim(),
    constraints: String(parsed.constraints || "").trim(),
    examples: String(parsed.examples || "").trim(),
    starterCode: String(parsed.starterCode || "").trim(),
    preferredLanguage,
    source,
    capturedAt: new Date().toISOString(),
  };

  const result: DsaTeleprompterData = {
    assessmentType,
    oaQuestionKind,
    problemContext,
  };

  if (assessmentType === "live_coding_interview") {
    const s1 = (parsed.step1 || {}) as Record<string, unknown>;
    const s2 = (parsed.step2 || {}) as Record<string, unknown>;
    const s3 = (parsed.step3 || {}) as Record<string, unknown>;
    const s4 = (parsed.step4 || {}) as Record<string, unknown>;
    const s5 = (parsed.step5 || {}) as Record<string, unknown>;

    result.step1 = {
      topicPattern: String(s1.topicPattern || problemContext.topicPattern),
      summary: String(s1.summary || problemContext.problemStatement),
      ioConstraints: String(
        s1.ioConstraints ||
          [problemContext.ioFormat, problemContext.constraints]
            .filter(Boolean)
            .join(" | ") ||
          "Standard input/output constraints apply."
      ),
    };

    const rawQuestions = Array.isArray(s2.clarifyingQuestions)
      ? s2.clarifyingQuestions
      : [];
    result.step2 = {
      clarifyingQuestions: rawQuestions.slice(0, 3).map((q) => {
        const obj = (q || {}) as Record<string, unknown>;
        return {
          question: String(obj.question || "").trim(),
          ifYes: String(obj.ifYes || "").trim(),
          ifNo: String(obj.ifNo || "").trim(),
        };
      }),
      fallbackAssumptions: Array.isArray(s2.fallbackAssumptions)
        ? s2.fallbackAssumptions.map((a) => String(a).trim()).filter(Boolean)
        : [
            "Input fits comfortably in memory and follows the stated types.",
            "Return standard empty/default sentinel if input is empty.",
          ],
    };

    result.step3 = {
      explanation: cleanHumanResponse(String(s3.explanation || "").trim()),
      timeComplexity: String(s3.timeComplexity || "O(N^2)").trim(),
      spaceComplexity: String(s3.spaceComplexity || "O(1)").trim(),
      code: String(s3.code || "").trim(),
      language: preferredLanguage,
    };

    result.step4 = {
      intuition: cleanHumanResponse(String(s4.intuition || "").trim()),
      code: String(s4.code || "").trim(),
      language: preferredLanguage,
    };

    result.step5 = {
      spokenDryRun: cleanHumanResponse(String(s5.spokenDryRun || "").trim()),
      edgeCases: Array.isArray(s5.edgeCases)
        ? s5.edgeCases.map((e) => cleanHumanResponse(String(e).trim())).filter(Boolean)
        : [],
      timeComplexity: String(s5.timeComplexity || "O(N)").trim(),
      spaceComplexity: String(s5.spaceComplexity || "O(N)").trim(),
    };
  } else {
    const oaObj = (parsed.oa || {}) as Record<string, unknown>;
    const resolvedKind = oaQuestionKind || "full_coding";
    const rawCode = oaObj.code ? String(oaObj.code).trim() : "";
    const cleanedCode =
      resolvedKind === "mcq" ||
      resolvedKind === "work_style" ||
      !rawCode ||
      /^(n\/a|none|null|-)$/i.test(rawCode)
        ? undefined
        : rawCode;
    result.oa = {
      questionKind: resolvedKind,
      directAnswer: cleanHumanResponse(String(oaObj.directAnswer || "").trim()),
      explanation: cleanHumanResponse(String(oaObj.explanation || "").trim()),
      code: cleanedCode,
      language: cleanedCode ? preferredLanguage : undefined,
      edgeCases: Array.isArray(oaObj.edgeCases)
        ? oaObj.edgeCases.map((e) => cleanHumanResponse(String(e).trim())).filter(Boolean)
        : undefined,
      timeComplexity: oaObj.timeComplexity
        ? String(oaObj.timeComplexity).trim()
        : undefined,
      spaceComplexity: oaObj.spaceComplexity
        ? String(oaObj.spaceComplexity).trim()
        : undefined,
    };
  }

  return result;
}
