import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  CreditCard,
  Download,
  Eye,
  FileText,
  History,
  KeyRound,
  Keyboard,
  Laptop,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  MessageCircle,
  Monitor,
  Plus,
  QrCode,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  Trash2,
  Upload,
  UserCheck,
  X,
} from "lucide-react";
import {
  WINDOWS_EXE_FILENAME,
  WINDOWS_EXE_URL,
} from "../data/crackpilotPackages";
import { SOFTWARE_SHORTCUTS } from "../constants/shortcuts";
import {
  ALL_TECHNOLOGIES_SKILLS,
  ANSWER_STYLES,
  CUSTOM_ROLE_OPTION,
  EXPERIENCE_LEVELS,
  PROGRAMMING_LANGUAGES,
  QUICK_ROLE_TABS,
  ROLE_SEARCH_ALIASES,
  TARGET_JOB_ROLES,
  getSuggestedSkillsForRole,
  hasSkillInCsv,
  mergeAllSkillsInCsv,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
  parseSkillsCsv,
  removeSkillsFromCsv,
  toggleSkillInCsv,
} from "../data/roleSkills";
import {
  applyCheckoutPlanToSession,
  extractDocumentText,
  fetchTokenQuota,
  fetchUserCredits,
  formatTrialCountdownMMSSClient,
  generateSessionToken,
  getLocalSessionHistory,
  loadSessionHistory,
  savePendingCheckoutPlan,
  saveTargetProfile,
  subscribeLocalSync,
  syncTokenToCloud,
  syncUserTrialCreditsClient,
} from "../lib/clientStore";
import { AccountSettingsPanel } from "./AccountSettingsPanel";
import { AgentPartnerConsole } from "./AgentPartnerConsole";
import { BillingPaymentsPanel } from "./BillingPaymentsPanel";
import { BookDemoPanel } from "./BookDemoPanel";
import { KnowledgeEnginePanel } from "./KnowledgeEnginePanel";
import { ReviewSessionPanel } from "./ReviewSessionPanel";
import { SearchableSelect } from "./SearchableSelect";
import { SessionHistoryPanel } from "./SessionHistoryPanel";
import { SoftwareUpdateBanner } from "./SoftwareUpdateBanner";
import { SupportTicketPanel } from "./SupportTicketPanel";
import { UpdatePasswordPanel } from "./UpdatePasswordPanel";
import { getBundledAppVersion } from "../lib/appRelease";
import { fetchLatestSoftwareRelease } from "../lib/clientStore";
import type {
  AnswerLanguage,
  AnswerStyle,
  AppReleaseInfo,
  CheckoutPlanPayload,
  DashboardTab,
  InterviewSessionRecord,
  ProgrammingLanguage,
  SessionTokenState,
  TargetProfile,
  UserAccount,
  UserCreditSnapshot,
} from "../types";

interface DashboardProps {
  user: UserAccount | null;
  activeTab: DashboardTab;
  onTabChange: (tab: DashboardTab) => void;
  tokenState: SessionTokenState | null;
  userCredits?: UserCreditSnapshot | null;
  onUserCreditsChange?: (credits: UserCreditSnapshot | null) => void;
  pendingCredits?: {
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null;
  onPendingCreditsChange?: (credits: {
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null) => void;
  profile: TargetProfile;
  pendingCheckoutPlan?: CheckoutPlanPayload | null;
  onClearPendingCheckoutPlan?: () => void;
  onTokenChange: (token: SessionTokenState | null) => void;
  onProfileChange: (profile: TargetProfile) => void;
  latestRelease?: AppReleaseInfo | null;
  onUserVersionUpdated?: (patch: {
    installedAppVersion?: string | null;
    acknowledgedVersion?: string | null;
    pendingUpdateVersion?: string | null;
  }) => void;
  onOpenSoftware: () => void;
  onLogout: () => void;
  onAccountDeleted?: () => void;
  onGoHome: () => void;
}

export { CUSTOM_ROLE_OPTION, EXPERIENCE_LEVELS, TARGET_JOB_ROLES };

const PRESET_ROLES_SET = new Set<string>(
  TARGET_JOB_ROLES.filter((r) => r !== CUSTOM_ROLE_OPTION)
);

function formatRecentSessionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "Recent";
  const datePart = d.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
  const timePart = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return `${datePart} at ${timePart}`;
}

function formatRecentSessionDuration(durationSeconds: number): string {
  const safe = Math.max(0, Math.round(durationSeconds || 0));
  const mins = safe >= 60 ? Math.round(safe / 60) : safe > 0 ? 1 : 0;
  return `${mins} ${mins === 1 ? "min" : "mins"}`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });
}

export function Dashboard({
  user,
  activeTab,
  onTabChange,
  tokenState,
  userCredits = null,
  onUserCreditsChange,
  pendingCredits = null,
  onPendingCreditsChange,
  profile,
  pendingCheckoutPlan = null,
  onClearPendingCheckoutPlan,
  onTokenChange,
  onProfileChange,
  latestRelease: externalRelease = null,
  onUserVersionUpdated,
  onOpenSoftware,
  onLogout,
  onAccountDeleted,
  onGoHome,
}: DashboardProps) {
  const [localRelease, setLocalRelease] = useState<AppReleaseInfo | null>(externalRelease);
  const activeRelease = externalRelease ?? localRelease;

  useEffect(() => {
    if (externalRelease) {
      setLocalRelease(externalRelease);
    } else if (activeTab === "overview" || activeTab === "agent") {
      void fetchLatestSoftwareRelease(false).then((rel) => {
        if (rel) setLocalRelease(rel);
      });
    }
  }, [externalRelease, activeTab]);
  // Overview token & session states
  const [generatingToken, setGeneratingToken] = useState(false);
  const [confirmRegenerateToken, setConfirmRegenerateToken] = useState(false);
  const [isTokenRevealed, setIsTokenRevealed] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [overviewNotice, setOverviewNotice] = useState<string | null>(null);
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const refillTriggeredForRef = useRef<number | null>(null);
  const [recentSessions, setRecentSessions] = useState<InterviewSessionRecord[]>(
    () => getLocalSessionHistory()
  );
  const [customSkillDraft, setCustomSkillDraft] = useState("");
  const [showSkillDropdown, setShowSkillDropdown] = useState(false);
  const skillDropdownRef = useRef<HTMLDivElement | null>(null);

  // Target Profile draft state
  const [draftProfile, setDraftProfile] = useState<TargetProfile>(profile);
  const [isCustomRoleSelected, setIsCustomRoleSelected] = useState<boolean>(
    () => !PRESET_ROLES_SET.has(profile.role)
  );
  const [customRoleInput, setCustomRoleInput] = useState<string>(() =>
    PRESET_ROLES_SET.has(profile.role) || profile.role === CUSTOM_ROLE_OPTION
      ? ""
      : profile.role
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [extractingResume, setExtractingResume] = useState(false);
  const [extractingJd, setExtractingJd] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  useEffect(() => {
    setDraftProfile(profile);
    const isPreset = PRESET_ROLES_SET.has(profile.role);
    setIsCustomRoleSelected(!isPreset);
    if (!isPreset && profile.role !== CUSTOM_ROLE_OPTION) {
      setCustomRoleInput(profile.role);
    }
  }, [profile]);

  useEffect(() => {
    if (!showSkillDropdown) return;
    const onMouseDown = (ev: MouseEvent) => {
      if (
        skillDropdownRef.current &&
        !skillDropdownRef.current.contains(ev.target as Node)
      ) {
        setShowSkillDropdown(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setShowSkillDropdown(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showSkillDropdown]);

  useEffect(() => {
    if (user?.role === "agent" || activeTab !== "overview") return;
    let active = true;
    void loadSessionHistory({
      token: tokenState?.token,
      email: user?.email,
    }).then((list) => {
      if (active) setRecentSessions(list);
    });
    const unsub = subscribeLocalSync((msg) => {
      if (msg.type === "session_history_updated" && Array.isArray(msg.sessions)) {
        setRecentSessions(msg.sessions);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [activeTab, tokenState?.token, user?.email, user?.role]);

  const handleApplyCheckoutPlan = async () => {
    if (!pendingCheckoutPlan) return;
    setApplyingPlan(true);
    setOverviewNotice(null);
    try {
      const updatedToken = await applyCheckoutPlanToSession(
        pendingCheckoutPlan,
        tokenState
      );
      onTokenChange(updatedToken);
      onClearPendingCheckoutPlan?.();
      setOverviewNotice(
        `Activated ${pendingCheckoutPlan.planLabel} (${pendingCheckoutPlan.durationMinutes} mins · ${pendingCheckoutPlan.captureQuota} captures)! Copy your Auth Token to connect Crackpilot.`
      );
    } catch (err) {
      setOverviewNotice(
        err instanceof Error ? err.message : "Could not activate selected plan."
      );
    } finally {
      setApplyingPlan(false);
    }
  };

  const handleDismissCheckoutPlan = () => {
    savePendingCheckoutPlan(null);
    onClearPendingCheckoutPlan?.();
  };

  // Keep user-level Free Trial / Pro credits hydrated on load, focus, and tab switches
  useEffect(() => {
    let active = true;
    const refreshCredits = () => {
      void fetchUserCredits(user?.email, tokenState?.token).then((credits) => {
        if (!active) return;
        onUserCreditsChange?.(credits);
      });
    };
    refreshCredits();
    const onFocus = () => refreshCredits();
    window.addEventListener("focus", onFocus);
    const intervalId = window.setInterval(refreshCredits, 15000);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(intervalId);
    };
  }, [user?.email, tokenState?.token, activeTab]);

  // Keep Overview → Session Credits synced in real time with backend, /admin edits, and desktop app timer
  useEffect(() => {
    const tokenValue = tokenState?.token;
    if (!tokenValue) return;
    let active = true;

    const refreshQuota = () => {
      void fetchTokenQuota(tokenValue).then((res) => {
        if (!active || !res.ok) return;
        onTokenChange({
          ...tokenState,
          quota: res.quota,
        });
      });
    };

    refreshQuota();
    const onFocus = () => refreshQuota();
    window.addEventListener("focus", onFocus);
    const intervalId = window.setInterval(refreshQuota, 8000);

    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(intervalId);
    };
  }, [tokenState?.token, activeTab]);

  // Resolve effective Session Credits state (Token Quota > User Credits > Initial 5-Min Free Trial)
  const resolvedCredits = (() => {
    const q = tokenState?.quota;
    const uc = userCredits ? syncUserTrialCreditsClient(userCredits, clockNowMs) : null;
    const isPro = Boolean(
      q?.planTier === "pro" ||
        q?.paymentStatus === "Paid" ||
        uc?.planTier === "pro" ||
        pendingCredits?.paymentStatus === "Paid"
    );

    if (q) {
      const refillAt = isPro ? null : q.nextRefillAt ?? uc?.nextRefillAt ?? null;
      const refillLeft =
        typeof refillAt === "number" && refillAt > clockNowMs
          ? Math.max(0, Math.ceil((refillAt - clockNowMs) / 1000))
          : 0;
      return {
        isPro,
        badgeLabel: isPro ? "PRO PLAN" : "FREE TRIAL",
        remainingSeconds: q.remainingSeconds,
        remainingMinutes:
          !isPro && refillLeft > 0 && q.remainingSeconds <= 0
            ? 0
            : q.remainingMinutes,
        usedQuestions: q.promptsUsed,
        maxQuestions: q.promptLimit,
        usedCaptures: q.capturesUsed,
        maxCaptures: q.captureLimit,
        nextRefillAt: refillAt,
        nextRefillRemainingSeconds: refillLeft,
        isDemoAdmin: q.accountType === "DEMO",
      };
    }

    if (pendingCredits && pendingCredits.paymentStatus === "Paid") {
      return {
        isPro: true,
        badgeLabel: "PRO PLAN",
        remainingSeconds: pendingCredits.minutes * 60,
        remainingMinutes: pendingCredits.minutes,
        usedQuestions: 0,
        maxQuestions: pendingCredits.captures,
        usedCaptures: 0,
        maxCaptures: pendingCredits.captures,
        nextRefillAt: null as number | null,
        nextRefillRemainingSeconds: 0,
        isDemoAdmin: false,
      };
    }

    if (uc) {
      const refillAt = isPro ? null : uc.nextRefillAt ?? null;
      const refillLeft =
        typeof refillAt === "number" && refillAt > clockNowMs
          ? Math.max(0, Math.ceil((refillAt - clockNowMs) / 1000))
          : 0;
      return {
        isPro,
        badgeLabel: isPro ? "PRO PLAN" : "FREE TRIAL",
        remainingSeconds: uc.remainingSeconds,
        remainingMinutes:
          !isPro && refillLeft > 0 && uc.remainingSeconds <= 0
            ? 0
            : uc.remainingMinutes,
        usedQuestions: uc.usedQuestions,
        maxQuestions: uc.maxQuestions,
        usedCaptures: uc.usedCaptures,
        maxCaptures: uc.maxCaptures,
        nextRefillAt: refillAt,
        nextRefillRemainingSeconds: refillLeft,
        isDemoAdmin: false,
      };
    }

    return {
      isPro: false,
      badgeLabel: "FREE TRIAL",
      remainingSeconds: 300,
      remainingMinutes: 5,
      usedQuestions: 0,
      maxQuestions: 100,
      usedCaptures: 0,
      maxCaptures: 100,
      nextRefillAt: null as number | null,
      nextRefillRemainingSeconds: 0,
      isDemoAdmin: false,
    };
  })();

  // Live 1-second countdown ticker while Free Trial 15-minute cooldown is active;
  // auto-refreshes back to 5 mins left at 00:00
  useEffect(() => {
    const refillAt = resolvedCredits.nextRefillAt;
    if (resolvedCredits.isPro || typeof refillAt !== "number") {
      refillTriggeredForRef.current = null;
      return;
    }

    const tick = () => {
      const now = Date.now();
      setClockNowMs(now);
      if (now >= refillAt && refillTriggeredForRef.current !== refillAt) {
        refillTriggeredForRef.current = refillAt;
        void fetchUserCredits(user?.email, tokenState?.token).then((fresh) => {
          onUserCreditsChange?.(fresh);
        });
        if (tokenState?.token) {
          void fetchTokenQuota(tokenState.token).then((res) => {
            if (res.ok) {
              onTokenChange({
                ...tokenState,
                quota: res.quota,
              });
            }
          });
        }
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [
    resolvedCredits.isPro,
    resolvedCredits.nextRefillAt,
    user?.email,
    tokenState?.token,
  ]);

  const handleGenerateToken = async (confirmed = false) => {
    if (isTokenRevealed && tokenState?.token && !confirmed) {
      setConfirmRegenerateToken(true);
      return;
    }
    setConfirmRegenerateToken(false);
    setGeneratingToken(true);
    setOverviewNotice(null);
    try {
      const token = await generateSessionToken();
      // Immediately upsert/sync the refreshed token to Firebase Firestore via /api/token/sync
      const synced = await syncTokenToCloud(token, user, profile);
      const finalToken = synced.ok && synced.token ? synced.token : token;
      onTokenChange(finalToken);
      setIsTokenRevealed(true);
      if (pendingCredits) {
        onPendingCreditsChange?.(null);
      }
      setOverviewNotice(
        "48h Auth Token refreshed and synced! Copy it and paste it into your Crackpilot desktop app."
      );
    } catch (err) {
      console.error("[Crackpilot Dashboard] Refresh token failed:", err);
      setOverviewNotice(
        err instanceof Error ? err.message : "Could not refresh token."
      );
    } finally {
      setGeneratingToken(false);
    }
  };

  const handleCopyToken = async () => {
    if (!isTokenRevealed || !tokenState?.token) return;
    try {
      await navigator.clipboard.writeText(tokenState.token);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      // Ignore
    }
  };

  const resumeInputRef = useRef<HTMLInputElement | null>(null);
  const jdInputRef = useRef<HTMLInputElement | null>(null);

  const handleUploadDoc = async (
    file: File | undefined,
    kind: "resume" | "jd"
  ) => {
    if (!file) return;
    setProfileNotice(null);
    if (kind === "resume") setExtractingResume(true);
    else setExtractingJd(true);

    try {
      const base64 = await fileToBase64(file);
      const extracted = await extractDocumentText({ file, base64, kind });
      setDraftProfile((prev) =>
        kind === "resume"
          ? { ...prev, resumeFileName: file.name, resumeText: extracted }
          : { ...prev, jdFileName: file.name, jdText: extracted }
      );
      setProfileNotice(
        `${kind === "resume" ? "Resume" : "Job Description"} extracted from "${file.name}". Click Save Target Profile below to sync with Crackpilot.`
      );
    } catch (err) {
      console.error("[Crackpilot Dashboard] Document extract failed:", err);
      setProfileNotice(
        err instanceof Error ? err.message : "Could not process document."
      );
    } finally {
      if (kind === "resume") setExtractingResume(false);
      else setExtractingJd(false);
    }
  };

  const handleRemoveDoc = (kind: "resume" | "jd") => {
    if (kind === "resume") {
      setDraftProfile((prev) => ({
        ...prev,
        resumeFileName: "",
        resumeText: "",
      }));
      if (resumeInputRef.current) {
        resumeInputRef.current.value = "";
      }
      setProfileNotice(
        "Resume removed. Click Save Target Profile below to save changes."
      );
    } else {
      setDraftProfile((prev) => ({
        ...prev,
        jdFileName: "",
        jdText: "",
      }));
      if (jdInputRef.current) {
        jdInputRef.current.value = "";
      }
      setProfileNotice(
        "Job Description removed. Click Save Target Profile below to save changes."
      );
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileNotice(null);
    try {
      const resolvedRole = isCustomRoleSelected
        ? customRoleInput.trim() || CUSTOM_ROLE_OPTION
        : draftProfile.role;
      const payloadToSave: TargetProfile = {
        ...draftProfile,
        role: resolvedRole,
        skills: parseSkillsCsv(draftProfile.skills).join(", "),
      };
      const saved = await saveTargetProfile(payloadToSave);
      onProfileChange(saved);
      setProfileNotice(
        "Target Profile saved & synced! Crackpilot software will now tailor every answer to this Role, Experience Level, Resume, and JD."
      );
    } catch (err) {
      console.error("[Crackpilot Dashboard] Save profile failed:", err);
      setProfileNotice(
        err instanceof Error ? err.message : "Failed to save Target Profile."
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const isAgentRole = user?.role === "agent";

  const navItems: Array<{
    id: DashboardTab;
    label: string;
    icon: typeof LayoutDashboard;
  }> = isAgentRole
    ? [
        { id: "agent", label: "Agent Partner Console", icon: ShieldCheck },
        { id: "profile", label: "Target Profile", icon: UserCheck },
        { id: "knowledge", label: "Knowledge Engine", icon: BookOpen },
        { id: "password", label: "Update Password", icon: KeyRound },
        { id: "support", label: "Support Ticket", icon: LifeBuoy },
      ]
    : [
        { id: "overview", label: "Overview", icon: LayoutDashboard },
        { id: "profile", label: "Target Profile", icon: UserCheck },
        { id: "knowledge", label: "Knowledge Engine", icon: BookOpen },
        { id: "history", label: "Session History", icon: History },
        { id: "billing", label: "Billing & Credits", icon: CreditCard },
        { id: "password", label: "Update Password", icon: KeyRound },
        { id: "support", label: "Support Ticket", icon: LifeBuoy },
        { id: "review", label: "Review CrackPilot", icon: Star },
        { id: "demo", label: "Book a Demo", icon: Calendar },
        { id: "settings", label: "Account Settings", icon: Settings },
      ];

  const skillTags = profile.skills
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white flex flex-col lg:flex-row">
      {/* Left Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#080b0f] flex flex-col justify-between">
        <div className="p-5 space-y-6">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onGoHome}
              className="flex items-center gap-2 text-sm font-bold tracking-tight text-white cursor-pointer"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded bg-[#a3e635] text-xs font-extrabold text-[#0a0a0a]">
                C
              </span>
              <span>crackpilot</span>
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9px] text-zinc-400">
                {isAgentRole ? "AGENT" : "WORKSPACE"}
              </span>
            </button>
          </div>

          <nav className="flex lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? "border-[#a3e635]/45 bg-[#a3e635]/10 text-[#a3e635]"
                      : "border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${active ? "text-[#a3e635]" : "text-zinc-500"}`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Account footer */}
        <div className="border-t border-white/[0.08] p-4 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-zinc-200">
              {user?.name || "Workspace User"}
            </p>
            <p className="truncate font-mono text-[10px] text-zinc-500">
              {user?.email || "Sign in via Login"}
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            title="Logout"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-5 sm:p-8 lg:p-10">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* Top workspace status bar (hidden on Agent Console which has its own dedicated header) */}
          {!(isAgentRole && activeTab === "agent") && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
              <div className="flex items-center gap-2.5 text-xs">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400">
                  {isAgentRole ? "Agent Partner" : "System Ready"}
                </span>
                {user?.email && (
                  <span className="font-mono text-[11px] text-zinc-400">
                    {user.email}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onGoHome}
                  className="text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  View Website ↗
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  title="Logout"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#111111] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Logout</span>
                </button>
              </div>
            </div>
          )}

          {/* AGENT PARTNER CONSOLE TAB */}
          {activeTab === "agent" && isAgentRole && (
            <AgentPartnerConsole
              user={user}
              latestRelease={activeRelease}
              onAgentVersionUpdated={onUserVersionUpdated}
              onLogout={onLogout}
            />
          )}

          {/* OVERVIEW TAB */}
          {activeTab === "overview" && !isAgentRole && (
            <>
              <div>
                <h1 className="text-2xl font-bold text-white">
                  Workspace Overview
                </h1>
                <p className="mt-1 text-xs text-zinc-400">
                  Quick glance at your active settings, 48h Auth Token, and live
                  session launcher.
                </p>
              </div>

              <SoftwareUpdateBanner
                release={activeRelease}
                installedAppVersion={user?.installedAppVersion ?? null}
                acknowledgedVersion={user?.acknowledgedVersion ?? null}
                pendingUpdateVersion={user?.pendingUpdateVersion ?? null}
                email={user?.email}
                token={tokenState?.token}
                onVersionStateUpdated={onUserVersionUpdated}
              />

              {/* Top 2 Cards: Active Profile + Session Credits */}
              <div className="grid gap-5 md:grid-cols-2">
                <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">Active Profile</span>
                    <button
                      type="button"
                      onClick={() => onTabChange("profile")}
                      className="rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-[#b4f416] hover:bg-white/[0.08] cursor-pointer"
                    >
                      Configure ↗
                    </button>
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold text-white">
                        {profile.role}
                      </h2>
                      {profile.dsaModeEnabled && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-[#b4f416]/50 bg-[#b4f416]/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-[#b4f416]">
                          <Code2 className="h-3 w-3" />
                          <span>
                            DSA CODING MODE ·{" "}
                            {normalizeProgrammingLanguage(profile.preferredLanguage)}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 mt-1">
                      {profile.experience} · {profile.answerLanguage} ·{" "}
                      {normalizeAnswerStyle(profile.answerStyle)}
                    </p>
                  </div>
                  {skillTags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {skillTags.map((sk) => (
                        <span
                          key={sk}
                          className="rounded border border-[#b4f416]/30 bg-[#b4f416]/[0.07] px-2 py-0.5 font-mono text-[10px] text-[#d8fb7a]"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-zinc-500">
                      No core skills selected yet — click Configure to tap role-specific skill chips.
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[11px]">
                    <span className="font-mono text-zinc-400">
                      Resume:{" "}
                      <span
                        className={
                          profile.resumeText
                            ? "text-emerald-400"
                            : "text-amber-300"
                        }
                      >
                        {profile.resumeText
                          ? profile.resumeFileName || "Loaded"
                          : "Not uploaded"}
                      </span>
                    </span>
                    <span className="font-mono text-zinc-400">
                      JD:{" "}
                      <span
                        className={
                          profile.jdText ? "text-emerald-400" : "text-amber-300"
                        }
                      >
                        {profile.jdText
                          ? profile.jdFileName || "Loaded"
                          : "Not uploaded"}
                      </span>
                    </span>
                  </div>
                </div>

                <div
                  data-testid="session-credits-card"
                  className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-400">Session Credits</span>
                      <span
                        data-testid="session-plan-badge"
                        className="rounded border border-[#b4f416]/35 bg-[#b4f416]/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-[#b4f416]"
                      >
                        {resolvedCredits.badgeLabel}
                      </span>
                    </div>

                    <div className="flex items-baseline gap-2.5 flex-wrap">
                      <p
                        data-testid="session-remaining-minutes"
                        className="text-3xl font-extrabold text-white tabular-nums"
                      >
                        {!resolvedCredits.isPro &&
                        resolvedCredits.nextRefillRemainingSeconds > 0
                          ? "0 mins left"
                          : `${resolvedCredits.remainingMinutes} mins left`}
                      </p>

                      {!resolvedCredits.isPro &&
                      resolvedCredits.nextRefillRemainingSeconds > 0 ? (
                        <span
                          data-testid="trial-refill-countdown-badge"
                          className="rounded-md border border-[#b4f416]/45 bg-[#b4f416]/15 px-2.5 py-1 font-mono text-xs font-bold text-[#b4f416] tabular-nums"
                        >
                          Next 5 free mins in{" "}
                          {formatTrialCountdownMMSSClient(
                            resolvedCredits.nextRefillRemainingSeconds
                          )}
                        </span>
                      ) : (
                        <span className="rounded border border-[#b4f416]/30 bg-[#b4f416]/10 px-2 py-0.5 font-mono text-xs font-semibold text-[#b4f416] tabular-nums">
                          {String(
                            Math.floor(resolvedCredits.remainingSeconds / 60)
                          ).padStart(2, "0")}
                          :
                          {String(resolvedCredits.remainingSeconds % 60).padStart(
                            2,
                            "0"
                          )}{" "}
                          exact
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg border border-white/[0.06] bg-[#0c0e12] px-3 py-2">
                        <span className="text-zinc-400">Questions: </span>
                        <strong className="font-mono font-semibold text-white tabular-nums">
                          {resolvedCredits.usedQuestions} /{" "}
                          {resolvedCredits.maxQuestions} used
                        </strong>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-[#0c0e12] px-3 py-2">
                        <span className="text-zinc-400">Screen Captures: </span>
                        <strong className="font-mono font-semibold text-white tabular-nums">
                          {resolvedCredits.usedCaptures} /{" "}
                          {resolvedCredits.maxCaptures} used
                        </strong>
                      </div>
                    </div>

                    {pendingCheckoutPlan && (
                      <div className="rounded-xl border border-[#b4f416]/35 bg-[#141c0c] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-[#b4f416]">
                            Selected Pack: {pendingCheckoutPlan.planLabel}
                          </span>
                          <span className="font-mono font-bold text-white">
                            {pendingCheckoutPlan.currency === "INR"
                              ? `₹${pendingCheckoutPlan.totalAmount.toLocaleString("en-IN")}`
                              : `$${pendingCheckoutPlan.totalAmount.toLocaleString("en-US")}`}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-400">
                          {pendingCheckoutPlan.durationMinutes} mins ·{" "}
                          {pendingCheckoutPlan.captureQuota} Screen Captures &amp; Written Questions
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={applyingPlan}
                            onClick={() => void handleApplyCheckoutPlan()}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[#b4f416] px-3 py-1 text-[11px] font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {applyingPlan ? "Allocating..." : "Confirm & Allocate Credits"}
                          </button>
                          <button
                            type="button"
                            onClick={handleDismissCheckoutPlan}
                            className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[11px]">
                    <span className="text-zinc-400">
                      {!resolvedCredits.isPro
                        ? "Free trial auto-refills 5 mins every 15 mins"
                        : resolvedCredits.isDemoAdmin
                          ? "Temporary Demo Account"
                          : "Credits never expire"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onTabChange("billing")}
                      className="font-semibold text-[#b4f416] hover:underline cursor-pointer"
                    >
                      {!resolvedCredits.isPro
                        ? "Upgrade anytime →"
                        : "Purchase Hours →"}
                    </button>
                  </div>
                </div>
              </div>

              {/* Crackpilot Auth Token + Downloads Card (Hidden by default until Refresh 48h Token click) */}
              <div
                data-testid="auth-token-card"
                className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <KeyRound className="h-5 w-5 text-[#b4f416]" />
                    <div>
                      <h2 className="text-base font-bold text-white">
                        Crackpilot Auth Token{" "}
                        <span className="ml-1.5 font-normal text-xs text-zinc-500">
                          Max 2 devices
                        </span>
                      </h2>
                      <p className="text-xs text-zinc-400">
                        Click Refresh 48h Token to generate your key (valid for
                        48 hours), then paste it into your Crackpilot desktop
                        app.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleGenerateToken(false)}
                    disabled={generatingToken}
                    className="inline-flex items-center gap-2 rounded-full bg-[#b4f416] px-5 py-2 text-xs font-bold text-[#0a0a0a] hover:brightness-105 transition-all cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${generatingToken ? "animate-spin" : ""}`}
                    />
                    <span>
                      {generatingToken ? "Refreshing..." : "Refresh 48h Token"}
                    </span>
                  </button>
                </div>

                {/* Inline confirmation prompt before replacing an already-revealed 48h token */}
                {confirmRegenerateToken && isTokenRevealed && tokenState?.token && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <p className="text-amber-200">
                      Replace your active 48h token? Any desktop app connected
                      with the old key will need the new token.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleGenerateToken(true)}
                        className="rounded-lg bg-[#b4f416] px-3 py-1.5 font-bold text-[#0a0a0a] hover:brightness-105 cursor-pointer"
                      >
                        Confirm Refresh
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRegenerateToken(false)}
                        className="rounded-lg border border-white/15 px-3 py-1.5 font-medium text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Token Display & Actions */}
                <div className="rounded-xl border border-white/[0.08] bg-[#0d0f12] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      {isTokenRevealed && tokenState?.token
                        ? "ACTIVE AUTH TOKEN"
                        : "AUTH TOKEN STATUS"}
                    </span>
                    {isTokenRevealed && tokenState?.token ? (
                      <span
                        data-testid="active-auth-token-value"
                        className="mt-1 block font-mono text-base font-bold text-[#b4f416] tracking-wide break-all"
                      >
                        {tokenState.token}
                      </span>
                    ) : (
                      <div
                        data-testid="auth-token-masked-placeholder"
                        className="mt-1 space-y-1"
                      >
                        <span className="block font-mono text-base font-bold tracking-[0.2em] text-zinc-500 select-none">
                          ••••••••••••••••••••
                        </span>
                        <span className="block text-xs text-zinc-400">
                          Click &apos;Refresh 48h Token&apos; to generate and
                          view your active token.
                        </span>
                      </div>
                    )}
                  </div>

                  {isTokenRevealed && tokenState?.token && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyToken()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#16191f] px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-white/[0.08] transition-colors cursor-pointer"
                      >
                        {copiedToken ? (
                          <Check className="h-3.5 w-3.5 text-[#b4f416]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedToken ? "Copied!" : "Copy Token"}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Clean Token Status Bar */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-400">
                  <span>
                    Token:{" "}
                    <strong
                      className={
                        isTokenRevealed && tokenState?.token
                          ? "text-[#b4f416]"
                          : "text-zinc-300"
                      }
                    >
                      {isTokenRevealed && tokenState?.token
                        ? "Active (Valid 48h)"
                        : "Hidden"}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    Software Auth:{" "}
                    <strong className="text-amber-300">
                      Paste token in Crackpilot App
                    </strong>
                  </span>
                </div>

                {overviewNotice && (
                  <p className="rounded-lg border border-[#b4f416]/30 bg-[#1a2210] px-3.5 py-2.5 text-xs text-[#e3fa93]">
                    {overviewNotice}
                  </p>
                )}

                {/* Download Apps & Helpers row (exact match to final-2) */}
                <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-zinc-400">
                      Download Apps &amp; Helpers
                    </p>
                    <span className="inline-flex items-center rounded-full border border-[#a3e635]/35 bg-[#a3e635]/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#a3e635]">
                      Latest: v{activeRelease?.latestVersion || getBundledAppVersion()}
                    </span>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    <a
                      href={activeRelease?.windowsUrl || WINDOWS_EXE_URL}
                      download={WINDOWS_EXE_FILENAME}
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#080b0f] py-2.5 text-xs font-medium text-zinc-200 hover:border-[#c6f527]/50 hover:text-white transition-colors cursor-pointer"
                    >
                      <Monitor className="h-3.5 w-3.5 text-[#c6f527]" />
                      <span>Download for Windows (.exe)</span>
                    </a>
                    <a
                      href={activeRelease?.macUrl || WINDOWS_EXE_URL}
                      download={WINDOWS_EXE_FILENAME}
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#080b0f] py-2.5 text-xs font-medium text-zinc-200 hover:border-[#c6f527]/50 hover:text-white transition-colors cursor-pointer"
                    >
                      <Laptop className="h-3.5 w-3.5 text-[#c6f527]" />
                      <span>Mac OS</span>
                    </a>
                    <button
                      type="button"
                      onClick={onOpenSoftware}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#080b0f] py-2.5 text-xs font-medium text-zinc-200 hover:border-[#c6f527]/50 hover:text-white transition-colors cursor-pointer"
                    >
                      <Smartphone className="h-3.5 w-3.5 text-[#c6f527]" />
                      <span>Web Overlay</span>
                    </button>
                    <a
                      href={activeRelease?.windowsUrl || WINDOWS_EXE_URL}
                      download={WINDOWS_EXE_FILENAME}
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#080b0f] py-2.5 text-xs font-medium text-zinc-200 hover:border-[#c6f527]/50 hover:text-white transition-colors cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5 text-[#c6f527]" />
                      <span>
                        Crackpilot-Setup.exe (v{activeRelease?.latestVersion || getBundledAppVersion()})
                      </span>
                    </a>
                  </div>
                </div>

                {/* Instant QR Pairing Callout */}
                <div className="rounded-xl border border-[#c6f527]/20 bg-[#12180c] p-4 flex items-start gap-3">
                  <QrCode className="h-5 w-5 text-[#c6f527] shrink-0 mt-0.5" />
                  <div className="space-y-0.5 text-xs">
                    <p className="font-semibold text-white">
                      Instant QR pairing{" "}
                      <span className="ml-1.5 font-mono text-[10px] text-[#c6f527]">
                        No install, just scan the QR
                      </span>
                    </p>
                    <p className="text-zinc-400">
                      After entering your Auth Token in the desktop app, pair
                      your phone on the same Wi-Fi or customize your prepared
                      interview stories inside Knowledge Engine.
                    </p>
                  </div>
                </div>
              </div>

              {/* Section A: 1-Click Screen Capture • Hands-Free AI Status Card */}
              <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/80 p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#a3e635]/30 bg-[#a3e635]/10">
                    <Eye className="h-5 w-5 text-[#a3e635]" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-white">
                      1-Click Screen Capture • Hands-Free AI
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Capture &amp; solve on-screen coding questions with 1 silent
                      tap or press Alt+S.
                    </p>
                  </div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-bold tracking-wide text-emerald-400">
                  ✓ ACTIVE
                </span>
              </div>

              {/* Section B: Recent Sessions Duration Table */}
              <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/80 overflow-hidden">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] bg-[#09090b]/80 px-6 py-4">
                  <div className="flex items-center gap-2.5">
                    <Clock className="h-4.5 w-4.5 text-[#a3e635]" />
                    <h3 className="text-sm font-bold text-white">
                      Recent Sessions
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTabChange("history")}
                    className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#a3e635] hover:text-[#bef264] transition-colors cursor-pointer"
                  >
                    VIEW ALL
                  </button>
                </div>

                {recentSessions.length === 0 ? (
                  <div className="px-6 py-8 text-center text-xs text-zinc-400">
                    No recorded sessions yet. Click{" "}
                    <span className="font-semibold text-[#a3e635]">Start</span>{" "}
                    in the Crackpilot Desktop or Web overlay to track your live
                    session duration automatically.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-white/[0.06] bg-[#09090b]/50 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                          <th className="px-6 py-3 font-semibold">DATE</th>
                          <th className="px-6 py-3 font-semibold">ROLE</th>
                          <th className="px-6 py-3 font-semibold">DURATION</th>
                          <th className="px-6 py-3 text-right font-semibold">
                            STATUS
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05] text-xs">
                        {recentSessions.slice(0, 6).map((sess) => {
                          const isLive = sess.status === "active";
                          return (
                            <tr
                              key={sess.id}
                              className="hover:bg-white/[0.02] transition-colors"
                            >
                              <td className="px-6 py-3.5 text-zinc-300 whitespace-nowrap">
                                {formatRecentSessionDate(sess.startedAt)}
                              </td>
                              <td className="px-6 py-3.5 font-medium text-white max-w-[260px] truncate">
                                {sess.role || profile.role || "Interview Session"}
                              </td>
                              <td className="px-6 py-3.5 font-mono text-zinc-300 whitespace-nowrap tabular-nums">
                                {formatRecentSessionDuration(sess.durationSeconds)}
                              </td>
                              <td className="px-6 py-3.5 text-right whitespace-nowrap">
                                {isLive ? (
                                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#a3e635]/40 bg-[#a3e635]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#a3e635]">
                                    <span className="h-1.5 w-1.5 rounded-full bg-[#a3e635] animate-pulse" />
                                    Active
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
                                    Completed
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Software Keyboard Shortcuts Card */}
              <div
                id="workspace-keyboard-shortcuts"
                className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#b4f416]/25 bg-[#b4f416]/10">
                      <Keyboard className="h-4.5 w-4.5 text-[#b4f416]" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-white">
                        Software Keyboard Shortcuts
                      </h2>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Use these global hotkeys anytime during a live session
                        to control Crackpilot without touching your mouse.
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center rounded-md border border-[#b4f416]/30 bg-[#b4f416]/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-[#b4f416]">
                    Windows &amp; Mac Ready
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {SOFTWARE_SHORTCUTS.map((shortcut) => (
                    <div
                      key={shortcut.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0c0e12] px-4 py-3.5 transition-colors hover:border-[#b4f416]/35"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2">
                          <h3 className="text-xs font-semibold text-white leading-snug">
                            {shortcut.title}
                          </h3>
                          {shortcut.isGlobalOs && (
                            <span className="rounded bg-[#b4f416]/12 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-[#b4f416]">
                              Global
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] leading-relaxed text-zinc-400">
                          {shortcut.description}
                        </p>
                      </div>

                      <div className="shrink-0 flex flex-col items-end gap-1.5 pt-0.5">
                        <div className="inline-flex items-center gap-1">
                          {shortcut.keys.map((keyLabel, idx) => {
                            const isPrimary = idx === shortcut.keys.length - 1;
                            return (
                              <span
                                key={`${shortcut.id}-${keyLabel}-${idx}`}
                                className="inline-flex items-center gap-1"
                              >
                                {idx > 0 && (
                                  <span className="font-mono text-[10px] text-zinc-500">
                                    +
                                  </span>
                                )}
                                <kbd
                                  className={
                                    isPrimary
                                      ? "inline-flex min-w-[24px] items-center justify-center rounded-md border border-[#b4f416]/45 bg-[#b4f416]/12 px-2 py-0.5 font-mono text-[11px] font-bold text-[#b4f416] shadow-[inset_0_-1px_0_rgba(180,244,22,0.25)]"
                                      : "inline-flex min-w-[24px] items-center justify-center rounded-md border border-white/15 bg-[#161a22] px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-200 shadow-[inset_0_-1px_0_rgba(255,255,255,0.08)]"
                                  }
                                >
                                  {keyLabel}
                                </kbd>
                              </span>
                            );
                          })}
                        </div>
                        {shortcut.altKeys && (
                          <div className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-500">
                            <span>or</span>
                            {shortcut.altKeys.map((keyLabel, idx) => {
                              const isPrimary =
                                idx === shortcut.altKeys!.length - 1;
                              return (
                                <span
                                  key={`${shortcut.id}-alt-${keyLabel}-${idx}`}
                                  className="inline-flex items-center gap-0.5"
                                >
                                  {idx > 0 && (
                                    <span className="text-[9px] text-zinc-600">
                                      +
                                    </span>
                                  )}
                                  <kbd
                                    className={
                                      isPrimary
                                        ? "inline-flex items-center justify-center rounded border border-[#b4f416]/30 bg-[#b4f416]/8 px-1.5 py-0.5 text-[10px] font-semibold text-[#b4f416]"
                                        : "inline-flex items-center justify-center rounded border border-white/10 bg-[#141820] px-1.5 py-0.5 text-[10px] font-medium text-zinc-300"
                                    }
                                  >
                                    {keyLabel}
                                  </kbd>
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* TARGET PROFILE TAB */}
          {activeTab === "profile" && (
            <form onSubmit={handleSaveProfile} className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-white">
                  Target Profile
                </h1>
                <p className="mt-1 text-xs text-zinc-400">
                  Fill in your Target Role, Experience, Core Skills, Answer
                  Style, Resume, and Job Description, then click Save Target
                  Profile at the bottom to sync with Crackpilot.
                </p>
              </div>

              <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 grid gap-5 sm:grid-cols-2">
                <div className="space-y-2.5">
                  <SearchableSelect
                    id="target-job-role-select"
                    label="Target Role / Session Specialization Category"
                    options={TARGET_JOB_ROLES}
                    value={
                      isCustomRoleSelected
                        ? CUSTOM_ROLE_OPTION
                        : draftProfile.role
                    }
                    onChange={(selected) => {
                      if (selected === CUSTOM_ROLE_OPTION) {
                        setIsCustomRoleSelected(true);
                        setDraftProfile((p) => ({
                          ...p,
                          role: customRoleInput.trim() || CUSTOM_ROLE_OPTION,
                          skills: p.role === (customRoleInput.trim() || CUSTOM_ROLE_OPTION) ? p.skills : "",
                        }));
                      } else {
                        setIsCustomRoleSelected(false);
                        setDraftProfile((p) => ({
                          ...p,
                          role: selected,
                          // Clear previous role's skills so unrelated tech stacks never carry over
                          skills: p.role === selected ? p.skills : "",
                        }));
                      }
                    }}
                    placeholder="Select specialization..."
                    searchPlaceholder={`Search ${TARGET_JOB_ROLES.length} roles (e.g. Oracle ERP, Primavera, Teleperformance, DevOps)...`}
                    searchAliases={ROLE_SEARCH_ALIASES}
                    searchable
                  />

                  {/* Clean Top Role Tabs */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {QUICK_ROLE_TABS.map((tab) => {
                      const active =
                        !isCustomRoleSelected && draftProfile.role === tab.role;
                      return (
                        <button
                          key={tab.role}
                          type="button"
                          onClick={() => {
                            setIsCustomRoleSelected(false);
                            setDraftProfile((p) => ({
                              ...p,
                              role: tab.role,
                              skills: p.role === tab.role ? p.skills : "",
                            }));
                          }}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                            active
                              ? "border-[#a3e635] bg-[#a3e635]/15 text-[#a3e635]"
                              : "border-white/10 bg-[#09090b] text-zinc-300 hover:border-[#a3e635]/40 hover:text-white"
                          }`}
                        >
                          <span>{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {isCustomRoleSelected && (
                    <input
                      type="text"
                      value={customRoleInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomRoleInput(val);
                        setDraftProfile((p) => ({
                          ...p,
                          role: val.trim() || CUSTOM_ROLE_OPTION,
                        }));
                      }}
                      placeholder="Enter your custom role or specialization..."
                      className="w-full rounded-lg border border-[#b4f416]/40 bg-[#0a0a0a] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
                    />
                  )}
                </div>

                <SearchableSelect
                  id="experience-level-select"
                  label="Experience Level"
                  options={EXPERIENCE_LEVELS}
                  value={
                    EXPERIENCE_LEVELS.includes(
                      draftProfile.experience as (typeof EXPERIENCE_LEVELS)[number]
                    )
                      ? draftProfile.experience
                      : EXPERIENCE_LEVELS[1]
                  }
                  onChange={(selected) =>
                    setDraftProfile((p) => ({ ...p, experience: selected }))
                  }
                  placeholder="Select experience level..."
                  searchPlaceholder="Filter experience level..."
                  searchable={false}
                />

                {/* Dynamic Role-Based Core Skills Input + Clickable Skill Chips */}
                {(() => {
                  const activeRoleKey = isCustomRoleSelected
                    ? CUSTOM_ROLE_OPTION
                    : draftProfile.role;
                  const suggestedSkills = getSuggestedSkillsForRole(activeRoleKey);
                  const allVisibleSelected =
                    suggestedSkills.length > 0 &&
                    suggestedSkills.every((s) =>
                      hasSkillInCsv(draftProfile.skills, s)
                    );
                  const suggestedSet = new Set(
                    suggestedSkills.map((s) => s.trim().toLowerCase())
                  );
                  const customSelectedSkills = parseSkillsCsv(
                    draftProfile.skills
                  ).filter((s) => !suggestedSet.has(s.toLowerCase()));

                  const dropdownQuery = customSkillDraft.trim().toLowerCase();
                  const dropdownOptions = ALL_TECHNOLOGIES_SKILLS.filter(
                    (tech) =>
                      !hasSkillInCsv(draftProfile.skills, tech) &&
                      (!dropdownQuery ||
                        tech.toLowerCase().includes(dropdownQuery))
                  ).slice(0, 40);

                  const commitCustomSkill = (explicitSkill?: string) => {
                    const source =
                      typeof explicitSkill === "string"
                        ? explicitSkill
                        : customSkillDraft;
                    const cleaned = parseSkillsCsv(source);
                    if (cleaned.length === 0) return;
                    setDraftProfile((p) => ({
                      ...p,
                      skills: mergeAllSkillsInCsv(p.skills, cleaned),
                    }));
                    setCustomSkillDraft("");
                  };

                  return (
                    <div className="space-y-2.5 sm:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor="core-skills-input"
                          className="text-xs font-medium text-zinc-300"
                        >
                          Core Skills &amp; Tech Stack
                        </label>
                        <span className="text-[11px] text-zinc-500">
                          Click chips, pick from additional skills dropdown, or press Enter to add custom tags
                        </span>
                      </div>

                      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                        <div className="relative">
                          <input
                            id="core-skills-input"
                            type="text"
                            value={draftProfile.skills}
                            onChange={(e) =>
                              setDraftProfile((p) => ({
                                ...p,
                                skills: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                setDraftProfile((p) => ({
                                  ...p,
                                  skills: parseSkillsCsv(p.skills).join(", "),
                                }));
                              }
                            }}
                            placeholder={
                              suggestedSkills.slice(0, 5).join(", ") ||
                              "Select chips below or type comma-separated core skills..."
                            }
                            className="w-full rounded-lg border border-white/10 bg-[#09090b] pl-3.5 pr-16 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                          />
                          {draftProfile.skills.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                setDraftProfile((p) => ({ ...p, skills: "" }))
                              }
                              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#181818] px-2 py-1 text-[11px] font-medium text-zinc-400 hover:border-white/25 hover:text-white transition-colors cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                              <span>Clear</span>
                            </button>
                          )}
                        </div>

                        <div
                          ref={skillDropdownRef}
                          className="relative flex items-center gap-1.5"
                        >
                          <div className="relative">
                            <input
                              type="text"
                              aria-label="Add custom skill"
                              value={customSkillDraft}
                              onFocus={() => setShowSkillDropdown(true)}
                              onClick={() => setShowSkillDropdown(true)}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setShowSkillDropdown(true);
                                if (raw.includes(",")) {
                                  const parts = parseSkillsCsv(raw);
                                  if (parts.length > 0) {
                                    setDraftProfile((p) => ({
                                      ...p,
                                      skills: mergeAllSkillsInCsv(p.skills, parts),
                                    }));
                                  }
                                  setCustomSkillDraft("");
                                } else {
                                  setCustomSkillDraft(raw);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === ",") {
                                  e.preventDefault();
                                  commitCustomSkill();
                                } else if (e.key === "Escape") {
                                  setShowSkillDropdown(false);
                                }
                              }}
                              placeholder="Add custom skill"
                              className="w-52 rounded-lg border border-white/10 bg-[#09090b] pl-3 pr-7 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                            />
                            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                          </div>
                          <button
                            type="button"
                            onClick={() => commitCustomSkill()}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#a3e635]/40 bg-[#a3e635]/15 px-3 py-2.5 text-xs font-semibold text-[#a3e635] hover:bg-[#a3e635]/25 transition-colors cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add</span>
                          </button>

                          {showSkillDropdown && (
                            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-white/10 bg-[#09090b] shadow-2xl overflow-hidden">
                              <div className="border-b border-white/[0.06] bg-zinc-900/90 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                                Popular Technologies &amp; Tools
                              </div>
                              <div className="max-h-56 overflow-y-auto py-1">
                                {dropdownOptions.length === 0 ? (
                                  <div className="px-3 py-2 text-xs text-zinc-400">
                                    {customSkillDraft.trim()
                                      ? `Press Enter or click + Add to add "${customSkillDraft.trim()}"`
                                      : "All listed technologies already selected."}
                                  </div>
                                ) : (
                                  dropdownOptions.map((opt) => (
                                    <button
                                      key={`dd-${opt}`}
                                      type="button"
                                      onMouseDown={(ev) => {
                                        ev.preventDefault();
                                        commitCustomSkill(opt);
                                      }}
                                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-lime-400/15 hover:text-lime-400 transition-colors cursor-pointer"
                                    >
                                      <span className="truncate">{opt}</span>
                                      <Plus className="h-3 w-3 shrink-0 opacity-75" />
                                    </button>
                                  ))
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {customSelectedSkills.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500 mr-1">
                            Added Skills:
                          </span>
                          {customSelectedSkills.map((tag) => (
                            <button
                              key={`custom-${tag}`}
                              type="button"
                              onClick={() =>
                                setDraftProfile((p) => ({
                                  ...p,
                                  skills: toggleSkillInCsv(p.skills, tag),
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[#a3e635] bg-[#a3e635]/15 px-2.5 py-1 text-xs font-medium text-[#a3e635] cursor-pointer"
                            >
                              <span>{tag}</span>
                              <X className="h-3 w-3" />
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="rounded-xl border border-white/[0.06] bg-[#09090b] p-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                            Suggested Core Skills for{" "}
                            <span className="text-zinc-300">{activeRoleKey}</span>
                          </p>
                          <span className="font-mono text-[10px] text-zinc-500">
                            {parseSkillsCsv(draftProfile.skills).length} selected
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setDraftProfile((p) => ({
                                ...p,
                                skills: allVisibleSelected
                                  ? removeSkillsFromCsv(p.skills, suggestedSkills)
                                  : mergeAllSkillsInCsv(p.skills, suggestedSkills),
                              }))
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-bold transition-colors cursor-pointer ${
                              allVisibleSelected
                                ? "border-[#a3e635] bg-[#a3e635] text-[#09090b]"
                                : "border-[#a3e635]/50 bg-[#a3e635]/12 text-[#a3e635] hover:bg-[#a3e635]/20"
                            }`}
                          >
                            <Sparkles className="h-3 w-3" />
                            <span>All Technologies</span>
                          </button>
                          {suggestedSkills.map((chip) => {
                            const selected = hasSkillInCsv(
                              draftProfile.skills,
                              chip
                            );
                            return (
                              <button
                                key={chip}
                                type="button"
                                onClick={() =>
                                  setDraftProfile((p) => ({
                                    ...p,
                                    skills: toggleSkillInCsv(p.skills, chip),
                                  }))
                                }
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                  selected
                                    ? "border-[#a3e635] bg-[#a3e635]/15 text-[#a3e635]"
                                    : "border-white/10 bg-[#141414] text-zinc-300 hover:border-[#a3e635]/45 hover:text-white"
                                }`}
                              >
                                {selected && <Check className="h-3 w-3" />}
                                <span>{chip}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">
                    Answer Language
                  </span>
                  <select
                    value={draftProfile.answerLanguage}
                    onChange={(e) =>
                      setDraftProfile((p) => ({
                        ...p,
                        answerLanguage: e.target.value as AnswerLanguage,
                      }))
                    }
                    className="w-full rounded-lg border border-white/10 bg-[#0a0a0a] px-3 py-2.5 text-sm text-white focus:border-[#b4f416] focus:outline-none"
                  >
                    <option value="English">English</option>
                    <option value="Hinglish">Hinglish (Hindi + English)</option>
                    <option value="Hindi">हिन्दी (Hindi)</option>
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">
                    Answer Style (Natural Human Speech)
                  </span>
                  <select
                    value={normalizeAnswerStyle(draftProfile.answerStyle)}
                    onChange={(e) =>
                      setDraftProfile((p) => ({
                        ...p,
                        answerStyle: e.target.value as AnswerStyle,
                      }))
                    }
                    className="w-full rounded-lg border border-white/10 bg-[#0a0a0a] px-3 py-2.5 text-sm text-white focus:border-[#b4f416] focus:outline-none"
                  >
                    {ANSWER_STYLES.map((styleOpt) => (
                      <option key={styleOpt} value={styleOpt}>
                        {styleOpt}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Dedicated DSA Coding & Assessment Mode Toggle + Preferred Language */}
                <div
                  className={`sm:col-span-2 rounded-xl border p-4 transition-colors space-y-3.5 ${
                    draftProfile.dsaModeEnabled
                      ? "border-[#b4f416]/50 bg-[#141a0b]"
                      : "border-white/[0.08] bg-[#0a0a0a]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                          draftProfile.dsaModeEnabled
                            ? "border-[#b4f416]/50 bg-[#b4f416]/15 text-[#b4f416]"
                            : "border-white/10 bg-[#141414] text-zinc-400"
                        }`}
                      >
                        <Code2 className="h-4 w-4" />
                      </span>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-white">
                            DSA Coding / Assessment Mode
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                              draftProfile.dsaModeEnabled
                                ? "bg-[#b4f416] text-[#0a0a0a]"
                                : "bg-white/[0.07] text-zinc-400"
                            }`}
                          >
                            {draftProfile.dsaModeEnabled ? "ON" : "OFF"}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-zinc-400">
                          Activates the 5-step Live Coding Teleprompter (no premature code dump), OA auto-solver (Full Coding / Bug-Fix / MCQ / Work-Style), and zero-recapture voice follow-ups. Keep OFF for standard non-coding interviews.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(draftProfile.dsaModeEnabled)}
                      onClick={() =>
                        setDraftProfile((p) => ({
                          ...p,
                          dsaModeEnabled: !p.dsaModeEnabled,
                          preferredLanguage: normalizeProgrammingLanguage(
                            p.preferredLanguage
                          ),
                        }))
                      }
                      className={`relative inline-flex h-7 w-13 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                        draftProfile.dsaModeEnabled
                          ? "border-[#b4f416] bg-[#b4f416]"
                          : "border-white/15 bg-[#1b1b1b]"
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full transition-transform ${
                          draftProfile.dsaModeEnabled
                            ? "translate-x-6.5 bg-[#0a0a0a]"
                            : "translate-x-1 bg-zinc-400"
                        }`}
                      />
                    </button>
                  </div>

                  {draftProfile.dsaModeEnabled && (
                    <div className="grid gap-3 border-t border-[#b4f416]/20 pt-3.5 sm:grid-cols-2 items-center">
                      <label className="block space-y-1.5">
                        <span className="text-xs font-semibold text-[#b4f416]">
                          Preferred Programming Language
                        </span>
                        <select
                          value={normalizeProgrammingLanguage(
                            draftProfile.preferredLanguage
                          )}
                          onChange={(e) =>
                            setDraftProfile((p) => ({
                              ...p,
                              preferredLanguage: e.target
                                .value as ProgrammingLanguage,
                            }))
                          }
                          className="w-full rounded-lg border border-[#b4f416]/45 bg-[#0a0a0a] px-3 py-2 text-sm font-semibold text-white focus:border-[#b4f416] focus:outline-none"
                        >
                          {PROGRAMMING_LANGUAGES.map((lang) => (
                            <option key={lang} value={lang}>
                              {lang}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="text-xs leading-relaxed text-zinc-300">
                        All brute-force snippets, optimal solutions, OA code fixes, and live voice follow-ups will strictly generate clean, bug-free{" "}
                        <strong className="text-[#b4f416]">
                          {normalizeProgrammingLanguage(
                            draftProfile.preferredLanguage
                          )}
                        </strong>{" "}
                        code.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                {/* Resume Upload */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-[#b4f416]" />
                      <h2 className="text-sm font-bold text-white">
                        Candidate Resume
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#121820] px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/[0.08] transition-colors cursor-pointer">
                        <Upload className="h-3.5 w-3.5 text-[#b4f416]" />
                        <span>
                          {extractingResume
                            ? "Extracting..."
                            : "Upload PDF / TXT"}
                        </span>
                        <input
                          ref={resumeInputRef}
                          type="file"
                          accept=".pdf,.txt,.md,.doc,.docx"
                          className="hidden"
                          onChange={(e) =>
                            void handleUploadDoc(e.target.files?.[0], "resume")
                          }
                        />
                      </label>
                      {(draftProfile.resumeFileName ||
                        draftProfile.resumeText.trim().length > 0) && (
                        <button
                          type="button"
                          onClick={() => handleRemoveDoc("resume")}
                          title="Remove uploaded resume"
                          aria-label="Remove uploaded resume"
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {draftProfile.resumeFileName && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[#b4f416]/25 bg-[#b4f416]/10 px-3 py-1.5">
                      <span className="truncate font-mono text-[11px] text-[#b4f416]">
                        File: {draftProfile.resumeFileName}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDoc("resume")}
                        title="Remove resume file"
                        aria-label="Remove resume file"
                        className="rounded p-0.5 text-zinc-300 hover:bg-rose-500/25 hover:text-rose-200 transition-colors cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <textarea
                    rows={8}
                    value={draftProfile.resumeText}
                    onChange={(e) =>
                      setDraftProfile((p) => ({
                        ...p,
                        resumeText: e.target.value,
                      }))
                    }
                    placeholder="Upload your Resume PDF/TXT or paste your experience, projects, and metrics here..."
                    className="w-full rounded-lg border border-white/10 bg-[#070a0e] p-3 text-xs leading-relaxed text-zinc-200 placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
                  />
                </div>

                {/* JD Upload */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-[#b4f416]" />
                      <h2 className="text-sm font-bold text-white">
                        Job Description (JD)
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#121820] px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/[0.08] transition-colors cursor-pointer">
                        <Upload className="h-3.5 w-3.5 text-[#b4f416]" />
                        <span>
                          {extractingJd ? "Extracting..." : "Upload PDF / TXT"}
                        </span>
                        <input
                          ref={jdInputRef}
                          type="file"
                          accept=".pdf,.txt,.md,.doc,.docx"
                          className="hidden"
                          onChange={(e) =>
                            void handleUploadDoc(e.target.files?.[0], "jd")
                          }
                        />
                      </label>
                      {(draftProfile.jdFileName ||
                        draftProfile.jdText.trim().length > 0) && (
                        <button
                          type="button"
                          onClick={() => handleRemoveDoc("jd")}
                          title="Remove job description"
                          aria-label="Remove job description"
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-100 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {draftProfile.jdFileName && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[#b4f416]/25 bg-[#b4f416]/10 px-3 py-1.5">
                      <span className="truncate font-mono text-[11px] text-[#b4f416]">
                        File: {draftProfile.jdFileName}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDoc("jd")}
                        title="Remove JD file"
                        aria-label="Remove JD file"
                        className="rounded p-0.5 text-zinc-300 hover:bg-rose-500/25 hover:text-rose-200 transition-colors cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <textarea
                    rows={8}
                    value={draftProfile.jdText}
                    onChange={(e) =>
                      setDraftProfile((p) => ({ ...p, jdText: e.target.value }))
                    }
                    placeholder="Upload the Job Description PDF/TXT or paste role responsibilities and requirements here..."
                    className="w-full rounded-lg border border-white/10 bg-[#070a0e] p-3 text-xs leading-relaxed text-zinc-200 placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
                  />
                </div>
              </div>

              {/* Bottom Save Target Profile Bar */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#111111] px-6 py-4">
                <div className="min-w-0 flex-1">
                  {profileNotice ? (
                    <p className="text-xs font-medium text-emerald-300">
                      {profileNotice}
                    </p>
                  ) : (
                    <p className="text-xs text-zinc-400">
                      Save your Target Profile to sync Role, Experience, Core
                      Skills, Resume, JD, and DSA settings with Crackpilot.
                    </p>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex items-center gap-2 rounded-full bg-[#b4f416] px-6 py-2.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>
                    {savingProfile ? "Saving..." : "Save Target Profile"}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* KNOWLEDGE ENGINE TAB */}
          {activeTab === "knowledge" && (
            <KnowledgeEnginePanel tokenKey={tokenState?.token} />
          )}

          {/* SESSION HISTORY TAB */}
          {activeTab === "history" && !isAgentRole && <SessionHistoryPanel />}

          {/* BILLING & CREDITS TAB */}
          {activeTab === "billing" && !isAgentRole && (
            <BillingPaymentsPanel
              user={user}
              tokenState={tokenState}
              pendingCheckoutPlan={pendingCheckoutPlan}
              onTokenChange={onTokenChange}
              onUserCreditsChange={onUserCreditsChange}
              onPendingCreditsChange={onPendingCreditsChange}
              onClearPendingCheckoutPlan={onClearPendingCheckoutPlan}
              onGoOverview={() => onTabChange("overview")}
            />
          )}

          {/* UPDATE PASSWORD TAB */}
          {activeTab === "password" && <UpdatePasswordPanel user={user} />}

          {/* ACCOUNT SETTINGS TAB */}
          {activeTab === "settings" && !isAgentRole && (
            <AccountSettingsPanel
              user={user}
              onAccountDeleted={() => {
                if (onAccountDeleted) {
                  onAccountDeleted();
                } else {
                  onLogout();
                }
              }}
            />
          )}

          {/* SUPPORT TICKET TAB */}
          {activeTab === "support" && <SupportTicketPanel user={user} />}

          {/* BOOK A DEMO TAB */}
          {activeTab === "demo" && !isAgentRole && (
            <BookDemoPanel user={user} />
          )}

          {/* REVIEW CRACKPILOT TAB */}
          {activeTab === "review" && !isAgentRole && (
            <ReviewSessionPanel user={user} profile={profile} />
          )}
        </div>
      </main>

      {/* Floating WhatsApp Quick-Support Button */}
      <a
        href="https://wa.me/?text=Hi%20CrackPilot%20Support%2C%20I%20need%20help%20with%20my%20account."
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Quick WhatsApp Support"
        title="Chat on WhatsApp Support"
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#25D366] hover:bg-[#22c55e] text-[#050709] font-semibold text-xs px-4 py-3 shadow-[0_10px_30px_rgba(37,211,102,0.3)] transition-transform hover:scale-105"
      >
        <MessageCircle className="h-4 w-4 fill-current" />
        <span className="hidden sm:inline">WhatsApp Support</span>
      </a>
    </div>
  );
}
