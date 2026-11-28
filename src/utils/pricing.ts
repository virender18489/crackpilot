export type PricingCurrency = "INR" | "USD";

export interface PricingStep {
  index: number;
  minutes: number;
  durationMinutes: number;
  hours: number;
  captures: number;
  captureQuota: number;
  headingNumber: string;
  headingUnit: string;
  planLabel: string;
}

export interface ComputedPlanPrice {
  index: number;
  hours: number;
  minutes: number;
  durationMinutes: number;
  captures: number;
  captureQuota: number;
  planLabel: string;
  headingNumber: string;
  headingUnit: string;
  currency: PricingCurrency;
  symbol: "₹" | "$";
  totalPrice: number;
  basePrice: number;
  savePercent: number;
  effectivePerHour: number;
  effectiveRateLabel: string;
  // Backwards-compatible aliases
  total: number;
  original: number;
  discountPct: number;
}

export const STARTER_PACK_MINUTES = 30;
export const STARTER_PACK_CAPTURES = 10;
export const STARTER_PACK_INR = 499;
export const STARTER_PACK_USD = 6;

export const BASE_HOURLY_INR = 799;
export const MAX_40HR_INR = 10000;
export const BASE_HOURLY_USD = 10;
export const MAX_40HR_USD = 120;
export const MONOTONIC_CURVE_EXPONENT = 0.72;

/**
 * 41 discrete pricing steps:
 * - Index 0: 30 Mins Starter Pack (30 mins, 10 captures, ₹499 / $6)
 * - Index 1..40: 1..40 Hours (hours * 60 mins, hours * 20 captures)
 */
export const PRICING_STEPS: PricingStep[] = [
  {
    index: 0,
    minutes: STARTER_PACK_MINUTES,
    durationMinutes: STARTER_PACK_MINUTES,
    hours: 0.5,
    captures: STARTER_PACK_CAPTURES,
    captureQuota: STARTER_PACK_CAPTURES,
    headingNumber: "30",
    headingUnit: "Mins",
    planLabel: "30 Mins",
  },
  ...Array.from({ length: 40 }, (_, i) => {
    const h = i + 1;
    const mins = h * 60;
    const caps = h * 20;
    return {
      index: h,
      minutes: mins,
      durationMinutes: mins,
      hours: h,
      captures: caps,
      captureQuota: caps,
      headingNumber: String(h),
      headingUnit: h === 1 ? "Hour" : "Hours",
      planLabel: h === 1 ? "1 Hour" : `${h} Hours`,
    };
  }),
];

/**
 * Smooth strictly monotonic INR total formula (zero cliff drops):
 * 1 hr = ₹799, 10 hrs = ₹4,000, 30 hrs = ₹8,233, 31 hrs = ₹8,417, 40 hrs = ₹10,000
 */
export function calculateINRTotal(hours: number): number {
  const clamped = Math.max(1, Math.min(40, Math.round(hours)));
  return Math.round(
    BASE_HOURLY_INR +
      (MAX_40HR_INR - BASE_HOURLY_INR) *
        Math.pow((clamped - 1) / 39, MONOTONIC_CURVE_EXPONENT)
  );
}

/**
 * Smooth strictly monotonic USD total formula (zero cliff drops):
 * 1 hr = $10 up to 40 hrs = $120
 */
export function calculateUSDTotal(hours: number): number {
  const clamped = Math.max(1, Math.min(40, Math.round(hours)));
  return Math.round(
    BASE_HOURLY_USD +
      (MAX_40HR_USD - BASE_HOURLY_USD) *
        Math.pow((clamped - 1) / 39, MONOTONIC_CURVE_EXPONENT)
  );
}

export function formatCurrencyAmount(
  amount: number,
  currency: PricingCurrency
): string {
  return amount.toLocaleString(currency === "INR" ? "en-IN" : "en-US");
}

export function getPricingStepByIndex(stepIndex: number): PricingStep {
  const safeIdx = Number.isFinite(stepIndex)
    ? Math.max(0, Math.min(PRICING_STEPS.length - 1, Math.round(stepIndex)))
    : 0;
  return PRICING_STEPS[safeIdx] ?? PRICING_STEPS[0];
}

export function computePricingForStep(
  step: PricingStep,
  currency: PricingCurrency
): ComputedPlanPrice {
  const symbol: "₹" | "$" = currency === "INR" ? "₹" : "$";

  // Step 0: 30 Mins Starter Pack (₹499 / $6, 10 captures)
  if (step.index === 0) {
    const totalPrice =
      currency === "INR" ? STARTER_PACK_INR : STARTER_PACK_USD;
    return {
      index: step.index,
      hours: step.hours,
      minutes: step.minutes,
      durationMinutes: step.durationMinutes,
      captures: step.captures,
      captureQuota: step.captureQuota,
      planLabel: step.planLabel,
      headingNumber: step.headingNumber,
      headingUnit: step.headingUnit,
      currency,
      symbol,
      totalPrice,
      basePrice: totalPrice,
      savePercent: 0,
      effectivePerHour: totalPrice * 2,
      effectiveRateLabel: `${symbol}${formatCurrencyAmount(totalPrice, currency)} / 30 mins`,
      total: totalPrice,
      original: totalPrice,
      discountPct: 0,
    };
  }

  // Steps 1..40: Smooth monotonic volume curve
  const hours = step.hours;
  const baseUnit = currency === "INR" ? BASE_HOURLY_INR : BASE_HOURLY_USD;
  const basePrice = Math.round(hours * baseUnit);
  const totalPrice =
    currency === "INR" ? calculateINRTotal(hours) : calculateUSDTotal(hours);
  const savePercent =
    hours <= 1 || basePrice <= totalPrice
      ? 0
      : Math.round(((basePrice - totalPrice) / basePrice) * 100);
  const effectivePerHour = Math.round(totalPrice / hours);

  return {
    index: step.index,
    hours: step.hours,
    minutes: step.minutes,
    durationMinutes: step.durationMinutes,
    captures: step.captures,
    captureQuota: step.captureQuota,
    planLabel: step.planLabel,
    headingNumber: step.headingNumber,
    headingUnit: step.headingUnit,
    currency,
    symbol,
    totalPrice,
    basePrice,
    savePercent,
    effectivePerHour,
    effectiveRateLabel: `${symbol}${formatCurrencyAmount(effectivePerHour, currency)}/hr`,
    total: totalPrice,
    original: basePrice,
    discountPct: savePercent,
  };
}

export function getPlanPricing(
  stepIndex: number,
  currency: PricingCurrency
): ComputedPlanPrice {
  return computePricingForStep(getPricingStepByIndex(stepIndex), currency);
}

export function getAllPricingPlans(
  currency: PricingCurrency
): ComputedPlanPrice[] {
  return PRICING_STEPS.map((step) => computePricingForStep(step, currency));
}
