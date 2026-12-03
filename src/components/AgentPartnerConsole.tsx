import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  KeyRound,
  Keyboard,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import {
  AGENT_COUPON_TIERS,
  type AgentCouponTier,
} from "../constants/agentTiers";
import { SOFTWARE_SHORTCUTS } from "../constants/shortcuts";
import { apiUrl, getInstalledDesktopAppVersion } from "../lib/api";
import { getAgentBearerToken } from "../lib/clientStore";
import { SoftwareUpdateBanner } from "./SoftwareUpdateBanner";
import type { AgentConsolePayload, AppReleaseInfo, UserAccount } from "../types";

interface AgentPartnerConsoleProps {
  user: UserAccount | null;
  latestRelease?: AppReleaseInfo | null;
  onAgentVersionUpdated?: (patch: {
    installedAppVersion?: string | null;
    acknowledgedVersion?: string | null;
    pendingUpdateVersion?: string | null;
  }) => void;
  onLogout: () => void;
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AgentPartnerConsole({
  user,
  latestRelease = null,
  onAgentVersionUpdated,
  onLogout,
}: AgentPartnerConsoleProps) {
  const [data, setData] = useState<AgentConsolePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedTier, setSelectedTier] = useState<AgentCouponTier>(
    AGENT_COUPON_TIERS[1] // Default 10% OFF (Earn 10%)
  );
  const [generatingDemo, setGeneratingDemo] = useState(false);
  const [generatingCoupon, setGeneratingCoupon] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [liveDemoRemaining, setLiveDemoRemaining] = useState<number>(0);

  // Missing sale modal state
  const [showMissingSaleModal, setShowMissingSaleModal] = useState(false);
  const [msEmail, setMsEmail] = useState("");
  const [msAmount, setMsAmount] = useState("");
  const [msPaymentRef, setMsPaymentRef] = useState("");
  const [msNotes, setMsNotes] = useState("");
  const [submittingMs, setSubmittingMs] = useState(false);

  const fetchConsole = useCallback(async (isManual = false) => {
    const token = getAgentBearerToken();
    if (!token) {
      setError("Agent session expired. Please sign in again.");
      setLoading(false);
      return;
    }
    if (isManual) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const desktopVersion = getInstalledDesktopAppVersion();
      const resp = await fetch(apiUrl("/api/agent/console"), {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(desktopVersion ? { "X-Crackpilot-Version": desktopVersion } : {}),
        },
        cache: "no-store",
      });
      const json = (await resp.json()) as AgentConsolePayload & {
        ok?: boolean;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || "Could not load Agent Partner Console.");
      }
      setData(json);
      setLiveDemoRemaining(json.activeDemoKey?.remainingSeconds ?? 0);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load partner metrics."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchConsole(false);
  }, [fetchConsole]);

  // Live 1s countdown ticker for active demo key once first login starts
  useEffect(() => {
    if (!data?.activeDemoKey?.firstLoginAt || liveDemoRemaining <= 0) return;
    const id = window.setInterval(() => {
      setLiveDemoRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [data?.activeDemoKey?.firstLoginAt, liveDemoRemaining]);

  const copyText = async (val: string, key: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleGenerateDemoKey = async () => {
    const token = getAgentBearerToken();
    if (!token) return;
    setGeneratingDemo(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(apiUrl("/api/agent/demo-key"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        demoKey?: AgentConsolePayload["activeDemoKey"];
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.demoKey) {
        throw new Error(json.error || "Could not generate 15-Min Demo Key.");
      }
      await copyText(json.demoKey.token, "demo-token");
      setNotice(
        `Generated 15-Min Demo Key ${json.demoKey.token} and copied to clipboard.`
      );
      await fetchConsole(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not generate demo key."
      );
    } finally {
      setGeneratingDemo(false);
    }
  };

  const handleGenerateCoupon = async () => {
    const token = getAgentBearerToken();
    if (!token) return;
    setGeneratingCoupon(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch(apiUrl("/api/agent/coupons"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          discountPercent: selectedTier.discountPercent,
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        coupon?: AgentConsolePayload["coupons"][number];
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.coupon) {
        throw new Error(json.error || "Could not generate discount coupon.");
      }
      await copyText(json.coupon.code, `coupon-${json.coupon.code}`);
      setNotice(
        `Single-use coupon ${json.coupon.code} (${json.coupon.discountPercent}% OFF · Earn ${json.coupon.commissionPercent}%) generated and copied.`
      );
      await fetchConsole(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not generate coupon."
      );
    } finally {
      setGeneratingCoupon(false);
    }
  };

  const handleSubmitMissingSale = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = getAgentBearerToken();
    if (!token) return;
    setSubmittingMs(true);
    setError(null);
    try {
      const resp = await fetch(apiUrl("/api/agent/missing-sale"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          customerEmail: msEmail.trim(),
          orderAmount: Number(msAmount),
          paymentRef: msPaymentRef.trim(),
          notes: msNotes.trim(),
        }),
      });
      const json = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || "Could not submit missing sale report.");
      }
      setShowMissingSaleModal(false);
      setMsEmail("");
      setMsAmount("");
      setMsPaymentRef("");
      setMsNotes("");
      setNotice(
        "Missing sale report submitted to Admin for verification and payout review."
      );
      await fetchConsole(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not submit report."
      );
    } finally {
      setSubmittingMs(false);
    }
  };

  const agentName = data?.agent.name || user?.name || "Partner Demo Agent";
  const agentEmail = data?.agent.email || user?.email || "";
  const kpis = data?.kpis ?? {
    demosCreated: 0,
    convertedSales: 0,
    totalCommissionEarned: 0,
    pendingPayout: 0,
    paidPayout: 0,
  };
  const activeDemo = data?.activeDemoKey ?? null;
  const coupons = data?.coupons ?? [];

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-[#b4f416]/40 bg-[#b4f416]/12 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[#b4f416]">
            AGENT PARTNER
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            System Ready
          </span>
          {agentEmail && (
            <span className="font-mono text-[11px] text-zinc-400">
              {agentEmail}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#111111] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Log Out</span>
        </button>
      </div>

      {/* Welcome Hero Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#b4f416]/35 bg-[#b4f416]/10 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#b4f416]">
              <Sparkles className="h-3 w-3" />
              Official Demo Partner
            </span>
            <span className="rounded-md border border-white/10 bg-[#0a0a0a] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-300">
              {selectedTier.commissionPercent}% Commission (
              {selectedTier.discountPercent}% Discount Tier Active)
            </span>
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">
            Welcome, {agentName}
          </h1>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Pitch Crackpilot to candidates, generate 15-minute screen-shareable
            demo keys, issue single-use discount coupons, and track conversions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowMissingSaleModal(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 transition-colors cursor-pointer whitespace-nowrap"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Report Missing Sale (No Coupon)</span>
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void fetchConsole(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#0a0a0a] px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:border-[#b4f416]/40 hover:text-[#b4f416] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>Refresh Data</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#b4f416]/40 bg-[#1a2210] px-4 py-3 text-xs text-[#e3fa93]">
          {notice}
        </div>
      )}

      {/* Automatic Version-Aware Software Update Banner */}
      <SoftwareUpdateBanner
        release={data?.release ?? latestRelease}
        installedAppVersion={
          data?.agent?.installedAppVersion ?? user?.installedAppVersion ?? null
        }
        acknowledgedVersion={
          data?.agent?.acknowledgedVersion ?? user?.acknowledgedVersion ?? null
        }
        pendingUpdateVersion={
          data?.agent?.pendingUpdateVersion ?? user?.pendingUpdateVersion ?? null
        }
        email={data?.agent?.email ?? user?.email}
        onVersionStateUpdated={(patch) => {
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  agent: {
                    ...prev.agent,
                    ...patch,
                  },
                }
              : prev
          );
          onAgentVersionUpdated?.(patch);
        }}
      />

      {/* 3 Live KPI Summary Cards */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-1.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            DEMOS CREATED
          </p>
          <p className="font-mono text-3xl font-extrabold text-white tabular-nums">
            {loading ? "—" : kpis.demosCreated}
          </p>
          <p className="text-[11px] text-zinc-500">
            15-min trial tokens generated
          </p>
        </div>

        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-1.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            CONVERTED SALES (PASS)
          </p>
          <p className="font-mono text-3xl font-extrabold text-emerald-400 tabular-nums">
            {loading ? "—" : kpis.convertedSales}
          </p>
          <p className="text-[11px] text-zinc-500">
            Coupons redeemed on paid Razorpay orders
          </p>
        </div>

        <div className="rounded-2xl border border-[#b4f416]/30 bg-[#111111] p-5 space-y-1.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#b4f416]">
            TOTAL COMMISSION EARNED
          </p>
          <p className="font-mono text-3xl font-extrabold text-[#b4f416] tabular-nums">
            {loading
              ? "—"
              : `₹${kpis.totalCommissionEarned.toLocaleString("en-IN")}`}
          </p>
          <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
            Pending: ₹{kpis.pendingPayout.toLocaleString("en-IN")} · Paid: ₹
            {kpis.paidPayout.toLocaleString("en-IN")}
          </p>
        </div>
      </div>

      {/* Two Side-by-Side Action Cards */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Left — Generate 15-Min Demo Key */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#b4f416]/30 bg-[#b4f416]/10">
                  <KeyRound className="h-4 w-4 text-[#b4f416]" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white">
                    Generate 15-Min Demo Key
                  </h2>
                  <p className="text-[11px] text-zinc-400">
                    Controlled screen-shareable live sales demo token
                  </p>
                </div>
              </div>
              <span className="rounded-md border border-[#b4f416]/35 bg-[#b4f416]/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#b4f416]">
                Live Sales Key
              </span>
            </div>

            <ul className="space-y-2 rounded-xl border border-white/[0.07] bg-[#0a0a0a] p-4 text-xs text-zinc-300">
              <li className="flex items-start gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-[#b4f416] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">
                    Agent 1-Laptop Device Lock:
                  </strong>{" "}
                  Permanently binds to the first laptop/device ID where entered;
                  blocks other machines with a Device/MAC mismatch error.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-[#b4f416] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">
                    16 Questions Limit (Auto-Refills Every 1 Minute):
                  </strong>{" "}
                  After 16 questions are used, pauses 60s and auto-resets back
                  to 16/16.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-[#b4f416] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">
                    10 Screen Captures Hard Cap:
                  </strong>{" "}
                  Strict 0/10 capture limit per demo key — does NOT refill
                  mid-demo.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <Clock className="h-3.5 w-3.5 text-[#b4f416] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">15-Minute Countdown:</strong>{" "}
                  Starts automatically on first login inside Crackpilot overlay.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-[#b4f416] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">1-Active Token Limit:</strong>{" "}
                  Only 1 active demo key allowed at a time per agent.
                </span>
              </li>
            </ul>

            {activeDemo && (
              <div className="rounded-xl border border-[#b4f416]/40 bg-[#141c0c] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      Active Demo Key
                    </p>
                    <p className="font-mono text-lg font-extrabold text-[#b4f416] tracking-wider">
                      {activeDemo.token}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(activeDemo.token, "demo-token")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#b4f416] px-3.5 py-2 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer"
                  >
                    {copiedKey === "demo-token" ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKey === "demo-token" ? "Copied!" : "Copy Token"}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/[0.08] font-mono text-[11px] tabular-nums">
                  <div>
                    <span className="block text-[9px] uppercase text-zinc-400">
                      Time Left
                    </span>
                    <span className="font-bold text-white">
                      {activeDemo.firstLoginAt
                        ? formatCountdown(liveDemoRemaining)
                        : "15:00 (Standby)"}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[9px] uppercase text-zinc-400">
                      Questions
                    </span>
                    <span className="font-bold text-[#b4f416]">
                      {activeDemo.questionsUsed}/{activeDemo.maxQuestions}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[9px] uppercase text-zinc-400">
                      Captures Cap
                    </span>
                    <span className="font-bold text-emerald-400">
                      {activeDemo.capturesUsed}/{activeDemo.maxCaptures}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={generatingDemo}
            onClick={() => void handleGenerateDemoKey()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] hover:bg-[#c6f527] py-3 text-xs font-extrabold text-[#0a0a0a] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>
              {generatingDemo
                ? "Generating Demo Key..."
                : "+ Generate 15-Min Demo Key"}
            </span>
          </button>
        </section>

        {/* Right — Generate Single-Use Discount Coupon */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#b4f416]/30 bg-[#b4f416]/10">
                  <Tag className="h-4 w-4 text-[#b4f416]" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white">
                    Generate Single-Use Discount Coupon
                  </h2>
                  <p className="text-[11px] text-zinc-400">
                    One-time checkout discount code tied to your commission
                  </p>
                </div>
              </div>
              <span className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                1-Time Client Code
              </span>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#0a0a0a] p-4 space-y-1.5 text-xs text-zinc-300">
              <p>
                • <strong className="text-white">Single-Use Only:</strong>{" "}
                Destroyed immediately after successful Razorpay checkout.
              </p>
              <p>
                •{" "}
                <strong className="text-white">
                  {selectedTier.discountPercent}% Discount for Customer:
                </strong>{" "}
                Applied automatically on the customer&apos;s Billing &amp;
                Credits checkout.
              </p>
              <p>
                •{" "}
                <strong className="text-[#b4f416]">
                  {selectedTier.commissionPercent}% Instant Commission:
                </strong>{" "}
                Credited automatically upon payment verification.
              </p>
            </div>

            <div className="space-y-2">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                SELECT DISCOUNT &amp; COMMISSION TIER
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {AGENT_COUPON_TIERS.map((tier) => {
                  const active =
                    selectedTier.discountPercent === tier.discountPercent;
                  return (
                    <button
                      key={tier.discountPercent}
                      type="button"
                      onClick={() => setSelectedTier(tier)}
                      className={`rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        active
                          ? "border-[#b4f416] bg-[#1a2210] text-white"
                          : "border-white/10 bg-[#0a0a0a] text-zinc-400 hover:border-white/25 hover:text-zinc-200"
                      }`}
                    >
                      <div className="font-mono text-xs font-extrabold">
                        {tier.label}
                      </div>
                      <div
                        className={`mt-0.5 font-mono text-[10px] ${
                          active
                            ? "text-[#b4f416]"
                            : tier.commissionPercent > 0
                              ? "text-emerald-400"
                              : "text-zinc-500"
                        }`}
                      >
                        {tier.earnLabel}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={generatingCoupon}
            onClick={() => void handleGenerateCoupon()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] hover:bg-[#c6f527] py-3 text-xs font-extrabold text-[#0a0a0a] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>
              {generatingCoupon
                ? "Generating Coupon..."
                : `+ Generate Single-Use ${selectedTier.discountPercent}% Coupon (Earn ${selectedTier.commissionPercent}%)`}
            </span>
          </button>
        </section>
      </div>

      {/* Software Keyboard Shortcuts Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Keyboard className="h-4.5 w-4.5 text-[#b4f416]" />
            <div>
              <h2 className="text-base font-bold text-white">
                Keyboard Shortcuts (Crackpilot App)
              </h2>
              <p className="text-[11px] text-zinc-400">
                Reference hotkeys while running live customer demos on Windows
                or Mac.
              </p>
            </div>
          </div>
          <span className="rounded-md border border-[#b4f416]/30 bg-[#b4f416]/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-[#b4f416]">
            Windows &amp; Mac Ready
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {SOFTWARE_SHORTCUTS.map((sc) => (
            <div
              key={sc.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0a0a0a] px-3.5 py-3"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">{sc.title}</p>
                <p className="mt-0.5 text-[11px] text-zinc-400 leading-relaxed">
                  {sc.description}
                </p>
              </div>
              <div className="shrink-0 inline-flex items-center gap-1">
                {sc.keys.map((k, idx) => (
                  <kbd
                    key={`${sc.id}-${k}-${idx}`}
                    className="rounded border border-[#b4f416]/35 bg-[#1a2210] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#b4f416]"
                  >
                    {k}
                  </kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Coupons & Conversion Status Audit Table */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-white">
              Coupons &amp; Conversion Status
            </h2>
            <p className="text-[11px] text-zinc-400">
              Live redemption status, customer emails, order values, and
              payouts.
            </p>
          </div>
          <span className="rounded-md border border-white/10 bg-[#0a0a0a] px-3 py-1 font-mono text-[11px] text-zinc-300 tabular-nums">
            Total: {coupons.length} coupons
          </span>
        </div>

        {coupons.length === 0 ? (
          <div className="rounded-xl border border-white/[0.07] bg-[#0a0a0a] p-8 text-center text-xs text-zinc-500">
            No single-use coupons generated yet. Select a discount tier above
            and generate your first client code.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0a0a0a] font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-3.5 py-3">COUPON CODE</th>
                  <th className="px-3.5 py-3">DISCOUNT</th>
                  <th className="px-3.5 py-3">CUSTOMER ID / EMAIL</th>
                  <th className="px-3.5 py-3">ORDER VALUE</th>
                  <th className="px-3.5 py-3">PAYMENT STATUS</th>
                  <th className="px-3.5 py-3">COMMISSION EARNED</th>
                  <th className="px-3.5 py-3">ADMIN PAYOUT</th>
                  <th className="px-3.5 py-3">DATE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] bg-[#111111]">
                {coupons.map((c) => (
                  <tr key={c.code} className="hover:bg-white/[0.02]">
                    <td className="px-3.5 py-3 font-mono font-bold text-white whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <span>{c.code}</span>
                        <button
                          type="button"
                          onClick={() => void copyText(c.code, `row-${c.code}`)}
                          title="Copy coupon code"
                          className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-[#b4f416] cursor-pointer"
                        >
                          {copiedKey === `row-${c.code}` ? (
                            <Check className="h-3 w-3 text-[#b4f416]" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-3.5 py-3 font-mono text-[#b4f416] whitespace-nowrap">
                      {c.discountPercent}% OFF
                    </td>
                    <td className="px-3.5 py-3">
                      {c.customerEmail ? (
                        <span className="font-mono text-zinc-200">
                          {c.customerEmail}
                        </span>
                      ) : (
                        <span className="italic text-zinc-500">Unused</span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 font-mono text-zinc-200 tabular-nums whitespace-nowrap">
                      {c.orderValue !== null
                        ? `₹${c.orderValue.toLocaleString("en-IN")}`
                        : "—"}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      {c.status === "PASS" ? (
                        <span className="inline-flex rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          PASS (Paid)
                        </span>
                      ) : c.status === "FAIL" ? (
                        <span className="inline-flex rounded-full border border-rose-500/35 bg-rose-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-rose-300">
                          FAIL
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                          ACTIVE (Unused)
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 font-mono tabular-nums whitespace-nowrap">
                      {c.commissionEarned > 0 ? (
                        <span className="font-bold text-emerald-400">
                          +₹{c.commissionEarned.toLocaleString("en-IN")} (
                          {c.commissionPercent}%)
                        </span>
                      ) : (
                        <span className="text-zinc-500">₹0</span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap">
                      {c.payoutStatus === "PAID" ? (
                        <span className="inline-flex rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          PAID
                        </span>
                      ) : c.payoutStatus === "PENDING" ? (
                        <span className="inline-flex rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                          PENDING
                        </span>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                      {formatDateShort(c.redeemedAt || c.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Report Missing Sale Modal */}
      {showMissingSaleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111111] p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  Report Missing Sale (No Coupon)
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Submit customer payment details so Admin can manually credit
                  your commission.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMissingSaleModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitMissingSale} className="space-y-3.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Customer Email
                </span>
                <input
                  type="email"
                  required
                  value={msEmail}
                  onChange={(e) => setMsEmail(e.target.value)}
                  placeholder="candidate@gmail.com"
                  className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2.5 text-xs text-white focus:border-[#b4f416] focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Order Amount (₹)
                </span>
                <input
                  type="number"
                  required
                  min={1}
                  value={msAmount}
                  onChange={(e) => setMsAmount(e.target.value)}
                  placeholder="799"
                  className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#b4f416] focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Payment Screenshot URL / UTR Reference
                </span>
                <input
                  type="text"
                  required
                  value={msPaymentRef}
                  onChange={(e) => setMsPaymentRef(e.target.value)}
                  placeholder="UTR4328910021 or Razorpay pay_..."
                  className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#b4f416] focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Notes (Optional)
                </span>
                <textarea
                  rows={2}
                  value={msNotes}
                  onChange={(e) => setMsNotes(e.target.value)}
                  placeholder="Candidate forgot to enter coupon code at checkout."
                  className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2 text-xs text-white focus:border-[#b4f416] focus:outline-none"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowMissingSaleModal(false)}
                  className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold text-zinc-300 hover:bg-white/[0.05] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingMs}
                  className="rounded-xl bg-[#b4f416] px-5 py-2 text-xs font-extrabold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer disabled:opacity-50"
                >
                  {submittingMs ? "Submitting..." : "Submit Report"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
