import { useEffect, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Gift,
  Lightbulb,
  Loader2,
  MessageCircle,
  Mic,
  Receipt,
  ShieldCheck,
  Tag,
  X,
  Zap,
} from "lucide-react";
import {
  type PricingCurrency,
  formatCurrencyAmount,
  getPlanPricing,
} from "../utils/pricing";
import {
  type CouponValidationResponse,
  type CreateRazorpayOrderResponse,
  createRazorpayOrder,
  getLocalBillingInvoices,
  loadBillingInvoices,
  loadUserReferralSummary,
  validateCheckoutCoupon,
  verifyRazorpayPayment,
} from "../lib/clientStore";
import type {
  BillingInvoiceRecord,
  CheckoutPlanPayload,
  SessionTokenState,
  UserAccount,
  UserCreditSnapshot,
  UserReferralSummary,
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
  onUserCreditsChange?: (credits: UserCreditSnapshot | null) => void;
  onPendingCreditsChange?: (credits: {
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null) => void;
  onClearPendingCheckoutPlan?: () => void;
  onGoOverview?: () => void;
}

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
    body { font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif; background: #0a0a0a; color: #f4f4f5; margin: 0; padding: 36px 20px; }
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
      <div><div class="label">Payment ID</div><div class="value">${escapeHtml(inv.paymentId)}</div></div>
    </div>
    <table>
      <thead><tr><th>Description</th><th>Credits Added</th><th style="text-align:right;">Amount</th></tr></thead>
      <tbody>
        <tr>
          <td><strong>${escapeHtml(inv.planLabel)} Pack</strong>${inv.couponCode ? ` (Coupon: ${escapeHtml(inv.couponCode)})` : ""}</td>
          <td>+${inv.durationMinutes} mins &middot; +${inv.captureQuota} captures</td>
          <td style="text-align:right;">${escapeHtml(amountFormatted)}</td>
        </tr>
        <tr class="total-row">
          <td colspan="2">Total Paid (${escapeHtml(inv.currency)})</td>
          <td style="text-align:right;">${escapeHtml(amountFormatted)}</td>
        </tr>
      </tbody>
    </table>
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
  onUserCreditsChange,
  onPendingCreditsChange,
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
  const [loadingInvoices, setLoadingInvoices] = useState(true);

  // Coupon state (supports Agent Partner single-use coupons & Friend Referral coupons)
  const [couponInput, setCouponInput] = useState("");
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [appliedCoupon, setAppliedCoupon] =
    useState<CouponValidationResponse | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);

  // Refer & Earn 10% OFF state
  const [referralSummary, setReferralSummary] =
    useState<UserReferralSummary | null>(null);
  const [copiedRefCode, setCopiedRefCode] = useState(false);

  // Razorpay Checkout state
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [testModalOrder, setTestModalOrder] =
    useState<CreateRazorpayOrderResponse | null>(null);
  const [selectedPayMethod, setSelectedPayMethod] = useState<
    "upi" | "card" | "netbanking" | "wallet"
  >("upi");
  const [contactPhone, setContactPhone] = useState<string>(user?.phone || "");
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
      })
      .finally(() => {
        if (active) setLoadingInvoices(false);
      });
    void loadUserReferralSummary(user?.email).then((summary) => {
      if (active) setReferralSummary(summary);
    });
    return () => {
      active = false;
    };
  }, [user?.email]);

  // Re-validate applied coupon whenever plan step or currency changes so discount stays exact
  useEffect(() => {
    if (!appliedCoupon?.code) return;
    let active = true;
    void validateCheckoutCoupon({
      code: appliedCoupon.code,
      stepIndex,
      currency,
      email: user?.email,
    }).then((res) => {
      if (!active) return;
      if (res.valid) {
        setAppliedCoupon(res);
      } else {
        setAppliedCoupon(null);
      }
    });
    return () => {
      active = false;
    };
  }, [stepIndex, currency, appliedCoupon?.code, user?.email]);

  const plan = getPlanPricing(stepIndex, currency);
  const sym = plan.symbol;
  const finalAmount = appliedCoupon?.valid
    ? appliedCoupon.payableAmount ?? plan.totalPrice
    : plan.totalPrice;
  const couponSavings = appliedCoupon?.valid
    ? appliedCoupon.discountAmount ?? 0
    : 0;
  const formattedFinal = formatCurrencyAmount(finalAmount, currency);
  const formattedOriginal = formatCurrencyAmount(plan.totalPrice, currency);

  const handleApplyCoupon = async (explicitCode?: string) => {
    const code = (explicitCode ?? couponInput).trim().toUpperCase();
    if (!code) {
      setCouponError("Enter a Partner or Referral coupon code.");
      return;
    }
    setApplyingCoupon(true);
    setCouponError(null);
    try {
      const res = await validateCheckoutCoupon({
        code,
        stepIndex: plan.index,
        currency,
        email: user?.email,
      });
      if (!res.valid) {
        setAppliedCoupon(null);
        setCouponError(res.error || "Invalid or already redeemed coupon code.");
        return;
      }
      setCouponInput(res.code || code);
      setAppliedCoupon(res);
      setCouponError(null);
    } finally {
      setApplyingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput("");
    setCouponError(null);
  };

  const handleCopyReferralCode = async () => {
    const code = referralSummary?.referralCode;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedRefCode(true);
      window.setTimeout(() => setCopiedRefCode(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const finalizeVerifiedPayment = async (payload: RazorpaySuccessResponse) => {
    setVerifyingPayment(true);
    setNotice(null);
    try {
      const result = await verifyRazorpayPayment({
        ...payload,
        token: tokenState?.token,
        email: user?.email,
        contactPhone: contactPhone || user?.phone || "",
      });
      if (result.token) {
        onTokenChange(result.token);
      } else if (result.pendingCredits) {
        onPendingCreditsChange?.(result.pendingCredits);
      }
      if (result.credits) {
        onUserCreditsChange?.(result.credits);
      }
      if (Array.isArray(result.invoices)) {
        setInvoices(result.invoices);
      } else if (result.invoice) {
        setInvoices((prev) => [
          result.invoice!,
          ...prev.filter((i) => i.id !== result.invoice!.id),
        ]);
      }
      setAppliedCoupon(null);
      setCouponInput("");
      onClearPendingCheckoutPlan?.();
      setTestModalOrder(null);
      void loadUserReferralSummary(user?.email).then(setReferralSummary);

      const addedMins = result.invoice?.durationMinutes ?? plan.minutes;
      const addedCaps = result.invoice?.captureQuota ?? plan.captures;
      setNotice({
        type: "success",
        text: `Payment verified via Razorpay! Added +${addedMins} Minutes and +${addedCaps} Screen Captures automatically to your Workspace Overview balance.`,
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
        couponCode: appliedCoupon?.valid ? appliedCoupon.code : undefined,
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
              contact: contactPhone || user?.phone || "",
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

      // Branded Crackpilot Razorpay Checkout Modal (test mode / offline-safe verification)
      setTestModalOrder(orderResp);
    } catch (err) {
      setNotice({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Could not initialize Razorpay checkout.",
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

  const whatsappDiscountUrl = `https://wa.me/919999999999?text=${encodeURIComponent(
    `Hi Crackpilot Team, I'd like an exclusive discount coupon for the ${plan.planLabel} pack (${user?.email || "my account"}).`
  )}`;

  const sliderPercent = (stepIndex / 40) * 100;

  return (
    <div className="space-y-6">
      {/* Page Header + Currency Toggle Pill (Strict #0a0a0a / #111111 / #b4f416 theme) */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Billing &amp; Credits
          </h1>
          <p className="text-xs text-zinc-400">
            Manage your session credits, referral perks, and recharge your
            account.
          </p>
        </div>

        {/* Top-Right Currency Toggle Pill */}
        <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#111111] p-1">
          {(["INR", "USD"] as const).map((curr) => {
            const active = currency === curr;
            return (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={`rounded-lg px-4 py-1.5 font-mono text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? "bg-[#b4f416] text-[#0a0a0a]"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                {curr === "INR" ? "INR (₹)" : "USD ($)"}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs font-medium ${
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
              className="rounded-lg bg-[#b4f416] px-3 py-1.5 text-[11px] font-bold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer whitespace-nowrap"
            >
              View Workspace Overview →
            </button>
          )}
        </div>
      )}

      {/* TWO-COLUMN BILLING & CREDITS LAYOUT */}
      <div className="grid gap-6 lg:grid-cols-12 items-start">
        {/* LEFT COLUMN (7 cols) — Purchase Hours Card + WhatsApp Discount Banner */}
        <div className="lg:col-span-7 space-y-4">
          <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-5">
            <div>
              <h2 className="text-lg font-bold text-white">Purchase Hours</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Select how many hours you want to add to your Pro plan.
              </p>
            </div>

            {/* Inner Recessed Box (#0d0f12) */}
            <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f12] p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
                    SELECTED TIME &amp; QUESTIONS
                  </p>
                  <p className="font-mono text-4xl font-extrabold tracking-tight text-white tabular-nums">
                    {plan.planLabel}
                  </p>
                </div>

                <div className="text-right">
                  <div className="flex items-baseline justify-end gap-2 font-mono">
                    {couponSavings > 0 && (
                      <span className="text-sm text-zinc-500 line-through tabular-nums">
                        {sym}
                        {formattedOriginal}
                      </span>
                    )}
                    <span className="text-3xl font-extrabold text-[#b4f416] tabular-nums">
                      {sym}
                      {formattedFinal}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                    {plan.effectiveRateLabel}
                    {plan.savePercent > 0 && (
                      <span className="ml-1.5 text-[#b4f416]">
                        · {plan.savePercent}% Off
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {/* 3 Feature Highlight Pills (Subtle neon-lime tint) */}
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#b4f416]/30 bg-[#b4f416]/10 px-3 py-1.5 font-mono text-[11px] font-semibold text-[#b4f416]">
                  <Zap className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {plan.captures} Screen Captures &amp; Written Questions
                    (20/hr)
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#b4f416]/25 bg-[#b4f416]/[0.08] px-3 py-1.5 text-[11px] font-semibold text-[#d9fb78]">
                  <Mic className="h-3.5 w-3.5 shrink-0 text-[#b4f416]" />
                  <span>Unlimited Audio Listening</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#b4f416]/25 bg-[#b4f416]/[0.08] px-3 py-1.5 text-[11px] font-semibold text-[#d9fb78]">
                  <Calendar className="h-3.5 w-3.5 shrink-0 text-[#b4f416]" />
                  <span>6 Months Extended Validity</span>
                </span>
              </div>

              {/* Interactive Linear Slider (0..40, strictly monotonic via pricing.ts) */}
              <div className="space-y-2.5 pt-1">
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={stepIndex}
                  onChange={(e) => setStepIndex(Number(e.target.value))}
                  aria-label="Select hours from 30 Mins to 40 Hours"
                  style={{
                    background: `linear-gradient(to right, #b4f416 0%, #b4f416 ${sliderPercent}%, #27272a ${sliderPercent}%, #27272a 100%)`,
                  }}
                  className="h-2 w-full appearance-none rounded-full accent-[#b4f416] cursor-pointer"
                />
                <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-400 tabular-nums">
                  <span>30 Mins (10 Qs)</span>
                  <span className="text-zinc-300">1 Hr (20 Qs)</span>
                  <span className="text-[#b4f416]">
                    40 Hrs (800 Qs · Max 68.7% Off)
                  </span>
                </div>
              </div>

              {/* Coupon Code Input Row */}
              <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                <label className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  Have a Partner or Referral Coupon Code?
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Tag className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={couponInput}
                      onChange={(e) =>
                        setCouponInput(e.target.value.toUpperCase())
                      }
                      disabled={Boolean(appliedCoupon?.valid)}
                      placeholder="Enter Partner or Referral Coupon Code"
                      className="w-full rounded-xl border border-white/10 bg-[#16191f] py-2.5 pl-9 pr-3 font-mono text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none disabled:opacity-70"
                    />
                  </div>
                  {appliedCoupon?.valid ? (
                    <button
                      type="button"
                      onClick={handleRemoveCoupon}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/20 cursor-pointer shrink-0"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={applyingCoupon || !couponInput.trim()}
                      onClick={() => void handleApplyCoupon()}
                      className="rounded-xl border border-[#b4f416]/40 bg-[#b4f416]/12 px-4 py-2.5 text-xs font-bold text-[#b4f416] hover:bg-[#b4f416] hover:text-[#0a0a0a] transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                    >
                      {applyingCoupon ? "Checking..." : "Apply"}
                    </button>
                  )}
                </div>

                {appliedCoupon?.valid && (
                  <p className="flex items-center justify-between rounded-lg border border-[#b4f416]/30 bg-[#b4f416]/10 px-3 py-1.5 font-mono text-[11px] text-[#b4f416]">
                    <span>
                      ✓ {appliedCoupon.label} ({appliedCoupon.code}) applied
                    </span>
                    <span className="font-bold">
                      -{sym}
                      {formatCurrencyAmount(couponSavings, currency)}
                    </span>
                  </p>
                )}

                {couponError && (
                  <p className="text-[11px] text-rose-400">{couponError}</p>
                )}
              </div>

              {/* Primary Razorpay CTA Button */}
              <button
                type="button"
                disabled={creatingOrder || verifyingPayment}
                onClick={() => void handlePayWithRazorpay()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] hover:bg-[#c6f527] py-3.5 text-sm font-extrabold text-[#0a0a0a] transition-colors cursor-pointer disabled:opacity-55"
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
                      : `Pay ${sym}${formattedFinal} via Razorpay →`}
                </span>
              </button>
            </div>
          </section>

          {/* Bottom Exclusive Discount Banner Card */}
          <div className="rounded-2xl border border-[#b4f416]/25 bg-[#111111] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-xs font-medium text-zinc-200">
              <Lightbulb className="h-4 w-4 text-[#b4f416] shrink-0" />
              <span>Need an exclusive discount or coupon code?</span>
            </div>
            <a
              href={whatsappDiscountUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              <span>Get Discount on WhatsApp →</span>
            </a>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols) — Refer & Earn 10% OFF + Payment History */}
        <div className="lg:col-span-5 space-y-5">
          {/* Top Card — Share Your Code With Friends */}
          <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#b4f416]/35 bg-[#b4f416]/10 px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[#b4f416]">
              <Gift className="h-3.5 w-3.5" />
              <span>REFER &amp; EARN 10% OFF</span>
            </span>

            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-white">
                Share Your Code With Friends
              </h2>
              <p className="text-xs leading-relaxed text-zinc-400">
                Give your friends{" "}
                <strong className="text-white">5% OFF</strong> on their
                recharge. When they buy, you instantly receive a{" "}
                <strong className="text-[#b4f416]">10% OFF</strong> coupon for
                your next purchase!
              </p>
            </div>

            {/* Referral Code Box */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#0d0f12] p-2.5 pl-4">
              <span className="font-mono text-sm font-bold tracking-wider text-white">
                {referralSummary?.referralCode || "REF-USER6832"}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyReferralCode()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#b4f416] px-3.5 py-2 text-xs font-extrabold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer shrink-0"
              >
                {copiedRefCode ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedRefCode ? "Copied!" : "Copy Code"}</span>
              </button>
            </div>

            {/* 2 Mini Stat Tiles */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  FRIENDS REFERRED
                </p>
                <p className="mt-1 font-mono text-xl font-extrabold text-white tabular-nums">
                  {referralSummary?.referredCount ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  10% OFF COUPONS
                </p>
                <p className="mt-1 font-mono text-xl font-extrabold text-[#b4f416] tabular-nums">
                  {referralSummary?.availableCoupons ?? 0} Available
                </p>
              </div>
            </div>

            {/* Quick-apply earned 10% OFF reward coupons if available */}
            {referralSummary &&
              referralSummary.rewardCoupons.some((r) => r.status === "ACTIVE") && (
                <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                  <p className="font-mono text-[10px] uppercase text-zinc-400">
                    Your Active Reward Coupons
                  </p>
                  {referralSummary.rewardCoupons
                    .filter((r) => r.status === "ACTIVE")
                    .map((rc) => (
                      <div
                        key={rc.code}
                        className="flex items-center justify-between rounded-lg border border-[#b4f416]/25 bg-[#0d0f12] px-3 py-2 text-xs"
                      >
                        <span className="font-mono font-bold text-[#b4f416]">
                          {rc.code} ({rc.discountPercent}% OFF)
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleApplyCoupon(rc.code)}
                          className="font-semibold text-white hover:text-[#b4f416] cursor-pointer"
                        >
                          Use Now →
                        </button>
                      </div>
                    ))}
                </div>
              )}
          </section>

          {/* Bottom Card — Payment History */}
          <section className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Receipt className="h-4 w-4 text-[#b4f416]" />
                <h2 className="text-base font-bold text-white">
                  Payment History
                </h2>
              </div>
              {invoices.length > 0 && (
                <span className="font-mono text-[10px] text-zinc-400">
                  {invoices.length} orders
                </span>
              )}
            </div>

            {loadingInvoices ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-6 text-center text-xs text-zinc-500">
                Loading payment history...
              </div>
            ) : invoices.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-7 text-center space-y-1.5">
                <Receipt className="mx-auto h-5 w-5 text-zinc-600" />
                <p className="text-xs text-zinc-400">
                  No payment history found for this account.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                {invoices.map((inv) => {
                  const invSym = inv.currency === "INR" ? "₹" : "$";
                  return (
                    <div
                      key={inv.id}
                      className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold text-white">
                            {inv.planLabel} Pack
                          </p>
                          <p className="font-mono text-[10px] text-[#b4f416]">
                            +{inv.durationMinutes} mins · +{inv.captureQuota}{" "}
                            captures
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono text-sm font-extrabold text-white tabular-nums">
                            {invSym}
                            {formatCurrencyAmount(inv.amount, inv.currency)}
                          </p>
                          <span className="inline-flex rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-300">
                            {inv.status}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 font-mono text-[10px] text-zinc-500">
                        <span className="truncate">
                          {formatInvoiceDate(inv.createdAt)} · {inv.paymentId}
                        </span>
                        <button
                          type="button"
                          onClick={() => downloadInvoiceReceipt(inv, user)}
                          className="inline-flex items-center gap-1 text-zinc-300 hover:text-[#b4f416] cursor-pointer"
                        >
                          <Download className="h-3 w-3" />
                          <span>Receipt</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Branded Crackpilot Razorpay Checkout Modal */}
      {testModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#b4f416]/45 bg-[#111111] shadow-2xl">
            {/* Merchant Header */}
            <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0a0a0a] px-5 py-4">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#b4f416] text-base font-extrabold text-[#0a0a0a]">
                  C
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-white">
                    Crackpilot
                  </h3>
                  <p className="font-mono text-[10px] text-zinc-400">
                    Razorpay Trusted Checkout · {testModalOrder.planLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTestModalOrder(null)}
                aria-label="Close checkout"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Prefilled Customer Details */}
              <div className="rounded-xl border border-white/[0.08] bg-[#0d0f12] p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Account Email</span>
                  <span className="font-mono font-semibold text-white">
                    {user?.email || "candidate@crackpilot.app"}
                  </span>
                </div>
                <label className="flex items-center justify-between gap-3">
                  <span className="text-zinc-400 shrink-0">Contact Phone</span>
                  <input
                    type="tel"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-44 rounded-lg border border-white/10 bg-[#16191f] px-2.5 py-1 text-right font-mono text-xs text-white focus:border-[#b4f416] focus:outline-none"
                  />
                </label>
              </div>

              {/* Payment Methods (UPI / QR, Cards, Netbanking, Wallets) */}
              <div className="space-y-2">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Select Payment Method
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: "upi", label: "UPI / UPI QR" },
                      { id: "card", label: "Credit / Debit Card" },
                      { id: "netbanking", label: "Netbanking" },
                      { id: "wallet", label: "Wallets" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedPayMethod(m.id)}
                      className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer ${
                        selectedPayMethod === m.id
                          ? "border-[#b4f416] bg-[#b4f416]/12 text-[#b4f416]"
                          : "border-white/10 bg-[#0d0f12] text-zinc-300 hover:border-white/25"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Order Summary */}
              <div className="rounded-xl border border-white/[0.08] bg-[#0d0f12] p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between text-zinc-400">
                  <span>Credits Added</span>
                  <span className="font-mono font-bold text-[#b4f416]">
                    +{testModalOrder.durationMinutes} mins · +
                    {testModalOrder.captureQuota} captures
                  </span>
                </div>
                {testModalOrder.couponCode && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Coupon ({testModalOrder.couponCode})</span>
                    <span className="font-mono font-bold">
                      -{testModalOrder.currency === "INR" ? "₹" : "$"}
                      {formatCurrencyAmount(
                        testModalOrder.discountAmount ?? 0,
                        testModalOrder.currency
                      )}
                    </span>
                  </div>
                )}
                <div className="flex justify-between border-t border-white/[0.08] pt-2 text-sm">
                  <span className="font-bold text-white">Payable Total</span>
                  <span className="font-mono font-extrabold text-[#b4f416] tabular-nums">
                    {testModalOrder.currency === "INR" ? "₹" : "$"}
                    {formatCurrencyAmount(
                      testModalOrder.amount,
                      testModalOrder.currency
                    )}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={verifyingPayment}
                onClick={() => void handleCompleteTestCheckout()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] hover:bg-[#c6f527] py-3 text-xs font-extrabold text-[#0a0a0a] transition-colors cursor-pointer disabled:opacity-50"
              >
                {verifyingPayment ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="h-4 w-4" />
                )}
                <span>
                  {verifyingPayment
                    ? "Verifying Razorpay Signature..."
                    : `Pay ${testModalOrder.currency === "INR" ? "₹" : "$"}${formatCurrencyAmount(
                        testModalOrder.amount,
                        testModalOrder.currency
                      )} Now`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
