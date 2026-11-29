import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Mail,
  Moon,
  RefreshCw,
  Search,
  Shield,
  UserPlus,
  Users,
  Wallet,
  X,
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
import type {
  AssignedReferralRecord,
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

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

function formatInrDecimal(amount: number): string {
  return `₹${amount.toFixed(2)}`;
}

function formatTs(iso: string | null): string {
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
  const up = badge.toUpperCase();
  if (up.includes("HALF")) {
    return "border-sky-500/35 bg-sky-500/15 text-sky-300";
  }
  if (up.includes("40")) {
    return "border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-300";
  }
  if (up.includes("30")) {
    return "border-amber-500/35 bg-amber-500/15 text-amber-300";
  }
  return "border-indigo-500/35 bg-indigo-500/15 text-indigo-300";
}

function EarningsAreaChart({ points }: { points: MonthlyMetricPoint[] }) {
  const maxVal = Math.max(1000, ...points.map((p) => p.earnings));
  const w = 440;
  const h = 160;
  const padX = 24;
  const padY = 18;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;

  const coords = points.map((p, idx) => {
    const x =
      points.length > 1
        ? padX + (idx / (points.length - 1)) * innerW
        : padX + innerW / 2;
    const y = padY + innerH - (p.earnings / maxVal) * innerH;
    return { x, y, ...p };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`
      : "";

  return (
    <div className="space-y-2">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 overflow-visible">
        <defs>
          <linearGradient id="portalIndigoArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6366f1" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#6366f1" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((ratio) => {
          const y = padY + innerH * (1 - ratio);
          return (
            <line
              key={ratio}
              x1={padX}
              y1={y}
              x2={w - padX}
              y2={y}
              stroke="rgba(255,255,255,0.06)"
              strokeDasharray="3 3"
            />
          );
        })}
        {areaPath && <path d={areaPath} fill="url(#portalIndigoArea)" />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#6366f1"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {coords.map((c) => (
          <g key={c.month}>
            <circle
              cx={c.x}
              cy={c.y}
              r="4"
              fill="#0b0e17"
              stroke="#818cf8"
              strokeWidth="2.2"
            />
            <text
              x={c.x}
              y={h - 2}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize="10"
              fontFamily="monospace"
            >
              {c.month}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function RegistrationsBarChart({ points }: { points: MonthlyMetricPoint[] }) {
  const maxVal = Math.max(4, ...points.map((p) => p.registrations));
  return (
    <div className="h-44 flex items-end justify-between gap-3 pt-4 px-2">
      {points.map((p) => {
        const pct = Math.max(6, Math.round((p.registrations / maxVal) * 100));
        return (
          <div
            key={p.month}
            className="flex-1 flex flex-col items-center justify-end gap-1.5 h-full"
          >
            <span className="font-mono text-[10px] font-bold text-indigo-300 tabular-nums">
              {p.registrations}
            </span>
            <div className="w-full max-w-[38px] flex-1 flex items-end">
              <div
                style={{ height: `${pct}%` }}
                className="w-full rounded-t-lg bg-gradient-to-t from-[#5b46f6] to-[#818cf8] transition-all"
              />
            </div>
            <span className="font-mono text-[10px] text-slate-400">
              {p.month}
            </span>
          </div>
        );
      })}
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
  const [portalRole, setPortalRole] = useState<"employee" | "admin" | null>(
    () => getPortalSessionRole()
  );

  // Dual-Role Login form state
  const [loginRole, setLoginRole] = useState<"employee" | "admin">(
    initialView === "admin_dashboard" ? "admin" : "employee"
  );
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Employee Portal data
  const [employee, setEmployee] = useState<ReferralPortalEmployee | null>(null);
  const [monthlySeries, setMonthlySeries] = useState<MonthlyMetricPoint[]>([]);
  const [referrals, setReferrals] = useState<AssignedReferralRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequestRecord[]>([]);
  const [ledger, setLedger] = useState<LedgerTransactionRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<PortalActivityLogRecord[]>(
    []
  );

  // Employee forms
  const [assignEmail, setAssignEmail] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [referralSearch, setReferralSearch] = useState("");
  const [bankDraft, setBankDraft] = useState<EmployeeBankDetails>({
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

  // Change password form
  const [curPass, setCurPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [changingPass, setChangingPass] = useState(false);

  // Admin Portal data
  const [adminTab, setAdminTab] = useState<
    "employees" | "referrals" | "payouts"
  >("employees");
  const [adminEmployees, setAdminEmployees] = useState<
    ReferralPortalEmployee[]
  >([]);
  const [adminReferrals, setAdminReferrals] = useState<
    AssignedReferralRecord[]
  >([]);
  const [adminWithdrawals, setAdminWithdrawals] = useState<
    WithdrawalRequestRecord[]
  >([]);
  const [adminLogs, setAdminLogs] = useState<PortalActivityLogRecord[]>([]);

  // Admin Create Employee form
  const [newEmpName, setNewEmpName] = useState("");
  const [newEmpEmail, setNewEmpEmail] = useState("");
  const [newEmpPass, setNewEmpPass] = useState("");
  const [newEmpStatus, setNewEmpStatus] = useState<"Active" | "Suspended">(
    "Active"
  );
  const [creatingEmp, setCreatingEmp] = useState(false);

  // Admin Password reveal, Reset modal, Payout remarks, Activity drawer
  const [revealedPassIds, setRevealedPassIds] = useState<
    Record<string, boolean>
  >({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [resetModalEmp, setResetModalEmp] =
    useState<ReferralPortalEmployee | null>(null);
  const [resetNewPass, setResetNewPass] = useState("");
  const [resettingPass, setResettingPass] = useState(false);
  const [remarksByWithdrawal, setRemarksByWithdrawal] = useState<
    Record<number, string>
  >({});
  const [processingWithdrawalId, setProcessingWithdrawalId] = useState<
    number | null
  >(null);

  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  useEffect(() => {
    setSubView(initialView);
  }, [initialView]);

  const navigateEmployeeTab = (
    next:
      | "employee_dashboard"
      | "employee_add_user"
      | "employee_wallet"
      | "employee_password"
  ) => {
    setSubView(next);
    setBanner(null);
    const map: Record<typeof next, string> = {
      employee_dashboard: "/employee/dashboard",
      employee_add_user: "/employee/add-user",
      employee_wallet: "/employee/wallet",
      employee_password: "/employee/password",
    };
    onNavigatePath(map[next]);
  };

  const fetchEmployeeData = useCallback(async () => {
    const token = getPortalBearerToken();
    if (!token) return;
    setLoadingData(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/employee/dashboard"), {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (resp.status === 401) {
        setPortalSessionAuth(null, null);
        setPortalRole(null);
        setSubView("login");
        return;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        employee?: ReferralPortalEmployee;
        monthlySeries?: MonthlyMetricPoint[];
        referrals?: AssignedReferralRecord[];
        withdrawals?: WithdrawalRequestRecord[];
        ledger?: LedgerTransactionRecord[];
        activityLogs?: PortalActivityLogRecord[];
      };
      if (resp.ok && data.ok && data.employee) {
        setEmployee(data.employee);
        setBankDraft(data.employee.bankDetails);
        if (data.employee.bankDetails.upiId && !payoutUpi) {
          setPayoutUpi(data.employee.bankDetails.upiId);
        }
        setMonthlySeries(data.monthlySeries || []);
        setReferrals(data.referrals || []);
        setWithdrawals(data.withdrawals || []);
        setLedger(data.ledger || []);
        setActivityLogs(data.activityLogs || []);
      }
    } finally {
      setLoadingData(false);
    }
  }, [payoutUpi]);

  const fetchAdminData = useCallback(async () => {
    const token = getPortalBearerToken();
    setLoadingData(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/admin/dashboard"), {
        credentials: "include",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        cache: "no-store",
      });
      if (resp.status === 401) {
        setPortalSessionAuth(null, null);
        setPortalRole(null);
        setSubView("login");
        return;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        employees?: ReferralPortalEmployee[];
        referrals?: AssignedReferralRecord[];
        withdrawals?: WithdrawalRequestRecord[];
        activityLogs?: PortalActivityLogRecord[];
      };
      if (resp.ok && data.ok) {
        setPortalRole("admin");
        setAdminEmployees(data.employees || []);
        setAdminReferrals(data.referrals || []);
        setAdminWithdrawals(data.withdrawals || []);
        setAdminLogs(data.activityLogs || []);
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (portalRole === "employee" && subView.startsWith("employee_")) {
      void fetchEmployeeData();
    } else if (subView === "admin_dashboard") {
      void fetchAdminData();
    }
  }, [portalRole, subView, fetchEmployeeData, fetchAdminData]);

  const handlePortalLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: loginRole,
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
      if (!resp.ok || !data.ok || !data.portalToken || !data.role) {
        throw new Error(data.error || "Invalid credentials.");
      }
      setPortalSessionAuth(data.portalToken, data.role);
      setPortalRole(data.role);
      if (data.role === "admin") {
        setSubView("admin_dashboard");
        onNavigatePath("/admin/dashboard");
        await fetchAdminData();
      } else {
        setSubView("employee_dashboard");
        onNavigatePath("/employee/dashboard");
        await fetchEmployeeData();
      }
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Login failed.");
    } finally {
      setLoggingIn(false);
    }
  };

  const handlePortalLogout = async () => {
    const token = getPortalBearerToken();
    if (token) {
      await fetch(apiUrl("/api/portal/logout"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    setPortalSessionAuth(null, null);
    setPortalRole(null);
    setEmployee(null);
    setSubView("login");
    onNavigatePath("/portal/login");
  };

  const handleAssignUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setAssigning(true);
    setBanner(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/employee/referrals"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email: assignEmail.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        commissionInr?: number;
        referral?: AssignedReferralRecord;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not assign user.");
      }
      setAssignEmail("");
      setBanner({
        type: "success",
        text: `Assigned ${data.referral?.userEmail} (${data.referral?.currentPlanBadge})! Instantly credited +${formatInr(data.commissionInr || 0)} to your Wallet Balance.`,
      });
      await fetchEmployeeData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Assignment failed.",
      });
    } finally {
      setAssigning(false);
    }
  };

  const handleSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setSavingBank(true);
    setBanner(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/employee/bank-details"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(bankDraft),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not save bank details.");
      }
      if (bankDraft.upiId) setPayoutUpi(bankDraft.upiId);
      setBanner({
        type: "success",
        text: "Bank & UPI payout details saved successfully.",
      });
      await fetchEmployeeData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save bank details.",
      });
    } finally {
      setSavingBank(false);
    }
  };

  const handleSubmitWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    if (!token) return;
    setSubmittingPayout(true);
    setBanner(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/employee/withdrawals"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          upiId: payoutUpi.trim() || bankDraft.upiId.trim(),
          amount: Number(payoutAmount),
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        withdrawal?: WithdrawalRequestRecord;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not submit payout request.");
      }
      setPayoutAmount("");
      setBanner({
        type: "success",
        text: `Payout request WITHDRAWAL #${data.withdrawal?.id} for ${formatInr(data.withdrawal?.amount || 0)} submitted (PENDING).`,
      });
      await fetchEmployeeData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Payout request failed.",
      });
    } finally {
      setSubmittingPayout(false);
    }
  };

  const handleEmployeeChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPass !== confirmPass) {
      setBanner({
        type: "error",
        text: "New password and confirmation do not match.",
      });
      return;
    }
    const token = getPortalBearerToken();
    if (!token) return;
    setChangingPass(true);
    setBanner(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/employee/password"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: curPass,
          newPassword: newPass,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Password update failed.");
      }
      setCurPass("");
      setNewPass("");
      setConfirmPass("");
      setBanner({
        type: "success",
        text: "Password updated and recorded in Recent Activity Logs.",
      });
      await fetchEmployeeData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Password update failed.",
      });
    } finally {
      setChangingPass(false);
    }
  };

  const handleAdminCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getPortalBearerToken();
    setCreatingEmp(true);
    setBanner(null);
    try {
      const resp = await fetch(apiUrl("/api/portal/admin/employees"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          name: newEmpName.trim(),
          email: newEmpEmail.trim(),
          password: newEmpPass,
          status: newEmpStatus,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        employee?: ReferralPortalEmployee;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not create employee.");
      }
      setNewEmpName("");
      setNewEmpEmail("");
      setNewEmpPass("");
      setBanner({
        type: "success",
        text: `Created child agent ${data.employee?.name} (${data.employee?.email}).`,
      });
      await fetchAdminData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not create employee.",
      });
    } finally {
      setCreatingEmp(false);
    }
  };

  const handleAdminResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetModalEmp) return;
    const token = getPortalBearerToken();
    setResettingPass(true);
    setBanner(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/portal/admin/employees/${resetModalEmp.id}/reset-password`),
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ newPassword: resetNewPass }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not reset password.");
      }
      setResetModalEmp(null);
      setResetNewPass("");
      setBanner({
        type: "success",
        text: `Password reset for ${resetModalEmp.email}.`,
      });
      await fetchAdminData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Reset failed.",
      });
    } finally {
      setResettingPass(false);
    }
  };

  const handleAdminWithdrawalDecision = async (
    withdrawalId: number,
    decision: "APPROVED" | "REJECTED"
  ) => {
    const token = getPortalBearerToken();
    setProcessingWithdrawalId(withdrawalId);
    setBanner(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/portal/admin/withdrawals/${withdrawalId}/decision`),
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            decision,
            remarks: remarksByWithdrawal[withdrawalId] || "",
          }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Could not update withdrawal.");
      }
      setBanner({
        type: "success",
        text: `WITHDRAWAL #${withdrawalId} marked ${decision}.`,
      });
      await fetchAdminData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Action failed.",
      });
    } finally {
      setProcessingWithdrawalId(null);
    }
  };

  const copyQuick = async (val: string, key: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((c) => (c === key ? null : c)), 1500);
    } catch {
      // Ignore
    }
  };

  // =========================================================================
  // 1. DUAL-ROLE LOGIN SCREEN (Crackpilot Management — #0b0e17 / #131826 / #5b46f6)
  // =========================================================================
  if (subView === "login" || (!portalRole && subView !== "admin_dashboard")) {
    return (
      <div className="min-h-screen bg-[#0b0e17] text-slate-100 flex flex-col justify-between px-4 py-8">
        <div className="mx-auto w-full max-w-5xl flex items-center justify-between">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 text-sm font-bold text-white cursor-pointer"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#5b46f6] text-xs font-extrabold text-white">
              C
            </span>
            <span>Crackpilot</span>
          </button>
          <button
            type="button"
            onClick={onBackHome}
            className="text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            ← Back to Crackpilot
          </button>
        </div>

        <main className="mx-auto w-full max-w-[440px] py-10">
          <div className="rounded-2xl border border-indigo-500/20 bg-[#131826] p-7 sm:p-8 shadow-2xl space-y-6">
            <div className="text-center space-y-1.5">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[#5b46f6]/20 border border-[#6366f1]/40">
                <Shield className="h-5 w-5 text-[#818cf8]" />
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-white">
                Crackpilot Management
              </h1>
              <p className="text-xs text-slate-400">
                Referral and commission portal
              </p>
            </div>

            {/* Dual-Role Pill Toggle: Employee vs Administrator */}
            <div className="grid grid-cols-2 rounded-xl border border-white/[0.08] bg-[#0b0e17] p-1">
              {(["employee", "admin"] as const).map((role) => {
                const active = loginRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => {
                      setLoginRole(role);
                      setLoginError(null);
                    }}
                    className={`rounded-lg py-2 text-xs font-bold transition-colors cursor-pointer ${
                      active
                        ? "bg-[#5b46f6] text-white shadow"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {role === "employee" ? "Employee" : "Administrator"}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handlePortalLogin} className="space-y-4">
              <label className="block space-y-1.5">
                <span className="block font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  GMAIL ADDRESS
                </span>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="name@gmail.com"
                    className="w-full rounded-xl border border-white/10 bg-[#0b0e17] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-[#6366f1] focus:outline-none"
                  />
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="block font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  PASSWORD
                </span>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-white/10 bg-[#0b0e17] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-[#6366f1] focus:outline-none"
                  />
                </div>
              </label>

              {loginError && (
                <p className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  {loginError}
                </p>
              )}

              <button
                type="submit"
                disabled={loggingIn}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#5b46f6] hover:bg-[#6366f1] py-3.5 text-sm font-bold text-white transition-colors cursor-pointer disabled:opacity-60"
              >
                <span>
                  {loggingIn ? "Signing In..." : "Log In to Dashboard →"}
                </span>
              </button>
            </form>
          </div>
        </main>

        <div className="text-center text-[11px] text-slate-500">
          Crackpilot Referral &amp; Commission Portal
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2. ADMINISTRATOR PORTAL (/admin/dashboard)
  // =========================================================================
  if (subView === "admin_dashboard" || portalRole === "admin") {
    return (
      <div className="min-h-screen bg-[#0b0e17] text-slate-100 flex flex-col lg:flex-row">
        {/* Sidebar */}
        <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#0f1422] flex flex-col justify-between">
          <div className="p-5 space-y-6">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#5b46f6] text-xs font-extrabold text-white">
                  C
                </span>
                <div>
                  <p className="text-sm font-bold text-white leading-tight">
                    Crackpilot
                  </p>
                  <p className="font-mono text-[9px] font-bold uppercase tracking-widest text-indigo-400">
                    ADMINISTRATOR PORTAL
                  </p>
                </div>
              </div>
            </div>

            <nav className="flex lg:flex-col gap-1.5 overflow-x-auto">
              {(
                [
                  { id: "employees", label: "Employees", icon: Users },
                  { id: "referrals", label: "All Referrals", icon: UserPlus },
                  { id: "payouts", label: "Payout Approvals", icon: Wallet },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = adminTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAdminTab(item.id)}
                    className={`flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? "bg-[#5b46f6] text-white"
                        : "text-slate-400 hover:bg-white/[0.04] hover:text-white"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="border-t border-white/[0.08] p-4 space-y-2.5">
            {onOpenLicenseAdmin && (
              <button
                type="button"
                onClick={onOpenLicenseAdmin}
                className="w-full rounded-lg border border-white/10 bg-[#131826] px-3 py-2 text-[11px] font-semibold text-indigo-300 hover:border-indigo-400/50 cursor-pointer"
              >
                Open License &amp; Agents Panel ↗
              </button>
            )}
            <button
              type="button"
              onClick={() => void handlePortalLogout()}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>LOGOUT</span>
            </button>
          </div>
        </aside>

        {/* Admin Main Content */}
        <main className="flex-1 overflow-y-auto p-5 sm:p-8">
          <div className="mx-auto max-w-6xl space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
              <div>
                <h1 className="text-2xl font-bold text-white">
                  {adminTab === "employees"
                    ? "Child Agent & Employee Management"
                    : adminTab === "referrals"
                      ? "All Referred Users & Renewal Tracker"
                      : "Withdrawal Approvals & Payouts"}
                </h1>
                <p className="text-xs text-slate-400">
                  Manage child agents, inspect passwords, track renewals (₹100),
                  and approve UPI payouts.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void fetchAdminData()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#131826] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-indigo-400/50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingData ? "animate-spin" : ""}`}
                />
                <span>Refresh</span>
              </button>
            </div>

            {banner && (
              <div
                className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                  banner.type === "success"
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/35 bg-rose-500/10 text-rose-200"
                }`}
              >
                {banner.text}
              </div>
            )}

            {/* TAB 1: EMPLOYEES */}
            {adminTab === "employees" && (
              <div className="space-y-6">
                {/* Create Employee Form */}
                <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-4">
                  <h2 className="text-base font-bold text-white">
                    Create New Employee / Child Agent
                  </h2>
                  <form
                    onSubmit={handleAdminCreateEmployee}
                    className="grid gap-3 md:grid-cols-5 items-end"
                  >
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-slate-400">
                        Full Name
                      </span>
                      <input
                        type="text"
                        required
                        value={newEmpName}
                        onChange={(e) => setNewEmpName(e.target.value)}
                        placeholder="Rahul Sharma"
                        className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3 py-2.5 text-xs text-white focus:border-[#6366f1] focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-slate-400">
                        Gmail Address
                      </span>
                      <input
                        type="email"
                        required
                        value={newEmpEmail}
                        onChange={(e) => setNewEmpEmail(e.target.value)}
                        placeholder="rahul@gmail.com"
                        className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3 py-2.5 text-xs text-white focus:border-[#6366f1] focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-slate-400">
                        Password
                      </span>
                      <input
                        type="text"
                        required
                        minLength={6}
                        value={newEmpPass}
                        onChange={(e) => setNewEmpPass(e.target.value)}
                        placeholder="TempPass#123"
                        className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3 py-2.5 font-mono text-xs text-white focus:border-[#6366f1] focus:outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-[10px] uppercase text-slate-400">
                        Status
                      </span>
                      <select
                        value={newEmpStatus}
                        onChange={(e) =>
                          setNewEmpStatus(
                            e.target.value === "Suspended"
                              ? "Suspended"
                              : "Active"
                          )
                        }
                        className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3 py-2.5 text-xs text-white focus:border-[#6366f1] focus:outline-none"
                      >
                        <option value="Active">Active</option>
                        <option value="Suspended">Suspended</option>
                      </select>
                    </label>
                    <button
                      type="submit"
                      disabled={creatingEmp}
                      className="rounded-xl bg-[#5b46f6] hover:bg-[#6366f1] px-4 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                    >
                      {creatingEmp ? "Creating..." : "+ Create Agent"}
                    </button>
                  </form>
                </section>

                {/* Master Agent Table */}
                <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-bold text-white">
                      All Child Agents ({adminEmployees.length})
                    </h2>
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase tracking-wider text-slate-400">
                        <tr>
                          <th className="px-3.5 py-3">Agent</th>
                          <th className="px-3.5 py-3">Password</th>
                          <th className="px-3.5 py-3">Users Sold Breakdown</th>
                          <th className="px-3.5 py-3">Renewals (₹100)</th>
                          <th className="px-3.5 py-3">Wallet / Earned</th>
                          <th className="px-3.5 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {adminEmployees.length === 0 ? (
                          <tr>
                            <td
                              colSpan={6}
                              className="px-4 py-8 text-center text-slate-500"
                            >
                              No child agents created yet. Use the form above to
                              create your first Employee/Agent.
                            </td>
                          </tr>
                        ) : (
                          adminEmployees.map((emp) => {
                            const visible = Boolean(revealedPassIds[emp.id]);
                            const passStr = emp.adminVisiblePassword || "••••••";
                            return (
                              <tr
                                key={emp.id}
                                className="hover:bg-white/[0.02]"
                              >
                                <td className="px-3.5 py-3">
                                  <p className="font-bold text-white">
                                    {emp.name}
                                  </p>
                                  <p className="font-mono text-[11px] text-slate-400">
                                    {emp.email}
                                  </p>
                                  <span
                                    className={`mt-1 inline-flex rounded-full px-2 py-0.5 font-mono text-[9px] font-bold ${
                                      emp.status === "Active"
                                        ? "bg-emerald-500/15 text-emerald-300"
                                        : "bg-rose-500/15 text-rose-300"
                                    }`}
                                  >
                                    {emp.status}
                                  </span>
                                </td>
                                <td className="px-3.5 py-3 font-mono whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <span className="text-slate-200">
                                      {visible ? passStr : "••••••••"}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRevealedPassIds((prev) => ({
                                          ...prev,
                                          [emp.id]: !prev[emp.id],
                                        }))
                                      }
                                      className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                                    >
                                      {visible ? (
                                        <EyeOff className="h-3.5 w-3.5" />
                                      ) : (
                                        <Eye className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void copyQuick(passStr, `pass-${emp.id}`)
                                      }
                                      className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-indigo-300 cursor-pointer"
                                    >
                                      {copiedId === `pass-${emp.id}` ? (
                                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  </div>
                                </td>
                                <td className="px-3.5 py-3 font-mono text-[11px] text-slate-300 tabular-nums">
                                  <div>
                                    Total:{" "}
                                    <strong className="text-white">
                                      {emp.totalUsers}
                                    </strong>
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    30m:{emp.planBreakdown.halfHour} · 1–29h:
                                    {emp.planBreakdown.standardHourly} · 30h:
                                    {emp.planBreakdown.hours30} · 40h:
                                    {emp.planBreakdown.hours40}
                                  </div>
                                </td>
                                <td className="px-3.5 py-3 font-mono tabular-nums">
                                  <span className="font-bold text-indigo-300">
                                    {emp.totalRenewals}
                                  </span>
                                  <span className="block text-[10px] text-slate-400">
                                    {formatInr(emp.renewalCommission)}
                                  </span>
                                </td>
                                <td className="px-3.5 py-3 font-mono tabular-nums">
                                  <div className="font-bold text-emerald-300">
                                    {formatInr(emp.walletBalance)}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    Earned: {formatInr(emp.totalCommissionEarned)}
                                  </div>
                                </td>
                                <td className="px-3.5 py-3 text-right whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResetModalEmp(emp);
                                      setResetNewPass("");
                                    }}
                                    className="rounded-lg border border-indigo-500/35 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
                                  >
                                    Reset Password
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Admin Activity Logs */}
                <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-3">
                  <h2 className="text-base font-bold text-white">
                    System Activity Logs
                  </h2>
                  <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                        <tr>
                          <th className="px-3.5 py-2.5">Actor</th>
                          <th className="px-3.5 py-2.5">Action</th>
                          <th className="px-3.5 py-2.5">Details</th>
                          <th className="px-3.5 py-2.5">IP</th>
                          <th className="px-3.5 py-2.5">Timestamp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {adminLogs.slice(0, 20).map((log) => (
                          <tr key={log.id}>
                            <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-300">
                              {log.actorEmail}
                            </td>
                            <td className="px-3.5 py-2.5 font-semibold text-indigo-300">
                              {log.action}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-300">
                              {log.details}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400">
                              {log.ipAddress}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                              {formatTs(log.timestamp)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* TAB 2: ALL REFERRALS */}
            {adminTab === "referrals" && (
              <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6">
                <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3.5 py-3">Customer</th>
                        <th className="px-3.5 py-3">Referred By</th>
                        <th className="px-3.5 py-3">Current Plan</th>
                        <th className="px-3.5 py-3">Renewals</th>
                        <th className="px-3.5 py-3">Commission Total</th>
                        <th className="px-3.5 py-3">Assigned Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {adminReferrals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-4 py-8 text-center text-slate-500"
                          >
                            No referred customers assigned yet.
                          </td>
                        </tr>
                      ) : (
                        adminReferrals.map((r) => (
                          <tr key={r.id}>
                            <td className="px-3.5 py-3">
                              <p className="font-semibold text-white">
                                {r.userName}
                              </p>
                              <p className="font-mono text-[11px] text-slate-400">
                                {r.userEmail}
                              </p>
                            </td>
                            <td className="px-3.5 py-3">
                              <p className="font-medium text-indigo-300">
                                {r.employeeName}
                              </p>
                              <p className="font-mono text-[10px] text-slate-400">
                                {r.employeeEmail}
                              </p>
                            </td>
                            <td className="px-3.5 py-3">
                              <span
                                className={`inline-flex rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold ${getPlanBadgeClass(r.currentPlanBadge)}`}
                              >
                                {r.currentPlanBadge}
                              </span>
                            </td>
                            <td className="px-3.5 py-3 font-mono font-bold text-white tabular-nums">
                              {r.renewalsCount}
                            </td>
                            <td className="px-3.5 py-3 font-mono font-bold text-emerald-300 tabular-nums">
                              {formatInr(
                                r.firstCommission + r.renewalCommissionTotal
                              )}
                            </td>
                            <td className="px-3.5 py-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                              {formatTs(r.assignedAt)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* TAB 3: PAYOUT APPROVALS */}
            {adminTab === "payouts" && (
              <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6">
                <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3.5 py-3">ID / Employee</th>
                        <th className="px-3.5 py-3">UPI / Bank</th>
                        <th className="px-3.5 py-3">Amount</th>
                        <th className="px-3.5 py-3">Status</th>
                        <th className="px-3.5 py-3">Remarks</th>
                        <th className="px-3.5 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {adminWithdrawals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-4 py-8 text-center text-slate-500"
                          >
                            No withdrawal requests submitted yet.
                          </td>
                        </tr>
                      ) : (
                        adminWithdrawals.map((w) => (
                          <tr key={w.id}>
                            <td className="px-3.5 py-3">
                              <p className="font-mono font-bold text-white">
                                WITHDRAWAL #{w.id}
                              </p>
                              <p className="text-[11px] text-slate-400">
                                {w.employeeName} ({w.employeeEmail})
                              </p>
                            </td>
                            <td className="px-3.5 py-3 font-mono text-[11px] text-slate-300">
                              <div>{w.upiId}</div>
                              {w.bankDetails.bankName && (
                                <div className="text-[10px] text-slate-500">
                                  {w.bankDetails.bankName} ·{" "}
                                  {w.bankDetails.ifscCode}
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-3 font-mono font-extrabold text-white tabular-nums">
                              {formatInr(w.amount)}
                            </td>
                            <td className="px-3.5 py-3">
                              <span
                                className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-bold ${
                                  w.status === "APPROVED"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : w.status === "REJECTED"
                                      ? "bg-rose-500/15 text-rose-300"
                                      : "bg-amber-500/15 text-amber-300"
                                }`}
                              >
                                {w.status}
                              </span>
                            </td>
                            <td className="px-3.5 py-3">
                              {w.status === "PENDING" ? (
                                <input
                                  type="text"
                                  value={remarksByWithdrawal[w.id] || ""}
                                  onChange={(e) =>
                                    setRemarksByWithdrawal((prev) => ({
                                      ...prev,
                                      [w.id]: e.target.value,
                                    }))
                                  }
                                  placeholder='e.g. "by Sunil"'
                                  className="w-36 rounded-lg border border-white/10 bg-[#0b0e17] px-2.5 py-1 text-[11px] text-white focus:border-[#6366f1] focus:outline-none"
                                />
                              ) : (
                                <span className="text-slate-400">
                                  {w.remarks || "—"}
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-3 text-right whitespace-nowrap">
                              {w.status === "PENDING" ? (
                                <div className="inline-flex gap-1.5">
                                  <button
                                    type="button"
                                    disabled={processingWithdrawalId === w.id}
                                    onClick={() =>
                                      void handleAdminWithdrawalDecision(
                                        w.id,
                                        "APPROVED"
                                      )
                                    }
                                    className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-50"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={processingWithdrawalId === w.id}
                                    onClick={() =>
                                      void handleAdminWithdrawalDecision(
                                        w.id,
                                        "REJECTED"
                                      )
                                    }
                                    className="rounded-lg bg-rose-600/80 hover:bg-rose-600 px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-50"
                                  >
                                    Reject
                                  </button>
                                </div>
                              ) : (
                                <span className="font-mono text-[10px] text-slate-500">
                                  {formatTs(w.processedAt)}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </main>

        {/* Admin Reset Password Modal */}
        {resetModalEmp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-indigo-500/30 bg-[#131826] p-6 space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-base font-bold text-white">
                    Reset Agent Password
                  </h3>
                  <p className="text-xs text-slate-400">
                    {resetModalEmp.name} ({resetModalEmp.email})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setResetModalEmp(null)}
                  className="rounded p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form onSubmit={handleAdminResetPassword} className="space-y-3">
                <input
                  type="text"
                  required
                  minLength={6}
                  value={resetNewPass}
                  onChange={(e) => setResetNewPass(e.target.value)}
                  placeholder="Enter new password (min 6 chars)"
                  className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#6366f1] focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResetModalEmp(null)}
                    className="rounded-lg border border-white/10 px-3.5 py-2 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={resettingPass}
                    className="rounded-lg bg-[#5b46f6] px-4 py-2 text-xs font-bold text-white hover:bg-[#6366f1] cursor-pointer"
                  >
                    {resettingPass ? "Updating..." : "Save Password"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 3. EMPLOYEE / AGENT PORTAL (/employee/*)
  // =========================================================================
  const emp = employee;
  const withdrawInfo = computeWithdrawableBalance(emp?.walletBalance ?? 0);
  const filteredReferrals = referrals.filter((r) => {
    const q = referralSearch.trim().toLowerCase();
    if (!q) return true;
    return `${r.userName} ${r.userEmail} ${r.currentPlanBadge}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="min-h-screen bg-[#0b0e17] text-slate-100 flex flex-col lg:flex-row">
      {/* Fixed Left Sidebar (Crackpilot / EMPLOYEE PORTAL) */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#0f1422] flex flex-col justify-between">
        <div className="p-5 space-y-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5b46f6] text-xs font-extrabold text-white">
              C
            </span>
            <div>
              <p className="text-sm font-extrabold text-white leading-tight">
                Crackpilot
              </p>
              <p className="font-mono text-[9px] font-bold uppercase tracking-widest text-indigo-400">
                EMPLOYEE PORTAL
              </p>
            </div>
          </div>

          <nav className="flex lg:flex-col gap-1.5 overflow-x-auto">
            {(
              [
                {
                  id: "employee_dashboard",
                  label: "Dashboard",
                  icon: LayoutDashboard,
                },
                {
                  id: "employee_add_user",
                  label: "Add Referral",
                  icon: UserPlus,
                },
                {
                  id: "employee_wallet",
                  label: "Wallet & Ledger",
                  icon: Wallet,
                },
                {
                  id: "employee_password",
                  label: "Change Password",
                  icon: KeyRound,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = subView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateEmployeeTab(item.id)}
                  className={`flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-[#5b46f6] text-white shadow-sm"
                      : "text-slate-400 hover:bg-white/[0.04] hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom User Profile Card */}
        <div className="border-t border-white/[0.08] p-4 space-y-3">
          <div className="rounded-xl border border-white/[0.07] bg-[#131826] p-3">
            <p className="truncate text-xs font-bold text-white">
              {emp?.name || "Employee Agent"}
            </p>
            <p className="truncate font-mono text-[10px] text-slate-400">
              {emp?.email || ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handlePortalLogout()}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>LOGOUT</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-5 sm:p-8">
        <div className="mx-auto max-w-6xl space-y-6">
          {/* Top Bar with theme & notification icons */}
          <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
            <h1 className="text-xl font-bold text-white">
              {subView === "employee_dashboard"
                ? "Dashboard"
                : subView === "employee_add_user"
                  ? "Add Referral"
                  : subView === "employee_wallet"
                    ? "Wallet & Ledger"
                    : "Change Password"}
            </h1>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchEmployeeData()}
                title="Refresh metrics"
                className="rounded-xl border border-white/10 bg-[#131826] p-2 text-slate-300 hover:border-indigo-400/50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-4 w-4 ${loadingData ? "animate-spin" : ""}`}
                />
              </button>
              <span className="rounded-xl border border-white/10 bg-[#131826] p-2 text-slate-300">
                <Moon className="h-4 w-4" />
              </span>
              <span className="rounded-xl border border-white/10 bg-[#131826] p-2 text-slate-300">
                <Bell className="h-4 w-4" />
              </span>
            </div>
          </div>

          {banner && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                banner.type === "success"
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/35 bg-rose-500/10 text-rose-200"
              }`}
            >
              {banner.text}
            </div>
          )}

          {/* A. EMPLOYEE DASHBOARD */}
          {subView === "employee_dashboard" && (
            <div className="space-y-5">
              {/* Row 1: 4 KPI Cards */}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    TOTAL USERS
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-white tabular-nums">
                    {emp?.totalUsers ?? 0}
                  </p>
                  <p className="text-[11px] text-indigo-300">
                    {emp?.todayUsers ?? 0} added today
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    WALLET BALANCE
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-white tabular-nums">
                    {formatInr(emp?.walletBalance ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Min withdraw: {formatInr(MIN_WITHDRAWAL_INR)}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    WITHDRAWABLE BALANCE
                  </p>
                  <p
                    className={`font-mono text-3xl font-extrabold tabular-nums ${
                      withdrawInfo.locked ? "text-slate-400" : "text-emerald-400"
                    }`}
                  >
                    {formatInr(withdrawInfo.withdrawable)}
                  </p>
                  <p
                    className={`text-[11px] ${
                      withdrawInfo.locked ? "text-amber-400" : "text-emerald-300"
                    }`}
                  >
                    {withdrawInfo.subtext}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    TODAY&apos;S EARNINGS
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-indigo-400 tabular-nums">
                    {formatInr(emp?.todayEarnings ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Month: {formatInr(emp?.monthEarnings ?? 0)}
                  </p>
                </div>
              </div>

              {/* Row 2: 3 KPI Cards */}
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    PENDING WITHDRAWAL
                  </p>
                  <p className="font-mono text-2xl font-extrabold text-amber-300 tabular-nums">
                    {formatInr(emp?.pendingWithdrawal ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">In process</p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    APPROVED PAYOUTS
                  </p>
                  <p className="font-mono text-2xl font-extrabold text-emerald-400 tabular-nums">
                    {formatInr(emp?.approvedPayouts ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">Received</p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    RENEWAL COMMISSION
                  </p>
                  <p className="font-mono text-2xl font-extrabold text-indigo-300 tabular-nums">
                    {formatInr(emp?.renewalCommission ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    First: {formatInr(emp?.firstPurchaseCommission ?? 0)}
                  </p>
                </div>
              </div>

              {/* Row 3: 2 Analytics Charts */}
              <div className="grid gap-5 lg:grid-cols-2">
                <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-3">
                  <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    MONTHLY EARNINGS HISTORY
                  </p>
                  <EarningsAreaChart points={monthlySeries} />
                </section>

                <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      USER REGISTRATIONS
                    </p>
                    <span className="font-mono text-[10px] text-indigo-300">
                      Referred Users
                    </span>
                  </div>
                  <RegistrationsBarChart points={monthlySeries} />
                </section>
              </div>

              {/* Row 4: RECENT ACTIVITY LOGS */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-3">
                <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  RECENT ACTIVITY LOGS
                </p>
                <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-4 py-3">ACTION</th>
                        <th className="px-4 py-3">DETAILS</th>
                        <th className="px-4 py-3">IP ADDRESS</th>
                        <th className="px-4 py-3">TIMESTAMP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {activityLogs.length === 0 ? (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-4 py-6 text-center text-slate-500"
                          >
                            No activity logged yet.
                          </td>
                        </tr>
                      ) : (
                        activityLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3 font-semibold text-indigo-300 whitespace-nowrap">
                              {log.action}
                            </td>
                            <td className="px-4 py-3 text-slate-200">
                              {log.details}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-slate-400">
                              {log.ipAddress}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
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

          {/* B. ADD REFERRAL */}
          {subView === "employee_add_user" && (
            <div className="grid gap-6 lg:grid-cols-12 items-start">
              {/* Left Card: Add New User */}
              <section className="lg:col-span-5 rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-5">
                <div>
                  <h2 className="text-base font-bold text-white">
                    Add New User
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Enter user&apos;s Gmail to assign them and claim first
                    purchase commission instantly.
                  </p>
                </div>

                <form onSubmit={handleAssignUser} className="space-y-4">
                  <label className="block space-y-1.5">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      GMAIL ADDRESS
                    </span>
                    <input
                      type="email"
                      required
                      value={assignEmail}
                      onChange={(e) => setAssignEmail(e.target.value)}
                      placeholder="username@gmail.com"
                      className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-[#6366f1] focus:outline-none"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={assigning}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#5b46f6] hover:bg-[#6366f1] py-3 text-xs font-bold text-white transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <span>
                      {assigning ? "Verifying & Assigning..." : "Assign User →"}
                    </span>
                  </button>
                </form>

                {/* REQUIRED CHECKS */}
                <div className="rounded-xl border border-white/[0.07] bg-[#0b0e17] p-4 space-y-2.5">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    REQUIRED CHECKS
                  </p>
                  <ul className="space-y-2 text-xs text-slate-300">
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>User exists in Crackpilot application</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>Has approved purchase credit requests</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>Not already assigned to another employee</span>
                    </li>
                  </ul>
                </div>

                {/* Slab Preview */}
                <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/[0.07] p-3.5 text-[11px] text-slate-300 space-y-1 font-mono">
                  <p className="text-[10px] font-bold uppercase text-indigo-300">
                    Commission Slabs
                  </p>
                  <p>30 Mins: ₹100 · 1–29 Hrs: ₹200</p>
                  <p>30 Hrs: ₹400 · 40 Hrs: ₹500 · Renewals: ₹100</p>
                </div>
              </section>

              {/* Right Card: Assigned Referrals */}
              <section className="lg:col-span-7 rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-base font-bold text-white">
                      Assigned Referrals
                    </h2>
                    <span className="rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-indigo-300">
                      {referrals.length} Total Users
                    </span>
                  </div>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={referralSearch}
                      onChange={(e) => setReferralSearch(e.target.value)}
                      placeholder="Search email or plan..."
                      className="rounded-xl border border-white/10 bg-[#0b0e17] py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-[#6366f1] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3.5 py-3">USER NAME</th>
                        <th className="px-3.5 py-3">EMAIL</th>
                        <th className="px-3.5 py-3">CURRENT PLAN</th>
                        <th className="px-3.5 py-3">RENEWALS</th>
                        <th className="px-3.5 py-3">ASSIGNED DATE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {filteredReferrals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-4 py-8 text-center text-slate-500"
                          >
                            No assigned referrals found.
                          </td>
                        </tr>
                      ) : (
                        filteredReferrals.map((r) => (
                          <tr key={r.id} className="hover:bg-white/[0.02]">
                            <td className="px-3.5 py-3 font-semibold text-white">
                              {r.userName}
                            </td>
                            <td className="px-3.5 py-3 font-mono text-[11px] text-slate-300">
                              {r.userEmail}
                            </td>
                            <td className="px-3.5 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold ${getPlanBadgeClass(r.currentPlanBadge)}`}
                              >
                                {r.currentPlanBadge}
                              </span>
                            </td>
                            <td className="px-3.5 py-3 font-mono font-bold text-indigo-300 tabular-nums">
                              {r.renewalsCount}
                            </td>
                            <td className="px-3.5 py-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                              {formatTs(r.assignedAt)}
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

          {/* C. WALLET & LEDGER */}
          {subView === "employee_wallet" && (
            <div className="space-y-6">
              {/* Top Row: 3 KPI Cards */}
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1">
                  <p className="font-mono text-[10px] font-bold uppercase text-slate-400">
                    WALLET BALANCE
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-white tabular-nums">
                    {formatInr(emp?.walletBalance ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Withdrawable: {formatInr(withdrawInfo.withdrawable)}
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1">
                  <p className="font-mono text-[10px] font-bold uppercase text-slate-400">
                    TOTAL COMMISSION EARNED
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-indigo-400 tabular-nums">
                    {formatInr(emp?.totalCommissionEarned ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    All time referrals
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-1">
                  <p className="font-mono text-[10px] font-bold uppercase text-slate-400">
                    TOTAL PAID OUT
                  </p>
                  <p className="font-mono text-3xl font-extrabold text-emerald-400 tabular-nums">
                    {formatInr(emp?.approvedPayouts ?? 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Transferred to UPI
                  </p>
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-12 items-start">
                {/* Left Column: Request Payout */}
                <div className="lg:col-span-5 space-y-5">
                  <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-5">
                    <h2 className="text-base font-bold text-white">
                      Request Payout
                    </h2>

                    {/* Bank & UPI Details Form */}
                    <form onSubmit={handleSaveBankDetails} className="space-y-3">
                      <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                        Bank &amp; UPI Details
                      </p>
                      {(
                        [
                          {
                            key: "accountHolderName",
                            label: "ACCOUNT HOLDER NAME",
                            placeholder: "Rahul Sharma",
                          },
                          {
                            key: "accountNumber",
                            label: "ACCOUNT NUMBER",
                            placeholder: "123456789012",
                          },
                          {
                            key: "ifscCode",
                            label: "IFSC CODE",
                            placeholder: "HDFC0001234",
                          },
                          {
                            key: "bankName",
                            label: "BANK NAME",
                            placeholder: "HDFC Bank",
                          },
                          {
                            key: "upiId",
                            label: "UPI ID",
                            placeholder: "rahul@okhdfcbank",
                          },
                        ] as const
                      ).map((field) => (
                        <label key={field.key} className="block space-y-1">
                          <span className="font-mono text-[10px] uppercase text-slate-400">
                            {field.label}
                          </span>
                          <input
                            type="text"
                            value={bankDraft[field.key]}
                            onChange={(e) =>
                              setBankDraft((prev) => ({
                                ...prev,
                                [field.key]: e.target.value,
                              }))
                            }
                            placeholder={field.placeholder}
                            className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2 text-xs text-white focus:border-[#6366f1] focus:outline-none"
                          />
                        </label>
                      ))}
                      <button
                        type="submit"
                        disabled={savingBank}
                        className="w-full rounded-xl border border-indigo-500/40 bg-indigo-500/15 py-2.5 text-xs font-bold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer disabled:opacity-50"
                      >
                        {savingBank ? "Saving..." : "Save Bank Details"}
                      </button>
                    </form>

                    {/* Payout Request Form */}
                    <form
                      onSubmit={handleSubmitWithdrawal}
                      className="space-y-3 border-t border-white/[0.08] pt-5"
                    >
                      <label className="block space-y-1">
                        <span className="font-mono text-[10px] uppercase text-slate-400">
                          UPI ID OR SAVED UPI
                        </span>
                        <input
                          type="text"
                          required
                          value={payoutUpi}
                          onChange={(e) => setPayoutUpi(e.target.value)}
                          placeholder={bankDraft.upiId || "yourname@upi"}
                          className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 text-xs text-white focus:border-[#6366f1] focus:outline-none"
                        />
                        {bankDraft.upiId && (
                          <span className="block font-mono text-[10px] text-indigo-300">
                            Saved UPI: {bankDraft.upiId}
                          </span>
                        )}
                      </label>

                      <label className="block space-y-1">
                        <span className="font-mono text-[10px] uppercase text-slate-400">
                          AMOUNT (₹)
                        </span>
                        <input
                          type="number"
                          required
                          min={MIN_WITHDRAWAL_INR}
                          value={payoutAmount}
                          onChange={(e) => setPayoutAmount(e.target.value)}
                          placeholder={`Minimum ₹${MIN_WITHDRAWAL_INR}`}
                          className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#6366f1] focus:outline-none"
                        />
                      </label>

                      <button
                        type="submit"
                        disabled={submittingPayout || withdrawInfo.locked}
                        className="w-full rounded-xl bg-[#5b46f6] hover:bg-[#6366f1] py-3 text-xs font-bold text-white cursor-pointer disabled:opacity-45"
                      >
                        {submittingPayout
                          ? "Submitting..."
                          : "Submit Payout Request"}
                      </button>
                    </form>
                  </section>
                </div>

                {/* Right Column: Stacked Withdrawal Requests + Transaction Ledger */}
                <div className="lg:col-span-7 space-y-5">
                  <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-3">
                    <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      WITHDRAWAL REQUESTS
                    </p>
                    <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                          <tr>
                            <th className="px-3.5 py-2.5">UPI ID</th>
                            <th className="px-3.5 py-2.5">AMOUNT</th>
                            <th className="px-3.5 py-2.5">STATUS</th>
                            <th className="px-3.5 py-2.5">REMARKS</th>
                            <th className="px-3.5 py-2.5">DATE</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {withdrawals.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="px-4 py-6 text-center text-slate-500"
                              >
                                No withdrawal requests yet.
                              </td>
                            </tr>
                          ) : (
                            withdrawals.map((w) => (
                              <tr key={w.id}>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-200">
                                  {w.upiId}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono font-bold text-white tabular-nums">
                                  {formatInr(w.amount)}
                                </td>
                                <td className="px-3.5 py-2.5">
                                  <span
                                    className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-bold ${
                                      w.status === "APPROVED"
                                        ? "bg-emerald-500/15 text-emerald-300"
                                        : w.status === "REJECTED"
                                          ? "bg-rose-500/15 text-rose-300"
                                          : "bg-amber-500/15 text-amber-300"
                                    }`}
                                  >
                                    {w.status}
                                  </span>
                                </td>
                                <td className="px-3.5 py-2.5 text-slate-400">
                                  {w.remarks || "—"}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                  {formatTs(w.createdAt)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>

                  <section className="rounded-2xl border border-white/[0.08] bg-[#131826] p-5 space-y-3">
                    <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      TRANSACTION LEDGER
                    </p>
                    <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#0b0e17] font-mono text-[10px] uppercase text-slate-400">
                          <tr>
                            <th className="px-3.5 py-2.5">TYPE</th>
                            <th className="px-3.5 py-2.5">REFERENCE</th>
                            <th className="px-3.5 py-2.5">BEFORE</th>
                            <th className="px-3.5 py-2.5">AMOUNT</th>
                            <th className="px-3.5 py-2.5">AFTER</th>
                            <th className="px-3.5 py-2.5">TIMESTAMP</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {ledger.length === 0 ? (
                            <tr>
                              <td
                                colSpan={6}
                                className="px-4 py-6 text-center text-slate-500"
                              >
                                No ledger transactions yet.
                              </td>
                            </tr>
                          ) : (
                            ledger.map((tx) => (
                              <tr key={tx.id}>
                                <td className="px-3.5 py-2.5 font-mono font-bold whitespace-nowrap">
                                  {tx.type === "CREDIT" ? (
                                    <span className="inline-flex items-center gap-1 text-emerald-400">
                                      <ArrowDownLeft className="h-3.5 w-3.5" />
                                      CREDIT
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-rose-400">
                                      <ArrowUpRight className="h-3.5 w-3.5" />
                                      DEBIT
                                    </span>
                                  )}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-200 whitespace-nowrap">
                                  {tx.reference}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400 tabular-nums">
                                  {formatInrDecimal(tx.beforeBalance)}
                                </td>
                                <td
                                  className={`px-3.5 py-2.5 font-mono font-bold tabular-nums whitespace-nowrap ${
                                    tx.type === "CREDIT"
                                      ? "text-emerald-400"
                                      : "text-rose-400"
                                  }`}
                                >
                                  {tx.type === "CREDIT" ? "+" : "-"}
                                  {formatInrDecimal(tx.amount)}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-white tabular-nums">
                                  {formatInrDecimal(tx.afterBalance)}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                  {formatTs(tx.timestamp)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>
              </div>
            </div>
          )}

          {/* D. CHANGE PASSWORD */}
          {subView === "employee_password" && (
            <section className="max-w-lg rounded-2xl border border-white/[0.08] bg-[#131826] p-6 space-y-5">
              <div>
                <h2 className="text-base font-bold text-white">
                  Change Portal Password
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Update your Employee Portal credentials anytime.
                </p>
              </div>
              <form onSubmit={handleEmployeeChangePassword} className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="font-mono text-[10px] uppercase text-slate-400">
                    Current Password
                  </span>
                  <input
                    type="password"
                    required
                    value={curPass}
                    onChange={(e) => setCurPass(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 text-sm text-white focus:border-[#6366f1] focus:outline-none"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="font-mono text-[10px] uppercase text-slate-400">
                    New Password
                  </span>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 text-sm text-white focus:border-[#6366f1] focus:outline-none"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="font-mono text-[10px] uppercase text-slate-400">
                    Confirm New Password
                  </span>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0b0e17] px-3.5 py-2.5 text-sm text-white focus:border-[#6366f1] focus:outline-none"
                  />
                </label>
                <button
                  type="submit"
                  disabled={changingPass}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#5b46f6] hover:bg-[#6366f1] px-5 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>
                    {changingPass ? "Updating..." : "Update Password"}
                  </span>
                </button>
              </form>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
