import type { AnswerStyle, ProgrammingLanguage } from "../types";

export const CUSTOM_ROLE_OPTION = "Other / Custom Specialization" as const;

export const TARGET_JOB_ROLES = [
  "Software Engineering & Algorithms (DSA / LeetCode)",
  "Frontend Development (React, Next.js, Vue, Web)",
  "Backend Engineering (Node.js, Java, Python, Go, C#)",
  "Full Stack Web Development (MERN, MEAN, Java Fullstack)",
  "System Design & Distributed Architecture (HLD / LLD)",
  "Data Science & Machine Learning (AI, LLMs, GenAI)",
  "Data Engineering & Big Data (Spark, Kafka, SQL, ETL)",
  "SAP ERP & Enterprise Systems (SAP S/4HANA, ABAP, FICO, MM, BASIS)",
  "DevOps, SRE & Cloud Infrastructure (AWS, Azure, K8s)",
  "Mobile App Development (React Native, Flutter, iOS, Android)",
  "QA, Test Automation & SDET (Selenium, Cypress, Playwright)",
  "Cybersecurity, InfoSec & Ethical Hacking",
  "Database Administration & Architecture (Postgres, Mongo, SQL)",
  "Industrial Automation, Robotics & PLC Programming",
  "Electrical, Electronics & Embedded Systems (VLSI, IoT, C/C++)",
  "Healthcare, Medicine & Clinical Practice (Doctor / Physician)",
  "Pharmacy, Clinical Research & Biotechnology",
  "Product Management & Tech Strategy (PRD, Metrics)",
  "Project & Program Management (Agile, Scrum, PMP)",
  "Business Analysis & BI (SQL, Tableau, PowerBI)",
  "UI/UX & Product Design (Figma, Design Systems)",
  "Blockchain & Web3 Engineering (Solidity, Smart Contracts)",
  "Game Development & 3D Graphics (Unity, Unreal Engine)",
  "Finance, Accounting & Investment Banking (Financial Modeling)",
  "Sales, Business Development & Tech Sales (B2B SaaS)",
  "Digital Marketing, SEO & Growth (Performance Marketing)",
  "HR Screening, Talent Acquisition & Behavioral STAR",
  "Customer Support, Operations & Technical Support",
  "Mechanical Engineering, CAD & Manufacturing (SolidWorks)",
  "Civil, Structural & Architectural Engineering",
  CUSTOM_ROLE_OPTION,
] as const;

export const EXPERIENCE_LEVELS = [
  "Fresher (0-1 Years)",
  "Junior (1-3 Years)",
  "Mid-Level (3-5 Years)",
  "Senior (5-8 Years)",
  "Principal/Staff (8+ Years)",
] as const;

export const ANSWER_STYLES: readonly AnswerStyle[] = [
  "Point-to-Point (Direct Human Answer)",
  "Detailed Explanation (In-Depth Human Answer)",
] as const;

export const DEFAULT_ANSWER_STYLE: AnswerStyle =
  "Point-to-Point (Direct Human Answer)";

export const PROGRAMMING_LANGUAGES: readonly ProgrammingLanguage[] = [
  "Python",
  "Java",
  "C++",
  "JavaScript",
  "TypeScript",
  "Go",
  "C#",
  "Rust",
] as const;

export function normalizeAnswerStyle(raw?: string): AnswerStyle {
  if (raw === "Detailed Explanation (In-Depth Human Answer)") {
    return "Detailed Explanation (In-Depth Human Answer)";
  }
  return "Point-to-Point (Direct Human Answer)";
}

export function normalizeProgrammingLanguage(raw?: string): ProgrammingLanguage {
  if (
    raw &&
    (PROGRAMMING_LANGUAGES as readonly string[]).includes(raw)
  ) {
    return raw as ProgrammingLanguage;
  }
  return "Python";
}

/**
 * Comprehensive role-to-skills mapping for ALL 31 Target Role specializations.
 * Zero hardcoded React/Next.js bleed into unrelated roles.
 */
export const ROLE_SKILLS_MAP: Record<string, readonly string[]> = {
  "Software Engineering & Algorithms (DSA / LeetCode)": [
    "Data Structures",
    "Algorithms",
    "Dynamic Programming",
    "Graphs & Trees",
    "Sliding Window",
    "Two Pointers",
    "Binary Search",
    "Heaps & Priority Queues",
    "Backtracking",
    "Time & Space Complexity",
    "Object-Oriented Design",
    "Concurrency & Multithreading",
  ],
  "Frontend Development (React, Next.js, Vue, Web)": [
    "React",
    "TypeScript",
    "Next.js",
    "JavaScript (ES6+)",
    "Tailwind CSS",
    "HTML5 / CSS3",
    "Redux Toolkit",
    "Vue.js",
    "REST APIs",
    "GraphQL",
    "Web Accessibility (a11y)",
    "Performance Optimization",
  ],
  "Backend Engineering (Node.js, Java, Python, Go, C#)": [
    "Node.js",
    "Python",
    "Java",
    "Spring Boot",
    "Go",
    "C# / .NET",
    "PostgreSQL",
    "MongoDB",
    "Redis",
    "Microservices",
    "Docker",
    "REST & gRPC",
  ],
  "Full Stack Web Development (MERN, MEAN, Java Fullstack)": [
    "React",
    "Node.js",
    "Express.js",
    "TypeScript",
    "Next.js",
    "MongoDB",
    "PostgreSQL",
    "Java Spring Boot",
    "Angular",
    "JWT & OAuth2",
    "Docker",
    "CI/CD Pipelines",
  ],
  "System Design & Distributed Architecture (HLD / LLD)": [
    "High-Level Design (HLD)",
    "Low-Level Design (LLD)",
    "Load Balancing",
    "Database Sharding",
    "Caching (Redis / CDN)",
    "Message Queues (Kafka)",
    "Microservices Patterns",
    "CAP Theorem",
    "Rate Limiting",
    "Event-Driven Architecture",
    "Consistent Hashing",
    "Observability & Tracing",
  ],
  "Data Science & Machine Learning (AI, LLMs, GenAI)": [
    "Python",
    "PyTorch",
    "TensorFlow",
    "Scikit-Learn",
    "LLMs & RAG",
    "Prompt Engineering",
    "NLP & Transformers",
    "Pandas & NumPy",
    "Feature Engineering",
    "Statistics & Probability",
    "MLOps & Model Serving",
    "Vector Databases",
  ],
  "Data Engineering & Big Data (Spark, Kafka, SQL, ETL)": [
    "Apache Spark",
    "Apache Kafka",
    "SQL",
    "ETL Pipelines",
    "Python",
    "Apache Airflow",
    "Snowflake",
    "Databricks",
    "AWS Glue",
    "BigQuery",
    "Data Warehousing",
    "dbt",
  ],
  "SAP ERP & Enterprise Systems (SAP S/4HANA, ABAP, FICO, MM, BASIS)": [
    "SAP S/4HANA",
    "ABAP",
    "SAP FICO",
    "SAP MM",
    "SAP SD",
    "SAP BASIS",
    "SAP BTP",
    "SAP Fiori / UI5",
    "IDocs / BAPI",
    "SAP BW/4HANA",
    "OData Services",
    "SAP HANA SQL",
  ],
  "DevOps, SRE & Cloud Infrastructure (AWS, Azure, K8s)": [
    "AWS",
    "Azure",
    "Kubernetes (K8s)",
    "Docker",
    "Terraform",
    "CI/CD (GitHub Actions / Jenkins)",
    "Linux Administration",
    "Prometheus & Grafana",
    "Ansible",
    "Helm Charts",
    "Networking & DNS",
    "Incident Response & SLOs",
  ],
  "Mobile App Development (React Native, Flutter, iOS, Android)": [
    "React Native",
    "Flutter & Dart",
    "Swift / SwiftUI",
    "Kotlin / Jetpack Compose",
    "iOS SDK",
    "Android SDK",
    "State Management",
    "Offline Storage & SQLite",
    "Push Notifications",
    "REST & GraphQL",
    "App Store / Play Store Release",
    "Mobile Performance Profiling",
  ],
  "QA, Test Automation & SDET (Selenium, Cypress, Playwright)": [
    "Selenium WebDriver",
    "Playwright",
    "Cypress",
    "API Testing (Postman / RestAssured)",
    "Appium",
    "TestNG / JUnit",
    "Performance Testing (JMeter / k6)",
    "CI/CD Test Integration",
    "SQL Verification",
    "BDD / Cucumber",
    "Defect Lifecycle & Jira",
    "Regression & Smoke Testing",
  ],
  "Cybersecurity, InfoSec & Ethical Hacking": [
    "Network Security",
    "OWASP Top 10",
    "Penetration Testing",
    "SIEM (Splunk / Sentinel)",
    "SOC Operations",
    "IAM & Zero Trust",
    "Cloud Security (AWS / Azure)",
    "Vulnerability Assessment",
    "Cryptography & PKI",
    "Incident Response",
    "Burp Suite & Wireshark",
    "ISO 27001 / SOC2 Compliance",
  ],
  "Database Administration & Architecture (Postgres, Mongo, SQL)": [
    "PostgreSQL",
    "MySQL",
    "Oracle DBA",
    "SQL Server (T-SQL)",
    "MongoDB",
    "Query Optimization & Indexing",
    "Backup & Disaster Recovery",
    "High Availability & Replication",
    "Data Modeling & Normalization",
    "Partitioning & Sharding",
    "Database Security & Auditing",
    "Migration & Schema Evolution",
  ],
  "Industrial Automation, Robotics & PLC Programming": [
    "PLC Programming (Ladder Logic)",
    "Siemens TIA Portal",
    "Allen-Bradley / Rockwell",
    "SCADA Systems",
    "HMI Design",
    "Modbus / Profinet / OPC-UA",
    "ROS / Robotics Kinematics",
    "PID Control Loops",
    "Servo & VFD Drives",
    "Industrial Safety (SIL / E-Stop)",
    "Electrical Schematics",
    "Factory Commissioning",
  ],
  "Electrical, Electronics & Embedded Systems (VLSI, IoT, C/C++)": [
    "Embedded C / C++",
    "RTOS (FreeRTOS)",
    "ARM Cortex-M / STM32",
    "Verilog / SystemVerilog",
    "VLSI Physical Design & RTL",
    "FPGA & Vivado",
    "PCB Design (Altium / KiCad)",
    "SPI / I2C / UART / CAN",
    "IoT & MQTT",
    "Signal Processing",
    "Oscilloscope & Logic Analyzer",
    "Power Electronics",
  ],
  "Healthcare, Medicine & Clinical Practice (Doctor / Physician)": [
    "Clinical Diagnosis",
    "Patient Assessment & Triage",
    "Evidence-Based Medicine",
    "Internal Medicine",
    "Emergency & Critical Care",
    "Pharmacology & Prescribing",
    "EHR / EMR Documentation",
    "Diagnostic Imaging & Lab Interpretation",
    "HIPAA & Patient Privacy",
    "Differential Diagnosis",
    "Bedside Communication",
    "Multidisciplinary Care Coordination",
  ],
  "Pharmacy, Clinical Research & Biotechnology": [
    "Clinical Trials (Phase I–IV)",
    "Good Clinical Practice (ICH-GCP)",
    "Pharmacovigilance & Drug Safety",
    "Regulatory Affairs (FDA / EMA)",
    "Pharmacology & Toxicology",
    "Biostatistics",
    "Molecular Biology & PCR",
    "GMP / Quality Assurance",
    "Formulation & Stability",
    "Medical Writing",
    "Clinical Data Management (EDC)",
    "Bioinformatics",
  ],
  "Product Management & Tech Strategy (PRD, Metrics)": [
    "Product Strategy & Roadmapping",
    "PRDs & User Stories",
    "North Star Metrics & KPIs",
    "A/B Testing & Experimentation",
    "User Research & Discovery",
    "Prioritization (RICE / MoSCoW)",
    "Go-To-Market (GTM) Launch",
    "Funnel & Retention Analytics",
    "Stakeholder Alignment",
    "Competitive Analysis",
    "Pricing & Monetization",
    "Agile / Sprint Planning",
  ],
  "Project & Program Management (Agile, Scrum, PMP)": [
    "Agile & Scrum",
    "PMP / PMBOK",
    "Risk & Dependency Management",
    "Sprint & Release Planning",
    "Jira & Confluence",
    "Stakeholder Communication",
    "Resource & Budget Tracking",
    "Critical Path Method (CPM)",
    "Kanban & Lean Delivery",
    "Change Management",
    "Executive Status Reporting",
    "Cross-Functional Delivery",
  ],
  "Business Analysis & BI (SQL, Tableau, PowerBI)": [
    "SQL",
    "Power BI",
    "Tableau",
    "Advanced Excel & Pivot Tables",
    "BRD / FRD Documentation",
    "Requirements Gathering",
    "BPMN Process Modeling",
    "Data Storytelling",
    "KPI Dashboard Design",
    "UAT Coordination",
    "Gap & Root Cause Analysis",
    "Stakeholder Workshops",
  ],
  "UI/UX & Product Design (Figma, Design Systems)": [
    "Figma",
    "Design Systems & Tokens",
    "Wireframing & Prototyping",
    "User Research & Interviews",
    "Usability Testing",
    "Information Architecture",
    "Interaction Design",
    "Responsive & Mobile UI",
    "Accessibility (WCAG)",
    "Design Handoff (Dev Mode)",
    "Journey Mapping",
    "Micro-interactions",
  ],
  "Blockchain & Web3 Engineering (Solidity, Smart Contracts)": [
    "Solidity",
    "Smart Contracts",
    "Ethereum / EVM",
    "Hardhat & Foundry",
    "Ethers.js / Viem",
    "Smart Contract Auditing",
    "DeFi Protocols & AMMs",
    "ERC-20 / ERC-721 / ERC-1155",
    "Rust & Solana (Anchor)",
    "Gas Optimization",
    "IPFS & Decentralized Storage",
    "Zero-Knowledge Proofs (ZK)",
  ],
  "Game Development & 3D Graphics (Unity, Unreal Engine)": [
    "Unity (C#)",
    "Unreal Engine (C++ / Blueprints)",
    "3D Math & Linear Algebra",
    "Shaders (HLSL / GLSL)",
    "Physics & Collision Systems",
    "Multiplayer Networking",
    "Game AI & Pathfinding",
    "Rendering Pipeline Optimization",
    "Animation State Machines",
    "Level Design & Lighting",
    "Memory & Frame-Rate Profiling",
    "Cross-Platform Builds",
  ],
  "Finance, Accounting & Investment Banking (Financial Modeling)": [
    "Financial Modeling (3-Statement)",
    "DCF & Valuation",
    "M&A & LBO Analysis",
    "FP&A & Budgeting",
    "GAAP / IFRS Accounting",
    "Excel & VBA Macros",
    "Financial Statement Analysis",
    "Variance & Margin Analysis",
    "Corporate Finance",
    "Audit & Internal Controls",
    "Risk Management",
    "Bloomberg / Capital IQ",
  ],
  "Sales, Business Development & Tech Sales (B2B SaaS)": [
    "B2B SaaS Sales",
    "MEDDIC / SPIN Selling",
    "Cold Outreach & Prospecting",
    "Discovery Calls & Qualification",
    "Product Demos & Value Selling",
    "Pipeline & Forecast Management",
    "CRM (Salesforce / HubSpot)",
    "Objection Handling",
    "Contract Negotiation & Closing",
    "Enterprise Account Management",
    "Quota Attainment",
    "Channel Partnerships",
  ],
  "Digital Marketing, SEO & Growth (Performance Marketing)": [
    "SEO (Technical & On-Page)",
    "Google Ads (SEM / PPC)",
    "Meta Ads & Paid Social",
    "Google Analytics 4 (GA4)",
    "Conversion Rate Optimization (CRO)",
    "Content & Funnel Strategy",
    "Email Marketing & Automation",
    "ROAS & CAC / LTV Analytics",
    "A/B Landing Page Testing",
    "B2B Lead Generation",
    "Copywriting & Messaging",
    "Attribution Modeling",
  ],
  "HR Screening, Talent Acquisition & Behavioral STAR": [
    "Full-Cycle Recruiting",
    "Boolean Sourcing & LinkedIn Recruiter",
    "Behavioral Interviewing (STAR)",
    "Candidate Screening & Assessment",
    "ATS (Greenhouse / Lever / Workday)",
    "Compensation & Offer Negotiation",
    "Onboarding & Employee Experience",
    "HR Policies & Labor Compliance",
    "Performance Management",
    "Employer Branding",
    "Conflict Resolution",
    "People Analytics",
  ],
  "Customer Support, Operations & Technical Support": [
    "Troubleshooting & Root Cause Analysis",
    "Ticket Triage & SLA Management",
    "Zendesk / Freshdesk / ServiceNow",
    "Escalation Management",
    "Customer De-escalation & Empathy",
    "API & Log Diagnostics",
    "Knowledge Base Documentation",
    "Incident Communication",
    "CRM Operations",
    "CSAT & NPS Optimization",
    "Process SOP Improvement",
    "Cross-Team Bug Reporting",
  ],
  "Mechanical Engineering, CAD & Manufacturing (SolidWorks)": [
    "SolidWorks",
    "AutoCAD",
    "GD&T (ASME Y14.5)",
    "FEA & ANSYS Simulation",
    "Thermodynamics & Heat Transfer",
    "Fluid Mechanics",
    "DFM / DFA Design",
    "CNC Machining & Tooling",
    "Lean Manufacturing & Six Sigma",
    "Material Science & Metallurgy",
    "Tolerance Stack-Up Analysis",
    "Root Cause Analysis (8D / FMEA)",
  ],
  "Civil, Structural & Architectural Engineering": [
    "AutoCAD Civil 3D",
    "Revit & BIM",
    "STAAD.Pro / ETABS",
    "Structural Analysis & Steel Design",
    "Reinforced Concrete (RCC)",
    "Geotechnical & Foundation Design",
    "Quantity Surveying & Estimation",
    "Site Supervision & QA/QC",
    "Project Scheduling (Primavera P6)",
    "Building Codes (IS / ACI / Eurocode)",
    "Hydraulics & Stormwater",
    "Construction Safety (OSHA)",
  ],
  [CUSTOM_ROLE_OPTION]: [
    "Problem Solving",
    "Domain Expertise",
    "Communication",
    "Project Execution",
    "Analytical Thinking",
    "Stakeholder Management",
    "Process Optimization",
    "Troubleshooting",
    "Documentation",
    "Cross-Functional Collaboration",
  ],
};

export const QUICK_ROLE_TABS: ReadonlyArray<{ label: string; role: string }> = [
  { label: "Frontend", role: "Frontend Development (React, Next.js, Vue, Web)" },
  { label: "Backend", role: "Backend Engineering (Node.js, Java, Python, Go, C#)" },
  { label: "Full Stack", role: "Full Stack Web Development (MERN, MEAN, Java Fullstack)" },
  { label: "DevOps", role: "DevOps, SRE & Cloud Infrastructure (AWS, Azure, K8s)" },
  { label: "Cloud", role: "System Design & Distributed Architecture (HLD / LLD)" },
  { label: "Data / AI", role: "Data Science & Machine Learning (AI, LLMs, GenAI)" },
  { label: "Mobile", role: "Mobile App Development (React Native, Flutter, iOS, Android)" },
];

export const ALL_TECHNOLOGIES_SKILLS: readonly string[] = (() => {
  const seen = new Set<string>();
  const all: string[] = [];
  for (const [roleKey, skills] of Object.entries(ROLE_SKILLS_MAP)) {
    if (roleKey === CUSTOM_ROLE_OPTION) continue;
    for (const s of skills) {
      const clean = s.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        all.push(clean);
      }
    }
  }
  return all;
})();

export function getSuggestedSkillsForRole(role: string): readonly string[] {
  return ROLE_SKILLS_MAP[role] || ROLE_SKILLS_MAP[CUSTOM_ROLE_OPTION];
}

export function mergeAllSkillsInCsv(
  existingCsv: string,
  skillsToAdd: readonly string[]
): string {
  const current = parseSkillsCsv(existingCsv);
  const seen = new Set(current.map((s) => s.toLowerCase()));
  const next = [...current];
  for (const s of skillsToAdd) {
    const clean = s.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      next.push(clean);
    }
  }
  return next.join(", ");
}

export function removeSkillsFromCsv(
  existingCsv: string,
  skillsToRemove: readonly string[]
): string {
  const removeSet = new Set(
    skillsToRemove.map((s) => s.trim().toLowerCase()).filter(Boolean)
  );
  return parseSkillsCsv(existingCsv)
    .filter((s) => !removeSet.has(s.toLowerCase()))
    .join(", ");
}

export function parseSkillsCsv(csv: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of csv.split(",")) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }
  return result;
}

export function toggleSkillInCsv(csv: string, skill: string): string {
  const current = parseSkillsCsv(csv);
  const targetLower = skill.trim().toLowerCase();
  const exists = current.some((s) => s.toLowerCase() === targetLower);
  const next = exists
    ? current.filter((s) => s.toLowerCase() !== targetLower)
    : [...current, skill.trim()];
  return next.join(", ");
}

export function hasSkillInCsv(csv: string, skill: string): boolean {
  const targetLower = skill.trim().toLowerCase();
  return parseSkillsCsv(csv).some((s) => s.toLowerCase() === targetLower);
}
