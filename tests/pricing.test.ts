import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  PRICING_STEPS,
  formatCurrencyAmount,
  getAllPricingPlans,
  getPlanPricing,
} from "../src/utils/pricing.ts";

function runPricingTests() {
  console.log("=== Crackpilot Monotonic Pricing Engine Automated Tests ===");

  assert.equal(PRICING_STEPS.length, 41, "Expected 41 pricing steps (0..40)");

  for (const currency of ["INR", "USD"] as const) {
    const plans = getAllPricingPlans(currency);
    assert.equal(plans.length, 41, `Expected 41 plans for ${currency}`);

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      const expectedMinutes = i === 0 ? 30 : i * 60;
      const expectedCaptures = i === 0 ? 10 : i * 20;

      assert.equal(
        plan.minutes,
        expectedMinutes,
        `[${currency} step ${i}] minutes mismatch: got ${plan.minutes}, expected ${expectedMinutes}`
      );
      assert.equal(
        plan.captures,
        expectedCaptures,
        `[${currency} step ${i}] captures mismatch: got ${plan.captures}, expected ${expectedCaptures}`
      );

      if (i > 0) {
        const prev = plans[i - 1];
        assert(
          plan.totalPrice > prev.totalPrice,
          `[${currency}] Price drop or plateau detected at step ${i} (${plan.planLabel}): ${plan.totalPrice} <= ${prev.totalPrice}`
        );
      }

      if (i >= 2) {
        const expectedSave = Math.round(
          ((plan.basePrice - plan.totalPrice) / plan.basePrice) * 100
        );
        assert.equal(
          plan.savePercent,
          expectedSave,
          `[${currency} step ${i}] savePercent mismatch`
        );
      }
    }

    // Explicit regression check for the 30 -> 31 -> 32 hours cliff bug
    const p30 = plans[30];
    const p31 = plans[31];
    const p32 = plans[32];
    assert(
      p30.totalPrice < p31.totalPrice && p31.totalPrice < p32.totalPrice,
      `[${currency}] Expected 30h (${p30.totalPrice}) < 31h (${p31.totalPrice}) < 32h (${p32.totalPrice})`
    );
    console.log(
      `[PASS] ${currency}: All 41 steps strictly monotonic (30h=${p30.symbol}${formatCurrencyAmount(p30.totalPrice, currency)} < 31h=${p31.symbol}${formatCurrencyAmount(p31.totalPrice, currency)} < 32h=${p32.symbol}${formatCurrencyAmount(p32.totalPrice, currency)}), exact minutes & captures verified.`
    );
  }

  // Verify exact INR formula milestones
  assert.equal(getPlanPricing(0, "INR").totalPrice, 499);
  assert.equal(getPlanPricing(1, "INR").totalPrice, 799);
  assert.equal(
    getPlanPricing(5, "INR").totalPrice,
    Math.round(799 + (10000 - 799) * Math.pow(4 / 39, 0.72))
  );
  assert.equal(
    getPlanPricing(10, "INR").totalPrice,
    Math.round(799 + (10000 - 799) * Math.pow(9 / 39, 0.72))
  );
  assert.equal(
    getPlanPricing(20, "INR").totalPrice,
    Math.round(799 + (10000 - 799) * Math.pow(19 / 39, 0.72))
  );
  assert.equal(
    getPlanPricing(30, "INR").totalPrice,
    Math.round(799 + (10000 - 799) * Math.pow(29 / 39, 0.72))
  );
  assert.equal(
    getPlanPricing(31, "INR").totalPrice,
    Math.round(799 + (10000 - 799) * Math.pow(30 / 39, 0.72))
  );
  assert.equal(getPlanPricing(40, "INR").totalPrice, 10000);

  // Verify exact USD boundaries
  assert.equal(getPlanPricing(0, "USD").totalPrice, 6);
  assert.equal(getPlanPricing(1, "USD").totalPrice, 10);
  assert.equal(getPlanPricing(40, "USD").totalPrice, 120);
  console.log("[PASS] Exact INR & USD milestone figures verified.");

  // Confirm BOTH LandingPage.tsx and BillingPaymentsPanel.tsx import from ../utils/pricing
  const landingSrc = fs.readFileSync(
    path.resolve("src/components/LandingPage.tsx"),
    "utf8"
  );
  const billingSrc = fs.readFileSync(
    path.resolve("src/components/BillingPaymentsPanel.tsx"),
    "utf8"
  );
  assert(
    landingSrc.includes('from "../utils/pricing"'),
    "LandingPage.tsx must import from ../utils/pricing"
  );
  assert(
    billingSrc.includes('from "../utils/pricing"'),
    "BillingPaymentsPanel.tsx must import from ../utils/pricing"
  );
  assert(
    !landingSrc.includes("discountPct = 68.7"),
    "LandingPage.tsx must not contain legacy cliff discount formula"
  );
  console.log(
    "[PASS] Single source of truth verified across LandingPage.tsx and BillingPaymentsPanel.tsx."
  );

  // Print verified milestone table
  console.log("\n=== Verified Milestone Price Table ===");
  for (const idx of [0, 1, 10, 30, 31, 40]) {
    const inr = getPlanPricing(idx, "INR");
    const usd = getPlanPricing(idx, "USD");
    console.log(
      `${inr.planLabel.padEnd(9)} | ${String(inr.minutes).padStart(4)} mins | ${String(inr.captures).padStart(3)} captures | INR: ₹${formatCurrencyAmount(inr.totalPrice, "INR").padStart(6)} (${inr.effectiveRateLabel}, Save ${inr.savePercent}%) | USD: $${formatCurrencyAmount(usd.totalPrice, "USD").padStart(3)} (${usd.effectiveRateLabel}, Save ${usd.savePercent}%)`
    );
  }
  console.log("\nALL PRICING AUTOMATED TESTS PASSED (0 errors).");
}

runPricingTests();
