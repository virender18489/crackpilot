export type ReferralPlanCode =
  | "half_hour"
  | "hours_1"
  | "hours_2"
  | "hours_3"
  | "hours_5"
  | "hours_10"
  | "hours_15"
  | "hours_20"
  | "hours_25"
  | "hours_30"
  | "hours_40"
  | `hours_${number}`;

export type CommissionSlabBucket =
  | "half_hour"
  | "standard_hourly"
  | "hours_30"
  | "hours_40";

export const FIRST_PURCHASE_COMMISSION_INR: Record<CommissionSlabBucket, number> = {
  half_hour: 100,
  standard_hourly: 200,
  hours_30: 400,
  hours_40: 500,
};

export const RENEWAL_COMMISSION_INR = 100;
export const MIN_WITHDRAWAL_INR = 1000;

export interface ReferralCommissionResult {
  planCode: string;
  planBadge: string;
  bucket: CommissionSlabBucket;
  commissionInr: number;
  isRenewal: boolean;
}

/**
 * Parse a plan string ("30 Mins", "HALF HOUR", "2 Hours", "hours_30", "HOURS 40")
 * or duration in minutes into normalized hours / minutes.
 */
export function parsePlanDurationMinutes(input: {
  planCode?: string | null;
  planLabel?: string | null;
  durationMinutes?: number | null;
  hours?: number | null;
}): number {
  if (
    typeof input.durationMinutes === "number" &&
    Number.isFinite(input.durationMinutes) &&
    input.durationMinutes > 0
  ) {
    return Math.round(input.durationMinutes);
  }
  if (typeof input.hours === "number" && Number.isFinite(input.hours) && input.hours > 0) {
    return Math.round(input.hours * 60);
  }

  const raw = `${input.planCode || ""} ${input.planLabel || ""}`
    .trim()
    .toLowerCase();

  if (!raw) return 60;
  if (
    raw.includes("half") ||
    raw.includes("30 min") ||
    raw.includes("30min") ||
    raw === "0.5"
  ) {
    return 30;
  }

  const hoursMatch =
    raw.match(/hours?[_\s-]*(\d+(?:\.\d+)?)/i) ||
    raw.match(/(\d+(?:\.\d+)?)\s*(?:hr|hrs|hour|hours)/i);
  if (hoursMatch) {
    const num = Number(hoursMatch[1]);
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * 60);
    }
  }

  const minsMatch = raw.match(/(\d+)\s*(?:min|mins|minute|minutes)/i);
  if (minsMatch) {
    const mins = Number(minsMatch[1]);
    if (Number.isFinite(mins) && mins > 0) {
      return Math.round(mins);
    }
  }

  return 60;
}

export function normalizeReferralPlanCode(input: {
  planCode?: string | null;
  planLabel?: string | null;
  durationMinutes?: number | null;
  hours?: number | null;
}): { planCode: string; planBadge: string; durationMinutes: number } {
  const durationMinutes = parsePlanDurationMinutes(input);
  if (durationMinutes <= 30) {
    return {
      planCode: "half_hour",
      planBadge: "HALF HOUR",
      durationMinutes: 30,
    };
  }
  const hours = Math.max(1, Math.round(durationMinutes / 60));
  return {
    planCode: `hours_${hours}`,
    planBadge: `HOURS ${hours}`,
    durationMinutes: hours * 60,
  };
}

/**
 * Exact, non-negotiable Crackpilot Referral Commission Slab Engine:
 * - 30 Mins (HALF HOUR): ₹100
 * - Standard Hourly (1 Hour to 29 Hours): ₹200
 * - 30 Hours (HOURS 30, and 30..39 hrs): ₹400
 * - 40 Hours (HOURS 40, >= 40 hrs): ₹500
 * - Any repeat / renewal recharge: ₹100 flat
 */
export function getCommissionSlabBucket(durationMinutes: number): CommissionSlabBucket {
  if (durationMinutes <= 30) return "half_hour";
  const hours = Math.round(durationMinutes / 60);
  if (hours >= 40) return "hours_40";
  if (hours >= 30) return "hours_30";
  return "standard_hourly";
}

export function calculateFirstPurchaseCommission(input: {
  planCode?: string | null;
  planLabel?: string | null;
  durationMinutes?: number | null;
  hours?: number | null;
}): ReferralCommissionResult {
  const normalized = normalizeReferralPlanCode(input);
  const bucket = getCommissionSlabBucket(normalized.durationMinutes);
  return {
    planCode: normalized.planCode,
    planBadge: normalized.planBadge,
    bucket,
    commissionInr: FIRST_PURCHASE_COMMISSION_INR[bucket],
    isRenewal: false,
  };
}

export function calculateRenewalCommission(input: {
  planCode?: string | null;
  planLabel?: string | null;
  durationMinutes?: number | null;
  hours?: number | null;
}): ReferralCommissionResult {
  const normalized = normalizeReferralPlanCode(input);
  const bucket = getCommissionSlabBucket(normalized.durationMinutes);
  return {
    planCode: normalized.planCode,
    planBadge: normalized.planBadge,
    bucket,
    commissionInr: RENEWAL_COMMISSION_INR,
    isRenewal: true,
  };
}

export function computeWithdrawableBalance(walletBalanceInr: number): {
  withdrawable: number;
  locked: boolean;
  subtext: string;
} {
  const balance = Math.max(0, Math.round(walletBalanceInr));
  if (balance < MIN_WITHDRAWAL_INR) {
    return {
      withdrawable: 0,
      locked: true,
      subtext: `Min ₹${MIN_WITHDRAWAL_INR} required`,
    };
  }
  return {
    withdrawable: balance,
    locked: false,
    subtext: "Available",
  };
}

