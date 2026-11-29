export interface AgentCouponTier {
  discountPercent: number;
  commissionPercent: number;
  label: string;
  earnLabel: string;
}

export const AGENT_COUPON_TIERS: readonly AgentCouponTier[] = [
  { discountPercent: 5, commissionPercent: 15, label: "5% OFF", earnLabel: "Earn 15%" },
  { discountPercent: 10, commissionPercent: 10, label: "10% OFF", earnLabel: "Earn 10%" },
  { discountPercent: 15, commissionPercent: 5, label: "15% OFF", earnLabel: "Earn 5%" },
  { discountPercent: 20, commissionPercent: 0, label: "20% OFF", earnLabel: "Earn 0%" },
  { discountPercent: 25, commissionPercent: 0, label: "25% OFF", earnLabel: "Earn 0%" },
  { discountPercent: 30, commissionPercent: 0, label: "30% OFF", earnLabel: "Earn 0%" },
  { discountPercent: 35, commissionPercent: 0, label: "35% OFF", earnLabel: "Earn 0%" },
] as const;

export const AGENT_DEMO_RULES = {
  durationMinutes: 15,
  durationMs: 15 * 60 * 1000,
  maxQuestionsPerWindow: 16,
  questionRefillWindowSeconds: 60,
  questionRefillWindowMs: 60 * 1000,
  maxCapturesHardCap: 10,
  maxActiveDemoKeys: 1,
} as const;

export const AGENT_SIDEBAR_TABS = [
  "agent",
  "profile",
  "knowledge",
  "password",
  "support",
] as const;

export type AgentSidebarTab = (typeof AGENT_SIDEBAR_TABS)[number];

export function findAgentCouponTier(discountPercent: number): AgentCouponTier | null {
  return (
    AGENT_COUPON_TIERS.find((t) => t.discountPercent === Math.round(discountPercent)) ??
    null
  );
}

export function calculateDiscountedOrder(
  baseAmount: number,
  discountPercent: number
): {
  baseAmount: number;
  discountPercent: number;
  discountAmount: number;
  payableAmount: number;
} {
  const safeBase = Math.max(0, Math.round(baseAmount));
  const safeDiscount = Math.max(0, Math.min(90, Math.round(discountPercent)));
  const payableAmount = Math.max(
    1,
    Math.round(safeBase * (1 - safeDiscount / 100))
  );
  const discountAmount = Math.max(0, safeBase - payableAmount);
  return {
    baseAmount: safeBase,
    discountPercent: safeDiscount,
    discountAmount,
    payableAmount,
  };
}

export function calculateCommission(
  paidOrderValue: number,
  commissionPercent: number
): number {
  const safePaid = Math.max(0, Math.round(paidOrderValue));
  const safePct = Math.max(0, Math.min(100, Number(commissionPercent) || 0));
  return Math.round(safePaid * (safePct / 100));
}
