/**
 * Smart Interview Question Gate & Incomplete-Fragment Guard.
 *
 * Shared across frontend (SoftwareOverlay + TranscriptAccumulator) and backend
 * (/api/incoming-question, /api/answer) so casual room chatter, meeting
 * housekeeping, and unfinished 2-4 word fragments are silently discarded
 * WITHOUT creating a Q&A card, calling the LLM, or deducting prompt credits.
 */

export const INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS = 1600; // 1.6s Universal Sentence Completeness Buffer
export const OUT_OF_SCOPE_FALLBACK_MESSAGE =
  "Not an interview question — I don't have an answer for casual or off-topic conversation.";

export interface QuestionFilterProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export type QuestionGateAction = "allow" | "wait_incomplete" | "ignore";

export type QuestionGateReason =
  | "valid_question"
  | "valid_short_technical_command"
  | "empty"
  | "casual_chatter"
  | "trailing_incomplete"
  | "too_short"
  | "no_interview_intent";

export interface QuestionGateDecision {
  action: QuestionGateAction;
  reason: QuestionGateReason;
  cleanedText: string;
  meaningfulWordCount: number;
  hasTrailingIncomplete: boolean;
  extraWaitMs: number;
}

const VERBAL_FILLERS = new Set([
  "um",
  "uh",
  "uhh",
  "umm",
  "ah",
  "ahh",
  "er",
  "err",
  "hm",
  "hmm",
  "hmmm",
  "mm",
  "mmm",
  "mhm",
  "huh",
  "oh",
  "eh",
]);

/**
 * Words that indicate the speaker stopped mid-sentence and is still formulating
 * the rest of the question (e.g., "How can we create", "What is...", "Difference between").
 */
export const TRAILING_INCOMPLETE_WORDS = new Set([
  // Copulas / auxiliaries
  "is",
  "are",
  "was",
  "were",
  "am",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "will",
  "shall",
  "have",
  "has",
  "had",
  // Articles / determiners
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "our",
  "their",
  // Prepositions
  "to",
  "for",
  "of",
  "in",
  "on",
  "at",
  "by",
  "from",
  "with",
  "between",
  "about",
  "into",
  "onto",
  "without",
  "among",
  // Hanging transitive interview prompt verbs / nouns
  "create",
  "write",
  "build",
  "implement",
  "explain",
  "describe",
  "define",
  "compare",
  "design",
  "optimize",
  "difference",
  "differences",
  "tell",
  "give",
  "show",
  "make",
  "use",
  "using",
  "handle",
  "solve",
  // Conjunctions / interrogative lead-ins
  "and",
  "or",
  "but",
  "nor",
  "so",
  "if",
  "because",
  "while",
  "whether",
  "than",
  "which",
  "how",
  "what",
  "why",
  "when",
  "where",
  "who",
]);

/**
 * Complete English phrasal-verb endings in longer sentences (>= 6 words),
 * e.g. "Tell me about a challenging project you worked on" or
 * "What architecture was it based on?"
 */
const COMPLETE_PHRASAL_ENDINGS = new Set([
  "worked on",
  "working on",
  "work on",
  "based on",
  "built on",
  "focus on",
  "focused on",
  "rely on",
  "depends on",
  "depend on",
  "runs on",
  "worked with",
  "working with",
  "dealt with",
  "deal with",
  "dealing with",
  "used for",
  "known for",
  "looking for",
  "built for",
  "designed for",
  "made of",
  "consists of",
  "aware of",
  "went through",
  "go through",
  "going through",
  "talk about",
  "care about",
  "think about",
  "logged in",
  "log in",
  "sign in",
  "built in",
]);

/**
 * Exact or near-exact casual chatter, greetings, call-audio checks, and
 * non-interview background remarks that must always be silently discarded.
 */
const CASUAL_EXACT_PHRASES = new Set([
  "ok",
  "okay",
  "okie",
  "okey",
  "k",
  "kk",
  "okay okay",
  "ok ok",
  "alright",
  "all right",
  "sure",
  "yes",
  "yeah",
  "yay",
  "ya",
  "yep",
  "yup",
  "yo",
  "no",
  "nope",
  "nah",
  "right",
  "correct",
  "exactly",
  "got it",
  "i got it",
  "understood",
  "i understand",
  "makes sense",
  "that makes sense",
  "sounds good",
  "sounds great",
  "cool",
  "nice",
  "great",
  "awesome",
  "perfect",
  "fine",
  "good",
  "very good",
  "hello",
  "hi",
  "hey",
  "hey there",
  "hi there",
  "hello there",
  "good morning",
  "good afternoon",
  "good evening",
  "good night",
  "how are you",
  "how are you doing",
  "how is it going",
  "i am fine",
  "i am good",
  "doing well",
  "nice to meet you",
  "pleasure to meet you",
  "thank you",
  "thank you so much",
  "thank you very much",
  "thanks",
  "thanks a lot",
  "you are welcome",
  "welcome",
  "bye",
  "goodbye",
  "see you",
  "take care",
  "one second",
  "just a second",
  "wait a second",
  "wait a sec",
  "hold on",
  "hang on",
  "one minute",
  "just a minute",
  "wait a minute",
  "give me a second",
  "give me a minute",
  "give me one second",
  "give me one minute",
  "one moment",
  "just a moment",
  "bear with me",
  "let me check",
  "let me see",
  "let me look",
  "let me open",
  "let me share",
  "let me share my screen",
  "can you hear me",
  "are you able to hear me",
  "am i audible",
  "can you see me",
  "can you see my screen",
  "is my screen visible",
  "are you there",
  "you are on mute",
  "sorry i was on mute",
  "i was on mute",
  "sorry about that",
  "my bad",
  "excuse me",
  "pardon me",
  "come again",
  "sorry",
  "no worries",
  "no problem",
  "never mind",
  "nevermind",
  "be right back",
  "i will be right back",
  "are you ready",
  "shall we start",
  "let us start",
  "lets start",
  "let us begin",
  "lets begin",
  "lets get started",
  "let us get started",
  "moving on",
  "next question",
  "okay next",
  "alright next",
  "help",
  "testing",
  "test",
  "check",
  "mic check",
  "audio check",
  "what happened",
  "hi nancy",
  "what is yes",
  "whats yes",
  "i need to go",
  "i have to go",
  "gotta go",
  "who is that",
  "not a fan",
  "did you get it",
  "did you get that",
  "you get it",
  "do you get it",
  "are you okay",
  "are you ok",
  "you okay",
  "what is up",
  "whats up",
  "nothing much",
  "never mind that",
  "leave it",
  "forget it",
  "come here",
  "go there",
  "sit down",
  "wait here",
  "stop it",
  "dont worry",
  "do not worry",
  "it is fine",
  "its fine",
  "no issue",
  "no issues",
  "ek minute",
  "ek second",
  "ruko",
  "ruk jao",
  "kya hua",
  "kya bol rahe ho",
  "haan",
  "haan ji",
  "hanji",
  "nahi",
  "na",
  "theek hai",
  "thik hai",
  "accha",
  "achha",
  "acha",
  "chalo",
  "suno",
  "sunno",
  "bhai",
  "didi",
  "beta",
  "mummy",
  "papa",
  "maa",
  "baad mein",
  "abhi nahi",
  "kahan ho",
  "kya kar rahe ho",
  "khana kha liya",
  "pani de do",
  "paani de do",
  "chai pi lo",
]);

const CASUAL_PATTERNS: RegExp[] = [
  // Pure numbers / time durations / casual time mentions ("Twenty minute.", "Five minutes", "10 seconds", "Half an hour")
  /^(?:about\s+|around\s+|like\s+|just\s+|only\s+|in\s+|for\s+)?(?:a|an|half\s+an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|twenty\s+five|thirty|forty|forty\s+five|fifty|sixty|\d+)\s+(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|rupee|rupees|dollar|dollars|bucks)\b[.!?]*$/i,
  // Meeting housekeeping / audio-video checks & brief background conversational noise
  /^(?:hey|hi|hello|okay|ok|alright|sorry|please|excuse me)?\s*,?\s*(?:can you hear me|am i audible|are you able to hear me|can you see my screen|is my screen visible|you(?:'re| are) on mute|wait a (?:sec|second|minute|moment)|give me a (?:sec|second|minute|moment)|hold on(?: a (?:sec|second|minute))?|let me (?:check|see|share my screen|open that)|one (?:sec|second|minute|moment)|just a (?:sec|second|minute|moment)|are you ready|shall we (?:start|begin)|what time is it|how much time (?:is left|do we have)|did you get (?:it|that)|not a fan)\b[^a-z0-9]*$/i,
  /^(?:hi|hello|hey),?\s+[a-z]{2,18}\b[.!?]*$/i,
  /^(?:what happened|what(?:'s| is) yes|i need to go|i have to go|i gotta go|gotta go|not a fan(?:[.,!?\s]+did you get (?:it|that))?)\b[.!?]*$/i,
  // Casual gratitude / sign-offs / pleasantries
  /^(?:ok|okay|alright|sure|yeah|yes)?\s*,?\s*(?:thank you(?: so much| very much)?|thanks(?: a lot)?|have a (?:good|great|nice) day|nice talking to you|nice meeting you|how are you(?: doing)?|i(?:'m| am) (?:good|fine|doing well))\b[^a-z0-9]*$/i,
  // Casual household / room chatter without technical terms
  /^(?:please\s+)?(?:close|open|shut|turn\s+(?:on|off)|switch\s+(?:on|off))\s+(?:the\s+)?(?:door|window|curtain|lights?|fan|ac|tv|gas|stove|tap)\b/i,
  /^(?:bring|get|give|pass|make)\s+me\s+(?:some\s+)?(?:water|tea|chai|coffee|food|lunch|dinner|breakfast|my phone|charger|towel)\b/i,
  // Hindi / Hinglish household & casual chatter words (mummy, papa, sabzi, tamatar, bijli, paani, ek minute, ruko, kya hua, etc.)
  /\b(?:mummy|mummi|papa|didi|bhaiya|bhayia|beta|sabzi|sabji|tamatar|aaloo|aloo|pyaz|pyaaz|bhindi|gobhi|mirchi|dhaniya|bijli|paani|pani|ek\s+minute|ek\s+min|ruko|ruk\s+jao|kya\s+hua|kya\s+kar\s+rahe|khana|khaana|doodh|dudh|chai|roti|dal|daal|chawal|bazaar|bazar|darwaza|pankha|kholo|band\s+karo|chalu\s+karo|kahan\s+ho|kaha\s+ho|theek\s+hai|thik\s+hai|accha\s+theek|baad\s+mein|abhi\s+nahi|sunno|suno\s+na|ghar\s+pe|ghar\s+mein|light\s+chali\s+gayi|mausam)\b/i,
  // Mic-check / greeting / filler combinations ("QA Hello? Okay.", "Hello? Testing 1 2 3", "Okay hello testing")
  /^(?:(?:qa|ok|okay|alright|hello|hi|hey|sorry|testing|test|check|mic|audio|sound|one|two|three|1|2|3|yes|yeah|yep|uh|um|hmm|ah|oh|sir|please|haan|nahi|ruko|accha)[\s,?.!-]*)+$/i,
];

/**
 * Household, domestic, personal, weather, grocery, and casual gossip topics that are
 * strictly outside an interview when no technical/profile/interview terms are present.
 */
const OFF_TOPIC_HOUSEHOLD_RE =
  /\b(?:tomato|tomatoes|potato|potatoes|onion|onions|vegetable|vegetables|grocer(?:y|ies)|sabzi|tamatar|milk|bread|breakfast|lunch|dinner|cooking|kitchen|fridge|refrigerator|washing\s+machine|laundry|electricity|power\s+cut|inverter|generator|bijli|air\s+conditioner|ceiling\s+fan|mosquito|weather|raining|rain\s+outside|sunny\s+today|hot\s+today|cold\s+today|my\s+mom|my\s+dad|my\s+mother|my\s+father|my\s+wife|my\s+husband|my\s+sister|my\s+brother|mummy|papa|neighbor|neighbour|plumber|electrician|maid|driver|traffic\s+jam|cricket\s+match|movie\s+tonight|gossip)\b/i;

/**
 * Leading or embedded genuine interview question / task starters.
 */
const QUESTION_OR_TASK_PATTERNS: RegExp[] = [
  /^(?:what|what's|whats|why|how|when|where|which|who|whom|whose)\b/i,
  /\b(?:what is|what are|what was|what were|what does|what do|what about|what's the|whats the|what happens when|what would happen)\b/i,
  /\b(?:why do|why does|why is|why are|why would|why should|why did|why not)\b/i,
  /\b(?:how do|how does|how did|how can|how could|how would|how should|how to|how is|how are|how many|how much)\b/i,
  /\b(?:when do|when does|when should|when would|when is|when are|where do|where does|where is|which one|which is)\b/i,
  /\b(?:difference between|differences between|differentiate between|distinguish between|compare|comparison between|versus|\bvs\.?\b)\b/i,
  /\b(?:explain|describe|define|elaborate|clarify|summarize|outline|walk me through|talk me through|tell me about|tell us about)\b/i,
  /\b(?:can you|could you|would you|will you|do you know|have you worked|have you used|have you ever|do you have experience)\b/i,
  /\b(?:write|create|build|implement|design|develop|code|optimize|refactor|debug|fix|solve|architect|model|query)\b/i,
  /\b(?:scenario|suppose|imagine|let's say|lets say|given an|given a|if you have|if a user|if the server|if production)\b/i,
];

/**
 * Core technical & interview vocabulary across software engineering, data/BI,
 * cloud/DevOps, SAP/ERP, and HR interviews.
 */
const CORE_TECHNICAL_TERMS = new Set([
  // Frontend / Web
  "react",
  "reactjs",
  "nextjs",
  "next",
  "vue",
  "angular",
  "svelte",
  "javascript",
  "typescript",
  "html",
  "css",
  "tailwind",
  "dom",
  "virtual",
  "hook",
  "hooks",
  "usestate",
  "useeffect",
  "usememo",
  "usecallback",
  "useref",
  "usecontext",
  "usereducer",
  "redux",
  "zustand",
  "context",
  "props",
  "state",
  "component",
  "components",
  "closure",
  "closures",
  "hoisting",
  "prototype",
  "promise",
  "promises",
  "async",
  "await",
  "defer",
  "asynchronous",
  "synchronous",
  "callback",
  "debounce",
  "throttle",
  "webpack",
  "vite",
  "babel",
  "ssr",
  "csr",
  "spa",
  "mpa",
  "hydration",
  "cors",
  "csrf",
  "xss",
  "jwt",
  "oauth",
  "cookie",
  "localstorage",
  "sessionstorage",
  "websocket",
  "websockets",
  "fetch",
  "fetching",
  "axios",
  // Backend / APIs / Databases
  "node",
  "nodejs",
  "express",
  "python",
  "django",
  "flask",
  "fastapi",
  "java",
  "spring",
  "springboot",
  "golang",
  "rust",
  "csharp",
  "dotnet",
  "php",
  "laravel",
  "ruby",
  "rails",
  "api",
  "apis",
  "rest",
  "restful",
  "graphql",
  "grpc",
  "microservice",
  "microservices",
  "monolith",
  "middleware",
  "endpoint",
  "crud",
  "sql",
  "nosql",
  "mysql",
  "postgres",
  "postgresql",
  "mongodb",
  "redis",
  "elasticsearch",
  "cassandra",
  "dynamodb",
  "sqlite",
  "database",
  "databases",
  "query",
  "queries",
  "join",
  "joins",
  "index",
  "indexes",
  "indexing",
  "normalization",
  "denormalization",
  "acid",
  "transaction",
  "transactions",
  "sharding",
  "partitioning",
  "replication",
  "schema",
  "trigger",
  "stored",
  "procedure",
  "view",
  "cte",
  "orm",
  "prisma",
  "hibernate",
  // Data / BI / Analytics / AI
  "power",
  "bi",
  "powerbi",
  "dax",
  "tableau",
  "excel",
  "etl",
  "elt",
  "spark",
  "pyspark",
  "hadoop",
  "snowflake",
  "databricks",
  "airflow",
  "kafka",
  "pandas",
  "numpy",
  "scikit",
  "tensorflow",
  "pytorch",
  "llm",
  "rag",
  "embedding",
  "embeddings",
  "machine",
  "learning",
  "neural",
  "regression",
  "classification",
  "dashboard",
  "measure",
  "measures",
  "slicer",
  "powerquery",
  // Cloud / DevOps / System Design
  "aws",
  "azure",
  "gcp",
  "docker",
  "kubernetes",
  "k8s",
  "terraform",
  "jenkins",
  "cicd",
  "git",
  "github",
  "linux",
  "nginx",
  "cdn",
  "cache",
  "caching",
  "latency",
  "throughput",
  "scalability",
  "scaling",
  "balancer",
  "queue",
  "pubsub",
  "serverless",
  "lambda",
  "s3",
  "ec2",
  "vpc",
  "iam",
  "dns",
  "http",
  "https",
  "tcp",
  "udp",
  "ssl",
  "tls",
  // Cybersecurity & Infosec
  "cyber",
  "cybersecurity",
  "security",
  "firewall",
  "firewalls",
  "encryption",
  "decryption",
  "hashing",
  "hash",
  "malware",
  "ransomware",
  "phishing",
  "ddos",
  "dos",
  "mitm",
  "siem",
  "soc",
  "ids",
  "ips",
  "vpn",
  "zerotrust",
  "zero",
  "trust",
  "pentest",
  "pentesting",
  "penetration",
  "vulnerability",
  "vulnerabilities",
  "exploit",
  "owasp",
  "sqli",
  "injection",
  "cryptography",
  "cipher",
  "aes",
  "rsa",
  "sha",
  "ipsec",
  "pki",
  "certificate",
  "rbac",
  "sso",
  "mfa",
  "saml",
  "threat",
  "breach",
  // Embedded / Hardware / Serial Protocols (SPI, I2C, UART, etc.)
  "spi",
  "i2c",
  "uart",
  "usart",
  "can",
  "gpio",
  "pwm",
  "adc",
  "dac",
  "dma",
  "isr",
  "interrupt",
  "interrupts",
  "rtos",
  "freertos",
  "embedded",
  "microcontroller",
  "mcu",
  "firmware",
  "bootloader",
  "mosi",
  "miso",
  "sclk",
  "protocol",
  "protocols",
  "serial",
  "bus",
  // DSA / CS / OOP
  "algorithm",
  "algorithms",
  "complexity",
  "array",
  "arrays",
  "string",
  "linked",
  "tree",
  "trees",
  "bst",
  "graph",
  "graphs",
  "heap",
  "stack",
  "queue",
  "hashmap",
  "hashtable",
  "trie",
  "recursion",
  "dp",
  "sorting",
  "binary",
  "search",
  "bfs",
  "dfs",
  "oop",
  "polymorphism",
  "encapsulation",
  "inheritance",
  "abstraction",
  "solid",
  "singleton",
  "factory",
  "observer",
  "concurrency",
  "multithreading",
  "deadlock",
  "mutex",
  "semaphore",
  "garbage",
  "memory",
  "leak",
  "testing",
  "unit",
  "integration",
  "jest",
  "cypress",
  "playwright",
  // SAP / Enterprise
  "sap",
  "abap",
  "bapi",
  "idoc",
  "hana",
  "s4hana",
  "fiori",
  "odata",
  "rfc",
  "mm",
  "sd",
  "fico",
  "salesforce",
  "apex",
  "servicenow",
  // Behavioral / HR interview anchors
  "hire",
  "yourself",
  "strengths",
  "weaknesses",
  "weakness",
  "conflict",
  "challenge",
  "challenging",
  "leadership",
  "deadline",
  "mistake",
  "failure",
  "project",
  "experience",
  "background",
  "career",
  "salary",
  "expectations",
  "teamwork",
  "resume",
]);

const SHORT_COMMAND_STARTERS =
  /^(?:explain|describe|define|compare|optimize|write|create|implement|design|debug|what is|what are|what's|whats|how does|how do|difference between)\b/i;

function normalizeSpaces(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function stripOuterPunctuation(word: string): string {
  return word.toLowerCase().replace(/^[^\w+#.]+|[^\w+#]+$/g, "");
}

function normalizeForCasualMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MIC_CHECK_FILLER_TOKENS = new Set([
  "qa",
  "k",
  "kk",
  "ok",
  "okay",
  "okie",
  "okey",
  "alright",
  "hello",
  "hi",
  "hey",
  "yo",
  "yay",
  "ya",
  "testing",
  "test",
  "check",
  "mic",
  "audio",
  "sound",
  "one",
  "two",
  "three",
  "1",
  "2",
  "3",
  "yes",
  "yeah",
  "yep",
  "yup",
  "no",
  "nope",
  "sure",
  "fine",
  "good",
  "right",
  "please",
]);

export function isBackgroundNoiseFiller(rawText: string): boolean {
  const normalized = normalizeSpaces(rawText);
  if (!normalized) return true;
  const casualNorm = normalizeForCasualMatch(normalized);
  if (!casualNorm) return true;
  // Single-letter accidental utterances ("K", "A", "B") are always background noise
  if (casualNorm.length === 1) return true;
  if (CASUAL_EXACT_PHRASES.has(casualNorm)) return true;
  if (CASUAL_PATTERNS.some((re) => re.test(normalized) || re.test(casualNorm))) {
    return true;
  }
  const words = casualNorm.split(" ").filter(Boolean);
  if (
    words.length <= 6 &&
    words.every(
      (w) =>
        w.length === 1 ||
        VERBAL_FILLERS.has(w) ||
        CASUAL_EXACT_PHRASES.has(w) ||
        MIC_CHECK_FILLER_TOKENS.has(w)
    )
  ) {
    return true;
  }
  return false;
}

export function extractMeaningfulWords(text: string): string[] {
  const tokens = normalizeSpaces(text).split(" ").filter(Boolean);
  const meaningful: string[] = [];
  for (const raw of tokens) {
    const clean = stripOuterPunctuation(raw);
    if (!clean) continue;
    if (VERBAL_FILLERS.has(clean)) continue;
    // Allow single-char meaningful tech tokens like "c", "r", "a", "i" when part of sentences,
    // skip pure symbol artifacts
    meaningful.push(clean);
  }
  return meaningful;
}

function extractProfileTermSet(
  profile?: QuestionFilterProfileContext
): Set<string> {
  const terms = new Set<string>();
  if (!profile) return terms;
  const combined = [
    profile.role || "",
    profile.skills || "",
    (profile.resumeText || "").slice(0, 2000),
    (profile.jdText || "").slice(0, 2000),
  ].join(" ");
  const rawWords = combined.split(/[\s,;/()|]+/);
  for (const w of rawWords) {
    const norm = stripOuterPunctuation(w);
    if (norm.length >= 2 && !TRAILING_INCOMPLETE_WORDS.has(norm)) {
      terms.add(norm);
    }
  }
  return terms;
}

function containsTechnicalOrProfileTerm(
  words: string[],
  profile?: QuestionFilterProfileContext
): boolean {
  const profileTerms = extractProfileTermSet(profile);
  for (const w of words) {
    if (CORE_TECHNICAL_TERMS.has(w)) return true;
    // Handle dotted / compound tech terms like "next.js", "node.js", "c++", "c#"
    const compact = w.replace(/[.\-_]/g, "");
    if (compact && CORE_TECHNICAL_TERMS.has(compact)) return true;
    if (w.length >= 3 && profileTerms.has(w)) return true;
  }
  // Multi-word technical phrases
  const joined = words.join(" ");
  if (
    /\b(cyber\s*security|spi\s+protocol|i2c\s+protocol|zero\s+trust|penetration\s+testing|sql\s+injection|cross\s+site\s+scripting|power bi|virtual dom|real dom|rest api|custom hook|event loop|system design|data structure|big o|time complexity|space complexity|sql join|group by|order by|ci cd|load balancer|rate limit|message queue|unit test|code review|tell me about yourself)\b/i.test(
      joined
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true if the transcript ends mid-thought (trailing ellipsis or hanging
 * word such as "is", "the", "between", "create", "write", "explain", "and", etc.).
 */
export function hasTrailingIncompleteWord(text: string): boolean {
  const cleaned = normalizeSpaces(text);
  if (!cleaned) return false;

  // Explicit trailing ellipsis or mid-clause punctuation (",", ";", ":", "—", "-") indicates unfinished speech
  if (/(?:\.{2,}|…|[,;:\u2014-])\s*$/.test(cleaned)) {
    return true;
  }

  // Strip trailing sentence punctuation to inspect the actual final word
  const withoutTrailingPunct = cleaned.replace(/[.?!,:;\s]+$/, "").trim();
  if (!withoutTrailingPunct) return true;

  const words = withoutTrailingPunct
    .split(/\s+/)
    .map(stripOuterPunctuation)
    .filter(Boolean);
  if (words.length === 0) return true;

  const lastWord = words[words.length - 1];
  if (!TRAILING_INCOMPLETE_WORDS.has(lastWord)) {
    return false;
  }

  // Allow valid English phrasal-verb endings in complete longer sentences (>= 6 words),
  // e.g. "Tell me about a challenging project you worked on"
  if (words.length >= 6) {
    const lastTwo = `${words[words.length - 2]} ${lastWord}`;
    if (COMPLETE_PHRASAL_ENDINGS.has(lastTwo)) {
      return false;
    }
  }

  return true;
}

/**
 * Returns true when an utterance is clearly casual room chatter, greetings,
 * filler acknowledgments, time/duration remarks ("Twenty minute."), or
 * meeting housekeeping ("Can you hear me", "One second", "Let me check").
 */
export function isCasualBackgroundChatter(text: string): boolean {
  const cleaned = normalizeSpaces(text);
  if (!cleaned) return true;

  const normalized = normalizeForCasualMatch(cleaned);
  if (!normalized) return true;

  if (CASUAL_EXACT_PHRASES.has(normalized)) {
    return true;
  }

  // Strip common casual lead-in/trailing words ("okay wait a minute please")
  const strippedCasual = normalized
    .replace(/^(?:ok|okay|alright|so|well|hey|hi|hello|uh|um|hmm|yes|yeah|no)\s+/i, "")
    .replace(/\s+(?:please|pls|sir|maam|guys|bro|man|actually|ok|okay|thanks|thank you)$/i, "")
    .trim();
  if (strippedCasual && CASUAL_EXACT_PHRASES.has(strippedCasual)) {
    return true;
  }

  for (const pattern of CASUAL_PATTERNS) {
    if (pattern.test(cleaned) || pattern.test(normalized)) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true when a multi-word spoken sentence is clearly off-topic household,
 * personal, weather, grocery, electricity, or casual gossip talk lacking any
 * interview/technical/profile subject.
 */
export function isOffTopicHouseholdQuestion(
  text: string,
  profile?: QuestionFilterProfileContext
): boolean {
  const cleaned = normalizeSpaces(text);
  if (!cleaned) return false;
  const words = extractMeaningfulWords(cleaned);
  if (containsTechnicalOrProfileTerm(words, profile)) {
    return false;
  }
  return OFF_TOPIC_HOUSEHOLD_RE.test(cleaned);
}

/**
 * Universal, domain-agnostic check for whether a non-chatter, non-household
 * utterance carries genuine interview question or prompt intent across ANY field
 * (HR, Sales, Finance, Marketing, Operations, Healthcare, Engineering, Management).
 */
export function hasInterviewQuestionIntent(
  text: string,
  profile?: QuestionFilterProfileContext
): boolean {
  const cleaned = normalizeSpaces(text);
  if (!cleaned) return false;

  // Explicit question mark on non-casual, non-household text
  if (cleaned.includes("?")) {
    return true;
  }

  for (const pattern of QUESTION_OR_TASK_PATTERNS) {
    if (pattern.test(cleaned)) {
      return true;
    }
  }

  const words = extractMeaningfulWords(cleaned);
  if (words.length >= 4) {
    // Universal domain-agnostic rule: any 4+ word non-chatter, non-household spoken prompt
    // (behavioral, sales, HR, finance, clinical, operations, engineering, etc.) is valid.
    return true;
  }

  if (words.length >= 3 && containsTechnicalOrProfileTerm(words, profile)) {
    return true;
  }

  return false;
}

/**
 * Universal Question & Sentence Completeness Gate.
 *
 * - Pass `isFinalAfterWait: false` on the initial speech pause so incomplete
 *   hanging fragments or `< 3` word chunks return `action: "wait_incomplete"`
 *   with `extraWaitMs: 1500` (1.5s merge buffer) to combine seamlessly with the next segment.
 * - Pass `isFinalAfterWait: true` after the 1.5s merge buffer expires OR on the
 *   backend `/api/incoming-question` safety layer so abandoned fragments are
 *   silently discarded (`action: "ignore"`).
 */
export function evaluateQuestionGate(
  rawText: string,
  options?: {
    profile?: QuestionFilterProfileContext;
    isFinalAfterWait?: boolean;
  }
): QuestionGateDecision {
  const cleanedText = normalizeSpaces(rawText);
  const isFinalAfterWait = Boolean(options?.isFinalAfterWait);
  const profile = options?.profile;

  if (!cleanedText) {
    return {
      action: "ignore",
      reason: "empty",
      cleanedText: "",
      meaningfulWordCount: 0,
      hasTrailingIncomplete: false,
      extraWaitMs: 0,
    };
  }

  const meaningfulWords = extractMeaningfulWords(cleanedText);
  const wordCount = meaningfulWords.length;
  const trailingIncomplete = hasTrailingIncompleteWord(cleanedText);

  // 1. Always discard fillers/mumbles ("okay", "yay", "hello", single letters like "K"),
  //    mic checks, greetings, and household off-topic talk
  if (
    isBackgroundNoiseFiller(cleanedText) ||
    isCasualBackgroundChatter(cleanedText) ||
    isOffTopicHouseholdQuestion(cleanedText, profile)
  ) {
    return {
      action: "ignore",
      reason: "casual_chatter",
      cleanedText,
      meaningfulWordCount: wordCount,
      hasTrailingIncomplete: trailingIncomplete,
      extraWaitMs: 0,
    };
  }

  // 2. Trailing incomplete word / mid-clause punctuation check ("Why do we use", "Difference between", "What is...")
  if (trailingIncomplete) {
    if (!isFinalAfterWait) {
      return {
        action: "wait_incomplete",
        reason: "trailing_incomplete",
        cleanedText,
        meaningfulWordCount: wordCount,
        hasTrailingIncomplete: true,
        extraWaitMs: INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS,
      };
    }
    return {
      action: "ignore",
      reason: "trailing_incomplete",
      cleanedText,
      meaningfulWordCount: wordCount,
      hasTrailingIncomplete: true,
      extraWaitMs: 0,
    };
  }

  // 3. Universal < 4 words Sentence Completeness Buffer (1.6 seconds):
  // Hold any short phrase under 4 words on the first pause so the speaker can finish
  // their sentence cleanly before triggering an answer.
  if (wordCount < 4) {
    if (!isFinalAfterWait) {
      return {
        action: "wait_incomplete",
        reason: "too_short",
        cleanedText,
        meaningfulWordCount: wordCount,
        hasTrailingIncomplete: false,
        extraWaitMs: INCOMPLETE_FRAGMENT_EXTRA_WAIT_MS,
      };
    }

    // After the 1.6s wait expires: reject fragmented chatter under 3 meaningful words
    // unless it is an explicit 2-word interview command (e.g. "Explain decorators", "Define EBITDA").
    if (wordCount < 3) {
      const isExplicitShortCommand =
        wordCount === 2 &&
        SHORT_COMMAND_STARTERS.test(cleanedText) &&
        meaningfulWords[1].length >= 2;
      if (isExplicitShortCommand) {
        return {
          action: "allow",
          reason: "valid_short_technical_command",
          cleanedText,
          meaningfulWordCount: wordCount,
          hasTrailingIncomplete: false,
          extraWaitMs: 0,
        };
      }
      return {
        action: "ignore",
        reason: "too_short",
        cleanedText,
        meaningfulWordCount: wordCount,
        hasTrailingIncomplete: false,
        extraWaitMs: 0,
      };
    }

    // Exactly 3 meaningful words after 1.6s wait: allow only if it carries real question/prompt intent
    const isExplicitComparison = /\S+\s+\b(?:vs\.?|versus)\b\s+\S+/i.test(cleanedText);
    const hasClearPromptIntent =
      cleanedText.includes("?") ||
      SHORT_COMMAND_STARTERS.test(cleanedText) ||
      isExplicitComparison ||
      QUESTION_OR_TASK_PATTERNS.some((p) => p.test(cleanedText)) ||
      containsTechnicalOrProfileTerm(meaningfulWords, profile);

    if (hasClearPromptIntent) {
      return {
        action: "allow",
        reason: "valid_question",
        cleanedText,
        meaningfulWordCount: wordCount,
        hasTrailingIncomplete: false,
        extraWaitMs: 0,
      };
    }

    return {
      action: "ignore",
      reason: "no_interview_intent",
      cleanedText,
      meaningfulWordCount: wordCount,
      hasTrailingIncomplete: false,
      extraWaitMs: 0,
    };
  }

  // 4. Universal >= 4 words interview question/prompt check (all domains worldwide)
  if (!hasInterviewQuestionIntent(cleanedText, profile)) {
    return {
      action: "ignore",
      reason: "no_interview_intent",
      cleanedText,
      meaningfulWordCount: wordCount,
      hasTrailingIncomplete: false,
      extraWaitMs: 0,
    };
  }

  return {
    action: "allow",
    reason: "valid_question",
    cleanedText,
    meaningfulWordCount: wordCount,
    hasTrailingIncomplete: false,
    extraWaitMs: 0,
  };
}

/**
 * Second-layer backend check for /api/incoming-question and /api/answer.
 * Returns `{ ignored: true, reason }` if the text is casual chatter, a fragment,
 * or not a genuine interview/technical/HR question.
 */
export function shouldBackendIgnoreTranscript(
  rawText: string,
  profile?: QuestionFilterProfileContext
): { ignored: boolean; reason: QuestionGateReason; decision: QuestionGateDecision } {
  const decision = evaluateQuestionGate(rawText, {
    profile,
    isFinalAfterWait: true,
  });
  return {
    ignored: decision.action !== "allow",
    reason: decision.reason,
    decision,
  };
}
