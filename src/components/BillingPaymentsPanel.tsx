import { useEffect, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Receipt,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  PRICING_STEPS,
  computePricingForStep,
  getPricingStepByIndex,
} from "../lib/pricingPlans";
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

const QUICK_PICK_INDICES = [0, 1, 2, 3, 5, 10, 40];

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
  const [currency, setCurrency] = useState<"INR" | "USD">(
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

  const activeStep = getPricingStepByIndex(stepIndex);
  const price = computePricingForStep(activeStep, currency);
  const sym = currency === "INR" ? "₹" : "$";
  const formattedTotal = price.total.toLocaleString(
    currency === "INR" ? "en-IN" : "en-US"
  );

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
      const addedMins = result.invoice?.durationMinutes ?? activeStep.durationMinutes;
      const addedCaps = result.invoice?.captureQuota ?? activeStep.captureQuota;
      setNotice({
        type: "success",
        text: `Payment verified! Automatically added +${addedMins} Minutes and +${addedCaps} Screen Captures to your Session Credits on Workspace Overview.`,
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
        stepIndex: activeStep.index,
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
      {/* Header */}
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
            instantly via Razorpay. Credits sync automatically to Workspace
            Overview the moment payment completes.
          </p>
        </div>

        {/* Live Current Balance Pill */}
        <div className="rounded-xl border border-[#b4f416]/30 bg-[#111111] px-4 py-2.5 text-right">
          <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
            Current Session Credits
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-[#b4f416] tabular-nums">
            {currentMins} mins left · {currentCapturesUsed} /{" "}
            {currentCaptureLimit} captures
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

      {/* Interactive Plan Selector Card */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-white">
              Select Session Credit Pack
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Starts at 30 Mins (₹499 · 10 captures) and scales by +20 captures
              per hour up to 40 Hours (800 captures).
            </p>
          </div>

          {/* INR / USD Currency Toggle */}
          <div className="inline-flex rounded-lg border border-white/10 bg-[#0a0a0a] p-1">
            {(["INR", "USD"] as const).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={`rounded-md px-3 py-1 text-xs font-bold transition-colors cursor-pointer ${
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

        {/* Quick-Pick Plan Buttons */}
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

        {/* Discrete 41-Step Slider */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-zinc-300">
              Selected Duration:{" "}
              <strong className="text-[#b4f416]">{activeStep.planLabel}</strong>
            </span>
            <span className="font-mono text-[11px] text-zinc-400">
              {price.effectiveRateLabel}
              {price.discountPct > 0 ? ` · Save ${price.discountPct}%` : ""}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={PRICING_STEPS.length - 1}
            step={1}
            value={stepIndex}
            onChange={(e) => setStepIndex(Number(e.target.value))}
            aria-label="Select interview credit pack duration"
            className="w-full accent-[#b4f416] cursor-pointer"
          />

          <div className="flex justify-between font-mono text-[10px] text-zinc-500">
            <span>30 Mins (10 captures)</span>
            <span>1 Hr (20 captures)</span>
            <span>10 Hrs (200)</span>
            <span>40 Hrs (800 captures)</span>
          </div>
        </div>

        {/* Live Immediate Allocation Summary Box + Razorpay Checkout CTA */}
        <div className="rounded-2xl border border-[#b4f416]/35 bg-[#0a0a0a] p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#b4f416]" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#b4f416]">
                Instant Credit Summary · {activeStep.planLabel}
              </span>
            </div>
            <div className="flex flex-wrap items-baseline gap-2.5 font-mono">
              <span className="text-2xl font-extrabold text-white tabular-nums">
                {sym}
                {formattedTotal}
              </span>
              {price.discountPct > 0 && (
                <span className="text-xs text-zinc-500 line-through">
                  {sym}
                  {price.original.toLocaleString(
                    currency === "INR" ? "en-IN" : "en-US"
                  )}
                </span>
              )}
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1 text-sm font-bold text-[#b4f416]">
                <Clock className="h-3.5 w-3.5" />+{activeStep.durationMinutes}{" "}
                Minutes
              </span>
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1 text-sm font-bold text-emerald-400">
                <Camera className="h-3.5 w-3.5" />+{activeStep.captureQuota}{" "}
                Screen Captures
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Credits are added automatically to your account balance right
              after Razorpay payment verification — zero manual approval needed.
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
      </div>

      {/* Payment & Invoice History Table */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-[#b4f416]" />
            <h2 className="text-sm font-bold text-white">
              Payment &amp; Invoice History
            </h2>
          </div>
          <span className="font-mono text-[10px] uppercase text-zinc-500">
            Razorpay Mode: {razorpayMode === "live" ? "Live" : "Test"}
          </span>
        </div>

        {loadingInvoices ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-6 text-center text-xs text-zinc-500">
            Loading invoice history...
          </div>
        ) : invoices.length === 0 ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-6 text-center text-xs text-zinc-500">
            No completed payments yet. Select a plan above and complete Razorpay
            checkout to see your receipts here.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0a0a0a] text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Transaction ID</th>
                  <th className="px-4 py-3">Plan Purchased</th>
                  <th className="px-4 py-3">Minutes &amp; Captures Added</th>
                  <th className="px-4 py-3">Amount Paid</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] bg-[#111111]">
                {invoices.map((inv) => {
                  const invSym = inv.currency === "INR" ? "₹" : "$";
                  return (
                    <tr key={inv.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                        {inv.paymentId}
                      </td>
                      <td className="px-4 py-3 font-semibold text-white">
                        {inv.planLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[#b4f416]">
                        +{inv.durationMinutes} mins · +{inv.captureQuota}{" "}
                        captures
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-white">
                        {invSym}
                        {inv.amount.toLocaleString(
                          inv.currency === "INR" ? "en-IN" : "en-US"
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-zinc-400">
                        {formatInvoiceDate(inv.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          {inv.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
                <span className="font-semibold text-zinc-200">Total Payable</span>
                <span className="font-mono font-extrabold text-white">
                  {testModalOrder.currency === "INR" ? "₹" : "$"}
                  {testModalOrder.amount.toLocaleString(
                    testModalOrder.currency === "INR" ? "en-IN" : "en-US"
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
