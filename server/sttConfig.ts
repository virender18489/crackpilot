import {
  DEEPGRAM_ENDPOINTING_MS,
  DEEPGRAM_UTTERANCE_END_MS,
} from "../src/lib/transcriptionPipeline.ts";
import { sanitizePhoneticQuestion } from "./phoneticSanitizer.ts";

export interface SttProfileContext {
  role?: string;
  skills?: string;
  resumeText?: string;
  jdText?: string;
}

export const TECH_KEYTERMS = [
  "var",
  "let",
  "const",
  "async",
  "defer",
  "asynchronous",
  "synchronous",
  "JavaScript",
  "TypeScript",
  "React",
  "React.js",
  "Next.js",
  "HTML",
  "CSS",
  "DOM",
  "Virtual DOM",
  "Real DOM",
  "useEffect",
  "useState",
  "useMemo",
  "useCallback",
  "useContext",
  "Redux",
  "webpack",
  "closure",
  "hoisting",
  "Promise",
  "CORS",
  "API",
  "REST API",
  "GraphQL",
  "Node.js",
  "SQL",
  "NoSQL",
  "JOIN",
  "indexing",
  "Microservices",
  "Docker",
  "Kubernetes",
] as const;

const ROLE_VOCAB_GROUPS: ReadonlyArray<{
  match: RegExp;
  isNonIt?: boolean;
  terms: readonly string[];
}> = [
  {
    match: /front[\s-]*end|\breact\b|\bnext(?:\.js|js)?\b|\bvue(?:\.js)?\b|\bangular\b|\bui\/ux\b|\bui\s+dev|\bweb\s+dev|\bjavascript\b|\btypescript\b/i,
    terms: [
      "var",
      "let",
      "const",
      "JavaScript",
      "TypeScript",
      "React",
      "async",
      "defer",
      "asynchronous",
      "synchronous",
      "closure",
      "hoisting",
      "event loop",
      "DOM",
      "Virtual DOM",
      "Real DOM",
      "useEffect",
      "useState",
      "useMemo",
      "useCallback",
      "useContext",
      "useRef",
      "Redux",
      "Zustand",
      "webpack",
      "Vite",
      "CORS",
      "hydration",
      "SSR",
      "CSR",
      "debounce",
      "throttle",
      "memoization",
      "Tailwind",
      "Flexbox",
      "Grid",
      "localStorage",
      "sessionStorage",
    ],
  },
  {
    match: /back[\s-]*end|full[\s-]*stack|\bnode(?:\.js|js)?\b|\bjava\b|\bspring(?:\s+boot)?\b|\bpython\b|\bdjango\b|\bfastapi\b|\bgolang\b|\brest\s+api\b|\bmicroservices?\b/i,
    terms: [
      "var",
      "let",
      "const",
      "API",
      "REST API",
      "GraphQL",
      "WebSocket",
      "SQL",
      "NoSQL",
      "JOIN",
      "indexing",
      "PostgreSQL",
      "MongoDB",
      "Redis",
      "Kafka",
      "Microservices",
      "Docker",
      "Kubernetes",
      "JWT",
      "OAuth",
      "CORS",
      "ACID",
      "sharding",
      "rate limiting",
      "caching",
      "middleware",
      "Express",
      "FastAPI",
      "Spring Boot",
    ],
  },
  {
    match: /data\s+scien|data\s+engineer|machine\s+learning|deep\s+learning|\bml\b|\bai\b|\bllms?\b|\bpytorch\b|\btensorflow\b|\bpyspark\b|\bspark\b|\betl\b|\bpython\b/i,
    terms: [
      "PySpark",
      "Pandas",
      "NumPy",
      "SQL",
      "NoSQL",
      "JOIN",
      "indexing",
      "ETL",
      "Airflow",
      "Snowflake",
      "Databricks",
      "BigQuery",
      "Kafka",
      "RAG",
      "embeddings",
      "vector database",
      "fine-tuning",
      "transformers",
    ],
  },
  {
    match: /\bdevops\b|\bsre\b|\bcloud\b|\baws\b|\bazure\b|\bgcp\b|\binfrastructure\b|\bkubernetes\b|\bdocker\b|\bterraform\b/i,
    terms: [
      "Kubernetes",
      "Docker",
      "Terraform",
      "CI/CD",
      "AWS",
      "EC2",
      "S3",
      "Lambda",
      "IAM",
      "VPC",
      "Nginx",
      "Prometheus",
      "Grafana",
      "Helm",
      "Jenkins",
      "GitHub Actions",
    ],
  },
  {
    match: /\bsap\b|\babap\b|\bhana\b|\bfiori\b/i,
    terms: [
      "ABAP",
      "IDoc",
      "BAPI",
      "S/4HANA",
      "Fiori",
      "OData",
      "CDS Views",
      "RAP",
      "ALV",
      "RFC",
      "BADI",
      "SAPUI5",
    ],
  },
  {
    match: /\bmobile\b|\bios\b|\bandroid\b|react\s+native|\bflutter\b|\bswift\b|\bkotlin\b/i,
    terms: [
      "React Native",
      "Flutter",
      "Dart",
      "Swift",
      "SwiftUI",
      "Kotlin",
      "Jetpack Compose",
      "iOS",
      "Android",
      "SQLite",
      "Firebase",
      "push notifications",
      "deep linking",
      "App Store",
      "Play Store",
    ],
  },
  {
    match: /system\s+design|distributed\s+systems|hld|lld|architect/i,
    terms: [
      "HLD",
      "LLD",
      "load balancer",
      "consistent hashing",
      "sharding",
      "CAP theorem",
      "eventual consistency",
      "Redis",
      "Kafka",
      "CDN",
      "rate limiter",
      "circuit breaker",
      "replication",
      "microservices",
      "idempotency",
    ],
  },
  {
    match: /servicenow|itsm|itom|flow\s+designer|cmdb|snow\b/i,
    terms: [
      "ServiceNow",
      "ITSM",
      "ITOM",
      "Flow Designer",
      "CMDB",
      "GlideRecord",
      "GlideAjax",
      "Business Rules",
      "Client Scripts",
      "Script Includes",
      "MID Server",
      "Update Sets",
      "ACL",
      "SLA",
      "Discovery",
      "Service Portal",
    ],
  },
  {
    match: /vlsi|systemverilog|uvm|rtl|asic|fpga|verification/i,
    terms: [
      "VLSI",
      "SystemVerilog",
      "UVM",
      "RTL",
      "ASIC",
      "FPGA",
      "Static Timing Analysis",
      "STA",
      "setup time",
      "hold time",
      "synthesis",
      "DFT",
      "Verilog",
      "testbench",
      "clock domain crossing",
      "CDC",
      "Lint",
      "floorplanning",
    ],
  },
  {
    match: /semiconductor|fabrication|wafer|eda\b|lithography|process\s+engineering/i,
    terms: [
      "Semiconductor",
      "wafer",
      "fabrication",
      "photolithography",
      "EUV",
      "EDA",
      "FinFET",
      "CMOS",
      "etching",
      "deposition",
      "CVD",
      "PVD",
      "CMP",
      "yield",
      "cleanroom",
      "metrology",
      "SPC",
      "defect density",
    ],
  },
  {
    match: /data\s+analytics|business\s+intelligence|power\s*bi|tableau|looker/i,
    terms: [
      "SQL",
      "Power BI",
      "DAX",
      "Power Query",
      "Tableau",
      "KPI",
      "ETL",
      "data modeling",
      "star schema",
      "snowflake schema",
      "JOIN",
      "window functions",
      "CTE",
      "cohort analysis",
      "dashboard",
    ],
  },
  {
    match: /engineering\s+manager|product\s+engineering\s+management|tech\s+lead/i,
    terms: [
      "Engineering Manager",
      "Tech Lead",
      "OKR",
      "roadmap",
      "RFC",
      "sprint velocity",
      "architecture review",
      "incident postmortem",
      "SLA",
      "SLO",
      "hiring",
      "mentorship",
      "stakeholder alignment",
      "tech debt",
    ],
  },
  {
    match: /hubspot|hubl|marketing\s+hub|sales\s+hub|revops/i,
    isNonIt: true,
    terms: [
      "HubSpot",
      "HubL",
      "Marketing Hub",
      "Sales Hub",
      "Service Hub",
      "CMS Hub",
      "CRM",
      "workflows",
      "lead scoring",
      "attribution",
      "RevOps",
      "pipeline",
      "lifecycle stages",
      "webhooks",
      "sequences",
    ],
  },
  {
    match: /oracle\s+fusion|fusion\s+finance|general\s+ledger|subledger|otbi|fbdi|\berp\b/i,
    isNonIt: true,
    terms: [
      "Oracle Fusion",
      "ERP",
      "General Ledger",
      "GL",
      "Accounts Payable",
      "AP",
      "Accounts Receivable",
      "AR",
      "Fixed Assets",
      "FA",
      "Cash Management",
      "Subledger Accounting",
      "SLA",
      "FBDI",
      "OTBI",
      "BI Publisher",
      "Procure to Pay",
      "Order to Cash",
      "Chart of Accounts",
      "Intercompany",
    ],
  },
  {
    match: /primavera|planning\s*&\s*schedule|schedule\s+engineering|ms\s+project|project\s+controls|wbs/i,
    isNonIt: true,
    terms: [
      "Primavera P6",
      "MS Project",
      "Project Controls",
      "WBS",
      "Critical Path",
      "CPM",
      "Earned Value",
      "EVM",
      "SPI",
      "CPI",
      "baseline",
      "float",
      "S-curve",
      "resource leveling",
      "delay analysis",
      "Gantt chart",
      "lookahead schedule",
      "milestone",
    ],
  },
  {
    match: /\bbpo\b|teleperformance|voice\/non-voice|customer\s+experience|call\s+center|technical\s*&\s*customer\s+support/i,
    isNonIt: true,
    terms: [
      "Teleperformance",
      "BPO",
      "CSAT",
      "NPS",
      "AHT",
      "FCR",
      "SLA",
      "escalation",
      "voice support",
      "non-voice",
      "ticket triage",
      "de-escalation",
      "QA audit",
      "CRM",
      "Zendesk",
      "Salesforce",
      "adherence",
      "shrinkage",
    ],
  },
  {
    match: /\bkpo\b|knowledge\s+process|market\s+research|legal\s+analytics|equity\s+research/i,
    isNonIt: true,
    terms: [
      "KPO",
      "Market Research",
      "Financial Analytics",
      "Legal Analytics",
      "Due Diligence",
      "Equity Research",
      "Valuation",
      "DCF",
      "Benchmarking",
      "Competitive Intelligence",
      "Primary Research",
      "Secondary Research",
      "Contract Review",
      "SLA",
      "Data Synthesis",
    ],
  },
  {
    match: /general\s+interview|cross-domain|aptitude|leadership\s*&\s*communication/i,
    isNonIt: true,
    terms: [
      "STAR method",
      "leadership",
      "communication",
      "stakeholder management",
      "conflict resolution",
      "problem solving",
      "prioritization",
      "teamwork",
      "time management",
      "ownership",
      "adaptability",
    ],
  },
  // Non-IT Domain Vocab Groups
  {
    match: /finance|financial|accountant|accounting|audit|tax|banking|investment|cfa|cpa|bookkeep|treasury|fp&a|business\s+analyst/i,
    isNonIt: true,
    terms: [
      "EBITDA",
      "gross profit",
      "net profit",
      "operating margin",
      "P&L",
      "balance sheet",
      "cash flow",
      "KYC",
      "AML",
      "ledger",
      "reconciliation",
      "accrual",
      "ROI",
      "COGS",
      "amortization",
      "depreciation",
      "working capital",
      "accounts payable",
      "accounts receivable",
      "GAAP",
      "IFRS",
      "audit",
      "variance analysis",
      "compliance",
    ],
  },
  {
    match: /sales|account\s+executive|business\s+development|bdr|sdr|crm|revenue|inside\s+sales|enterprise\s+sales/i,
    isNonIt: true,
    terms: [
      "CRM",
      "Salesforce",
      "HubSpot",
      "SaaS",
      "ARR",
      "MRR",
      "CAC",
      "LTV",
      "churn",
      "cold calling",
      "pipeline",
      "quota",
      "B2B",
      "B2C",
      "discovery call",
      "upselling",
      "cross-selling",
      "objection handling",
      "MEDDIC",
      "conversion rate",
      "renewal",
      "lead qualification",
    ],
  },
  {
    match: /customer\s+support|customer\s+success|client\s+service|call\s+center|help\s+desk|account\s+manager|service\s+desk/i,
    isNonIt: true,
    terms: [
      "SLA",
      "CSAT",
      "NPS",
      "escalation",
      "retention",
      "onboarding",
      "renewal",
      "churn",
      "CRM",
      "Zendesk",
      "Freshdesk",
      "ticket triage",
      "first response time",
      "root cause",
      "de-escalation",
      "customer advocacy",
      "QBR",
    ],
  },
  {
    match: /\bhr\b|human\s+resources|recruiter|recruiting|talent\s+acquisition|people\s+ops|hrbp|payroll/i,
    isNonIt: true,
    terms: [
      "KPI",
      "OKR",
      "ATS",
      "onboarding",
      "attrition",
      "retention",
      "compensation",
      "benefits",
      "DEI",
      "PIP",
      "employee relations",
      "performance review",
      "talent pipeline",
      "employer branding",
      "compliance",
      "succession planning",
    ],
  },
  {
    match: /operations|supply\s+chain|procurement|logistics|inventory|warehouse|manufacturing|project\s+manager|program\s+manager|product\s+manager|\berp\b/i,
    isNonIt: true,
    terms: [
      "supply chain",
      "procurement",
      "inventory",
      "logistics",
      "ERP",
      "KPI",
      "OKR",
      "SLA",
      "SOP",
      "SKU",
      "Six Sigma",
      "Lean",
      "Kanban",
      "Agile",
      "Scrum",
      "forecasting",
      "lead time",
      "vendor management",
      "bottleneck",
      "roadmap",
      "stakeholder",
    ],
  },
  {
    match: /healthcare|clinical|nurse|nursing|medical|pharma|hospital|patient/i,
    isNonIt: true,
    terms: [
      "HIPAA",
      "EHR",
      "EMR",
      "FDA",
      "clinical trial",
      "triage",
      "ICD-10",
      "patient care",
      "compliance",
      "pharmacovigilance",
      "protocol",
      "care coordination",
    ],
  },
  {
    match: /marketing|seo|brand|digital\s+marketing|growth|content|demand\s+gen|performance\s+marketing/i,
    isNonIt: true,
    terms: [
      "SEO",
      "SEM",
      "CTR",
      "CPC",
      "CPM",
      "ROAS",
      "ROI",
      "CAC",
      "LTV",
      "conversion rate",
      "attribution",
      "funnel",
      "A/B testing",
      "brand positioning",
      "CRM",
      "retention",
    ],
  },
];

const KNOWN_DOMAIN_DICTIONARY = new Set([
  // IT & Engineering terms
  "react", "reactjs", "nextjs", "vue", "angular", "svelte", "javascript", "typescript",
  "html", "css", "scss", "sass", "tailwind", "bootstrap", "redux", "zustand", "mobx",
  "webpack", "vite", "babel", "eslint", "jest", "cypress", "playwright", "vitest",
  "storybook", "graphql", "apollo", "axios", "fetch", "websocket", "websockets",
  "nodejs", "express", "nestjs", "fastify", "python", "django", "flask", "fastapi",
  "java", "spring", "springboot", "hibernate", "golang", "rust", "csharp", "dotnet",
  "sql", "mysql", "postgresql", "postgres", "mongodb", "mongoose", "redis", "prisma",
  "drizzle", "sequelize", "typeorm", "sqlite", "elasticsearch", "kafka", "rabbitmq",
  "docker", "kubernetes", "terraform", "ansible", "jenkins", "nginx", "aws", "azure",
  "gcp", "firebase", "supabase", "vercel", "netlify", "cloudflare", "stripe", "oauth",
  "jwt", "cors", "csrf", "xss", "microservices", "monorepo", "turborepo", "nx",
  "async", "defer", "asynchronous", "synchronous", "closure", "closures", "hoisting",
  "prototype", "promises", "promise", "useeffect", "usestate", "usememo", "usecallback",
  "usecontext", "useref", "virtualdom", "hydration", "memoization", "debounce", "throttle",
  "indexing", "sharding", "partitioning", "replication", "caching", "pagination",
  "pyspark", "pandas", "numpy", "airflow", "snowflake", "databricks", "bigquery",
  "abap", "idoc", "bapi", "odata", "fiori", "sapui5", "pytorch", "tensorflow", "flutter",
  "kotlin", "swift", "swiftui", "servicenow", "itsm", "itom", "cmdb", "gliderecord",
  "vlsi", "systemverilog", "verilog", "uvm", "rtl", "asic", "fpga", "semiconductor",
  "wafer", "lithography", "finfet", "cmos", "tableau", "dax", "powerbi",
  // Non-IT, Business, Finance, HR, Sales, BPO, KPO, Planning, Healthcare terms
  "ebitda", "gaap", "ifrs", "ledger", "reconciliation", "accrual", "amortization",
  "depreciation", "valuation", "taxation", "audit", "compliance", "treasury", "oracle",
  "fusion", "subledger", "fbdi", "otbi", "primavera", "gantt", "baseline", "wbs",
  "milestone", "hubspot", "hubl", "salesforce", "zendesk", "freshdesk", "revops",
  "pipeline", "quota", "meddic", "upselling", "churn", "retention", "teleperformance",
  "bpo", "kpo", "csat", "nps", "aht", "fcr", "sla", "escalation", "onboarding",
  "attrition", "payroll", "recruiting", "sourcing", "workday", "greenhouse",
  "hipaa", "ehr", "emr", "triage", "pharmacology", "clinical", "procurement",
  "logistics", "inventory", "kanban", "scrum", "agile", "benchmarking", "research",
]);

const ACRONYM_IGNORE = new Set([
  "THE", "AND", "FOR", "WITH", "FROM", "THAT", "THIS", "YOUR", "HAVE", "WILL",
  "ARE", "WAS", "WERE", "NOT", "BUT", "ALL", "CAN", "HER", "HIS", "OUR", "OUT",
  "USE", "NEW", "NOW", "ONE", "TWO", "WHO", "WHY", "HOW", "INC", "LLC", "LTD",
  "USA", "IND", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP",
  "OCT", "NOV", "DEC", "PDF", "DOC", "TXT", "GPA", "DOB", "CTC", "LPA",
]);

function cleanCandidateTerm(raw: string): string {
  return raw
    .replace(/^[^a-zA-Z0-9#+]+|[^a-zA-Z0-9#+./-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTechnicalTermsFromDocument(docText: string, maxExtracted = 28): string[] {
  const text = (docText || "").slice(0, 6000);
  if (!text.trim()) return [];

  const found: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    const cleaned = cleanCandidateTerm(term);
    if (!cleaned || cleaned.length < 2 || cleaned.length > 28) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(cleaned);
  };

  // 1. Dotted/slashed/special multi-word domain tokens (IT & Non-IT)
  const specialMatches = text.match(
    /\b(?:[A-Za-z][A-Za-z0-9]*\.[jJ][sS]|[A-Z]{2,5}\/[A-Z0-9]{2,6}|C\+\+|C#|S\/4HANA|REST\s+API|Virtual\s+DOM|Real\s+DOM|React\s+Native|Spring\s+Boot|Tailwind\s+CSS|GitHub\s+Actions|Google\s+Cloud|Power\s+BI|Oracle\s+Fusion|Primavera\s+P6|MS\s+Project|Flow\s+Designer|Earned\s+Value|Critical\s+Path|General\s+Ledger|Accounts\s+Payable|Accounts\s+Receivable|Fixed\s+Assets|Cash\s+Management|Market\s+Research|Due\s+Diligence|STAR\s+Method)\b/gi
  );
  if (specialMatches) {
    for (const m of specialMatches) {
      add(m);
      if (found.length >= maxExtracted) return found;
    }
  }

  // 2. CamelCase / PascalCase identifiers (useEffect, TypeScript, GraphQL, ServiceNow, HubSpot, SystemVerilog)
  const camelMatches = text.match(
    /\b(?:use[A-Z][a-zA-Z0-9]+|[A-Z][a-z]+[A-Z][a-zA-Z0-9]+|[a-z]+[A-Z][a-zA-Z0-9]+)\b/g
  );
  if (camelMatches) {
    for (const m of camelMatches) {
      add(m);
      if (found.length >= maxExtracted) return found;
    }
  }

  // 3. Domain acronyms (SQL, ERP, GL, AP, AR, WBS, EVM, ITSM, CMDB, UVM, RTL, ASIC, FPGA, BPO, KPO, CSAT, AHT, EBITDA, KYC, HIPAA)
  const acronymMatches = text.match(/\b[A-Z]{2,6}\b/g);
  if (acronymMatches) {
    for (const m of acronymMatches) {
      if (!ACRONYM_IGNORE.has(m)) {
        add(m);
        if (found.length >= maxExtracted) return found;
      }
    }
  }

  // 4. Dictionary IT & Non-IT domain terms mentioned anywhere in Resume or JD
  const words = text.split(/[^a-zA-Z0-9.+#/-]+/);
  for (const rawWord of words) {
    const cleaned = cleanCandidateTerm(rawWord);
    if (!cleaned) continue;
    if (KNOWN_DOMAIN_DICTIONARY.has(cleaned.toLowerCase())) {
      add(cleaned);
      if (found.length >= maxExtracted) return found;
    }
  }

  return found;
}

/**
 * Dynamically builds a prioritized, deduplicated list of technical keyterms from:
 * 1. Candidate Target Profile (Role + Core Skills)
 * 2. Role-matched core interview terms (async, defer, closure, hoisting, Virtual DOM, SQL, JOIN, etc.)
 * 3. Technical nouns, frameworks, acronyms, and project terms from uploaded Resume & JD
 */
export function extractDynamicTechKeyterms(
  profile?: SttProfileContext,
  maxTerms = 65
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const pushTerm = (raw: string) => {
    if (result.length >= maxTerms) return;
    const cleaned = cleanCandidateTerm(raw);
    if (!cleaned || cleaned.length < 2 || cleaned.length > 32) return;
    // Deepgram keyterm works best on 1-3 word phrases
    if (cleaned.split(/\s+/).length > 3) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  // 1. User's explicit Core Skills (highest priority)
  if (profile?.skills) {
    for (const part of profile.skills.split(/[,;/|\n]+/)) {
      pushTerm(part);
    }
  }

  // 2. User's Target Role keywords (e.g., "Frontend Development (React, Next.js, Vue, Web)")
  if (profile?.role) {
    const roleFragments = profile.role.split(/[(),/|&+-]+/);
    for (const frag of roleFragments) {
      const cleaned = cleanCandidateTerm(frag);
      if (!cleaned) continue;
      if (cleaned.split(/\s+/).length <= 3) {
        pushTerm(cleaned);
      }
    }
  }

  // 3. Resume & JD extracted technical nouns/frameworks/project terms (prioritized alongside user's profile)
  if (profile?.resumeText) {
    for (const term of extractTechnicalTermsFromDocument(profile.resumeText, 16)) {
      pushTerm(term);
    }
  }
  if (profile?.jdText) {
    for (const term of extractTechnicalTermsFromDocument(profile.jdText, 16)) {
      pushTerm(term);
    }
  }

  // 4. Role-matched interview core terms (IT & Non-IT domain-aware)
  const combinedRoleText = `${profile?.role || ""} ${profile?.skills || ""}`.trim();
  let matchedAnyGroup = false;
  let matchedItGroup = false;
  let matchedNonItGroup = false;
  for (const group of ROLE_VOCAB_GROUPS) {
    if (combinedRoleText && group.match.test(combinedRoleText)) {
      matchedAnyGroup = true;
      if (group.isNonIt) {
        matchedNonItGroup = true;
      } else {
        matchedItGroup = true;
      }
      for (const term of group.terms) {
        pushTerm(term);
      }
    }
  }

  // 5. Append IT baseline keyterms ONLY when the profile is IT or unmatched (never flood Non-IT profiles with React/Docker)
  const isPureNonItProfile = matchedNonItGroup && !matchedItGroup;
  if (!isPureNonItProfile) {
    for (const term of ["Next.js", "Node.js", "React.js", "JavaScript", "API", "QA"]) {
      pushTerm(term);
    }
    for (const term of TECH_KEYTERMS) {
      pushTerm(term);
    }

    if (!matchedAnyGroup) {
      for (const term of ROLE_VOCAB_GROUPS[0].terms) {
        pushTerm(term);
      }
    }
  }

  return result;
}

export function buildDynamicWhisperPrompt(profile?: SttProfileContext): string {
  const terms = extractDynamicTechKeyterms(profile, 45);
  const roleLabel = profile?.role?.trim()
    ? ` for ${profile.role.trim()}`
    : "";
  return `Live job interview${roleLabel} in English. Key vocabulary: ${terms.join(", ")}.`;
}

export const GROQ_WHISPER_TECH_PROMPT = buildDynamicWhisperPrompt();

function getFileExtension(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "mp4";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  return "webm";
}

const PRIORITY_IT_KEYWORD_BOOSTS: ReadonlyArray<readonly [string, number]> = [
  ["Python", 4],
  ["Node.js", 4],
  ["Next.js", 4],
  ["React.js", 4],
  ["Cybersecurity", 4],
  ["JavaScript", 4],
  ["TypeScript", 4],
  ["API", 4],
  ["SQL", 3],
  ["Docker", 3],
  ["AWS", 3],
];

function isPureNonItSttProfile(profile?: SttProfileContext): boolean {
  const combined = `${profile?.role || ""} ${profile?.skills || ""}`.trim();
  if (!combined) return false;
  let matchedIt = false;
  let matchedNonIt = false;
  for (const group of ROLE_VOCAB_GROUPS) {
    if (group.match.test(combined)) {
      if (group.isNonIt) matchedNonIt = true;
      else matchedIt = true;
    }
  }
  return matchedNonIt && !matchedIt;
}

function appendDeepgramNova2Keywords(
  params: URLSearchParams,
  profile?: SttProfileContext
): void {
  const seen = new Set<string>();
  const profileTerms = extractDynamicTechKeyterms(profile, 60);

  // Dynamically prioritize the active Target Role, Core Skills, and Resume keywords FIRST
  // (both IT and Non-IT domains get top boost weight instead of hardcoded JS defaults).
  for (let i = 0; i < profileTerms.length; i++) {
    const term = profileTerms[i];
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const boost = i < 15 ? 4 : 3;
    params.append("keywords", `${term}:${boost}`);
  }

  // Only append generic IT fallback keywords when profile is IT or unspecified (never Non-IT)
  if (!isPureNonItSttProfile(profile)) {
    for (const [term, boost] of PRIORITY_IT_KEYWORD_BOOSTS) {
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      params.append("keywords", `${term}:${boost}`);
    }
  }
}

export function buildDeepgramListenUrl(
  langCode: "en-IN" | "en" = "en-IN",
  includeKeyterms = true,
  profile?: SttProfileContext
): string {
  const params = new URLSearchParams();
  params.set("model", "nova-2");
  params.set("language", langCode);
  params.set("smart_format", "true");
  params.set("punctuate", "true");
  if (includeKeyterms) {
    appendDeepgramNova2Keywords(params, profile);
  }
  return `https://api.deepgram.com/v1/listen?${params.toString()}`;
}

export function buildDeepgramLiveWsUrl(
  langCode: "en-IN" | "en" = "en-IN",
  includeKeyterms = true,
  profile?: SttProfileContext
): string {
  const params = new URLSearchParams();
  params.set("model", "nova-2");
  params.set("language", langCode);
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("channels", "1");
  params.set("smart_format", "true");
  params.set("punctuate", "true");
  params.set("interim_results", "true");
  params.set("vad_events", "true");
  params.set("endpointing", String(DEEPGRAM_ENDPOINTING_MS));
  params.set("utterance_end_ms", String(DEEPGRAM_UTTERANCE_END_MS));
  if (includeKeyterms) {
    appendDeepgramNova2Keywords(params, profile);
  }
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

const deepgramGrantUnsupportedUntil = new Map<string, number>();

/**
 * Mints a short-lived Deepgram temporary JWT (60s TTL) via /v1/auth/grant so browser/Electron
 * clients can stream continuous 16kHz PCM directly to wss://api.deepgram.com/v1/listen
 * without ever exposing the permanent DEEPGRAM_API_KEY.
 * Caches unsupported grant scope (401/403) so proxy mode resolves in <1ms instead of 1.8s.
 */
export async function requestDeepgramShortLivedToken(
  apiKey: string,
  ttlSeconds = 60
): Promise<{ accessToken: string; expiresIn: number } | null> {
  const keyFp = `${apiKey.slice(0, 8)}:${apiKey.length}`;
  if ((deepgramGrantUnsupportedUntil.get(keyFp) || 0) > Date.now()) {
    return null;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const resp = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({ ttl_seconds: ttlSeconds }),
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
        deepgramGrantUnsupportedUntil.set(keyFp, Date.now() + 60 * 60 * 1000);
      }
      return null;
    }
    const payload = (await resp.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (payload.access_token && typeof payload.access_token === "string") {
      return {
        accessToken: payload.access_token,
        expiresIn: Number(payload.expires_in) || ttlSeconds,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strictly English-locked Deepgram Nova-3 transcription with dynamic profile keyterm boosting.
 * Tries en-IN + keyterms first, automatically falling back to en + keyterms (never auto-detect).
 */
export async function transcribeWithDeepgramEnglish(
  audioBuffer: Buffer,
  mimeType: string,
  apiKey: string,
  profile?: SttProfileContext
): Promise<{ text: string; language: string }> {
  const attempts: Array<{ lang: "en-IN" | "en"; keyterms: boolean }> = [
    { lang: "en-IN", keyterms: true },
    { lang: "en", keyterms: true },
    { lang: "en", keyterms: false },
  ];

  let lastErr: Error = new Error("Deepgram Nova-3 transcription failed.");

  for (const attempt of attempts) {
    const dgUrl = buildDeepgramListenUrl(attempt.lang, attempt.keyterms, profile);
    const dgRes = await fetch(dgUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": mimeType,
      },
      body: new Uint8Array(audioBuffer),
    });

    if (dgRes.ok) {
      const dgJson = (await dgRes.json()) as {
        results?: {
          channels?: Array<{
            alternatives?: Array<{ transcript?: string }>;
          }>;
        };
      };
      const rawText = (
        dgJson.results?.channels?.[0]?.alternatives?.[0]?.transcript || ""
      ).trim();
      return {
        text: sanitizePhoneticQuestion(rawText, profile),
        language: attempt.lang,
      };
    }

    const errBody = await dgRes.text().catch(() => "");
    lastErr = new Error(
      `Deepgram Nova-3 error (${dgRes.status}): ${errBody.slice(0, 180)}`
    );

    if (dgRes.status !== 400) {
      throw lastErr;
    }
  }

  throw lastErr;
}

/**
 * Strictly English-locked Groq Whisper transcription with dynamic profile technical vocabulary prompt.
 */
export async function transcribeWithGroqWhisperEnglish(
  audioBuffer: Buffer,
  mimeType: string,
  apiKey: string,
  profile?: SttProfileContext
): Promise<string> {
  const ext = getFileExtension(mimeType);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(audioBuffer)], { type: mimeType }),
    `utterance.${ext}`
  );
  form.append("model", "whisper-large-v3-turbo");
  form.append("language", "en");
  form.append("prompt", buildDynamicWhisperPrompt(profile));
  form.append("response_format", "json");
  form.append("temperature", "0");

  const groqRes = await fetch(
    "https://api.groq.com/openai/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    }
  );

  if (!groqRes.ok) {
    const errBody = await groqRes.text().catch(() => "");
    throw new Error(
      `Groq Whisper error (${groqRes.status}): ${errBody.slice(0, 180)}`
    );
  }

  const groqJson = (await groqRes.json()) as { text?: string };
  return sanitizePhoneticQuestion(groqJson.text || "", profile);
}
