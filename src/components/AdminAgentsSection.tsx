import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Shield,
  Tag,
  UserPlus,
  Users,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import { SuperAdminCommissionConsole } from "./SuperAdminCommissionConsole";
import type {
  AgentAccountSummary,
  AgentCouponRecord,
  MissingSaleReportRecord,
} from "../types";

export function AdminAgentsSection() {
  const [subTab, setSubTab] = useState<"commission_portal" | "partner_coupons">(
    "commission_portal"
  );
  const [agents, setAgents] = useState<AgentAccountSummary[]>([]);
  const [coupons, setCoupons] = useState<AgentCouponRecord[]>([]);
  const [missingReports, setMissingReports] = useState<MissingSaleReportRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create Agent Partner Form
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"Active" | "Suspended">("Active");
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(apiUrl("/api/admin/agents"), {
        credentials: "include",
        headers: { "X-Requested-With": "CrackpilotAdmin" },
        cache: "no-store",
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        agents?: AgentAccountSummary[];
        coupons?: AgentCouponRecord[];
        missingReports?: MissingSaleReportRecord[];
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Failed to load agent partners.");
      }
      setAgents(data.agents || []);
      setCoupons(data.coupons || []);
      setMissingReports(data.missingReports || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load agents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!name.trim() || !email.trim() || password.length < 6) {
      setError("Enter full name, email, and a temporary password (min 6 chars).");
      return;
    }
    setCreating(true);
    try {
      const resp = await fetch(apiUrl("/api/admin/agents"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "CrackpilotAdmin",
        },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
          status,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Failed to create agent partner.");
      }
      setName("");
      setEmail("");
      setPassword("");
      setStatus("Active");
      setNotice("Agent Partner created! They can now log in via /login → /dashboard/agent.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create agent failed.");
    } finally {
      setCreating(false);
    }
  };

  const handleToggleAgentStatus = async (agent: AgentAccountSummary) => {
    const nextStatus = agent.status === "Active" ? "Suspended" : "Active";
    setBusyId(agent.id);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/admin/agents/${encodeURIComponent(agent.id)}/status`),
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "CrackpilotAdmin",
          },
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Failed to update agent status.");
      }
      setNotice(`Agent ${agent.name} is now ${nextStatus}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleCouponPayout = async (coupon: AgentCouponRecord) => {
    const nextPayout = coupon.payoutStatus === "PAID" ? "PENDING" : "PAID";
    setBusyId(coupon.code);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/admin/coupons/${encodeURIComponent(coupon.code)}/payout`),
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "CrackpilotAdmin",
          },
          body: JSON.stringify({ payoutStatus: nextPayout }),
        }
      );
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Failed to update payout status.");
      }
      setNotice(`Coupon ${coupon.code} payout marked ${nextPayout}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payout update failed.");
    } finally {
      setBusyId(null);
    }
  };

  const redeemedCoupons = coupons.filter((c) => c.status === "PASS");

  return (
    <div className="space-y-6">
      {/* Sub-navigation: Referral Agents & Payouts (Primary) vs Partner Coupons & Demos */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSubTab("commission_portal")}
          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
            subTab === "commission_portal"
              ? "border-[#a3e635]/45 bg-[#a3e635]/15 text-[#a3e635]"
              : "border-white/10 bg-[#0f1318] text-zinc-400 hover:text-white"
          }`}
        >
          <Shield className="h-3.5 w-3.5" />
          <span>Referral Agents &amp; Payouts</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab("partner_coupons")}
          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
            subTab === "partner_coupons"
              ? "border-[#a3e635]/45 bg-[#a3e635]/15 text-[#a3e635]"
              : "border-white/10 bg-[#0f1318] text-zinc-400 hover:text-white"
          }`}
        >
          <Tag className="h-3.5 w-3.5" />
          <span>Partner Coupons &amp; Demos</span>
        </button>
      </div>

      {subTab === "commission_portal" ? (
        <SuperAdminCommissionConsole embedded />
      ) : (
        <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#b4f416]/40 bg-[#b4f416]/10 px-4 py-3 text-xs text-[#d8fb7a]">
          {notice}
        </div>
      )}

      {/* 1. Create Agent Partner Form */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-[#b4f416]" />
            <h2 className="text-sm font-bold text-white">
              Create Agent Partner Account
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0d0f12] px-3 py-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#b4f416] ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        <form
          onSubmit={handleCreateAgent}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end"
        >
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-zinc-400">
              Full Name
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rohan Verma"
              className="w-full rounded-lg border border-white/10 bg-[#0d0f12] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-zinc-400">
              Email Address
            </span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="agent@crackpilot.app"
              className="w-full rounded-lg border border-white/10 bg-[#0d0f12] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-zinc-400">
              Temporary Password
            </span>
            <input
              type="text"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              className="w-full rounded-lg border border-white/10 bg-[#0d0f12] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-semibold text-zinc-400">
              Initial Status
            </span>
            <select
              value={status}
              onChange={(e) =>
                setStatus(e.target.value as "Active" | "Suspended")
              }
              className="w-full rounded-lg border border-white/10 bg-[#0d0f12] px-3 py-2 text-xs text-white focus:border-[#b4f416] focus:outline-none"
            >
              <option value="Active">Active</option>
              <option value="Suspended">Suspended</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#b4f416] px-4 py-2 text-xs font-bold text-[#0a0a0a] hover:brightness-105 cursor-pointer disabled:opacity-60"
          >
            {creating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <UserPlus className="h-3.5 w-3.5" />
            )}
            <span>{creating ? "Creating..." : "Create Agent"}</span>
          </button>
        </form>
      </section>

      {/* 2. Agents Table */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#b4f416]" />
            <h2 className="text-sm font-bold text-white">
              Registered Agent Partners ({agents.length})
            </h2>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-[#0d0f12] text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-3">Agent</th>
                <th className="px-4 py-3">Demos</th>
                <th className="px-4 py-3">Sales</th>
                <th className="px-4 py-3">Total Earned</th>
                <th className="px-4 py-3">Pending Payout</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {agents.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-zinc-500"
                  >
                    No Agent Partners created yet.
                  </td>
                </tr>
              ) : (
                agents.map((ag) => (
                  <tr key={ag.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-white">{ag.name}</p>
                      <p className="font-mono text-[11px] text-zinc-400">
                        {ag.email}
                      </p>
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-200">
                      {ag.demosCreated}
                    </td>
                    <td className="px-4 py-3 font-mono text-emerald-400 font-semibold">
                      {ag.convertedSales}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-white">
                      ₹{ag.totalCommissionEarned.toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-[#b4f416]">
                      ₹{ag.pendingPayout.toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          ag.status === "Active"
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35"
                            : "bg-rose-500/15 text-rose-300 border border-rose-500/35"
                        }`}
                      >
                        {ag.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={busyId === ag.id}
                        onClick={() => void handleToggleAgentStatus(ag)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                          ag.status === "Active"
                            ? "border border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                            : "border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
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
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. Redeemed Partner Coupon Payouts */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-[#b4f416]" />
            <h2 className="text-sm font-bold text-white">
              Converted Coupon Payouts ({redeemedCoupons.length})
            </h2>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-[#0d0f12] text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Agent</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Paid Amount</th>
                <th className="px-4 py-3">Commission</th>
                <th className="px-4 py-3">Payout</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {redeemedCoupons.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-zinc-500">
                    No converted partner coupons yet.
                  </td>
                </tr>
              ) : (
                redeemedCoupons.map((c) => (
                  <tr key={c.code} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono font-bold text-[#b4f416]">
                      {c.code}
                    </td>
                    <td className="px-4 py-3 text-zinc-300">{c.agentEmail}</td>
                    <td className="px-4 py-3 font-mono text-zinc-300">
                      {c.customerEmail || "—"}
                    </td>
                    <td className="px-4 py-3 font-mono text-white">
                      {c.orderValue != null ? `₹${c.orderValue}` : "—"}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-emerald-400">
                      +₹{c.commissionEarned} ({c.commissionPercent}%)
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                          c.payoutStatus === "PAID"
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35"
                            : "bg-amber-500/15 text-amber-300 border border-amber-500/35"
                        }`}
                      >
                        {c.payoutStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={busyId === c.code}
                        onClick={() => void handleToggleCouponPayout(c)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-40 ${
                          c.payoutStatus === "PAID"
                            ? "border border-white/15 bg-[#0d0f12] text-zinc-300 hover:text-white"
                            : "bg-[#b4f416] text-[#0a0a0a] hover:brightness-105"
                        }`}
                      >
                        {c.payoutStatus === "PAID" ? "Mark PENDING" : "Mark PAID"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Missing Sale Reports */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-bold text-white">
              Missing Sale Reports ({missingReports.length})
            </h2>
          </div>
        </div>
        <div className="divide-y divide-white/[0.06]">
          {missingReports.length === 0 ? (
            <p className="px-5 py-6 text-center text-xs text-zinc-500">
              No missing sale reports submitted.
            </p>
          ) : (
            missingReports.map((r) => (
              <div
                key={r.id}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-semibold text-white">
                    {r.customerEmail}{" "}
                    {r.orderAmount > 0 && (
                      <span className="ml-1 font-mono text-[#b4f416]">
                        (₹{r.orderAmount})
                      </span>
                    )}
                  </p>
                  <p className="text-zinc-400">
                    Reported by {r.agentEmail}
                    {r.paymentRef ? ` · Ref: ${r.paymentRef}` : ""}
                  </p>
                  {r.notes && <p className="text-zinc-500">{r.notes}</p>}
                </div>
                <span className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                  {r.status}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
        </div>
      )}
    </div>
  );
}
