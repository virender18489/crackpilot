export type RootView =
  | "landing"
  | "login"
  | "reset_password"
  | "dashboard"
  | "software"
  | "admin"
  | "portal"
  | "not_found";

export type DashboardTab =
  | "overview"
  | "profile"
  | "knowledge"
  | "history"
  | "billing"
  | "agent"
  | "password"
  | "settings"
  | "support"
  | "demo"
  | "review";

export type UserRole = "user" | "admin" | "agent" | "employee";

export type KnowledgeCategory =
  | "Technical"
  | "Project / Architecture"
  | "Coding / DSA"
  | "Behavioral / HR";

export interface KnowledgeEntry {
  id: string;
  question: string;
  answer: string;
  category: KnowledgeCategory;
  active: boolean;
  tokenKey?: string;
  promptVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CheckoutPlanPayload {
  stepIndex: number;
  planLabel: string;
  durationMinutes: number;
  captureQuota: number;
  currency: "INR" | "USD";
  totalAmount: number;
  effectiveRateLabel: string;
}

export type AnswerLanguage = "English" | "Hinglish" | "Hindi";

export type AnswerStyle =
  | "Point-to-Point (Direct Human Answer)"
  | "Detailed Explanation (In-Depth Human Answer)";

export type ProgrammingLanguage =
  | "Python"
  | "Java"
  | "C++"
  | "JavaScript"
  | "TypeScript"
  | "Go"
  | "C#"
  | "Rust";

export type UILanguage = "en" | "hi";

export type AccountType = "REGULAR" | "DEMO";

export type PlanTier = "free_trial" | "pro";

export type PlanType = "Free Trial" | "Demo" | "Starter" | "Pro Plan" | "Unlimited";

export type PaymentStatus = "Pending" | "Paid";

export type AccountStatus = "Active" | "Suspended" | "Expired";

export interface UserCreditSnapshot {
  email: string;
  planTier: PlanTier;
  remainingMinutes: number;
  remainingSeconds: number;
  usedQuestions: number;
  maxQuestions: number;
  usedCaptures: number;
  maxCaptures: number;
  nextRefillAt: number | null;
  nextRefillRemainingSeconds?: number;
  updatedAt: string;
}

export type DsaAssessmentType = "live_coding_interview" | "online_assessment";

export type OaQuestionKind = "full_coding" | "debugging" | "mcq" | "work_style";

export interface ActiveProblemContext {
  id: string;
  title: string;
  assessmentType: DsaAssessmentType;
  oaQuestionKind?: OaQuestionKind;
  topicPattern: string;
  problemStatement: string;
  ioFormat: string;
  constraints: string;
  examples: string;
  starterCode: string;
  preferredLanguage: ProgrammingLanguage;
  source: "alt_s" | "alt_v" | "mobile_companion" | "text_simulator";
  capturedAt: string;
}

export interface DsaClarifyingQuestion {
  question: string;
  ifYes: string;
  ifNo: string;
}

export interface DsaTeleprompterData {
  assessmentType: DsaAssessmentType;
  oaQuestionKind?: OaQuestionKind;
  problemContext: ActiveProblemContext;
  step1?: {
    topicPattern: string;
    summary: string;
    ioConstraints: string;
  };
  step2?: {
    clarifyingQuestions: DsaClarifyingQuestion[];
    fallbackAssumptions: string[];
  };
  step3?: {
    explanation: string;
    timeComplexity: string;
    spaceComplexity: string;
    code: string;
    language: ProgrammingLanguage;
  };
  step4?: {
    intuition: string;
    code: string;
    language: ProgrammingLanguage;
  };
  step5?: {
    spokenDryRun: string;
    edgeCases: string[];
    timeComplexity: string;
    spaceComplexity: string;
  };
  oa?: {
    questionKind: OaQuestionKind;
    directAnswer: string;
    explanation: string;
    code?: string;
    language?: ProgrammingLanguage;
    edgeCases?: string[];
    timeComplexity?: string;
    spaceComplexity?: string;
  };
}

export interface AccountQuotaSnapshot {
  token: string;
  label: string;
  email: string;
  phone?: string;
  payerPhone?: string;
  accountType: AccountType;
  planTier?: PlanTier;
  planType: PlanType;
  paymentStatus: PaymentStatus;
  status: AccountStatus;
  remainingSeconds: number;
  remainingMinutes: number;
  capturesUsed: number;
  captureLimit: number;
  promptsUsed: number;
  promptLimit: number;
  expiresAt: string | null;
  nextRefillAt?: number | null;
  nextRefillRemainingSeconds?: number;
  blockedReason: string | null;
  // Agent Partner 15-min demo key specific fields
  isAgentDemo?: boolean;
  lockedDeviceId?: string | null;
  questionRefillRemainingSeconds?: number;
  questionWindowResetAt?: number | null;
}

export interface AdminAccountRecord {
  id: string;
  token: string;
  label: string;
  email: string;
  phone?: string;
  payerPhone?: string;
  paymentMethod?: string;
  razorpayPaymentId?: string;
  paidAmount?: number;
  paidAt?: string | null;
  accountType: AccountType;
  planTier?: PlanTier;
  planType: PlanType;
  paymentStatus: PaymentStatus;
  status: AccountStatus;
  remainingSeconds: number;
  totalMinutesGranted: number;
  capturesUsed: number;
  captureLimit: number;
  promptsUsed: number;
  promptLimit: number;
  customQuotaSet?: boolean;
  createdAt: string;
  expiresAt: string | null;
  nextRefillAt?: number | null;
  lastActiveAt: string | null;
  notes?: string;
}

export interface AdminDashboardStats {
  totalUsers: number;
  activeDemoIds: number;
  totalPaidAccounts: number;
  totalMinutesAllocated: number;
}

export interface AppReleaseInfo {
  latestVersion: string;
  releaseNotes: string;
  windowsUrl: string;
  macUrl: string;
  publishedAt: string | null;
  updatedAt: string;
  adminOverride?: boolean;
  source: "github" | "firestore" | "merged" | "fallback";
}

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  role?: UserRole;
  phone?: string;
  installedAppVersion?: string | null;
  lastUpdatedAt?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
}

export interface SessionTokenState {
  token: string;
  createdAt: string;
  expiresAt?: string | null;
  authenticated: boolean;
  sessionActive: boolean;
  quota?: AccountQuotaSnapshot;
}

export interface TargetProfile {
  role: string;
  experience: string;
  skills: string;
  resumeFileName: string;
  resumeText: string;
  jdFileName: string;
  jdText: string;
  answerLanguage: AnswerLanguage;
  answerStyle: AnswerStyle;
  dsaModeEnabled?: boolean;
  preferredLanguage?: ProgrammingLanguage;
  updatedAt?: string;
}

export interface QAItem {
  id: string;
  timestamp: string;
  question: string;
  answer: string;
  engine: string;
  answerSource?: string;
  isStreaming: boolean;
  latencyMs?: number;
  error?: string;
  dsaData?: DsaTeleprompterData;
}

export interface SessionTranscriptTurn {
  id: string;
  timestamp: string;
  interviewer_question: string;
  software_answer: string;
  candidate_response: string;
  engine?: string;
}

export interface InterviewSessionRecord {
  id: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  role: string;
  experience?: string;
  tokenKey?: string;
  userEmail?: string;
  status?: "active" | "completed";
  turns: SessionTranscriptTurn[];
}

export interface BillingInvoiceRecord {
  id: string;
  orderId: string;
  paymentId: string;
  planLabel: string;
  durationMinutes: number;
  captureQuota: number;
  currency: "INR" | "USD";
  amount: number;
  baseAmount?: number;
  discountAmount?: number;
  couponCode?: string | null;
  status: "Paid";
  mode: "live" | "test";
  createdAt: string;
  token?: string;
  email?: string;
}

// =========================================================================
// Agent Partner Console Types
// =========================================================================

export type AgentCouponStatus = "ACTIVE" | "PASS" | "FAIL";
export type AgentPayoutStatus = "NONE" | "PENDING" | "PAID";

export interface AgentDemoKeySnapshot {
  token: string;
  agentId: string;
  createdAt: string;
  firstLoginAt: number | null;
  expiresAt: number | null;
  remainingSeconds: number;
  lockedDeviceId: string | null;
  questionsUsed: number;
  maxQuestions: number;
  questionWindowResetAt: number | null;
  questionRefillRemainingSeconds: number;
  capturesUsed: number;
  maxCaptures: number;
  status: "Active" | "Expired" | "Revoked";
}

export interface AgentCouponRecord {
  code: string;
  agentId: string;
  agentEmail?: string;
  discountPercent: number;
  commissionPercent: number;
  status: AgentCouponStatus;
  customerEmail: string | null;
  orderValue: number | null;
  commissionEarned: number;
  payoutStatus: AgentPayoutStatus;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  createdAt: string;
  redeemedAt: string | null;
}

export interface MissingSaleReportRecord {
  id: string;
  agentId: string;
  agentEmail: string;
  customerEmail: string;
  orderAmount: number;
  paymentRef: string;
  notes: string;
  status: "Pending" | "Approved" | "Rejected";
  createdAt: string;
}

export interface AgentSupportTicketRecord {
  id: string;
  userId: string;
  userEmail: string;
  userRole: UserRole;
  subject: string;
  message: string;
  status: "Open" | "Resolved";
  createdAt: string;
}

export interface AgentAccountSummary {
  id: string;
  name: string;
  email: string;
  status: "Active" | "Suspended";
  createdAt: string;
  demosCreated: number;
  convertedSales: number;
  totalCommissionEarned: number;
  pendingPayout: number;
  paidPayout: number;
}

export interface AgentConsolePayload {
  agent: {
    id: string;
    name: string;
    email: string;
    status: "Active" | "Suspended";
    installedAppVersion?: string | null;
    lastUpdatedAt?: string | null;
    acknowledgedVersion?: string | null;
    pendingUpdateVersion?: string | null;
  };
  release?: AppReleaseInfo | null;
  kpis: {
    demosCreated: number;
    convertedSales: number;
    totalCommissionEarned: number;
    pendingPayout: number;
    paidPayout: number;
  };
  activeDemoKey: AgentDemoKeySnapshot | null;
  coupons: AgentCouponRecord[];
  missingSaleReports: MissingSaleReportRecord[];
  supportTickets: AgentSupportTicketRecord[];
}

export interface UserReferralSummary {
  referralCode: string;
  referredCount: number;
  availableCoupons: number;
  rewardCoupons: Array<{
    code: string;
    discountPercent: number;
    status: "ACTIVE" | "USED";
    createdAt: string;
  }>;
}

// =========================================================================
// Referral & Commission Management Portal (Agent & Super Admin) Types
// =========================================================================

export type WithdrawalStatus = "PENDING" | "APPROVED" | "DECLINED" | "CANCELLED";

export interface EmployeeBankDetails {
  accountHolderName: string;
  accountNumber: string;
  ifscCode: string;
  bankName: string;
  upiId: string;
}

export interface ReferralPortalEmployee {
  id: string;
  name: string;
  email: string;
  status: "Active" | "Suspended";
  walletBalance: number;
  withdrawableBalance: number;
  totalCommissionEarned: number;
  firstPurchaseCommission: number;
  renewalCommission: number;
  pendingWithdrawal: number;
  approvedPayouts: number;
  totalUsers: number;
  totalSales: number;
  todayUsers: number;
  todayEarnings: number;
  monthEarnings: number;
  planBreakdown: {
    halfHour: number;
    standardHourly: number;
    hours30: number;
    hours40: number;
  };
  totalRenewals: number;
  totalEmailChecks: number;
  bankDetails: EmployeeBankDetails;
  createdAt: string;
}

export interface AssignedReferralRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  userName: string;
  userEmail: string;
  currentPlanCode: string;
  currentPlanBadge: string;
  renewalsCount: number;
  firstCommission: number;
  renewalCommissionTotal: number;
  assignedAt: string;
  lastRenewalAt: string | null;
}

export interface WithdrawalRequestRecord {
  id: number;
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  upiId: string;
  bankDetails: EmployeeBankDetails;
  amount: number;
  status: WithdrawalStatus;
  remarks: string;
  createdAt: string;
  processedAt: string | null;
}

export interface LedgerTransactionRecord {
  id: string;
  employeeId: string;
  type: "CREDIT" | "DEBIT";
  reference: string;
  beforeBalance: number;
  amount: number;
  afterBalance: number;
  timestamp: string;
}

export interface PortalActivityLogRecord {
  id: string;
  actorId: string;
  actorName?: string;
  actorEmail: string;
  actorRole: "employee" | "admin";
  action: string;
  details: string;
  ipAddress: string;
  timestamp: string;
}

export type EmailCheckOutcome =
  | "ELIGIBLE"
  | "ASSIGNED"
  | "ALREADY_ASSIGNED"
  | "NOT_FOUND"
  | "UNPAID"
  | "INVALID";

export interface EmailCheckLogRecord {
  id: string;
  agentId: string;
  agentName: string;
  agentEmail: string;
  checkedEmail: string;
  existsInApp: boolean;
  hasApprovedPurchase: boolean;
  notAssignedToAnother: boolean;
  outcome: EmailCheckOutcome;
  planBadge: string | null;
  commissionPreview: number;
  ipAddress: string;
  timestamp: string;
}

export interface EmailEligibilityCheckResult {
  email: string;
  existsInApp: boolean;
  hasApprovedPurchase: boolean;
  notAssignedToAnother: boolean;
  eligible: boolean;
  outcome: EmailCheckOutcome;
  userName: string | null;
  planCode: string | null;
  planBadge: string | null;
  commissionPreview: number;
  assignedToAgentEmail?: string | null;
  message: string;
}

export interface MonthlyMetricPoint {
  month: string;
  earnings: number;
  registrations: number;
}

// =========================================================================
// Session Reviews & Demo Bookings
// =========================================================================

export type ExperienceRating = "Excellent" | "Good" | "Average" | "Poor";
export type ResponseSpeedUnit = "ms" | "s";

export interface SessionReviewRecord {
  id: string;
  uid: string;
  userId?: string;
  displayName: string;
  userName?: string;
  userEmail: string;
  roleTitle: string;
  userRole?: string;
  headline: string;
  experienceRating: ExperienceRating;
  helpfulnessStars: number;
  accuracyStars: number;
  responseSpeedValue: number;
  responseSpeedUnit: ResponseSpeedUnit;
  comment: string;
  published: boolean;
  showOnHomepage: boolean;
  isApproved: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface PublicReviewCard {
  id: string;
  displayName: string;
  userName: string;
  roleTitle: string;
  userRole: string;
  headline: string;
  experienceRating: ExperienceRating;
  helpfulnessStars: number;
  accuracyStars: number;
  averageStars: number;
  responseSpeedValue: number;
  responseSpeedUnit: ResponseSpeedUnit;
  comment: string;
  createdAt: string;
}

export type DemoBookingStatus =
  | "PENDING"
  | "CONFIRMED"
  | "COMPLETED"
  | "CANCELLED";
export type DemoConnectChannel = "Google Meet" | "WhatsApp";
export type DemoPreferredLanguage = "English" | "Hindi";

export interface DemoBookingRecord {
  id: string;
  uid: string;
  userName: string;
  userEmail: string;
  preferredDate: string; // YYYY-MM-DD
  timeSlot: string;
  connectThrough: DemoConnectChannel;
  phone: string;
  preferredLanguage: DemoPreferredLanguage;
  notes: string;
  status: DemoBookingStatus;
  meetingLink: string;
  createdAt: string;
  updatedAt: string;
}




