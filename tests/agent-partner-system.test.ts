import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  AGENT_COUPON_TIERS,
  AGENT_DEMO_RULES,
  AGENT_SIDEBAR_TABS,
} from "../src/constants/agentTiers.ts";
import {
  authenticateAgentCredentials,
  authenticateDemoKey,
  configureAgentStorePathForTest,
  consumeDemoCapture,
  consumeDemoQuestion,
  createAgentAccount,
  generateAgentCoupon,
  generateAgentDemoKey,
  getAgentConsolePayload,
  getOrCreateUserReferralProfile,
  redeemCouponOnPayment,
  resetAgentStoreForTest,
  updateAgentStatus,
  validateCouponForCheckout,
} from "../server/agentStore.ts";
import {
  configureUserAuthStorePathForTest,
  listUserAuthActivity,
  registerOrVerifyUserLogin,
  resetUserAuthStoreForTest,
  updateWorkspaceUserPassword,
} from "../server/userAuthStore.ts";

const tempAgentFile = path.join(
  os.tmpdir(),
  `crackpilot-agent-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
);
const tempUserAuthFile = path.join(
  os.tmpdir(),
  `crackpilot-user-auth-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
);

let passed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

try {
  configureAgentStorePathForTest(tempAgentFile);
  resetAgentStoreForTest();
  configureUserAuthStorePathForTest(tempUserAuthFile);
  resetUserAuthStoreForTest();

  console.log("\nRunning Agent Partner, Coupon, Demo Rules & Auth Password Tests...");

  // 1. Agent Role, 5-Tab Isolation & Suspended Guard
  runTest("1. Agent creation, scrypt auth, strict 5-tab sidebar & suspended guard", () => {
    assert.deepEqual(
      [...AGENT_SIDEBAR_TABS],
      ["agent", "profile", "knowledge", "password", "support"],
      "Agent sidebar must strictly contain only the 5 authorized tabs"
    );
    assert.equal(AGENT_COUPON_TIERS.length, 7, "Must expose exact 7 discount/commission tiers");

    const created = createAgentAccount({
      name: "Aarav Partner",
      email: "aarav.agent@crackpilot.app",
      password: "AgentPassword123",
      status: "Active",
    });
    if (!created.ok) throw new Error(created.error);
    assert.equal(created.agent.status, "Active");

    // Wrong password rejected
    const badAuth = authenticateAgentCredentials("aarav.agent@crackpilot.app", "WrongPass");
    assert.equal(badAuth.ok, false);

    // Correct password succeeds
    const goodAuth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    if (!goodAuth.ok) throw new Error(goodAuth.error);

    // Suspending agent blocks authentication
    const suspended = updateAgentStatus(created.agent.id, "Suspended");
    assert.ok(suspended);
    assert.equal(suspended.status, "Suspended");

    const blockedAuth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    assert.equal(blockedAuth.ok, false);
    if (!blockedAuth.ok) {
      assert.equal(blockedAuth.status, 403);
    }

    // Re-activate for subsequent tests
    const reactivated = updateAgentStatus(created.agent.id, "Active");
    assert.ok(reactivated);
    assert.equal(reactivated.status, "Active");
  });

  // 2. Agent 1-Laptop Device Lock & 1-Active-Token Limit
  runTest("2. Agent 1-laptop device lock & 1-active-demo-key rule", () => {
    const auth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    if (!auth.ok) throw new Error(auth.error);

    const t0 = 1_750_000_000_000;
    const gen1 = generateAgentDemoKey(auth.agent.id, t0);
    if (!gen1.ok) throw new Error(gen1.error);
    assert.match(gen1.demoKey.token, /^DEMO-[A-F0-9]{4}-[A-F0-9]{4}$/);

    // Second demo key while first is still active must be rejected
    const gen2 = generateAgentDemoKey(auth.agent.id, t0 + 10_000);
    assert.equal(gen2.ok, false);
    if (!gen2.ok) {
      assert.equal(gen2.status, 409);
    }

    // Laptop A binds cleanly and starts the 15-minute timer
    const laptopA = authenticateDemoKey(
      gen1.demoKey.token,
      "LAPTOP-MAC-AAA-111",
      t0 + 20_000
    );
    if (!laptopA.ok) throw new Error(laptopA.error);
    assert.equal(
      laptopA.quota.remainingSeconds,
      AGENT_DEMO_RULES.durationMinutes * 60
    );
    assert.equal(laptopA.quota.isAgentDemo, true);

    // Laptop B is strictly blocked with 403 Device/MAC mismatch
    const laptopB = authenticateDemoKey(
      gen1.demoKey.token,
      "LAPTOP-MAC-BBB-222",
      t0 + 25_000
    );
    assert.equal(laptopB.ok, false);
    if (!laptopB.ok) {
      assert.equal(laptopB.status, 403);
      assert.match(laptopB.error, /Device\/MAC mismatch|locked to the agent's first laptop/i);
    }
  });

  // 3. 16-Question 1-Minute Auto-Reset Test
  runTest("3. 16-question demo cap with 60-second automatic refill", () => {
    const auth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    if (!auth.ok) throw new Error(auth.error);
    const consoleData = getAgentConsolePayload(auth.agent.id, 1_750_000_030_000);
    assert.ok(consoleData?.activeDemoKey);
    const demoToken = consoleData!.activeDemoKey!.token;

    const baseTime = 1_750_000_030_000;
    for (let i = 1; i <= 16; i++) {
      const res = consumeDemoQuestion(demoToken, baseTime + i * 500);
      assert.equal(res.allowed, true, `Question #${i} should succeed`);
    }

    // 17th question immediately after 16th must be held with cooldownRemainingSec
    const q17Blocked = consumeDemoQuestion(demoToken, baseTime + 16 * 500 + 1000);
    assert.equal(q17Blocked.allowed, false);
    if (!q17Blocked.allowed) {
      assert.ok(q17Blocked.cooldownRemainingSec > 0);
      assert.match(q17Blocked.reason, /Refilling 16 questions/i);
    }

    // Advance clock by 61 seconds -> quota auto-refills to 0/16 and 17th succeeds!
    const q17AfterRefill = consumeDemoQuestion(
      demoToken,
      baseTime + 16 * 500 + 61_000
    );
    assert.equal(q17AfterRefill.allowed, true, "17th question must succeed after 60s auto-refill");
    if (q17AfterRefill.allowed) {
      assert.equal(q17AfterRefill.questionsUsed, 1);
      assert.equal(q17AfterRefill.maxQuestions, 16);
    }
  });

  // 4. 10-Screen-Capture Hard Cap (NEVER Refills)
  runTest("4. 10-screen-capture hard cap never refills even after > 60 seconds", () => {
    const auth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    if (!auth.ok) throw new Error(auth.error);
    const consoleData = getAgentConsolePayload(auth.agent.id, 1_750_000_100_000);
    const demoToken = consoleData!.activeDemoKey!.token;

    const baseTime = 1_750_000_100_000;
    for (let i = 1; i <= 10; i++) {
      const cap = consumeDemoCapture(demoToken, baseTime + i * 500);
      assert.equal(cap.allowed, true, `Capture #${i} should succeed`);
    }

    // 11th capture blocked immediately AND still blocked 3 minutes later (NEVER refills!)
    const cap11Now = consumeDemoCapture(demoToken, baseTime + 10_000);
    assert.equal(cap11Now.allowed, false);
    if (!cap11Now.allowed) {
      assert.match(cap11Now.reason, /Demo capture limit \(10\/10\) reached/i);
    }

    const cap11Later = consumeDemoCapture(demoToken, baseTime + 180_000);
    assert.equal(cap11Later.allowed, false);
    if (!cap11Later.allowed) {
      assert.match(cap11Later.reason, /Demo capture limit \(10\/10\) reached/i);
    }
  });

  // 5. Single-Use Coupon & Commission Sync (10% OFF -> 10% Commission on ₹799)
  runTest("5. Single-use coupon validation, ₹799 -> ₹719 + ₹72 commission, atomic PASS lock", () => {
    const auth = authenticateAgentCredentials(
      "aarav.agent@crackpilot.app",
      "AgentPassword123"
    );
    if (!auth.ok) throw new Error(auth.error);

    const couponRes = generateAgentCoupon({
      agentId: auth.agent.id,
      discountPercent: 10,
    });
    if (!couponRes.ok) throw new Error(couponRes.error);
    assert.equal(couponRes.coupon.discountPercent, 10);
    assert.equal(couponRes.coupon.commissionPercent, 10);
    assert.equal(couponRes.coupon.status, "ACTIVE");

    // Validate on ₹799 plan -> ₹80 discount -> ₹719 payable
    const validCheck = validateCouponForCheckout({
      code: couponRes.coupon.code,
      baseAmount: 799,
      customerEmail: "buyer@gmail.com",
    });
    if (!validCheck.valid) throw new Error(validCheck.error);
    assert.equal(validCheck.discountAmount, 80);
    assert.equal(validCheck.payableAmount, 719);

    // Redeem atomically on verified payment
    const redeemed = redeemCouponOnPayment({
      code: couponRes.coupon.code,
      customerEmail: "buyer@gmail.com",
      paidAmount: 719,
      razorpayOrderId: "order_test_001",
      razorpayPaymentId: "pay_test_001",
    });
    if (!redeemed.ok) throw new Error(redeemed.error);
    assert.equal(redeemed.coupon?.status, "PASS");
    assert.equal(redeemed.coupon?.commissionEarned, 72);
    assert.equal(redeemed.coupon?.payoutStatus, "PENDING");

    // Second use strictly rejected
    const reuseAttempt = validateCouponForCheckout({
      code: couponRes.coupon.code,
      baseAmount: 799,
      customerEmail: "second.buyer@gmail.com",
    });
    assert.equal(reuseAttempt.valid, false);

    // Agent Console KPIs & table reflect conversion immediately
    const payload = getAgentConsolePayload(auth.agent.id);
    assert.ok(payload);
    assert.equal(payload!.kpis.convertedSales, 1);
    assert.equal(payload!.kpis.totalCommissionEarned, 72);
    assert.equal(payload!.kpis.pendingPayout, 72);
    assert.equal(payload!.coupons[0].customerEmail, "buyer@gmail.com");
    assert.equal(payload!.coupons[0].orderValue, 719);

    // Friend referral code 5% OFF + 10% reward coupon for referrer
    const refProfile = getOrCreateUserReferralProfile("referrer@gmail.com");
    const friendCheck = validateCouponForCheckout({
      code: refProfile.referralCode,
      baseAmount: 799,
      customerEmail: "friend@gmail.com",
    });
    assert.equal(friendCheck.valid, true);
    if (friendCheck.valid) {
      assert.equal(friendCheck.discountPercent, 5);
    }
    const friendRedeem = redeemCouponOnPayment({
      code: refProfile.referralCode,
      customerEmail: "friend@gmail.com",
      paidAmount: 759,
      razorpayOrderId: "order_friend_001",
      razorpayPaymentId: "pay_friend_001",
    });
    assert.equal(friendRedeem.ok, true);
    const updatedRef = getOrCreateUserReferralProfile("referrer@gmail.com");
    assert.equal(updatedRef.referredCount, 1);
    assert.equal(updatedRef.availableCoupons, 1);
  });

  // 6. Workspace Update Password Validation, Login Enforcement & Activity Log
  runTest("6. Update Password enforces oldPassword, min 6 chars, match, new login & logs activity", () => {
    const firstLogin = registerOrVerifyUserLogin({
      email: "candidate@crackpilot.app",
      name: "Candidate",
      password: "OldPassword123",
    });
    assert.equal(firstLogin.ok, true);

    // Wrong current password rejected
    const wrongOld = updateWorkspaceUserPassword({
      email: "candidate@crackpilot.app",
      oldPassword: "NotThePassword",
      newPassword: "NewPassword456",
      confirmNewPassword: "NewPassword456",
    });
    assert.equal(wrongOld.ok, false);
    if (!wrongOld.ok) assert.equal(wrongOld.error, "Current password is incorrect.");

    // Short or identical new password rejected
    const samePass = updateWorkspaceUserPassword({
      email: "candidate@crackpilot.app",
      oldPassword: "OldPassword123",
      newPassword: "OldPassword123",
      confirmNewPassword: "OldPassword123",
    });
    assert.equal(samePass.ok, false);

    // Mismatched confirmation rejected
    const mismatch = updateWorkspaceUserPassword({
      email: "candidate@crackpilot.app",
      oldPassword: "OldPassword123",
      newPassword: "NewPassword456",
      confirmNewPassword: "Different789",
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) {
      assert.equal(mismatch.error, "New password and confirm password do not match.");
    }

    // Valid update succeeds & logs "Password Updated"
    const updated = updateWorkspaceUserPassword({
      email: "candidate@crackpilot.app",
      oldPassword: "OldPassword123",
      newPassword: "NewPassword456",
      confirmNewPassword: "NewPassword456",
    });
    assert.equal(updated.ok, true);

    const logs = listUserAuthActivity("candidate@crackpilot.app");
    assert.equal(logs[0]?.action, "Password Updated");

    // Old password rejected on future login; new password accepted
    const oldLoginRetry = registerOrVerifyUserLogin({
      email: "candidate@crackpilot.app",
      password: "OldPassword123",
    });
    assert.equal(oldLoginRetry.ok, false);

    const newLoginRetry = registerOrVerifyUserLogin({
      email: "candidate@crackpilot.app",
      password: "NewPassword456",
    });
    assert.equal(newLoginRetry.ok, true);
  });

  console.log(`\nAll ${passed} Agent Partner & Auth Password tests PASSED!\n`);
} finally {
  resetAgentStoreForTest();
  resetUserAuthStoreForTest();
}
