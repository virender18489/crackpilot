import type { AnswerStyle, ProgrammingLanguage } from "../types";

export const CUSTOM_ROLE_OPTION = "Other / Custom Specialization" as const;

export const TARGET_JOB_ROLES = [
  "Software Engineering & Algorithms (DSA / LeetCode)",
  "Frontend Development (React, Next.js, Vue, Web)",
  "Backend Engineering (Node.js, Java, Python, Go, C#)",
  "Full Stack Web Development (MERN, MEAN, Java Fullstack)",
  "DevOps & CI/CD Engineering (Docker, Kubernetes, AWS, Terraform)",
  "Mobile Developer (iOS, Android, React Native, Flutter)",
  "Cloud Architect & Cloud Engineer (AWS, Azure, GCP)",
  "AI & Machine Learning Engineer (LLMs, Deep Learning, PyTorch)",
  "Data Scientist (Statistical Modeling, Python, ML)",
  "Data Analytics & Business Intelligence (SQL, Power BI, Tableau)",
  "Data Engineering & Big Data (Spark, Kafka, SQL, ETL)",
  "System Design Expert & Distributed Systems Architect",
  "Product Manager (Product Strategy, Roadmap, Agile)",
  "Product Engineering Management (Engineering Manager, Tech Lead)",
  "Sales & Business Development (B2B, Enterprise Sales, Account Management)",
  "Finance & Accounting (Financial Modeling, Taxation, Audit)",
  "HR & Behavioral Interview (HR Screening, Talent Acquisition, STAR Method)",
  "Medical & Clinical Healthcare (Clinical Practice, Patient Care, Healthcare Ops)",
  "General Interview (Cross-Domain, Aptitude, Leadership & Communication)",
  "Oracle Fusion Finance Consultant (ERP, GL, AP, AR, FA, Cash Management)",
  "Planning & Schedule Engineering (Primavera P6, MS Project, Project Controls)",
  "ServiceNow Developer & Administrator (ITSM, ITOM, Flow Designer)",
  "VLSI Design & Verification Engineer (SystemVerilog, UVM, RTL, ASIC/FPGA)",
  "Semiconductor Technology & Process Engineering (Fabrication, Wafer, EDA)",
  "HubSpot CRM & CMS Specialist (HubL, Marketing/Sales Hub, Workflows)",
  "BPO & Customer Experience Operations (Teleperformance, Voice/Non-Voice, Technical & Customer Support)",
  "KPO (Knowledge Process Outsourcing, Market Research, Financial & Legal Analytics)",
  "SAP ERP & Enterprise Systems (SAP S/4HANA, ABAP, FICO, MM, BASIS)",
  "QA, Test Automation & SDET (Selenium, Cypress, Playwright)",
  "Cybersecurity, InfoSec & Ethical Hacking",
  "Database Administration & Architecture (Postgres, Mongo, SQL)",
  "UI/UX & Product Design (Figma, Design Systems)",
  "Digital Marketing, SEO & Growth (Performance Marketing)",
  "Mechanical Engineering, CAD & Manufacturing (SolidWorks)",
  "Civil, Structural & Architectural Engineering",
  CUSTOM_ROLE_OPTION,
] as const;

export const ROLE_SEARCH_ALIASES: Record<string, readonly string[]> = {
  "DevOps & CI/CD Engineering (Docker, Kubernetes, AWS, Terraform)": [
    "sre",
    "site reliability",
    "k8s",
    "jenkins",
    "github actions",
    "ci/cd",
    "infrastructure",
    "helm",
    "ansible",
  ],
  "Mobile Developer (iOS, Android, React Native, Flutter)": [
    "swift",
    "kotlin",
    "dart",
    "app developer",
    "mobile app",
  ],
  "Cloud Architect & Cloud Engineer (AWS, Azure, GCP)": [
    "solutions architect",
    "cloud infrastructure",
    "iam",
    "vpc",
    "serverless",
    "ec2",
    "aks",
    "gke",
  ],
  "AI & Machine Learning Engineer (LLMs, Deep Learning, PyTorch)": [
    "genai",
    "rag",
    "nlp",
    "tensorflow",
    "mlops",
    "transformers",
    "artificial intelligence",
  ],
  "Data Scientist (Statistical Modeling, Python, ML)": [
    "statistics",
    "machine learning",
    "pandas",
    "scikit-learn",
    "a/b testing",
    "predictive modeling",
  ],
  "Data Analytics & Business Intelligence (SQL, Power BI, Tableau)": [
    "business analyst",
    "bi",
    "powerbi",
    "dax",
    "looker",
    "excel",
    "reporting",
    "dashboard",
  ],
  "System Design Expert & Distributed Systems Architect": [
    "hld",
    "lld",
    "scalability",
    "microservices",
    "staff engineer",
    "principal architect",
  ],
  "Product Manager (Product Strategy, Roadmap, Agile)": [
    "pm",
    "prd",
    "scrum",
    "product owner",
    "metrics",
    "gtm",
  ],
  "Product Engineering Management (Engineering Manager, Tech Lead)": [
    "em",
    "director of engineering",
    "vp engineering",
    "people manager",
    "delivery manager",
  ],
  "Sales & Business Development (B2B, Enterprise Sales, Account Management)": [
    "sdr",
    "bdr",
    "account executive",
    "ae",
    "saas sales",
    "cold calling",
    "meddic",
    "revenue",
  ],
  "Finance & Accounting (Financial Modeling, Taxation, Audit)": [
    "chartered accountant",
    "ca",
    "cpa",
    "cfa",
    "fp&a",
    "investment banking",
    "gaap",
    "ifrs",
    "bookkeeping",
  ],
  "HR & Behavioral Interview (HR Screening, Talent Acquisition, STAR Method)": [
    "human resources",
    "recruiter",
    "hrbp",
    "people ops",
    "behavioral",
    "hiring",
  ],
  "Medical & Clinical Healthcare (Clinical Practice, Patient Care, Healthcare Ops)": [
    "doctor",
    "physician",
    "nurse",
    "nursing",
    "hospital",
    "hipaa",
    "ehr",
    "emr",
    "pharma",
  ],
  "General Interview (Cross-Domain, Aptitude, Leadership & Communication)": [
    "fresher",
    "campus placement",
    "management trainee",
    "soft skills",
    "behavioral",
    "aptitude",
  ],
  "Oracle Fusion Finance Consultant (ERP, GL, AP, AR, FA, Cash Management)": [
    "erp",
    "oracle",
    "fusion",
    "oracle financials",
    "subledger",
    "otbi",
    "fbdi",
    "p2p",
    "o2c",
    "general ledger",
    "accounts payable",
    "accounts receivable",
    "fixed assets",
  ],
  "Planning & Schedule Engineering (Primavera P6, MS Project, Project Controls)": [
    "primavera",
    "p6",
    "planner",
    "scheduling",
    "epc",
    "construction planning",
    "wbs",
    "earned value",
    "evm",
    "cpm",
    "gantt",
  ],
  "ServiceNow Developer & Administrator (ITSM, ITOM, Flow Designer)": [
    "snow",
    "cmdb",
    "gliderecord",
    "service portal",
    "itam",
    "csm",
    "hrsd",
    "secops",
  ],
  "VLSI Design & Verification Engineer (SystemVerilog, UVM, RTL, ASIC/FPGA)": [
    "verilog",
    "physical design",
    "sta",
    "dft",
    "synthesis",
    "chip design",
    "embedded",
    "hardware",
  ],
  "Semiconductor Technology & Process Engineering (Fabrication, Wafer, EDA)": [
    "fab",
    "foundry",
    "lithography",
    "euv",
    "cmos",
    "finfet",
    "yield",
    "cleanroom",
    "silicon",
  ],
  "HubSpot CRM & CMS Specialist (HubL, Marketing/Sales Hub, Workflows)": [
    "crm",
    "cms",
    "revops",
    "marketing automation",
    "inbound",
    "lead scoring",
  ],
  "BPO & Customer Experience Operations (Teleperformance, Voice/Non-Voice, Technical & Customer Support)": [
    "teleperformance",
    "call center",
    "contact center",
    "customer service",
    "customer care",
    "voice process",
    "chat support",
    "email support",
    "help desk",
    "cx",
    "csat",
    "aht",
  ],
  "KPO (Knowledge Process Outsourcing, Market Research, Financial & Legal Analytics)": [
    "knowledge process",
    "equity research",
    "due diligence",
    "lpo",
    "business research",
    "data research",
    "analytics outsourcing",
  ],
  "SAP ERP & Enterprise Systems (SAP S/4HANA, ABAP, FICO, MM, BASIS)": [
    "erp",
    "sap",
    "s4hana",
    "hana",
    "fico",
    "mm",
    "sd",
    "abap",
  ],
};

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
 * Comprehensive role-to-skills mapping for ALL Target Role specializations.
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
  "DevOps & CI/CD Engineering (Docker, Kubernetes, AWS, Terraform)": [
    "Docker",
    "Kubernetes (K8s)",
    "AWS",
    "Terraform",
    "CI/CD (GitHub Actions / Jenkins)",
    "Linux Administration",
    "Helm Charts",
    "Ansible",
    "Prometheus & Grafana",
    "GitOps (ArgoCD)",
    "Networking & DNS",
    "Incident Response & SLOs",
  ],
  "Mobile Developer (iOS, Android, React Native, Flutter)": [
    "iOS (Swift / SwiftUI)",
    "Android (Kotlin / Jetpack Compose)",
    "React Native",
    "Flutter & Dart",
    "State Management",
    "Offline Storage & SQLite",
    "REST & GraphQL APIs",
    "Push Notifications & Deep Links",
    "App Store / Play Store Release",
    "Mobile Performance Profiling",
    "Biometric & OAuth Auth",
    "Unit & UI Testing",
  ],
  "Cloud Architect & Cloud Engineer (AWS, Azure, GCP)": [
    "AWS Solutions Architecture",
    "Microsoft Azure",
    "Google Cloud Platform (GCP)",
    "IAM & Zero Trust Security",
    "VPC & Hybrid Networking",
    "Terraform / Infrastructure as Code",
    "Serverless (Lambda / Cloud Run)",
    "High Availability & Disaster Recovery",
    "FinOps & Cost Optimization",
    "Kubernetes (EKS / AKS / GKE)",
    "Cloud Security & Compliance",
    "Multi-Region Architecture",
  ],
  "AI & Machine Learning Engineer (LLMs, Deep Learning, PyTorch)": [
    "PyTorch",
    "LLMs & Fine-Tuning (LoRA)",
    "RAG & Vector Databases",
    "Deep Learning & Transformers",
    "Python",
    "Prompt Engineering & Evals",
    "LangChain / Agentic Workflows",
    "TensorFlow",
    "MLOps & Model Serving (vLLM)",
    "NLP & Computer Vision",
    "Feature Engineering",
    "GPU Inference Optimization",
  ],
  "Data Scientist (Statistical Modeling, Python, ML)": [
    "Statistical Modeling",
    "Python (Pandas / NumPy)",
    "Machine Learning (Scikit-Learn)",
    "Hypothesis & A/B Testing",
    "Probability & Regression",
    "Time-Series Forecasting",
    "SQL & Data Wrangling",
    "Feature Engineering",
    "Causal Inference",
    "XGBoost / LightGBM",
    "Experiment Design",
    "Data Storytelling",
  ],
  "Data Analytics & Business Intelligence (SQL, Power BI, Tableau)": [
    "SQL (Window Functions / CTEs)",
    "Power BI & DAX",
    "Tableau",
    "Power Query & Data Modeling",
    "Star & Snowflake Schema",
    "Advanced Excel & Pivot Tables",
    "KPI Dashboard Design",
    "ETL & Data Cleaning",
    "Cohort & Funnel Analysis",
    "Stakeholder Reporting",
    "Root Cause Analysis",
    "Business Requirements (BRD)",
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
  "System Design Expert & Distributed Systems Architect": [
    "High-Level Design (HLD)",
    "Low-Level Design (LLD)",
    "Load Balancing & API Gateway",
    "Database Sharding & Replication",
    "Distributed Caching (Redis / CDN)",
    "Event-Driven Architecture (Kafka)",
    "CAP Theorem & Consistency",
    "Consistent Hashing",
    "Rate Limiting & Circuit Breakers",
    "Idempotency & Distributed Locks",
    "Microservices Patterns",
    "Observability & Tracing",
  ],
  "Product Manager (Product Strategy, Roadmap, Agile)": [
    "Product Strategy & Vision",
    "Product Roadmapping",
    "Agile & Scrum Delivery",
    "PRDs & User Stories",
    "North Star Metrics & KPIs",
    "Prioritization (RICE / MoSCoW)",
    "A/B Testing & Experimentation",
    "User Research & Discovery",
    "Go-To-Market (GTM) Launch",
    "Funnel & Retention Analytics",
    "Stakeholder Alignment",
    "Pricing & Monetization",
  ],
  "Product Engineering Management (Engineering Manager, Tech Lead)": [
    "Engineering Strategy & Execution",
    "Hiring & Team Scaling",
    "Technical Architecture & RFCs",
    "Performance Reviews & Coaching",
    "OKRs & Sprint Delivery",
    "Cross-Functional Stakeholder Alignment",
    "Incident Management & Postmortems",
    "Tech Debt & Reliability (SLOs)",
    "Project Estimation & Risk Management",
    "Conflict Resolution",
    "Mentorship & Career Ladders",
    "Budget & Capacity Planning",
  ],
  "Sales & Business Development (B2B, Enterprise Sales, Account Management)": [
    "B2B & Enterprise Sales",
    "Account Management & Expansion",
    "MEDDIC / SPIN Selling",
    "Pipeline & Forecast Management",
    "Cold Outreach & Lead Qualification",
    "Discovery Calls & Executive Demos",
    "Objection Handling",
    "Contract Negotiation & Closing",
    "CRM (Salesforce / HubSpot)",
    "Quota Attainment",
    "Renewals & Upselling",
    "Strategic Channel Partnerships",
  ],
  "Finance & Accounting (Financial Modeling, Taxation, Audit)": [
    "Financial Modeling (3-Statement)",
    "Taxation (Direct & Indirect / GST)",
    "Statutory & Internal Audit",
    "GAAP / IFRS Compliance",
    "DCF & Company Valuation",
    "FP&A & Budgeting",
    "General Ledger & Reconciliation",
    "Variance & Margin Analysis",
    "Cash Flow & Working Capital",
    "Excel & Financial Automation",
    "Internal Controls (SOX)",
    "Financial Statement Analysis",
  ],
  "HR & Behavioral Interview (HR Screening, Talent Acquisition, STAR Method)": [
    "HR Screening & Assessment",
    "Talent Acquisition & Full-Cycle Recruiting",
    "Behavioral Interviewing (STAR Method)",
    "Boolean Sourcing & LinkedIn Recruiter",
    "ATS (Workday / Greenhouse / Lever)",
    "Compensation & Offer Negotiation",
    "Onboarding & Retention",
    "HR Policies & Labor Compliance",
    "Performance Management & PIPs",
    "Conflict Resolution & Employee Relations",
    "Employer Branding",
    "People Analytics",
  ],
  "Medical & Clinical Healthcare (Clinical Practice, Patient Care, Healthcare Ops)": [
    "Clinical Practice & Diagnosis",
    "Patient Care & Triage",
    "Healthcare Operations & Quality",
    "Evidence-Based Medicine",
    "EHR / EMR Documentation",
    "HIPAA & Patient Privacy",
    "Pharmacology & Medication Safety",
    "Emergency & Critical Care Protocols",
    "Differential Diagnosis",
    "Diagnostic Lab & Imaging Review",
    "Bedside Communication",
    "Multidisciplinary Care Coordination",
  ],
  "General Interview (Cross-Domain, Aptitude, Leadership & Communication)": [
    "STAR Behavioral Storytelling",
    "Structured Problem Solving",
    "Leadership & Ownership",
    "Executive Communication",
    "Quantitative & Logical Aptitude",
    "Stakeholder Management",
    "Conflict Resolution",
    "Prioritization & Time Management",
    "Adaptability & Learning Agility",
    "Cross-Functional Teamwork",
    "Decision Making Under Ambiguity",
    "Career Goals & Culture Fit",
  ],
  "Oracle Fusion Finance Consultant (ERP, GL, AP, AR, FA, Cash Management)": [
    "Oracle Fusion Financials ERP",
    "General Ledger (GL)",
    "Accounts Payable (AP)",
    "Accounts Receivable (AR)",
    "Fixed Assets (FA)",
    "Cash Management (CM)",
    "Subledger Accounting (SLA)",
    "Procure-to-Pay (P2P) & Order-to-Cash (O2C)",
    "Chart of Accounts & Ledgers",
    "FBDI & ADFdi Data Loads",
    "OTBI & BI Publisher Reporting",
    "Intercompany & Period Close",
  ],
  "Planning & Schedule Engineering (Primavera P6, MS Project, Project Controls)": [
    "Primavera P6",
    "MS Project",
    "Project Controls",
    "Work Breakdown Structure (WBS)",
    "Critical Path Method (CPM)",
    "Earned Value Management (EVM / SPI / CPI)",
    "Baseline Management & Tracking",
    "Resource Loading & Leveling",
    "S-Curve & Progress Reporting",
    "Delay Analysis & EOT Claims",
    "Lookahead & Shutdown Scheduling",
    "Cost & Schedule Integration",
  ],
  "ServiceNow Developer & Administrator (ITSM, ITOM, Flow Designer)": [
    "ServiceNow ITSM",
    "ServiceNow ITOM & Discovery",
    "Flow Designer & IntegrationHub",
    "CMDB & CSDM Modeling",
    "Business Rules & Client Scripts",
    "Script Includes & GlideRecord",
    "Service Portal & Catalog Items",
    "ACLs & Role-Based Security",
    "Update Sets & App Repo",
    "REST / SOAP Integrations",
    "SLA Definitions & Workflows",
    "MID Server Administration",
  ],
  "VLSI Design & Verification Engineer (SystemVerilog, UVM, RTL, ASIC/FPGA)": [
    "SystemVerilog",
    "UVM Verification Methodology",
    "RTL Design (Verilog / VHDL)",
    "ASIC Design Flow",
    "FPGA Implementation (Vivado / Quartus)",
    "Static Timing Analysis (STA)",
    "Clock Domain Crossing (CDC)",
    "Functional Coverage & Assertions (SVA)",
    "Logic Synthesis & Lint",
    "Design for Testability (DFT)",
    "AXI / AHB / APB Bus Protocols",
    "Low-Power Design (UPF)",
  ],
  "Semiconductor Technology & Process Engineering (Fabrication, Wafer, EDA)": [
    "Wafer Fabrication (Front-End / Back-End)",
    "Photolithography & EUV",
    "EDA Tools (Synopsys / Cadence)",
    "Etching, Deposition (CVD/PVD) & CMP",
    "CMOS & FinFET Device Physics",
    "Yield Analysis & Defect Metrology",
    "Statistical Process Control (SPC)",
    "Cleanroom Operations & Contamination Control",
    "Process Integration & TCAD",
    "Failure Analysis (SEM / TEM)",
    "Design of Experiments (DOE)",
    "Reliability & Qualification Testing",
  ],
  "HubSpot CRM & CMS Specialist (HubL, Marketing/Sales Hub, Workflows)": [
    "HubSpot CRM Administration",
    "HubSpot CMS & HubL Templating",
    "Marketing Hub Automation",
    "Sales Hub Pipelines & Sequences",
    "Workflows & Lead Scoring",
    "Custom Objects & Properties",
    "RevOps & Attribution Reporting",
    "HubSpot APIs & Webhooks",
    "Lifecycle Stages & Funnel Ops",
    "Email Deliverability & Nurturing",
    "CRM Data Hygiene & Migration",
    "Third-Party Integrations (Salesforce / Zapier)",
  ],
  "BPO & Customer Experience Operations (Teleperformance, Voice/Non-Voice, Technical & Customer Support)": [
    "Voice & Non-Voice Support Operations",
    "Customer Experience (CX) & Empathy",
    "CSAT, NPS, AHT & FCR Optimization",
    "Ticket Triage & SLA Adherence",
    "De-escalation & Conflict Resolution",
    "Technical Troubleshooting (L1 / L2)",
    "CRM & Ticketing (Zendesk / Salesforce)",
    "Quality Assurance (QA) & Call Audits",
    "Queue & Shrinkage Management",
    "SOP Compliance & Documentation",
    "Retention & Churn Prevention",
    "Multichannel Support (Voice / Chat / Email)",
  ],
  "KPO (Knowledge Process Outsourcing, Market Research, Financial & Legal Analytics)": [
    "Market Research (Primary & Secondary)",
    "Financial & Equity Research",
    "Legal Analytics & Contract Review",
    "Competitive Intelligence & Benchmarking",
    "Due Diligence & Valuation",
    "Data Synthesis & Executive Decks",
    "Quantitative & Qualitative Analysis",
    "Industry Sizing (TAM / SAM / SOM)",
    "Excel Modeling & Power BI",
    "Client SLA & Quality Governance",
    "Patent & IP Research",
    "Regulatory & Compliance Research",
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
  { label: "DevOps", role: "DevOps & CI/CD Engineering (Docker, Kubernetes, AWS, Terraform)" },
  { label: "Cloud", role: "Cloud Architect & Cloud Engineer (AWS, Azure, GCP)" },
  { label: "Data / AI", role: "AI & Machine Learning Engineer (LLMs, Deep Learning, PyTorch)" },
  { label: "Mobile", role: "Mobile Developer (iOS, Android, React Native, Flutter)" },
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
