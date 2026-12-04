import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Circle,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Menu,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  UserPlus,
  Users,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import {
  getPortalBearerToken,
  getPortalSessionRole,
  setPortalSessionAuth,
} from "../lib/clientStore";
import {
  MIN_WITHDRAWAL_INR,
  computeWithdrawableBalance,
} from "../utils/referralCommission";
import {
  SuperAdminCommissionConsole,
  getWithdrawalStatusBadgeClass,
} from "./SuperAdminCommissionConsole";
import type {
  AssignedReferralRecord,
  EmailEligibilityCheckResult,
  EmployeeBankDetails,
  LedgerTransactionRecord,
  MonthlyMetricPoint,
  PortalActivityLogRecord,
  ReferralPortalEmployee,
  WithdrawalRequestRecord,
} from "../types";

export type PortalSubView =
  | "login"
  | "employee_dashboard"
  | "employee_add_user"
  | "employee_wallet"
  | "employee_password"
  | "admin_dashboard";

interface ReferralPortalProps {
  initialView: PortalSubView;
  onNavigatePath: (path: string) => void;
  onBackHome: () => void;
  onOpenLicenseAdmin?: () => void;
}

interface AgentDashboardData {
  employee: ReferralPortalEmployee;
  monthlySeries: MonthlyMetricPoint[];
  referrals: AssignedReferralRecord[];
  withdrawals: WithdrawalRequestRecord[];
  ledger: LedgerTransactionRecord[];
  activityLogs: PortalActivityLogRecord[];
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount || 0).toLocaleString("en-IN")}`;
}

function formatInrDecimal(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getPlanBadgeClass(badge: string): string {
  const up = (badge || "").toUpperCase();
  if (up.includes("HALF")) {
    return "border-sky-500/35 bg-sky-500/12 text-sky-300";
  }
  if (up.includes("40") || up.includes("30")) {
    return "border-amber-500/35 bg-amber-500/12 text-amber-300";
  }
  return "border-[#a3e635]/35 bg-[#a3e635]/12 text-[#a3e635]";
}

function getActionBadgeClass(action: string): string {
  const lower = (action || "").toLowerCase();
  if (lower.includes("renewal")) {
    return "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#bef264]";
  }
  if (lower.includes("assigned")) {
    return "border-emerald-500/35 bg-emerald-500/12 text-emerald-300";
  }
  if (lower.includes("email checked")) {
    return "border-sky-500/35 bg-sky-500/12 text-sky-300";
  }
  if (lower.includes("payout") || lower.includes("withdrawal")) {
    return "border-amber-500/35 bg-amber-500/12 text-amber-300";
  }
  if (lower.includes("login") || lower.includes("password")) {
    return "border-zinc-500/35 bg-zinc-500/15 text-zinc-200";
  }
  return "border-white/15 bg-white/[0.05] text-zinc-300";
}

function buildSmoothCurvePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${midX} ${p0.y.toFixed(1)}, ${midX} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function MonthlyEarningsAreaChart({ points }: { points: MonthlyMetricPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const safePoints =
    points.length > 0
      ? points
      : [
          { month: "Jan", earnings: 0, registrations: 0 },
          { month: "Feb", earnings: 0, registrations: 0 },
          { month: "Mar", earnings: 0, registrations: 0 },
          { month: "Apr", earnings: 0, registrations: 0 },
          { month: "May", earnings: 0, registrations: 0 },
          { month: "Jun", earnings: 0, registrations: 0 },
        ];

  const maxVal = Math.max(500, ...safePoints.map((p) => p.earnings));
  const w = 460;
  const h = 176;
  const padX = 28;
  const padY = 22;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;

  const coords = safePoints.map((p, idx) => {
    const x =
      safePoints.length > 1
        ? padX + (idx / (safePoints.length - 1)) * innerW
        : padX + innerW / 2;
    const y = padY + innerH - (p.earnings / maxVal) * innerH;
    return { x, y, ...p };
  });

  const linePath = buildSmoothCurvePath(coords);
  const baselineY = padY + innerH;
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : "";

  const activePoint =
    hoveredIdx !== null && coords[hoveredIdx]
      ? coords[hoveredIdx]
      : coords[coords.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-400">
          {activePoint ? `${activePoint.month} Commission` : "6-Month Trend"}
        </span>
        <span className="font-mono font-bold tabular-nums text-[#a3e635]">
          {activePoint ? formatInr(activePoint.earnings) : "₹0"}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 overflow-visible">
        <defs>
          <linearGradient id="crackpilotLimeArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a3e635" stopOpacity="0.34" />
            <stop offset="65%" stopColor="#84cc16" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#84cc16" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((ratio) => {
          const y = padY + innerH * (1 - ratio);
          return (
            <g key={ratio}>
              <line
                x1={padX}
                y1={y}
                x2={w - padX}
                y2={y}
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <text
                x={padX - 6}
                y={y + 3}
                textAnchor="end"
                fill="rgba(161,161,170,0.65)"
                fontSize="9"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {ratio === 0 ? "0" : Math.round(maxVal * ratio)}
              </text>
            </g>
          );
        })}
        {areaPath && <path d={areaPath} fill="url(#crackpilotLimeArea)" />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#a3e635"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {coords.map((c, idx) => {
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={c.month}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <circle
                cx={c.x}
                cy={c.y}
                r={isHovered ? 6 : 4}
                fill="#0a0d10"
                stroke="#a3e635"
                strokeWidth={isHovered ? 2.5 : 2}
              />
              <text
                x={c.x}
                y={h - 2}
                textAnchor="middle"
                fill={isHovered ? "#a3e635" : "rgba(161,161,170,0.8)"}
                fontSize="10"
                fontWeight={isHovered ? "700" : "500"}
              >
                {c.month}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function UserRegistrationsBarChart({
  points,
}: {
  points: MonthlyMetricPoint[];
}) {
  const safePoints =
    points.length > 0
      ? points
      : [
          { month: "Jan", earnings: 0, registrations: 0 },
          { month: "Feb", earnings: 0, registrations: 0 },
          { month: "Mar", earnings: 0, registrations: 0 },
          { month: "Apr", earnings: 0, registrations: 0 },
          { month: "May", earnings: 0, registrations: 0 },
          { month: "Jun", earnings: 0, registrations: 0 },
        ];

  const maxRegs = Math.max(4, ...safePoints.map((p) => p.registrations));
  const totalRegs = safePoints.reduce((s, p) => s + p.registrations, 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-400">Referred Users by Month</span>
        <span className="font-mono font-bold tabular-nums text-[#a3e635]">
          {totalRegs} Users
        </span>
      </div>
      <div className="h-44 flex items-end justify-between gap-2.5 pt-4 pb-1 px-1">
        {safePoints.map((p) => {
          const pct = Math.max(
            p.registrations > 0 ? 14 : 4,
            Math.round((p.registrations / maxRegs) * 100)
          );
          return (
            <div
              key={p.month}
              className="flex-1 h-full flex flex-col items-center justify-end gap-1.5 group"
            >
              <span className="text-[11px] font-mono font-semibold tabular-nums text-zinc-400 group-hover:text-[#a3e635] transition-colors">
                {p.registrations}
              </span>
              <div className="w-full max-w-[42px] flex-1 flex items-end rounded-t-md bg-white/[0.03] overflow-hidden border border-white/[0.04]">
                <div
                  style={{ height: `${pct}%` }}
                  className={`w-full rounded-t-md transition-all duration-300 ${
                    p.registrations > 0
                      ? "bg-gradient-to-t from-[#84cc16] to-[#a3e635] group-hover:brightness-110"
                      : "bg-white/[0.08]"
                  }`}
                />
              </div>
              <span className="text-[10px] font-medium text-zinc-500 group-hover:text-zinc-300">
                {p.month}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ReferralPortal({
  initialView,
  onNavigatePath,
  onBackHome,
  onOpenLicenseAdmin,
}: ReferralPortalProps) {
  const [subView, setSubView] = useState<PortalSubView>(initialView);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Dual-Role Login State
  const [loginRole, setLoginRole] = useState<"agent" | "admin">("agent");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Agent Portal Data State
  const [agentData, setAgentData] = useState<AgentDashboardData | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentNotice, setAgentNotice] = useState<string | null>(null);

  // Screen 2: Add Referral & Live Check State
  const [referralEmail, setReferralEmail] = useState("");
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [assigningUser, setAssigningUser] = useState(false);
  const [emailCheckResult, setEmailCheckResult] =
    useState<EmailEligibilityCheckResult | null>(null);
  const [referralSearch, setReferralSearch] = useState("");

  // Screen 3: Wallet & Bank Details State
  const [bankForm, setBankForm] = useState<EmployeeBankDetails>({
    accountHolderName: "",
    accountNumber: "",
    ifscCode: "",
    bankName: "",
    upiId: "",
  });
  const [savingBank, setSavingBank] = useState(false);
  const [payoutUpi, setPayoutUpi] = useState("");
  const [payoutAmount, setPayoutAmount] = useState("");
  const [submittingPayout, setSubmittingPayout] = useState(false);

  // Self-Service Change Password Modal State
  const [passwordModalOpen, setPasswordModalOpen] = useState(
    initialView === "employee_password"
  );
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // Sync subView when URL changes externally
  useEffect(() => {
    setSubView(initialView);
    if (initialView === "employee_password") {
      setPasswordModalOpen(true);
    }
  }, [initialView]);

  const navigatePortal = useCallback(
    (next: PortalSubView, path: string) => {
      setSubView(next);
      setMobileMenuOpen(false);
      onNavigatePath(path);
    },
    [onNavigatePath]
  );

  const handlePortalLogout = useCallback(async () => {
    const token = getPortalBearerToken();
    try {
      await fetch(apiUrl("/api/portal/logout"), {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    } catch {
      // Ignore network errors during logout
    }
    setPortalSessionAuth(null, null);
    setAgentData(null);
    setEmailCheckResult(null);
    setPasswordModalOpen(false);
    navigatePortal("login", "/portal/login");
  }, [navigatePortal]);

  const loadAgentDashboard = useCallback(async () => {
    const token = getPortalBearerToken();
    if (!token) {
      navigatePortal("login", "/portal/login");
      return;
    }
    setAgentLoading(true);
    setAgentError(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/dashboard"), {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        employee?: ReferralPortalEmployee;
        monthlySeries?: MonthlyMetricPoint[];
        referrals?: AssignedReferralRecord[];
        withdrawals?: WithdrawalRequestRecord[];
        ledger?: LedgerTransactionRecord[];
        activityLogs?: PortalActivityLogRecord[];
      };
      if (resp.status === 401 || resp.status === 403) {
        setPortalSessionAuth(null, null);
        navigatePortal("login", "/portal/login");
        return;
      }
      if (!resp.ok || !data.ok || !data.employee) {
        throw new Error(data.error || "Unable to load agent portal.");
      }
      setAgentData({
        employee: data.employee,
        monthlySeries: data.monthlySeries || [],
        referrals: data.referrals || [],
        withdrawals: data.withdrawals || [],
        ledger: data.ledger || [],
        activityLogs: data.activityLogs || [],
      });
      setBankForm(data.employee.bankDetails);
      setPayoutUpi((prev) => prev || data.employee?.bankDetails.upiId || "");
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : "Failed to load agent dashboard."
      );
    } finally {
      setAgentLoading(false);
    }
  }, [navigatePortal]);

  // Auth gate on mount / subView change
  useEffect(() => {
    const token = getPortalBearerToken();
    const role = getPortalSessionRole();

    if (subView === "login") {
      if (token && role === "admin") {
        navigatePortal("admin_dashboard", "/admin/dashboard");
      } else if (token && role === "employee") {
        navigatePortal("employee_dashboard", "/agent/dashboard");
      }
      return;
    }

    if (subView === "admin_dashboard") {
      if (!token || role !== "admin") {
        setLoginRole("admin");
        navigatePortal("login", "/portal/login");
      }
      return;
    }

    // Any agent view
    if (!token || role !== "employee") {
      setLoginRole("agent");
      navigatePortal("login", "/portal/login");
      return;
    }

    void loadAgentDashboard();
  }, [subView, navigatePortal, loadAgentDashboard]);

  // Login Submit
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    if (!loginEmail.trim() || !loginPassword) {
      setLoginError("Please enter both email address and password.");
      return;
    }
    setLoginLoading(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: loginRole === "admin" ? "super_admin" : "agent",
          email: loginEmail.trim(),
          password: loginPassword,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        role?: "employee" | "admin";
        portalToken?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.portalToken) {
        throw new Error(data.error || "Invalid credentials.");
      }
      const savedRole = data.role === "admin" ? "admin" : "employee";
      setPortalSessionAuth(data.portalToken, savedRole);
      setLoginPassword("");
      if (savedRole === "admin") {
        navigatePortal("admin_dashboard", "/admin/dashboard");
      } else {
        navigatePortal("employee_dashboard", "/agent/dashboard");
      }
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Login failed.");
    } finally {
      setLoginLoading(false);
    }
  };

  // Screen 2: Live Check Email (audited)
  const handleCheckEmail = async () => {
    const token = getPortalBearerToken();
    if (!token) return;
    setAgentError(null);
    setAgentNotice(null);
    if (!referralEmail.trim()) {
      setAgentError("Enter a customer Gmail/email address first.");
      return;
    }
    setCheckingEmail(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/check-email"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email: referralEmail.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        check?: EmailEligibilityCheckResult;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.check) {
        throw new Error(data.error || "Failed to verify customer email.");
      }
      setEmailCheckResult(data.check);
      void loadAgentDashboard();
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : "Email verification failed."
      );
    } finally {
      setCheckingEmail(false);
    }
  };

  // Screen 2: Assign User Referral
  const handleAssignReferral = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setAgentError(null);
    setAgentNotice(null);
    if (!referralEmail.trim()) {
      setAgentError("Enter the customer email address to assign.");
      return;
    }
    setAssigningUser(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/referrals"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email: referralEmail.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        commissionInr?: number;
        referral?: AssignedReferralRecord;
        check?: EmailEligibilityCheckResult;
        error?: string;
      };
      if (data.check) {
        setEmailCheckResult(data.check);
      }
      if (!resp.ok || !data.ok) {
        void loadAgentDashboard();
        throw new Error(data.error || "Could not assign referral.");
      }
      setAgentNotice(
        `Referral assigned! ${formatInr(data.commissionInr || 0)} first-purchase commission credited to your wallet.`
      );
      setReferralEmail("");
      await loadAgentDashboard();
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : "Referral assignment failed."
      );
    } finally {
      setAssigningUser(false);
    }
  };

  // Screen 3: Save Bank & UPI Details
  const handleSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setAgentError(null);
    setAgentNotice(null);
    setSavingBank(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/bank-details"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(bankForm),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        employee?: ReferralPortalEmployee;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Failed to save bank & UPI details.");
      }
      if (data.employee?.bankDetails.upiId) {
        setPayoutUpi(data.employee.bankDetails.upiId);
      }
      setAgentNotice("Bank and UPI payout details saved.");
      await loadAgentDashboard();
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : "Could not save bank details."
      );
    } finally {
      setSavingBank(false);
    }
  };

  // Screen 3: Submit Payout Request
  const handleSubmitPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setAgentError(null);
    setAgentNotice(null);
    const amountNum = Number(payoutAmount);
    if (!Number.isFinite(amountNum) || amountNum < MIN_WITHDRAWAL_INR) {
      setAgentError(
        `Minimum withdrawal amount is ${formatInr(MIN_WITHDRAWAL_INR)}.`
      );
      return;
    }
    setSubmittingPayout(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/withdrawals"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          upiId: payoutUpi.trim(),
          amount: amountNum,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        withdrawal?: WithdrawalRequestRecord;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Withdrawal request failed.");
      }
      setPayoutAmount("");
      setAgentNotice(
        `Payout request #${data.withdrawal?.id || ""} for ${formatInr(amountNum)} submitted. Funds moved to Pending Withdrawal.`
      );
      await loadAgentDashboard();
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : "Could not submit payout request."
      );
    } finally {
      setSubmittingPayout(false);
    }
  };

  // Self-Service Change Password
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setPasswordError(null);
    setPasswordSuccess(null);
    if (!currentPassword || !newPassword) {
      setPasswordError("Enter both your current password and a new password.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    setUpdatingPassword(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/agent/password"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not update password.");
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setPasswordSuccess("Password updated successfully.");
      void loadAgentDashboard();
    } catch (err) {
      setPasswordError(
        err instanceof Error ? err.message : "Password update failed."
      );
    } finally {
      setUpdatingPassword(false);
    }
  };

  const filteredReferrals = useMemo(() => {
    const list = agentData?.referrals || [];
    const q = referralSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.userName.toLowerCase().includes(q) ||
        r.userEmail.toLowerCase().includes(q) ||
        r.currentPlanBadge.toLowerCase().includes(q)
    );
  }, [agentData, referralSearch]);

  // =========================================================================
  // VIEW 1: DUAL ROLE LOGIN PAGE (/portal/login)
  // =========================================================================
  if (subView === "login") {
    return (
      <div className="min-h-screen bg-[#06080a] text-zinc-100 flex flex-col justify-between px-4 py-8">
        <div className="mx-auto w-full max-w-5xl flex items-center justify-between">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2.5 text-left cursor-pointer group"
          >
            <div className="h-9 w-9 rounded-xl bg-[#a3e635] text-[#090d05] font-black text-base flex items-center justify-center shadow-[0_0_24px_rgba(163,230,53,0.22)]">
              C
            </div>
            <div>
              <p className="text-sm font-extrabold tracking-tight text-white">
                CrackPilot
              </p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#a3e635]">
                Referral &amp; Commission Portal
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={onBackHome}
            className="rounded-lg border border-white/10 bg-[#0f1318] px-3.5 py-2 text-xs font-semibold text-zinc-300 hover:border-white/20 hover:text-white transition-colors cursor-pointer"
          >
            Back to CrackPilot
          </button>
        </div>

        <main className="mx-auto my-auto w-full max-w-md py-10">
          <div className="rounded-2xl border border-white/[0.08] bg-[#0a0d10] p-7 shadow-2xl space-y-6">
            <div className="space-y-1.5 text-center">
              <div className="mx-auto h-11 w-11 rounded-xl border border-[#a3e635]/30 bg-[#a3e635]/10 flex items-center justify-center text-[#a3e635] mb-3">
                {loginRole === "agent" ? (
                  <Users className="h-5 w-5" />
                ) : (
                  <Shield className="h-5 w-5" />
                )}
              </div>
              <h1 className="text-xl font-extrabold tracking-tight text-white">
                {loginRole === "agent"
                  ? "Agent Portal Sign In"
                  : "Super Admin Sign In"}
              </h1>
              <p className="text-xs text-zinc-400">
                {loginRole === "agent"
                  ? "Track referrals, verify customer plans, and request payouts."
                  : "Manage agents, inspect email audit logs, and control payouts."}
              </p>
            </div>

            {/* Clean Dual-Role Toggle Switch */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.08] bg-[#06080a] p-1">
              <button
                type="button"
                onClick={() => {
                  setLoginRole("agent");
                  setLoginError(null);
                }}
                className={`rounded-lg py-2.5 text-xs font-bold transition-all cursor-pointer ${
                  loginRole === "agent"
                    ? "bg-[#a3e635] text-[#090d05] shadow-sm"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                Agent
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginRole("admin");
                  setLoginError(null);
                }}
                className={`rounded-lg py-2.5 text-xs font-bold transition-all cursor-pointer ${
                  loginRole === "admin"
                    ? "bg-[#a3e635] text-[#090d05] shadow-sm"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                Super Admin
              </button>
            </div>

            {loginError && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2">
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <label className="block space-y-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  Email Address
                </span>
                <div className="relative">
                  <Mail className="h-4 w-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    autoComplete="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder={
                      loginRole === "agent"
                        ? "agent@crackpilot.app"
                        : "admin@crackpilot.app"
                    }
                    className="w-full rounded-xl border border-white/10 bg-[#080a0d] pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                  />
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  Password
                </span>
                <div className="relative">
                  <Lock className="h-4 w-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showLoginPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-xl border border-white/10 bg-[#080a0d] pl-10 pr-10 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    aria-label={
                      showLoginPassword ? "Hide password" : "Show password"
                    }
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    {showLoginPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </label>

              <button
                type="submit"
                disabled={loginLoading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-60 px-4 py-3 text-sm font-extrabold text-[#090d05] transition-colors cursor-pointer"
              >
                {loginLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="h-4 w-4" />
                )}
                <span>
                  {loginLoading
                    ? "Signing In..."
                    : loginRole === "agent"
                      ? "Sign In as Agent"
                      : "Sign In as Super Admin"}
                </span>
              </button>
            </form>

            <p className="text-[11px] text-center text-zinc-500">
              All portal sign-ins are recorded with IP and timestamp in the
              security audit log.
            </p>
          </div>
        </main>

        <footer className="text-center text-[11px] text-zinc-600">
          CrackPilot Commission &amp; Referral Operations
        </footer>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: SUPER ADMIN COMMISSION PORTAL (/admin/dashboard)
  // =========================================================================
  if (subView === "admin_dashboard") {
    return (
      <div className="min-h-screen bg-[#06080a] text-zinc-100">
        <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0a0d10]/95 backdrop-blur">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-[#a3e635] text-[#090d05] font-black text-base flex items-center justify-center">
                C
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold tracking-tight text-white">
                    CrackPilot
                  </span>
                  <span className="rounded border border-[#a3e635]/35 bg-[#a3e635]/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#a3e635]">
                    Super Admin
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  Agent Referral &amp; Commission Control Center
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {onOpenLicenseAdmin && (
                <button
                  type="button"
                  onClick={onOpenLicenseAdmin}
                  className="rounded-lg border border-white/10 bg-[#0f1318] px-3 py-2 text-xs font-semibold text-zinc-300 hover:border-[#a3e635]/40 hover:text-white transition-colors cursor-pointer"
                >
                  License Console
                </button>
              )}
              <button
                type="button"
                onClick={() => void handlePortalLogout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-7xl px-4 sm:px-6 py-7">
          <SuperAdminCommissionConsole
            onUnauthorized={() => {
              setPortalSessionAuth(null, null);
              setLoginRole("admin");
              navigatePortal("login", "/portal/login");
            }}
          />
        </main>
      </div>
    );
  }

  // =========================================================================
  // VIEW 3: AGENT PORTAL (SIDEBAR + DASHBOARD / ADD REFERRAL / WALLET & LEDGER)
  // =========================================================================
  const emp = agentData?.employee;
  const withdrawableInfo = computeWithdrawableBalance(emp?.walletBalance || 0);

  const activeNavKey: "dashboard" | "add_referral" | "wallet" =
    subView === "employee_add_user"
      ? "add_referral"
      : subView === "employee_wallet"
        ? "wallet"
        : "dashboard";

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-[#0a0d10] border-r border-white/[0.08]">
      {/* Brand + Nav */}
      <div className="p-5 space-y-7">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#a3e635] text-[#090d05] font-black text-base flex items-center justify-center shadow-[0_0_20px_rgba(163,230,53,0.2)]">
              C
            </div>
            <div>
              <p className="text-sm font-extrabold tracking-tight text-white">
                CrackPilot
              </p>
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#a3e635]">
                Agent Portal
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden rounded-lg p-1.5 text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1.5">
          <button
            type="button"
            onClick={() =>
              navigatePortal("employee_dashboard", "/agent/dashboard")
            }
            className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-bold transition-all cursor-pointer ${
              activeNavKey === "dashboard"
                ? "bg-[#a3e635] text-[#090d05] shadow-[0_0_18px_rgba(163,230,53,0.18)]"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-white"
            }`}
          >
            <LayoutDashboard className="h-4 w-4" />
            <span>Dashboard</span>
          </button>

          <button
            type="button"
            onClick={() =>
              navigatePortal("employee_add_user", "/agent/add-referral")
            }
            className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-bold transition-all cursor-pointer ${
              activeNavKey === "add_referral"
                ? "bg-[#a3e635] text-[#090d05] shadow-[0_0_18px_rgba(163,230,53,0.18)]"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-white"
            }`}
          >
            <UserPlus className="h-4 w-4" />
            <span>Add Referral</span>
          </button>

          <button
            type="button"
            onClick={() => navigatePortal("employee_wallet", "/agent/wallet")}
            className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-bold transition-all cursor-pointer ${
              activeNavKey === "wallet"
                ? "bg-[#a3e635] text-[#090d05] shadow-[0_0_18px_rgba(163,230,53,0.18)]"
                : "text-zinc-400 hover:bg-white/[0.04] hover:text-white"
            }`}
          >
            <Wallet className="h-4 w-4" />
            <span>Wallet &amp; Ledger</span>
          </button>
        </nav>

        {/* Commission Slab Quick Reference */}
        <div className="rounded-xl border border-white/[0.07] bg-[#080a0d] p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#a3e635]">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Commission Rates</span>
          </div>
          <div className="space-y-1 text-[11px]">
            <div className="flex items-center justify-between text-zinc-400">
              <span>30-Min First Plan</span>
              <span className="font-mono font-bold text-white">₹100</span>
            </div>
            <div className="flex items-center justify-between text-zinc-400">
              <span>1-Hour First Plan</span>
              <span className="font-mono font-bold text-[#a3e635]">₹200</span>
            </div>
            <div className="flex items-center justify-between text-zinc-400">
              <span>Every Renewal</span>
              <span className="font-mono font-bold text-white">₹100</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom User Card: Name, Email, Change Password, LOGOUT */}
      <div className="p-4 border-t border-white/[0.08] space-y-3 bg-[#080a0d]">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-full border border-[#a3e635]/40 bg-[#a3e635]/12 text-[#a3e635] font-extrabold text-xs flex items-center justify-center shrink-0">
            {(emp?.name || "AG")
              .split(" ")
              .map((w) => w[0])
              .join("")
              .slice(0, 2)
              .toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-bold text-white truncate">
              {emp?.name || "CrackPilot Agent"}
            </p>
            <p className="text-[11px] text-zinc-400 truncate">
              {emp?.email || "Loading..."}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-1.5">
          <button
            type="button"
            onClick={() => {
              setPasswordError(null);
              setPasswordSuccess(null);
              setPasswordModalOpen(true);
              setMobileMenuOpen(false);
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#0f1318] px-3 py-2 text-[11px] font-bold text-zinc-200 hover:border-[#a3e635]/40 hover:text-[#a3e635] transition-colors cursor-pointer"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Change Password</span>
          </button>

          <button
            type="button"
            onClick={() => void handlePortalLogout()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] font-extrabold uppercase tracking-wider text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>LOGOUT</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#06080a] text-zinc-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 max-w-[85vw] h-full">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/70 backdrop-blur-xs"
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 h-16 border-b border-white/[0.08] bg-[#0a0d10]/90 backdrop-blur px-4 sm:px-7 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden rounded-lg border border-white/10 bg-[#0f1318] p-2 text-zinc-300 hover:text-white cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                {activeNavKey === "dashboard"
                  ? "Agent Dashboard"
                  : activeNavKey === "add_referral"
                    ? "Add Referral"
                    : "Wallet & Ledger"}
              </h1>
              <p className="text-[11px] text-zinc-500 hidden sm:block">
                {activeNavKey === "dashboard"
                  ? "Real-time commission metrics, growth trends, and audit trail"
                  : activeNavKey === "add_referral"
                    ? "Verify paid CrackPilot customers and claim referral commissions"
                    : "Manage payout details, request withdrawals, and audit transactions"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {emp && (
              <div className="hidden sm:flex items-center gap-2 rounded-lg border border-[#a3e635]/25 bg-[#a3e635]/10 px-3 py-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                  Wallet
                </span>
                <span className="font-mono text-xs font-extrabold tabular-nums text-[#a3e635]">
                  {formatInr(emp.walletBalance)}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void loadAgentDashboard()}
              disabled={agentLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0f1318] px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-[#a3e635]/40 hover:text-white cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-[#a3e635] ${agentLoading ? "animate-spin" : ""}`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-7 max-w-7xl w-full mx-auto space-y-6">
          {/* Global Alerts */}
          {agentError && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
                <span>{agentError}</span>
              </div>
              <button
                type="button"
                onClick={() => setAgentError(null)}
                className="text-rose-300 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {agentNotice && (
            <div className="rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/12 px-4 py-3 text-xs text-[#d9f99d] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-[#a3e635] shrink-0" />
                <span>{agentNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setAgentNotice(null)}
                className="text-[#a3e635] hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {agentLoading && !emp ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#0a0d10] p-12 flex flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-[#a3e635]" />
              <p className="text-xs font-medium">Loading agent portal...</p>
            </div>
          ) : null}

          {/* ============================================================= */}
          {/* SCREEN 1: AGENT DASHBOARD                                     */}
          {/* ============================================================= */}
          {emp && activeNavKey === "dashboard" && (
            <div className="space-y-6">
              {/* 7 Metric KPI Cards */}
              <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1. TOTAL USERS */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    TOTAL USERS
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-white">
                    {emp.totalUsers}
                  </p>
                  <p className="text-[11px] font-semibold text-[#a3e635]">
                    +{emp.todayUsers} added today
                  </p>
                </div>

                {/* 2. WALLET BALANCE */}
                <div className="rounded-2xl border border-[#a3e635]/25 bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    WALLET BALANCE
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-[#a3e635]">
                    {formatInr(emp.walletBalance)}
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Min withdraw: ₹{MIN_WITHDRAWAL_INR.toLocaleString("en-IN")}
                  </p>
                </div>

                {/* 3. WITHDRAWABLE BALANCE */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    WITHDRAWABLE BALANCE
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-white">
                    {formatInr(emp.withdrawableBalance)}
                  </p>
                  <p
                    className={`text-[11px] font-semibold ${
                      withdrawableInfo.eligible
                        ? "text-[#a3e635]"
                        : "text-zinc-500"
                    }`}
                  >
                    {withdrawableInfo.eligible
                      ? "Available"
                      : withdrawableInfo.subtext}
                  </p>
                </div>

                {/* 4. TODAY'S EARNINGS */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    TODAY&apos;S EARNINGS
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-white">
                    {formatInr(emp.todayEarnings)}
                  </p>
                  <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                    Month: {formatInr(emp.monthEarnings)}
                  </p>
                </div>

                {/* 5. PENDING WITHDRAWAL */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    PENDING WITHDRAWAL
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-amber-300">
                    {formatInr(emp.pendingWithdrawal)}
                  </p>
                  <p className="text-[11px] text-zinc-400">In process</p>
                </div>

                {/* 6. APPROVED PAYOUTS */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    APPROVED PAYOUTS
                  </p>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-emerald-300">
                    {formatInr(emp.approvedPayouts)}
                  </p>
                  <p className="text-[11px] text-zinc-400">Received</p>
                </div>

                {/* 7. RENEWAL COMMISSION */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2 sm:col-span-2 lg:col-span-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                      RENEWAL COMMISSION
                    </p>
                    <span className="rounded-md border border-[#a3e635]/30 bg-[#a3e635]/10 px-2 py-0.5 text-[10px] font-mono font-bold text-[#a3e635]">
                      {emp.totalRenewals} Renewals
                    </span>
                  </div>
                  <p className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-[#a3e635]">
                    {formatInr(emp.renewalCommission)}
                  </p>
                  <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                    First: {formatInr(emp.firstPurchaseCommission)}
                  </p>
                </div>
              </section>

              {/* 2 Matte-Lime Analytics Charts */}
              <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-extrabold uppercase tracking-widest text-zinc-200">
                      MONTHLY EARNINGS HISTORY
                    </h2>
                    <span className="text-[10px] font-mono text-zinc-500">
                      Last 6 months
                    </span>
                  </div>
                  <MonthlyEarningsAreaChart
                    points={agentData?.monthlySeries || []}
                  />
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-extrabold uppercase tracking-widest text-zinc-200">
                      USER REGISTRATIONS
                    </h2>
                    <span className="text-[10px] font-mono text-zinc-500">
                      Referred Users
                    </span>
                  </div>
                  <UserRegistrationsBarChart
                    points={agentData?.monthlySeries || []}
                  />
                </div>
              </section>

              {/* RECENT ACTIVITY LOGS Table */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
                <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
                  <h2 className="text-xs font-extrabold uppercase tracking-widest text-zinc-200">
                    RECENT ACTIVITY LOGS
                  </h2>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {(agentData?.activityLogs || []).length} events
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/[0.06] bg-[#0a0d10] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="px-5 py-3">ACTION</th>
                        <th className="px-5 py-3">DETAILS</th>
                        <th className="px-5 py-3">IP ADDRESS</th>
                        <th className="px-5 py-3 text-right">TIMESTAMP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-xs">
                      {(agentData?.activityLogs || []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-5 py-8 text-center text-zinc-500"
                          >
                            No portal activity recorded yet.
                          </td>
                        </tr>
                      ) : (
                        (agentData?.activityLogs || []).slice(0, 25).map((log) => (
                          <tr
                            key={log.id}
                            className="hover:bg-white/[0.02] transition-colors"
                          >
                            <td className="px-5 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${getActionBadgeClass(
                                  log.action
                                )}`}
                              >
                                {log.action}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-zinc-300 max-w-md">
                              {log.details}
                            </td>
                            <td className="px-5 py-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                              {log.ipAddress || "—"}
                            </td>
                            <td className="px-5 py-3 font-mono text-[11px] text-zinc-500 whitespace-nowrap text-right">
                              {formatTs(log.timestamp)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* ============================================================= */}
          {/* SCREEN 2: AGENT ADD REFERRAL                                  */}
          {/* ============================================================= */}
          {emp && activeNavKey === "add_referral" && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Left Card: Add New User + Live Email Check */}
              <section className="xl:col-span-5 rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 sm:p-6 space-y-5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <UserPlus className="h-4 w-4 text-[#a3e635]" />
                    <h2 className="text-sm font-extrabold text-white">
                      Add New User
                    </h2>
                  </div>
                  <p className="text-xs text-zinc-400">
                    Enter the customer&apos;s CrackPilot Gmail/email to verify
                    purchase eligibility and credit your referral commission.
                  </p>
                </div>

                <form onSubmit={handleAssignReferral} className="space-y-4">
                  <label className="block space-y-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      Customer Gmail / Email
                    </span>
                    <div className="relative">
                      <Mail className="h-4 w-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        required
                        value={referralEmail}
                        onChange={(e) => {
                          setReferralEmail(e.target.value);
                          if (emailCheckResult) setEmailCheckResult(null);
                        }}
                        placeholder="customer@gmail.com"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] pl-10 pr-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </div>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCheckEmail()}
                      disabled={checkingEmail || assigningUser}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/10 hover:bg-[#a3e635]/20 disabled:opacity-50 px-4 py-2.5 text-xs font-extrabold text-[#a3e635] transition-colors cursor-pointer"
                    >
                      {checkingEmail ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      <span>{checkingEmail ? "Checking..." : "Check Email"}</span>
                    </button>

                    <button
                      type="submit"
                      disabled={assigningUser || checkingEmail}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-50 px-4 py-2.5 text-xs font-extrabold text-[#090d05] transition-colors cursor-pointer"
                    >
                      {assigningUser ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowRight className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {assigningUser ? "Assigning..." : "Assign User →"}
                      </span>
                    </button>
                  </div>
                </form>

                {/* Live REQUIRED CHECKS Panel */}
                <div className="rounded-xl border border-white/[0.08] bg-[#080a0d] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-extrabold uppercase tracking-widest text-zinc-400">
                      REQUIRED CHECKS
                    </p>
                    {emailCheckResult && (
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                          emailCheckResult.eligible
                            ? "border border-[#a3e635]/40 bg-[#a3e635]/15 text-[#a3e635]"
                            : "border border-rose-500/35 bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {emailCheckResult.outcome.replace(/_/g, " ")}
                      </span>
                    )}
                  </div>

                  <ul className="space-y-2.5 text-xs">
                    {[
                      {
                        label: "User exists in CrackPilot application",
                        passed: emailCheckResult
                          ? emailCheckResult.existsInApp
                          : null,
                      },
                      {
                        label: "Has an approved purchase / active paid plan",
                        passed: emailCheckResult
                          ? emailCheckResult.hasApprovedPurchase
                          : null,
                      },
                      {
                        label: "Not already assigned to another agent",
                        passed: emailCheckResult
                          ? emailCheckResult.notAssignedToAnother
                          : null,
                      },
                    ].map((item) => (
                      <li
                        key={item.label}
                        className="flex items-center gap-2.5 text-zinc-300"
                      >
                        {item.passed === null ? (
                          <Circle className="h-4 w-4 text-zinc-600 shrink-0" />
                        ) : item.passed ? (
                          <CheckCircle2 className="h-4 w-4 text-[#a3e635] shrink-0" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
                        )}
                        <span
                          className={
                            item.passed === false
                              ? "text-rose-300"
                              : item.passed === true
                                ? "text-zinc-100"
                                : "text-zinc-400"
                          }
                        >
                          {item.label}
                        </span>
                      </li>
                    ))}
                  </ul>

                  {emailCheckResult && (
                    <div
                      className={`rounded-lg border px-3 py-2.5 text-[11px] space-y-1 ${
                        emailCheckResult.eligible
                          ? "border-[#a3e635]/30 bg-[#a3e635]/10 text-[#d9f99d]"
                          : "border-rose-500/25 bg-rose-500/10 text-rose-200"
                      }`}
                    >
                      <p className="font-semibold">{emailCheckResult.message}</p>
                      {emailCheckResult.eligible && (
                        <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[11px]">
                          {emailCheckResult.planBadge && (
                            <span
                              className={`rounded border px-2 py-0.5 text-[10px] font-bold ${getPlanBadgeClass(
                                emailCheckResult.planBadge
                              )}`}
                            >
                              {emailCheckResult.planBadge}
                            </span>
                          )}
                          <span className="text-[#a3e635] font-bold">
                            First Commission:{" "}
                            {formatInr(emailCheckResult.commissionPreview)}
                          </span>
                          <span className="text-zinc-400">
                            · Future Renewals: ₹100 each
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Commission Rules Summary */}
                <div className="rounded-xl border border-white/[0.06] bg-[#0a0d10] p-3.5 text-[11px] text-zinc-400 space-y-1">
                  <p className="font-bold text-zinc-200">
                    Automatic Commission Rules
                  </p>
                  <p>
                    • <strong className="text-white">Half Hour (30-Min)</strong>{" "}
                    first plan →{" "}
                    <span className="font-mono font-bold text-[#a3e635]">
                      ₹100
                    </span>
                  </p>
                  <p>
                    • <strong className="text-white">1-Hour</strong> first plan
                    →{" "}
                    <span className="font-mono font-bold text-[#a3e635]">
                      ₹200
                    </span>
                  </p>
                  <p>
                    •{" "}
                    <strong className="text-white">
                      Every Customer Renewal
                    </strong>{" "}
                    →{" "}
                    <span className="font-mono font-bold text-[#a3e635]">
                      ₹100
                    </span>{" "}
                    credited automatically
                  </p>
                </div>
              </section>

              {/* Right Card: Assigned Referrals Table */}
              <section className="xl:col-span-7 rounded-2xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
                <div className="px-5 py-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-sm font-extrabold text-white">
                      Assigned Referrals
                    </h2>
                    <span className="rounded-md border border-[#a3e635]/35 bg-[#a3e635]/12 px-2.5 py-0.5 text-[11px] font-mono font-bold text-[#a3e635]">
                      {emp.totalUsers} Total Users
                    </span>
                  </div>

                  <div className="relative w-full sm:w-60">
                    <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={referralSearch}
                      onChange={(e) => setReferralSearch(e.target.value)}
                      placeholder="Search name, email, plan..."
                      className="w-full rounded-lg border border-white/10 bg-[#080a0d] pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/[0.06] bg-[#0a0d10] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="px-5 py-3">USER NAME</th>
                        <th className="px-5 py-3">EMAIL</th>
                        <th className="px-5 py-3">CURRENT PLAN</th>
                        <th className="px-5 py-3 text-center">RENEWALS</th>
                        <th className="px-5 py-3 text-right">ASSIGNED DATE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-xs">
                      {filteredReferrals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-5 py-10 text-center text-zinc-500"
                          >
                            {referralSearch.trim()
                              ? "No matching referrals found."
                              : "No referred users assigned yet. Check an email on the left to add your first referral."}
                          </td>
                        </tr>
                      ) : (
                        filteredReferrals.map((ref) => (
                          <tr
                            key={ref.id}
                            className="hover:bg-white/[0.02] transition-colors"
                          >
                            <td className="px-5 py-3.5 font-semibold text-white whitespace-nowrap">
                              {ref.userName}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-[11px] text-zinc-300">
                              {ref.userEmail}
                            </td>
                            <td className="px-5 py-3.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${getPlanBadgeClass(
                                  ref.currentPlanBadge
                                )}`}
                              >
                                {ref.currentPlanBadge}
                              </span>
                            </td>
                            <td className="px-5 py-3.5 text-center font-mono font-bold tabular-nums text-[#a3e635]">
                              {ref.renewalsCount}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-[11px] text-zinc-400 whitespace-nowrap text-right">
                              {formatTs(ref.assignedAt)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* ============================================================= */}
          {/* SCREEN 3: AGENT WALLET & LEDGER                               */}
          {/* ============================================================= */}
          {emp && activeNavKey === "wallet" && (
            <div className="space-y-6">
              {/* 3 Top Wallet Summary Cards */}
              <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-2xl border border-[#a3e635]/30 bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    WALLET BALANCE
                  </p>
                  <p className="text-3xl font-extrabold font-mono tabular-nums text-[#a3e635]">
                    {formatInr(emp.walletBalance)}
                  </p>
                  <p className="text-xs text-zinc-400 font-mono tabular-nums">
                    Withdrawable: {formatInr(emp.withdrawableBalance)}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    TOTAL COMMISSION EARNED
                  </p>
                  <p className="text-3xl font-extrabold font-mono tabular-nums text-white">
                    {formatInr(emp.totalCommissionEarned)}
                  </p>
                  <p className="text-xs text-zinc-400">All time referrals</p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                    TOTAL PAID OUT
                  </p>
                  <p className="text-3xl font-extrabold font-mono tabular-nums text-emerald-300">
                    {formatInr(emp.approvedPayouts)}
                  </p>
                  <p className="text-xs text-zinc-400">
                    Transferred to UPI/Bank
                  </p>
                </div>
              </section>

              {/* Forms Row: Bank & UPI Details + Request Payout */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Bank & UPI Details Form */}
                <form
                  onSubmit={handleSaveBankDetails}
                  className="lg:col-span-7 rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 sm:p-6 space-y-4"
                >
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-[#a3e635]" />
                    <h2 className="text-sm font-extrabold text-white">
                      Bank &amp; UPI Details
                    </h2>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <label className="space-y-1.5">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        ACCOUNT HOLDER NAME
                      </span>
                      <input
                        type="text"
                        value={bankForm.accountHolderName}
                        onChange={(e) =>
                          setBankForm((prev) => ({
                            ...prev,
                            accountHolderName: e.target.value,
                          }))
                        }
                        placeholder="Full account holder name"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    <label className="space-y-1.5">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        ACCOUNT NUMBER
                      </span>
                      <input
                        type="text"
                        value={bankForm.accountNumber}
                        onChange={(e) =>
                          setBankForm((prev) => ({
                            ...prev,
                            accountNumber: e.target.value,
                          }))
                        }
                        placeholder="Bank account number"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs font-mono text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    <label className="space-y-1.5">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        IFSC CODE
                      </span>
                      <input
                        type="text"
                        value={bankForm.ifscCode}
                        onChange={(e) =>
                          setBankForm((prev) => ({
                            ...prev,
                            ifscCode: e.target.value.toUpperCase(),
                          }))
                        }
                        placeholder="e.g. HDFC0001234"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs font-mono uppercase text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    <label className="space-y-1.5">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        BANK NAME
                      </span>
                      <input
                        type="text"
                        value={bankForm.bankName}
                        onChange={(e) =>
                          setBankForm((prev) => ({
                            ...prev,
                            bankName: e.target.value,
                          }))
                        }
                        placeholder="e.g. HDFC Bank"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    <label className="space-y-1.5 sm:col-span-2">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        UPI ID
                      </span>
                      <input
                        type="text"
                        value={bankForm.upiId}
                        onChange={(e) =>
                          setBankForm((prev) => ({
                            ...prev,
                            upiId: e.target.value,
                          }))
                        }
                        placeholder="yourname@okaxis"
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs font-mono text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={savingBank}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/15 hover:bg-[#a3e635]/25 disabled:opacity-50 px-5 py-2.5 text-xs font-extrabold text-[#a3e635] transition-colors cursor-pointer"
                  >
                    {savingBank && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{savingBank ? "Saving..." : "Save Bank Details"}</span>
                  </button>
                </form>

                {/* Request Payout Form */}
                <form
                  onSubmit={handleSubmitPayout}
                  className="lg:col-span-5 rounded-2xl border border-white/[0.08] bg-[#0f1318] p-5 sm:p-6 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-[#a3e635]" />
                        <h2 className="text-sm font-extrabold text-white">
                          Request Payout
                        </h2>
                      </div>
                      <span className="text-[10px] font-mono font-bold text-zinc-400">
                        Min ₹{MIN_WITHDRAWAL_INR.toLocaleString("en-IN")}
                      </span>
                    </div>

                    <label className="block space-y-1.5">
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        UPI ID OR SAVED UPI
                      </span>
                      <input
                        type="text"
                        required
                        value={payoutUpi}
                        onChange={(e) => setPayoutUpi(e.target.value)}
                        placeholder={bankForm.upiId || "agent@upi"}
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-xs font-mono text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                          AMOUNT (₹)
                        </span>
                        {emp.withdrawableBalance >= MIN_WITHDRAWAL_INR && (
                          <button
                            type="button"
                            onClick={() =>
                              setPayoutAmount(String(emp.withdrawableBalance))
                            }
                            className="text-[10px] font-mono font-bold text-[#a3e635] hover:underline cursor-pointer"
                          >
                            Max: {formatInr(emp.withdrawableBalance)}
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        min={MIN_WITHDRAWAL_INR}
                        max={Math.max(
                          MIN_WITHDRAWAL_INR,
                          emp.withdrawableBalance
                        )}
                        step="1"
                        required
                        value={payoutAmount}
                        onChange={(e) => setPayoutAmount(e.target.value)}
                        placeholder={`Min ${MIN_WITHDRAWAL_INR}`}
                        className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-sm font-mono font-bold text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                      />
                    </label>

                    {!withdrawableInfo.eligible && (
                      <p className="rounded-lg border border-white/[0.06] bg-[#080a0d] px-3 py-2 text-[11px] text-zinc-400">
                        You need at least{" "}
                        <span className="font-mono font-bold text-white">
                          {formatInr(MIN_WITHDRAWAL_INR)}
                        </span>{" "}
                        in your wallet to submit a withdrawal request.
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={
                      submittingPayout ||
                      emp.withdrawableBalance < MIN_WITHDRAWAL_INR
                    }
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-45 px-4 py-3 text-xs font-extrabold text-[#090d05] transition-colors cursor-pointer"
                  >
                    {submittingPayout && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>
                      {submittingPayout
                        ? "Submitting..."
                        : "Submit Payout Request"}
                    </span>
                  </button>
                </form>
              </section>

              {/* WITHDRAWAL REQUESTS Table (4 Color-Coded Statuses) */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
                <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
                  <h2 className="text-xs font-extrabold uppercase tracking-widest text-zinc-200">
                    WITHDRAWAL REQUESTS
                  </h2>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {(agentData?.withdrawals || []).length} requests
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/[0.06] bg-[#0a0d10] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="px-5 py-3">UPI ID</th>
                        <th className="px-5 py-3">AMOUNT</th>
                        <th className="px-5 py-3">STATUS</th>
                        <th className="px-5 py-3">REMARKS</th>
                        <th className="px-5 py-3 text-right">DATE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-xs">
                      {(agentData?.withdrawals || []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-5 py-8 text-center text-zinc-500"
                          >
                            No withdrawal requests submitted yet.
                          </td>
                        </tr>
                      ) : (
                        (agentData?.withdrawals || []).map((w) => (
                          <tr
                            key={w.id}
                            className="hover:bg-white/[0.02] transition-colors"
                          >
                            <td className="px-5 py-3.5 font-mono text-[11px] text-zinc-200">
                              {w.upiId}
                            </td>
                            <td className="px-5 py-3.5 font-mono font-bold tabular-nums text-white whitespace-nowrap">
                              {formatInr(w.amount)}
                            </td>
                            <td className="px-5 py-3.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${getWithdrawalStatusBadgeClass(
                                  w.status
                                )}`}
                              >
                                {w.status}
                              </span>
                            </td>
                            <td className="px-5 py-3.5 text-zinc-400 max-w-xs">
                              {w.remarks || "—"}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-[11px] text-zinc-500 whitespace-nowrap text-right">
                              {formatTs(w.createdAt)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* TRANSACTION LEDGER Table */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
                <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
                  <h2 className="text-xs font-extrabold uppercase tracking-widest text-zinc-200">
                    TRANSACTION LEDGER
                  </h2>
                  <span className="text-[11px] font-mono text-zinc-500">
                    {(agentData?.ledger || []).length} entries
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/[0.06] bg-[#0a0d10] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="px-5 py-3">TYPE</th>
                        <th className="px-5 py-3">REFERENCE</th>
                        <th className="px-5 py-3 text-right">BEFORE</th>
                        <th className="px-5 py-3 text-right">AMOUNT</th>
                        <th className="px-5 py-3 text-right">AFTER</th>
                        <th className="px-5 py-3 text-right">TIMESTAMP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] text-xs">
                      {(agentData?.ledger || []).length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-5 py-8 text-center text-zinc-500"
                          >
                            No ledger transactions recorded yet.
                          </td>
                        </tr>
                      ) : (
                        (agentData?.ledger || []).map((entry) => {
                          const isCredit = entry.type === "CREDIT";
                          return (
                            <tr
                              key={entry.id}
                              className="hover:bg-white/[0.02] transition-colors"
                            >
                              <td className="px-5 py-3.5 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                    isCredit
                                      ? "border-[#a3e635]/35 bg-[#a3e635]/12 text-[#a3e635]"
                                      : "border-rose-500/35 bg-rose-500/12 text-rose-300"
                                  }`}
                                >
                                  {isCredit ? (
                                    <ArrowDownLeft className="h-3 w-3" />
                                  ) : (
                                    <ArrowUpRight className="h-3 w-3" />
                                  )}
                                  <span>{entry.type}</span>
                                </span>
                              </td>
                              <td className="px-5 py-3.5 text-zinc-200 font-medium">
                                {entry.reference}
                              </td>
                              <td className="px-5 py-3.5 font-mono text-[11px] tabular-nums text-zinc-400 text-right whitespace-nowrap">
                                {formatInrDecimal(entry.beforeBalance)}
                              </td>
                              <td
                                className={`px-5 py-3.5 font-mono font-bold tabular-nums text-right whitespace-nowrap ${
                                  isCredit ? "text-[#a3e635]" : "text-rose-300"
                                }`}
                              >
                                {isCredit ? "+" : "-"}
                                {formatInrDecimal(entry.amount)}
                              </td>
                              <td className="px-5 py-3.5 font-mono text-[11px] font-semibold tabular-nums text-white text-right whitespace-nowrap">
                                {formatInrDecimal(entry.afterBalance)}
                              </td>
                              <td className="px-5 py-3.5 font-mono text-[11px] text-zinc-500 whitespace-nowrap text-right">
                                {formatTs(entry.timestamp)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      {/* =================================================================== */}
      {/* SELF-SERVICE CHANGE PASSWORD MODAL                                  */}
      {/* =================================================================== */}
      {passwordModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#0a0d10] p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#a3e635]" />
                  <h2 className="text-base font-extrabold text-white">
                    Change Portal Password
                  </h2>
                </div>
                <p className="text-xs text-zinc-400">
                  Update your agent login password anytime. Minimum 8
                  characters.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPasswordModalOpen(false);
                  if (subView === "employee_password") {
                    navigatePortal("employee_dashboard", "/agent/dashboard");
                  }
                }}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {passwordError && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {passwordError}
              </div>
            )}
            {passwordSuccess && (
              <div className="rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/12 px-3.5 py-2.5 text-xs text-[#d9f99d]">
                {passwordSuccess}
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-4">
              <label className="block space-y-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  Current Password
                </span>
                <div className="relative">
                  <input
                    type={showCurrentPw ? "text" : "password"}
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full rounded-xl border border-white/10 bg-[#080a0d] pl-3.5 pr-10 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPw((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    {showCurrentPw ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  New Password
                </span>
                <div className="relative">
                  <input
                    type={showNewPw ? "text" : "password"}
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full rounded-xl border border-white/10 bg-[#080a0d] pl-3.5 pr-10 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPw((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    {showNewPw ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  Confirm New Password
                </span>
                <input
                  type={showNewPw ? "text" : "password"}
                  required
                  minLength={8}
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full rounded-xl border border-white/10 bg-[#080a0d] px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-[#a3e635] focus:outline-none"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setPasswordModalOpen(false);
                    if (subView === "employee_password") {
                      navigatePortal("employee_dashboard", "/agent/dashboard");
                    }
                  }}
                  className="rounded-xl border border-white/10 bg-[#0f1318] px-4 py-2.5 text-xs font-bold text-zinc-300 hover:text-white cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={updatingPassword}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-50 px-5 py-2.5 text-xs font-extrabold text-[#090d05] transition-colors cursor-pointer"
                >
                  {updatingPassword && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>
                    {updatingPassword ? "Updating..." : "Update Password"}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
