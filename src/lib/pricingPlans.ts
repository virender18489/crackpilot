export interface PricingStep {
  index: number;
  durationMinutes: number;
  hours: number;
  captureQuota: number;
  headingNumber: string;
  headingUnit: string;
  planLabel: string;
}

export interface ComputedStepPrice {
  original: number;
  total: number;
  discountPct: number;
  effectiveRateLabel: string;
}

// 41 discrete steps:
// index 0 = 30 Mins (₹499 / $6, 30 mins, 10 captures)
// index 1..40 = 1..40 Hours (₹799 base / +20 captures per hour up to 800 captures)
export const PRICING_STEPS: PricingStep[] = [
  {
    index: 0,
    durationMinutes: 30,
    hours: 0.5,
    captureQuota: 10,
    headingNumber: "30",
    headingUnit: "Mins",
    planLabel: "30 Mins",
  },
  ...Array.from({ length: 40 }, (_, i) => {
    const h = i + 1;
    return {
      index: h,
      durationMinutes: h * 60,
      hours: h,
      captureQuota: h * 20,
      headingNumber: String(h),
      headingUnit: h === 1 ? "Hour" : "Hours",
      planLabel: h === 1 ? "1 Hour" : `${h} Hours`,
    };
  }),
];

export function getPricingStepByIndex(stepIndex: number): PricingStep {
  const safeIdx = Number.isFinite(stepIndex)
    ? Math.max(0, Math.min(PRICING_STEPS.length - 1, Math.round(stepIndex)))
    : 0;
  return PRICING_STEPS[safeIdx] ?? PRICING_STEPS[0];
}

export function computePricingForStep(
  step: PricingStep,
  currency: "INR" | "USD"
): ComputedStepPrice {
  const sym = currency === "INR" ? "₹" : "$";

  // Step 0: Starting 30-Minute Pack (₹499 INR / $6 USD, 10 Captures)
  if (step.index === 0) {
    const total = currency === "INR" ? 499 : 6;
    return {
      original: total,
      total,
      discountPct: 0,
      effectiveRateLabel: `${sym}${total.toLocaleString()} / 30 mins`,
    };
  }

  // Steps 1..40: Progressive volume discount from 0% at 1 hr (₹799) up to 68.7% at 40 hrs
  const hours = step.hours;
  const baseUnit = currency === "INR" ? 799 : 10;
  let discountPct = 0;
  if (hours === 1) discountPct = 0;
  else if (hours === 2) discountPct = 12;
  else if (hours === 3) discountPct = 21;
  else if (hours <= 5) discountPct = 28;
  else if (hours <= 10) discountPct = 40;
  else if (hours <= 20) discountPct = 52;
  else if (hours <= 30) discountPct = 60;
  else discountPct = 68.7;

  const original = Math.round(hours * baseUnit);
  const total = Math.round(original * (1 - discountPct / 100));
  const perHour = Math.round(total / hours);
  return {
    original,
    total,
    discountPct: Math.round(discountPct),
    effectiveRateLabel: `${sym}${perHour.toLocaleString()}/hour`,
  };
}
