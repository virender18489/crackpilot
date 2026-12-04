import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  CheckCircle2,
  ClipboardList,
  Eye,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  UserPlus,
  Users,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import { getPortalBearerToken } from "../lib/clientStore";
import type {
  AssignedReferralRecord,
  EmailCheckLogRecord,
  EmailCheckOutcome,
  PortalActivityLogRecord,
  ReferralPortalEmployee,
  WithdrawalRequestRecord,
  WithdrawalStatus,
} from "../types";

interface SuperAdminCommissionConsoleProps {
  /** Optional callback when auth returns 401 (used in standalone /admin/dashboard portal view) */
  onUnauthorized?: () => void;
  /** Compact mode when embedded inside /admin AdminPanel */
  embedded?: boolean;
}

const WITHDRAWAL_STATUS_OPTIONS: WithdrawalStatus[] = [
  "PENDING",
  "APPROVED",
  "DECLINED",
  "CANCELLED",
];

function formatInr(amount: number): string {
  return `₹${Math.round(amount || 0).toLocaleString("en-IN")}`;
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

export function getWithdrawalStatusBadgeClass(status: WithdrawalStatus): string {
  switch (status) {
    case "APPROVED":
      return "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#bef264]";
    case "DECLINED":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "CANCELLED":
      return "border-zinc-500/40 bg-zinc-500/15 text-zinc-300";
    case "PENDING":
    default:
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
  }
}

function getOutcomeBadge(outcome: EmailCheckOutcome): { label: string; cls: string } {
  switch (outcome) {
    case "ASSIGNED":
      return {
        label: "ASSIGNED",
        cls: "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#bef264]",
      };
    case "ELIGIBLE":
      return {
        label: "ELIGIBLE",
        cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
      };
    case "ALREADY_ASSIGNED":
      return {
        label: "ALREADY ASSIGNED",
        cls: "border-amber-500/40 bg-amber-500/15 text-amber-300",
      };
    case "UNPAID":
      return {
        label: "UNPAID",
        cls: "border-orange-500/40 bg-orange-500/15 text-orange-300",
      };
    case "NOT_FOUND":
      return {
        label: "NOT FOUND",
        cls: "border-rose-500/40 bg-rose-500/15 text-rose-300",
      };
    default:
      return {
        label: "INVALID",
        cls: "border-zinc-500/40 bg-zinc-500/15 text-zinc-300",
      };
  }
}

export function SuperAdminCommissionConsole({
  onUnauthorized,
  embedded = false,
}: SuperAdminCommissionConsoleProps) {
  const [activeTab, setActiveTab] = useState<
    "agents" | "payouts" | "referrals" | "audit"
  >("agents");

  const [agents, setAgents] = useState<ReferralPortalEmployee[]>([]);
  const [referrals, setReferrals] = useState<AssignedReferralRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequestRecord[]>([]);
  const [emailChecks, setEmailChecks] = useState<EmailCheckLogRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<PortalActivityLogRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Create agent form
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newStatus, setNewStatus] = useState<"Active" | "Suspended">("Active");
  const [creating, setCreating] = useState(false);

  // Agent search & inspection drawer
  const [agentSearch, setAgentSearch] = useState("");
  const [inspectedAgentId, setInspectedAgentId] = useState<string | null>(null);
  const [inspectTab, setInspectTab] = useState<"checks" | "referrals">("checks");
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);

  // Reset password modal
  const [resetModalAgent, setResetModalAgent] =
    useState<ReferralPortalEmployee | null>(null);
  const [resetNewPass, setResetNewPass] = useState("");
  const [resettingPass, setResettingPass] = useState(false);

  // Payout 4-status controls
  const [payoutFilter, setPayoutFilter] = useState<"ALL" | WithdrawalStatus>(
    "ALL"
  );
  const [draftStatusById, setDraftStatusById] = useState<
    Record<number, WithdrawalStatus>
  >({});
  const [draftRemarksById, setDraftRemarksById] = useState<
    Record<number, string>
  >({});
  const [updatingWithdrawalId, setUpdatingWithdrawalId] = useState<
    number | null
  >(null);

  const buildHeaders = useCallback((json = false): HeadersInit => {
    const token = getPortalBearerToken();
    const hdrs: Record<string, string> = {
      "X-Requested-With": "CrackpilotAdmin",
    };
    if (json) hdrs["Content-Type"] = "application/json";
    if (token) hdrs.Authorization = `Bearer ${token}`;
    return hdrs;
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/admin/dashboard"), {
        credentials: "include",
        headers: buildHeaders(false),
        cache: "no-store",
      });
      if (resp.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        employees?: ReferralPortalEmployee[];
        referrals?: AssignedReferralRecord[];
        withdrawals?: WithdrawalRequestRecord[];
        emailChecks?: EmailCheckLogRecord[];
        activityLogs?: PortalActivityLogRecord[];
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setBanner({
          type: "error",
          text: data.error || "Could not load referral agents and payouts.",
        });
        return;
      }
      const nextWithdrawals = data.withdrawals || [];
      setAgents(data.employees || []);
      setReferrals(data.referrals || []);
      setWithdrawals(nextWithdrawals);
      setEmailChecks(data.emailChecks || []);
      setActivityLogs(data.activityLogs || []);

      // Seed draft status/remarks maps for any newly loaded withdrawals
      setDraftStatusById((prev) => {
        const next = { ...prev };
        for (const w of nextWithdrawals) {
          if (!next[w.id]) next[w.id] = w.status;
        }
        return next;
      });
      setDraftRemarksById((prev) => {
        const next = { ...prev };
        for (const w of nextWithdrawals) {
          if (next[w.id] === undefined) next[w.id] = w.remarks || "";
        }
        return next;
      });
    } catch {
      setBanner({
        type: "error",
        text: "Network error while loading Super Admin commission data.",
      });
    } finally {
      setLoading(false);
    }
  }, [buildHeaders, onUnauthorized]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    if (!newName.trim() || !newEmail.trim() || newPass.length < 6) {
      setBanner({
        type: "error",
        text: "Enter agent name, valid email, and an initial password (min 6 characters).",
      });
      return;
    }
    setCreating(true);
    try {
      const resp = await fetch(apiUrl("/api/portal/admin/agents"), {
        method: "POST",
        credentials: "include",
        headers: buildHeaders(true),
        body: JSON.stringify({
          name: newName.trim(),
          email: newEmail.trim(),
          password: newPass,
          status: newStatus,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        employee?: ReferralPortalEmployee;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setBanner({
          type: "error",
          text: data.error || "Could not create agent account.",
        });
        return;
      }
      setNewName("");
      setNewEmail("");
      setNewPass("");
      setNewStatus("Active");
      setBanner({
        type: "success",
        text: `Agent ${data.employee?.name} (${data.employee?.email}) created. They can sign in at /portal/login.`,
      });
      await loadDashboard();
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (agent: ReferralPortalEmployee) => {
    const nextStatus = agent.status === "Active" ? "Suspended" : "Active";
    setBusyAgentId(agent.id);
    setBanner(null);
    try {
      const resp = await fetch(
        apiUrl(
          `/api/portal/admin/agents/${encodeURIComponent(agent.id)}/status`
        ),
        {
          method: "PATCH",
          credentials: "include",
          headers: buildHeaders(true),
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        setBanner({
          type: "error",
          text: data.error || "Failed to update agent status.",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `${agent.name} is now ${nextStatus}.`,
      });
      await loadDashboard();
    } finally {
      setBusyAgentId(null);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetModalAgent || resetNewPass.length < 6) return;
    setResettingPass(true);
    setBanner(null);
    try {
      const resp = await fetch(
        apiUrl(
          `/api/portal/admin/agents/${encodeURIComponent(resetModalAgent.id)}/reset-password`
        ),
        {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(true),
          body: JSON.stringify({ newPassword: resetNewPass }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        setBanner({
          type: "error",
          text: data.error || "Could not reset agent password.",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `Password updated for ${resetModalAgent.name} (${resetModalAgent.email}).`,
      });
      setResetModalAgent(null);
      setResetNewPass("");
      await loadDashboard();
    } finally {
      setResettingPass(false);
    }
  };

  const handleUpdateWithdrawal = async (w: WithdrawalRequestRecord) => {
    const nextStatus = draftStatusById[w.id] || w.status;
    const remarks = (draftRemarksById[w.id] ?? w.remarks ?? "").trim();
    setUpdatingWithdrawalId(w.id);
    setBanner(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/portal/admin/withdrawals/${w.id}/decision`),
        {
          method: "POST",
          credentials: "include",
          headers: buildHeaders(true),
          body: JSON.stringify({ decision: nextStatus, remarks }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        setBanner({
          type: "error",
          text: data.error || "Failed to update payout status.",
        });
        return;
      }
      setBanner({
        type: "success",
        text: `PAYOUT #${w.id} (${formatInr(w.amount)}) updated to ${nextStatus}.${
          nextStatus === "DECLINED" || nextStatus === "CANCELLED"
            ? " Amount refunded to agent's Withdrawable Balance."
            : ""
        }`,
      });
      await loadDashboard();
    } finally {
      setUpdatingWithdrawalId(null);
    }
  };

  const kpis = useMemo(() => {
    const activeAgents = agents.filter((a) => a.status === "Active").length;
    const totalSales = agents.reduce((s, a) => s + (a.totalSales ?? a.totalUsers + a.totalRenewals), 0);
    const pendingInr = withdrawals
      .filter((w) => w.status === "PENDING")
      .reduce((s, w) => s + w.amount, 0);
    const paidOutInr = agents.reduce((s, a) => s + a.approvedPayouts, 0);
    const pendingCount = withdrawals.filter((w) => w.status === "PENDING").length;
    return { activeAgents, totalSales, pendingInr, paidOutInr, pendingCount };
  }, [agents, withdrawals]);

  const filteredAgents = useMemo(() => {
    const q = agentSearch.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter((a) =>
      `${a.name} ${a.email} ${a.status}`.toLowerCase().includes(q)
    );
  }, [agents, agentSearch]);

  const inspectedAgent = useMemo(
    () => agents.find((a) => a.id === inspectedAgentId) || null,
    [agents, inspectedAgentId]
  );

  const inspectedChecks = useMemo(
    () =>
      inspectedAgent
        ? emailChecks.filter((c) => c.agentId === inspectedAgent.id)
        : [],
    [emailChecks, inspectedAgent]
  );

  const inspectedReferrals = useMemo(
    () =>
      inspectedAgent
        ? referrals.filter((r) => r.employeeId === inspectedAgent.id)
        : [],
    [referrals, inspectedAgent]
  );

  const filteredWithdrawals = useMemo(() => {
    if (payoutFilter === "ALL") return withdrawals;
    return withdrawals.filter((w) => w.status === payoutFilter);
  }, [withdrawals, payoutFilter]);

  return (
    <div className="space-y-6">
      {/* Top KPI Strip */}
      <section className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#0f1318] p-4 space-y-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            ACTIVE AGENTS
          </p>
          <p className="font-mono text-2xl font-bold text-white tabular-nums">
            {kpis.activeAgents}{" "}
            <span className="text-xs font-normal text-zinc-500">
              / {agents.length}
            </span>
          </p>
          <p className="text-[11px] text-zinc-400">
            {emailChecks.length} total email checks logged
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0f1318] p-4 space-y-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            TOTAL SALES &amp; REFERRALS
          </p>
          <p className="font-mono text-2xl font-bold text-[#a3e635] tabular-nums">
            {kpis.totalSales}
          </p>
          <p className="text-[11px] text-zinc-400">
            {referrals.length} referred users ·{" "}
            {referrals.reduce((s, r) => s + r.renewalsCount, 0)} renewals
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0f1318] p-4 space-y-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            PENDING PAYOUTS
          </p>
          <p className="font-mono text-2xl font-bold text-amber-300 tabular-nums">
            {formatInr(kpis.pendingInr)}
          </p>
          <p className="text-[11px] text-zinc-400">
            {kpis.pendingCount} request{kpis.pendingCount === 1 ? "" : "s"} awaiting review
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0f1318] p-4 space-y-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            TOTAL PAID OUT
          </p>
          <p className="font-mono text-2xl font-bold text-emerald-400 tabular-nums">
            {formatInr(kpis.paidOutInr)}
          </p>
          <p className="text-[11px] text-zinc-400">
            Approved &amp; settled to UPI/Bank
          </p>
        </div>
      </section>

      {/* Sub-navigation + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "agents", label: `Agents (${agents.length})`, icon: Users },
              {
                id: "payouts",
                label: `Payout Requests (${kpis.pendingCount} Pending)`,
                icon: Wallet,
              },
              {
                id: "referrals",
                label: `All Referrals (${referrals.length})`,
                icon: CheckCircle2,
              },
              {
                id: "audit",
                label: `Audit Logs (${activityLogs.length})`,
                icon: ClipboardList,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? "border-[#a3e635]/45 bg-[#a3e635]/15 text-[#bef264]"
                    : "border-white/[0.08] bg-[#0f1318] text-zinc-400 hover:text-white"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => void loadDashboard()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0f1318] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-[#a3e635]/40 hover:text-white cursor-pointer"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-[#a3e635] ${loading ? "animate-spin" : ""}`}
          />
          <span>Refresh</span>
        </button>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
            banner.type === "success"
              ? "border-[#a3e635]/40 bg-[#a3e635]/10 text-[#d9f99d]"
              : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: CREATE & MANAGE AGENTS + PER-AGENT INSPECTION              */}
      {/* ================================================================= */}
      {activeTab === "agents" && (
        <div className="space-y-6">
          {/* Create Agent Form */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0f1318] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-[#a3e635]" />
                <h2 className="text-sm font-bold text-white">
                  Create Referral Agent
                </h2>
              </div>
              <span className="font-mono text-[10px] text-zinc-400">
                Agent Login: /portal/login
              </span>
            </div>

            <form
              onSubmit={handleCreateAgent}
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end"
            >
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Agent Name
                </span>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Rohan Verma"
                  className="w-full rounded-lg border border-white/10 bg-[#080a0d] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                />
              </label>

              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Email Address
                </span>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="rohan@gmail.com"
                  className="w-full rounded-lg border border-white/10 bg-[#080a0d] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                />
              </label>

              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Initial Password
                </span>
                <input
                  type="text"
                  required
                  minLength={6}
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                  placeholder="Min 6 characters"
                  className="w-full rounded-lg border border-white/10 bg-[#080a0d] px-3 py-2 font-mono text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                />
              </label>

              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Status
                </span>
                <select
                  value={newStatus}
                  onChange={(e) =>
                    setNewStatus(e.target.value as "Active" | "Suspended")
                  }
                  className="w-full rounded-lg border border-white/10 bg-[#080a0d] px-3 py-2 text-xs text-white focus:border-[#a3e635] focus:outline-none"
                >
                  <option value="Active">Active</option>
                  <option value="Suspended">Suspended</option>
                </select>
              </label>

              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#a3e635] px-4 py-2 text-xs font-bold text-[#090d05] hover:bg-[#bef264] transition-colors cursor-pointer disabled:opacity-50"
              >
                {creating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UserPlus className="h-3.5 w-3.5" />
                )}
                <span>{creating ? "Creating..." : "Add Agent"}</span>
              </button>
            </form>
          </section>

          {/* Agents Performance & Inspection Table */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
              <div>
                <h2 className="text-sm font-bold text-white">
                  Referral Agents ({filteredAgents.length})
                </h2>
                <p className="text-[11px] text-zinc-400">
                  Click any agent to inspect every email they checked and every customer assigned to them.
                </p>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={agentSearch}
                  onChange={(e) => setAgentSearch(e.target.value)}
                  placeholder="Search agent name or email..."
                  className="rounded-lg border border-white/10 bg-[#080a0d] py-1.5 pl-8 pr-3 text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/[0.06] bg-[#080a0d] font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  <tr>
                    <th className="px-4 py-3">Agent</th>
                    <th className="px-3 py-3 text-right">Total Sales</th>
                    <th className="px-3 py-3 text-right">Referred Users</th>
                    <th className="px-3 py-3 text-right">Total Earned</th>
                    <th className="px-3 py-3 text-right">Withdrawable</th>
                    <th className="px-3 py-3 text-right">Paid Out</th>
                    <th className="px-3 py-3 text-right">Checks</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {filteredAgents.length === 0 ? (
                    <tr>
                      <td
                        colSpan={9}
                        className="px-4 py-8 text-center text-zinc-500"
                      >
                        No referral agents created yet. Add your first agent above.
                      </td>
                    </tr>
                  ) : (
                    filteredAgents.map((ag) => {
                      const isSelected = inspectedAgentId === ag.id;
                      return (
                        <tr
                          key={ag.id}
                          onClick={() =>
                            setInspectedAgentId(isSelected ? null : ag.id)
                          }
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? "bg-[#a3e635]/[0.08]"
                              : "hover:bg-white/[0.025]"
                          }`}
                        >
                          <td className="px-4 py-3">
                            <p className="font-semibold text-white">
                              {ag.name}
                            </p>
                            <p className="font-mono text-[11px] text-zinc-400">
                              {ag.email}
                            </p>
                          </td>
                          <td className="px-3 py-3 text-right font-mono font-bold text-[#a3e635] tabular-nums">
                            {ag.totalSales ?? ag.totalUsers + ag.totalRenewals}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-zinc-200 tabular-nums">
                            {ag.totalUsers}
                            {ag.totalRenewals > 0 && (
                              <span className="ml-1 text-[10px] text-zinc-400">
                                (+{ag.totalRenewals}r)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right font-mono font-semibold text-white tabular-nums">
                            {formatInr(ag.totalCommissionEarned)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono font-semibold text-[#bef264] tabular-nums">
                            {formatInr(ag.withdrawableBalance)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-emerald-400 tabular-nums">
                            {formatInr(ag.approvedPayouts)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-zinc-300 tabular-nums">
                            {ag.totalEmailChecks ?? 0}
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-flex rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                ag.status === "Active"
                                  ? "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#bef264]"
                                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {ag.status}
                            </span>
                          </td>
                          <td
                            className="px-4 py-3 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setInspectedAgentId(isSelected ? null : ag.id)
                                }
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                                  isSelected
                                    ? "border-[#a3e635]/50 bg-[#a3e635]/20 text-[#bef264]"
                                    : "border-white/10 bg-[#080a0d] text-zinc-200 hover:border-[#a3e635]/40"
                                }`}
                              >
                                <Eye className="h-3 w-3" />
                                <span>{isSelected ? "Close" : "Inspect"}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyAgentId === ag.id}
                                onClick={() => void handleToggleStatus(ag)}
                                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                                  ag.status === "Active"
                                    ? "border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                                    : "border-[#a3e635]/35 bg-[#a3e635]/10 text-[#bef264] hover:bg-[#a3e635]/20"
                                }`}
                              >
                                {ag.status === "Active" ? (
                                  <>
                                    <Ban className="h-3 w-3" />
                                    <span>Suspend</span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="h-3 w-3" />
                                    <span>Activate</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setResetModalAgent(ag);
                                  setResetNewPass("");
                                }}
                                title="Reset Agent Password"
                                className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#080a0d] px-2 py-1 text-[11px] font-medium text-zinc-300 hover:text-white cursor-pointer"
                              >
                                <KeyRound className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Inspected Agent Detail Panel: Email Checks Audit + Assigned Referrals */}
          {inspectedAgent && (
            <section className="rounded-xl border border-[#a3e635]/30 bg-[#0c1014] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-[#a3e635]" />
                    <h3 className="text-sm font-bold text-white">
                      Agent Inspection: {inspectedAgent.name}
                    </h3>
                    <span className="font-mono text-[11px] text-zinc-400">
                      ({inspectedAgent.email})
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400">
                    Wallet: {formatInr(inspectedAgent.walletBalance)} · Withdrawable:{" "}
                    {formatInr(inspectedAgent.withdrawableBalance)} · Pending:{" "}
                    {formatInr(inspectedAgent.pendingWithdrawal)} · Paid Out:{" "}
                    {formatInr(inspectedAgent.approvedPayouts)}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setInspectTab("checks")}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      inspectTab === "checks"
                        ? "border-[#a3e635]/45 bg-[#a3e635]/15 text-[#bef264]"
                        : "border-white/10 bg-[#080a0d] text-zinc-400 hover:text-white"
                    }`}
                  >
                    Email Checks ({inspectedChecks.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectTab("referrals")}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      inspectTab === "referrals"
                        ? "border-[#a3e635]/45 bg-[#a3e635]/15 text-[#bef264]"
                        : "border-white/10 bg-[#080a0d] text-zinc-400 hover:text-white"
                    }`}
                  >
                    Assigned Customers ({inspectedReferrals.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectedAgentId(null)}
                    className="rounded-lg border border-white/10 p-1.5 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {inspectTab === "checks" ? (
                <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#080a0d] font-mono text-[10px] uppercase text-zinc-400">
                      <tr>
                        <th className="px-3.5 py-2.5">Checked Email</th>
                        <th className="px-3.5 py-2.5">3 Checks</th>
                        <th className="px-3.5 py-2.5">Outcome</th>
                        <th className="px-3.5 py-2.5">Plan</th>
                        <th className="px-3.5 py-2.5">IP Address</th>
                        <th className="px-3.5 py-2.5">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {inspectedChecks.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-4 py-6 text-center text-zinc-500"
                          >
                            This agent has not checked any customer emails yet.
                          </td>
                        </tr>
                      ) : (
                        inspectedChecks.map((chk) => {
                          const badge = getOutcomeBadge(chk.outcome);
                          return (
                            <tr key={chk.id} className="hover:bg-white/[0.02]">
                              <td className="px-3.5 py-2.5 font-mono text-white">
                                {chk.checkedEmail}
                              </td>
                              <td className="px-3.5 py-2.5">
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                                  <span
                                    className={`inline-flex items-center gap-0.5 ${
                                      chk.existsInApp
                                        ? "text-[#a3e635]"
                                        : "text-rose-400"
                                    }`}
                                  >
                                    {chk.existsInApp ? (
                                      <CheckCircle2 className="h-3 w-3" />
                                    ) : (
                                      <XCircle className="h-3 w-3" />
                                    )}
                                    Exists
                                  </span>
                                  <span
                                    className={`inline-flex items-center gap-0.5 ${
                                      chk.hasApprovedPurchase
                                        ? "text-[#a3e635]"
                                        : "text-rose-400"
                                    }`}
                                  >
                                    {chk.hasApprovedPurchase ? (
                                      <CheckCircle2 className="h-3 w-3" />
                                    ) : (
                                      <XCircle className="h-3 w-3" />
                                    )}
                                    Paid
                                  </span>
                                  <span
                                    className={`inline-flex items-center gap-0.5 ${
                                      chk.notAssignedToAnother
                                        ? "text-[#a3e635]"
                                        : "text-amber-400"
                                    }`}
                                  >
                                    {chk.notAssignedToAnother ? (
                                      <CheckCircle2 className="h-3 w-3" />
                                    ) : (
                                      <XCircle className="h-3 w-3" />
                                    )}
                                    Unassigned
                                  </span>
                                </div>
                              </td>
                              <td className="px-3.5 py-2.5">
                                <span
                                  className={`inline-flex rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${badge.cls}`}
                                >
                                  {badge.label}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5 font-mono text-[11px] text-zinc-300">
                                {chk.planBadge || "—"}
                              </td>
                              <td className="px-3.5 py-2.5 font-mono text-[11px] text-zinc-400">
                                {chk.ipAddress}
                              </td>
                              <td className="px-3.5 py-2.5 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                                {formatTs(chk.timestamp)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#080a0d] font-mono text-[10px] uppercase text-zinc-400">
                      <tr>
                        <th className="px-3.5 py-2.5">Customer</th>
                        <th className="px-3.5 py-2.5">Current Plan</th>
                        <th className="px-3.5 py-2.5 text-right">Renewals</th>
                        <th className="px-3.5 py-2.5 text-right">First Comm.</th>
                        <th className="px-3.5 py-2.5 text-right">Renewal Comm.</th>
                        <th className="px-3.5 py-2.5">Assigned Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {inspectedReferrals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-4 py-6 text-center text-zinc-500"
                          >
                            No customers assigned to this agent yet.
                          </td>
                        </tr>
                      ) : (
                        inspectedReferrals.map((r) => (
                          <tr key={r.id} className="hover:bg-white/[0.02]">
                            <td className="px-3.5 py-2.5">
                              <p className="font-semibold text-white">
                                {r.userName}
                              </p>
                              <p className="font-mono text-[11px] text-zinc-400">
                                {r.userEmail}
                              </p>
                            </td>
                            <td className="px-3.5 py-2.5">
                              <span className="inline-flex rounded border border-[#a3e635]/35 bg-[#a3e635]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#bef264]">
                                {r.currentPlanBadge}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-bold text-white tabular-nums">
                              {r.renewalsCount}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono text-zinc-200 tabular-nums">
                              {formatInr(r.firstCommission)}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-[#a3e635] tabular-nums">
                              {formatInr(r.renewalCommissionTotal)}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                              {formatTs(r.assignedAt)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: 4-STATUS PAYOUT REQUESTS MANAGER                           */}
      {/* ================================================================= */}
      {activeTab === "payouts" && (
        <section className="rounded-xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
            <div>
              <h2 className="text-sm font-bold text-white">
                Agent Payout Requests ({filteredWithdrawals.length})
              </h2>
              <p className="text-[11px] text-zinc-400">
                Set status to Approved, Declined, Cancelled, or Pending with remarks. Declined or Cancelled automatically refunds Withdrawable Balance.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(["ALL", ...WITHDRAWAL_STATUS_OPTIONS] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setPayoutFilter(st)}
                  className={`rounded-md border px-2.5 py-1 font-mono text-[10px] font-bold uppercase cursor-pointer ${
                    payoutFilter === st
                      ? "border-[#a3e635]/50 bg-[#a3e635]/15 text-[#bef264]"
                      : "border-white/10 bg-[#080a0d] text-zinc-400 hover:text-white"
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.06] bg-[#080a0d] font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Payout / Agent</th>
                  <th className="px-3 py-3">UPI / Bank</th>
                  <th className="px-3 py-3 text-right">Amount</th>
                  <th className="px-3 py-3">Current Status</th>
                  <th className="px-3 py-3">Update Status</th>
                  <th className="px-3 py-3">Remarks</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredWithdrawals.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-8 text-center text-zinc-500"
                    >
                      No withdrawal requests match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredWithdrawals.map((w) => {
                    const draftStatus = draftStatusById[w.id] ?? w.status;
                    const draftRemarks = draftRemarksById[w.id] ?? w.remarks ?? "";
                    const isBusy = updatingWithdrawalId === w.id;
                    return (
                      <tr key={w.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3">
                          <p className="font-mono font-bold text-white">
                            PAYOUT #{w.id}
                          </p>
                          <p className="text-[11px] text-zinc-300">
                            {w.employeeName}
                          </p>
                          <p className="font-mono text-[10px] text-zinc-500">
                            {w.employeeEmail} · {formatTs(w.createdAt)}
                          </p>
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-zinc-200">
                          <div>{w.upiId}</div>
                          {w.bankDetails?.bankName && (
                            <div className="text-[10px] text-zinc-500">
                              {w.bankDetails.bankName} · {w.bankDetails.ifscCode}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-bold text-white tabular-nums">
                          {formatInr(w.amount)}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${getWithdrawalStatusBadgeClass(
                              w.status
                            )}`}
                          >
                            {w.status}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <select
                            value={draftStatus}
                            onChange={(e) =>
                              setDraftStatusById((prev) => ({
                                ...prev,
                                [w.id]: e.target.value as WithdrawalStatus,
                              }))
                            }
                            className="rounded-lg border border-white/10 bg-[#080a0d] px-2.5 py-1.5 font-mono text-[11px] font-semibold text-white focus:border-[#a3e635] focus:outline-none"
                          >
                            <option value="PENDING">Pending</option>
                            <option value="APPROVED">Approved</option>
                            <option value="DECLINED">Declined</option>
                            <option value="CANCELLED">Cancelled</option>
                          </select>
                        </td>
                        <td className="px-3 py-3">
                          <input
                            type="text"
                            value={draftRemarks}
                            onChange={(e) =>
                              setDraftRemarksById((prev) => ({
                                ...prev,
                                [w.id]: e.target.value,
                              }))
                            }
                            placeholder="UTR / reason / notes"
                            className="w-40 rounded-lg border border-white/10 bg-[#080a0d] px-2.5 py-1.5 text-[11px] text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
                          />
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleUpdateWithdrawal(w)}
                            className="rounded-lg bg-[#a3e635] px-3 py-1.5 text-[11px] font-bold text-[#090d05] hover:bg-[#bef264] cursor-pointer disabled:opacity-50"
                          >
                            {isBusy ? "Saving..." : "Save"}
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
      )}

      {/* ================================================================= */}
      {/* TAB 3: ALL REFERRED CUSTOMERS                                     */}
      {/* ================================================================= */}
      {activeTab === "referrals" && (
        <section className="rounded-xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
          <div className="border-b border-white/[0.08] px-5 py-4">
            <h2 className="text-sm font-bold text-white">
              All Assigned Referrals ({referrals.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.06] bg-[#080a0d] font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-3 py-3">Assigned Agent</th>
                  <th className="px-3 py-3">Current Plan</th>
                  <th className="px-3 py-3 text-right">Renewals</th>
                  <th className="px-3 py-3 text-right">Total Commission</th>
                  <th className="px-4 py-3">Assigned Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {referrals.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-zinc-500"
                    >
                      No customers have been assigned to agents yet.
                    </td>
                  </tr>
                ) : (
                  referrals.map((r) => (
                    <tr key={r.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-white">{r.userName}</p>
                        <p className="font-mono text-[11px] text-zinc-400">
                          {r.userEmail}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-medium text-[#bef264]">
                          {r.employeeName}
                        </p>
                        <p className="font-mono text-[10px] text-zinc-400">
                          {r.employeeEmail}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <span className="inline-flex rounded border border-[#a3e635]/35 bg-[#a3e635]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#bef264]">
                          {r.currentPlanBadge}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-white tabular-nums">
                        {r.renewalsCount}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-[#a3e635] tabular-nums">
                        {formatInr(r.firstCommission + r.renewalCommissionTotal)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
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

      {/* ================================================================= */}
      {/* TAB 4: SYSTEM AUDIT LOGS (LOGINS, EMAIL CHECKS, PAYOUTS)          */}
      {/* ================================================================= */}
      {activeTab === "audit" && (
        <section className="rounded-xl border border-white/[0.08] bg-[#0f1318] overflow-hidden">
          <div className="border-b border-white/[0.08] px-5 py-4">
            <h2 className="text-sm font-bold text-white">
              Portal Audit Logs ({activityLogs.length})
            </h2>
            <p className="text-[11px] text-zinc-400">
              Complete login, email check, referral assignment, renewal, and payout history with IP addresses.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.06] bg-[#080a0d] font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-3 py-3">Action</th>
                  <th className="px-3 py-3">Details</th>
                  <th className="px-3 py-3">IP Address</th>
                  <th className="px-4 py-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {activityLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-8 text-center text-zinc-500"
                    >
                      No portal audit events logged yet.
                    </td>
                  </tr>
                ) : (
                  activityLogs.slice(0, embedded ? 40 : 80).map((log) => (
                    <tr key={log.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5">
                        {log.actorName && (
                          <p className="font-semibold text-white">
                            {log.actorName}
                          </p>
                        )}
                        <p className="font-mono text-[11px] text-zinc-400">
                          {log.actorEmail}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] font-semibold text-[#a3e635] whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="px-3 py-2.5 text-zinc-200">
                        {log.details}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-400">
                        {log.ipAddress}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                        {formatTs(log.timestamp)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Reset Agent Password Modal */}
      {resetModalAgent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-[#a3e635]/30 bg-[#0f1318] p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Reset Agent Password
                </h3>
                <p className="text-xs text-zinc-400">
                  {resetModalAgent.name} ({resetModalAgent.email})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetModalAgent(null)}
                className="rounded p-1 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleResetPassword} className="space-y-3">
              <input
                type="text"
                required
                minLength={6}
                value={resetNewPass}
                onChange={(e) => setResetNewPass(e.target.value)}
                placeholder="Enter new password (min 6 chars)"
                className="w-full rounded-lg border border-white/10 bg-[#080a0d] px-3.5 py-2.5 font-mono text-xs text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetModalAgent(null)}
                  className="rounded-lg border border-white/10 px-3.5 py-2 text-xs text-zinc-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resettingPass}
                  className="rounded-lg bg-[#a3e635] px-4 py-2 text-xs font-bold text-[#090d05] hover:bg-[#bef264] cursor-pointer disabled:opacity-50"
                >
                  {resettingPass ? "Saving..." : "Save Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
