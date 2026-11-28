import { useEffect, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  Loader2,
  Receipt,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  PRICING_STEPS,
  type PricingCurrency,
  formatCurrencyAmount,
  getPlanPricing,
} from "../utils/pricing";
import {
  type CreateRazorpayOrderResponse,
  createRazorpayOrder,
  getLocalBillingInvoices,
  loadBillingInvoices,
  verifyRazorpayPayment,
} from "../lib/clientStore";
import type {
  BillingInvoiceRecord,
  CheckoutPlanPayload,
  SessionTokenState,
  UserAccount,
} from "../types";

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, handler: (resp: unknown) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

interface BillingPaymentsPanelProps {
  user: UserAccount | null;
  tokenState: SessionTokenState | null;
  pendingCheckoutPlan?: CheckoutPlanPayload | null;
  onTokenChange: (token: SessionTokenState) => void;
  onClearPendingCheckoutPlan?: () => void;
  onGoOverview?: () => void;
}

const QUICK_PICK_INDICES = [0, 1, 3, 5, 10, 20, 30, 40] as const;

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

function formatInvoiceDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function downloadInvoiceReceipt(
  inv: BillingInvoiceRecord,
  user: UserAccount | null
) {
  const sym = inv.currency === "INR" ? "₹" : "$";
  const amountFormatted = `${sym}${formatCurrencyAmount(inv.amount, inv.currency)}`;
  const issuedAt = formatInvoiceDate(inv.createdAt);
  const receiptHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Crackpilot Payment Receipt - ${escapeHtml(inv.orderId)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0a0a0a; color: #f4f4f5; margin: 0; padding: 36px 20px; }
    .card { max-width: 640px; margin: 0 auto; background: #111111; border: 1px solid #27272a; border-radius: 16px; padding: 32px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #27272a; padding-bottom: 20px; margin-bottom: 24px; }
    .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; color: #ffffff; }
    .brand span { display: inline-block; width: 22px; height: 22px; line-height: 22px; text-align: center; border-radius: 5px; background: #b4f416; color: #0a0a0a; font-size: 13px; margin-right: 8px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(16,185,129,0.16); color: #6ee7b7; border: 1px solid rgba(16,185,129,0.35); font-size: 11px; font-weight: 700; text-transform: uppercase; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 24px; font-size: 13px; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #a1a1aa; margin-bottom: 4px; }
    .value { font-weight: 600; color: #ffffff; word-break: break-all; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 12px 10px; border-bottom: 1px solid #27272a; font-size: 13px; }
    th { color: #a1a1aa; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
    .total-row td { font-size: 16px; font-weight: 800; color: #b4f416; border-bottom: none; padding-top: 16px; }
    .footer { margin-top: 28px; font-size: 11px; color: #71717a; text-align: center; }
    @media print { body { background: #ffffff; color: #111111; } .card { border-color: #d4d4d8; background: #ffffff; } .brand, .value { color: #111111; } .total-row td { color: #111111; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div>
        <div class="brand"><span>C</span>crackpilot</div>
        <div style="font-size:12px;color:#a1a1aa;margin-top:6px;">Payment Receipt &amp; Session Credit Invoice</div>
      </div>
      <div class="badge">${escapeHtml(inv.status)}</div>
    </div>
    <div class="grid">
      <div><div class="label">Billed To</div><div class="value">${escapeHtml(user?.name || "Crackpilot Member")}<br/>${escapeHtml(user?.email || "")}</div></div>
      <div><div class="label">Payment Date</div><div class="value">${escapeHtml(issuedAt)}</div></div>
      <div><div class="label">Order ID</div><div class="value">${escapeHtml(inv.orderId)}</div></div>
      <div><div class="label">Transaction / Payment ID</div><div class="value">${escapeHtml(inv.paymentId)}</div></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th>Credits Added</th>
          <th style="text-align:right;">Amount</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${escapeHtml(inv.planLabel)} Pack</strong> (One-Time Credit Top-Up)</td>
          <td>+${inv.durationMinutes} mins &middot; +${inv.captureQuota} captures</td>
          <td style="text-align:right;">${escapeHtml(amountFormatted)}</td>
        </tr>
        <tr class="total-row">
          <td colspan="2">Total Paid (${escapeHtml(inv.currency)})</td>
          <td style="text-align:right;">${escapeHtml(amountFormatted)}</td>
        </tr>
      </tbody>
    </table>
    <div class="footer">Thank you for choosing Crackpilot. Credits never expire and have been applied automatically to your Workspace Overview balance.</div>
  </div>
</body>
</html>`;

  const blob = new Blob([receiptHtml], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `crackpilot-receipt-${inv.orderId.replace(/[^a-zA-Z0-9_-]/g, "")}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function BillingPaymentsPanel({
  user,
  tokenState,
  pendingCheckoutPlan,
  onTokenChange,
  onClearPendingCheckoutPlan,
  onGoOverview,
}: BillingPaymentsPanelProps) {
  const [stepIndex, setStepIndex] = useState<number>(() =>
    pendingCheckoutPlan ? pendingCheckoutPlan.stepIndex : 1
  );
  const [currency, setCurrency] = useState<PricingCurrency>(
    () => pendingCheckoutPlan?.currency || "INR"
  );
  const [invoices, setInvoices] = useState<BillingInvoiceRecord[]>(() =>
    getLocalBillingInvoices()
  );
  const [razorpayMode, setRazorpayMode] = useState<"live" | "test">("test");
  const [loadingInvoices, setLoadingInvoices] = useState(true);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [testModalOrder, setTestModalOrder] =
    useState<CreateRazorpayOrderResponse | null>(null);
  const [notice, setNotice] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (pendingCheckoutPlan) {
      setStepIndex(pendingCheckoutPlan.stepIndex);
      setCurrency(pendingCheckoutPlan.currency);
    }
  }, [pendingCheckoutPlan]);

  useEffect(() => {
    let active = true;
    void loadBillingInvoices()
      .then((res) => {
        if (!active) return;
        setInvoices(res.invoices);
        setRazorpayMode(res.razorpayMode);
      })
      .finally(() => {
        if (active) setLoadingInvoices(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const plan = getPlanPricing(stepIndex, currency);
  const sym = plan.symbol;
  const formattedTotal = formatCurrencyAmount(plan.totalPrice, currency);
  const formattedBase = formatCurrencyAmount(plan.basePrice, currency);

  const finalizeVerifiedPayment = async (payload: RazorpaySuccessResponse) => {
    setVerifyingPayment(true);
    setNotice(null);
    try {
      const result = await verifyRazorpayPayment({
        ...payload,
        token: tokenState?.token,
        email: user?.email,
      });
      if (result.token) {
        onTokenChange(result.token);
      }
      if (Array.isArray(result.invoices)) {
        setInvoices(result.invoices);
      } else if (result.invoice) {
        setInvoices((prev) => [
          result.invoice!,
          ...prev.filter((i) => i.id !== result.invoice!.id),
        ]);
      }
      onClearPendingCheckoutPlan?.();
      setTestModalOrder(null);
      const addedMins = result.invoice?.durationMinutes ?? plan.minutes;
      const addedCaps = result.invoice?.captureQuota ?? plan.captures;
      setNotice({
        type: "success",
        text: `Payment verified! Automatically added +${addedMins} Minutes and +${addedCaps} Screen Captures to your Workspace Overview balance.`,
      });
    } catch (err) {
      setNotice({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Payment verification failed. Please try again.",
      });
    } finally {
      setVerifyingPayment(false);
    }
  };

  const handlePayWithRazorpay = async () => {
    setCreatingOrder(true);
    setNotice(null);
    try {
      const orderResp = await createRazorpayOrder({
        stepIndex: plan.index,
        currency,
        token: tokenState?.token,
        email: user?.email,
      });

      if (orderResp.checkoutProvider === "razorpay" && orderResp.keyId) {
        const sdkLoaded = await loadRazorpayCheckoutScript();
        if (sdkLoaded && window.Razorpay) {
          const rzp = new window.Razorpay({
            key: orderResp.keyId,
            amount: orderResp.amountSubunits,
            currency: orderResp.currency,
            name: "Crackpilot",
            description: `${orderResp.planLabel} · +${orderResp.durationMinutes} Mins · +${orderResp.captureQuota} Captures`,
            order_id: orderResp.orderId,
            prefill: {
              name: user?.name || "Crackpilot User",
              email: user?.email || "",
            },
            theme: {
              color: "#b4f416",
            },
            handler: (response: RazorpaySuccessResponse) => {
              void finalizeVerifiedPayment(response);
            },
          });
          rzp.on("payment.failed", () => {
            setNotice({
              type: "error",
              text: "Razorpay payment was cancelled or failed. No credits were charged.",
            });
          });
          rzp.open();
          return;
        }
      }

      // Safe built-in Razorpay Test Checkout modal (when keys are in test/demo mode)
      setTestModalOrder(orderResp);
    } catch (err) {
      setNotice({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Could not start Razorpay checkout.",
      });
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleCompleteTestCheckout = async () => {
    if (!testModalOrder || !testModalOrder.testPaymentHint) return;
    await finalizeVerifiedPayment({
      razorpay_order_id: testModalOrder.orderId,
      razorpay_payment_id: testModalOrder.testPaymentHint.paymentId,
      razorpay_signature: testModalOrder.testPaymentHint.signature,
    });
  };

  const currentMins = tokenState?.quota?.remainingMinutes ?? 240;
  const currentCapturesUsed = tokenState?.quota?.capturesUsed ?? 0;
  const currentCaptureLimit = tokenState?.quota?.captureLimit ?? 80;

  return (
    <div className="space-y-6">
      {/* Page Header + Current Session Credits Balance Pill */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <CreditCard className="h-5 w-5 text-[#b4f416]" />
            <h1 className="text-2xl font-bold text-white">
              Billing &amp; Payments
            </h1>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Top up your Crackpilot session minutes &amp; screen capture credits
            via Razorpay. Purchased credits sync automatically to your Workspace
            Overview balance right after verification.
          </p>
        </div>

        <div className="rounded-xl border border-[#b4f416]/30 bg-[#111111] px-4 py-2.5 text-right">
          <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
            Current Session Credits
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-[#b4f416] tabular-nums">
            {currentMins} mins left · {currentCapturesUsed}/{currentCaptureLimit}{" "}
            captures
          </p>
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium ${
            notice.type === "success"
              ? "border-[#b4f416]/45 bg-[#1a2210] text-[#e3fa93]"
              : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2
              className={`h-4 w-4 shrink-0 ${
                notice.type === "success" ? "text-[#b4f416]" : "text-rose-400"
              }`}
            />
            <span>{notice.text}</span>
          </div>
          {notice.type === "success" && onGoOverview && (
            <button
              type="button"
              onClick={onGoOverview}
              className="rounded-full bg-[#b4f416] px-3 py-1 text-[11px] font-bold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer"
            >
              View Updated Overview →
            </button>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SECTION 1 — TOP-UP SESSION CREDITS (CONFIGURATOR + RAZORPAY)       */}
      {/* ================================================================= */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[#b4f416]">
              Section 1 · Top-Up Session Credits
            </p>
            <h2 className="mt-1 text-base font-bold text-white">
              Choose Your Credit Pack
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Starts at 30 Mins (₹499 · 10 captures) and scales smoothly by +20
              captures per hour up to 40 Hours (800 captures).
            </p>
          </div>

          {/* INR / USD Currency Toggle */}
          <div className="inline-flex rounded-lg border border-white/10 bg-[#0a0a0a] p-1">
            {(["INR", "USD"] as const).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={`rounded-md px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  currency === curr
                    ? "bg-[#b4f416] text-[#0a0a0a]"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                {curr === "INR" ? "INR (₹)" : "USD ($)"}
              </button>
            ))}
          </div>
        </div>

        {/* Quick-Select Preset Chips */}
        <div className="flex flex-wrap gap-2">
          {QUICK_PICK_INDICES.map((idx) => {
            const step = PRICING_STEPS[idx];
            const isSelected = stepIndex === idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setStepIndex(idx)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  isSelected
                    ? "border-[#b4f416] bg-[#1a2210] text-[#b4f416]"
                    : "border-white/10 bg-[#0a0a0a] text-zinc-400 hover:border-white/25 hover:text-white"
                }`}
              >
                {step.planLabel}
              </button>
            );
          })}
        </div>

        {/* Linear 0..40 Slider with Pixel-Aligned Bottom Tick Labels */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-zinc-300">
              Selected Pack:{" "}
              <strong className="text-[#b4f416]">{plan.planLabel}</strong>
            </span>
            <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
              {plan.effectiveRateLabel}
              {plan.savePercent > 0 ? (
                <span className="ml-1.5 text-[#b4f416]">
                  · Save {plan.savePercent}%
                </span>
              ) : null}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={40}
            step={1}
            value={stepIndex}
            onChange={(e) => setStepIndex(Number(e.target.value))}
            aria-label="Select interview credit pack duration from 30 minutes to 40 hours"
            className="w-full accent-[#b4f416] cursor-pointer"
          />

          <div className="relative h-4 font-mono text-[10px] text-zinc-500 select-none">
            <span className="absolute left-0">30 Mins</span>
            <span className="absolute left-1/4 -translate-x-1/2">10 Hrs</span>
            <span className="absolute left-1/2 -translate-x-1/2">20 Hrs</span>
            <span className="absolute left-3/4 -translate-x-1/2">30 Hrs</span>
            <span className="absolute right-0">40 Hrs</span>
          </div>
        </div>

        {/* INSTANT CREDIT SUMMARY Box + Razorpay Checkout CTA */}
        <div className="rounded-2xl border border-[#b4f416]/35 bg-[#0a0a0a] p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#b4f416]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#b4f416]">
                Instant Credit Summary · {plan.planLabel}
              </span>
              {plan.savePercent > 0 && (
                <span className="rounded-md border border-[#b4f416]/35 bg-[#1a2210] px-2 py-0.5 font-mono text-[10px] font-bold text-[#b4f416]">
                  SAVE {plan.savePercent}%
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-baseline gap-2.5 font-mono">
              <span className="text-2xl font-extrabold text-white tabular-nums">
                {sym}
                {formattedTotal}
              </span>
              {plan.savePercent > 0 && (
                <span className="text-xs text-zinc-500 line-through tabular-nums">
                  {sym}
                  {formattedBase}
                </span>
              )}
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1 text-sm font-bold text-[#b4f416] tabular-nums">
                <Clock className="h-3.5 w-3.5" />+{plan.minutes} Minutes
              </span>
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1 text-sm font-bold text-emerald-400 tabular-nums">
                <Camera className="h-3.5 w-3.5" />+{plan.captures} Screen
                Captures
              </span>
            </div>

            <p className="text-[11px] text-zinc-400">
              One-time payment via Razorpay. Minutes &amp; captures never expire
              and sync instantly to Workspace Overview after payment
              verification.
            </p>
          </div>

          <button
            type="button"
            disabled={creatingOrder || verifyingPayment}
            onClick={() => void handlePayWithRazorpay()}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-[#b4f416] px-6 py-3 text-xs font-extrabold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            {creatingOrder || verifyingPayment ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
            <span>
              {creatingOrder
                ? "Initializing Razorpay..."
                : verifyingPayment
                  ? "Verifying & Crediting..."
                  : `Pay ${sym}${formattedTotal} via Razorpay`}
            </span>
          </button>
        </div>
      </section>

      {/* ================================================================= */}
      {/* SECTION 2 — PAYMENT & INVOICE HISTORY                              */}
      {/* ================================================================= */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[#b4f416]">
              Section 2 · Receipts &amp; Ledger
            </p>
            <div className="mt-1 flex items-center gap-2">
              <Receipt className="h-4 w-4 text-[#b4f416]" />
              <h2 className="text-base font-bold text-white">
                Payment &amp; Invoice History
              </h2>
            </div>
          </div>
          <span className="rounded-md border border-white/10 bg-[#0a0a0a] px-2.5 py-1 font-mono text-[10px] uppercase text-zinc-400">
            Razorpay: {razorpayMode === "live" ? "Live" : "Test Mode"}
          </span>
        </div>

        {loadingInvoices ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-6 text-center text-xs text-zinc-500">
            Loading payment &amp; invoice history...
          </div>
        ) : invoices.length === 0 ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-8 text-center space-y-2">
            <Receipt className="mx-auto h-6 w-6 text-zinc-600" />
            <p className="text-xs font-medium text-zinc-400">
              No payments yet. Select a credit pack above to top up your
              workspace.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0a0a0a] text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Date &amp; Time</th>
                  <th className="px-4 py-3">Plan Purchased</th>
                  <th className="px-4 py-3">Transaction / Order ID</th>
                  <th className="px-4 py-3">Amount Paid</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] bg-[#111111]">
                {invoices.map((inv) => {
                  const invSym = inv.currency === "INR" ? "₹" : "$";
                  return (
                    <tr key={inv.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                        {formatInvoiceDate(inv.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-white">
                          {inv.planLabel} Pack
                        </p>
                        <p className="font-mono text-[10px] text-[#b4f416]">
                          +{inv.durationMinutes} mins / +{inv.captureQuota}{" "}
                          captures
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                        <div>{inv.paymentId}</div>
                        <div className="text-[10px] text-zinc-500">
                          {inv.orderId}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-white whitespace-nowrap tabular-nums">
                        {invSym}
                        {formatCurrencyAmount(inv.amount, inv.currency)}
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          {inv.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => downloadInvoiceReceipt(inv, user)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0a0a0a] px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:border-[#b4f416]/50 hover:text-[#b4f416] transition-colors cursor-pointer"
                        >
                          <Download className="h-3 w-3" />
                          <span>Download Receipt</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Built-In Razorpay Test Checkout Modal (when RAZORPAY_KEY_ID is in test mode) */}
      {testModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[#b4f416]/40 bg-[#111111] p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[#b4f416]/35 bg-[#1a2210] px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase text-[#b4f416]">
                  Razorpay Test Checkout
                </div>
                <h3 className="text-lg font-bold text-white">
                  Crackpilot · {testModalOrder.planLabel}
                </h3>
                <p className="font-mono text-[11px] text-zinc-400">
                  Order ID: {testModalOrder.orderId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTestModalOrder(null)}
                aria-label="Close checkout"
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0a0a0a] p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-400">Plan Pack</span>
                <span className="font-bold text-white">
                  {testModalOrder.planLabel}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Session Time Added</span>
                <span className="font-mono font-bold text-[#b4f416]">
                  +{testModalOrder.durationMinutes} Minutes
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">Screen Captures Added</span>
                <span className="font-mono font-bold text-emerald-400">
                  +{testModalOrder.captureQuota} Captures
                </span>
              </div>
              <div className="flex justify-between border-t border-white/[0.08] pt-2 text-sm">
                <span className="font-semibold text-zinc-200">
                  Total Payable
                </span>
                <span className="font-mono font-extrabold text-white tabular-nums">
                  {testModalOrder.currency === "INR" ? "₹" : "$"}
                  {formatCurrencyAmount(
                    testModalOrder.amount,
                    testModalOrder.currency
                  )}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={verifyingPayment}
                onClick={() => setTestModalOrder(null)}
                className="rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={verifyingPayment}
                onClick={() => void handleCompleteTestCheckout()}
                className="inline-flex items-center gap-2 rounded-full bg-[#b4f416] px-5 py-2 text-xs font-extrabold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-50"
              >
                {verifyingPayment ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>
                  {verifyingPayment
                    ? "Verifying Signature..."
                    : "Complete Razorpay Payment"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
