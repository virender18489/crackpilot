import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildQuotaSnapshot,
  checkQuotaForAction,
  configureAdminStorePathForTest,
  consumeAccountUsage,
  creditPurchasedPlan,
  findAccountByToken,
  registerRegularToken,
  resetAdminStoreForTest,
} from "../server/adminStore";
import {
  FREE_TRIAL_MAX_CAPTURES,
  FREE_TRIAL_MAX_QUESTIONS,
  FREE_TRIAL_MINUTES,
  FREE_TRIAL_REFILL_COOLDOWN_MS,
  FREE_TRIAL_SECONDS,
  configureTrialCreditsStorePathForTest,
  getOrInitUserTrialCredits,
  resetTrialCreditsStoreForTest,
  syncUserTrialCredits,
  upgradeUserCreditsToPro,
} from "../server/trialCreditsStore";
import {
  createServerRazorpayOrder,
  verifyServerRazorpayPayment,
} from "../server/workspaceDataStore";
import { normalizeFirebasePrivateKey } from "../api/_firebase";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crackpilot-trial-test-"));
const adminTestFile = path.join(tmpDir, "admin-accounts.json");
const creditsTestFile = path.join(tmpDir, "trial-credits.json");

configureAdminStorePathForTest(adminTestFile);
configureTrialCreditsStorePathForTest(creditsTestFile);

function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`PASS: ${name}`);
    })
    .catch((err) => {
      console.error(`FAIL: ${name}`);
      throw err;
    });
}

async function main() {
  try {
    await runTest(
      "1. New User Signup initializes FREE TRIAL (5 mins, 0/100 questions, 0/100 captures, nextRefillAt: null)",
      () => {
        resetAdminStoreForTest();
        resetTrialCreditsStoreForTest();

        const t0 = 1_750_000_000_000;
        const credits = getOrInitUserTrialCredits("new-candidate@example.com", {
          nowMs: t0,
        });

        assert.equal(credits.planTier, "free_trial");
        assert.equal(credits.remainingMinutes, FREE_TRIAL_MINUTES);
        assert.equal(credits.remainingSeconds, FREE_TRIAL_SECONDS);
        assert.equal(credits.usedQuestions, 0);
        assert.equal(credits.maxQuestions, FREE_TRIAL_MAX_QUESTIONS);
        assert.equal(credits.usedCaptures, 0);
        assert.equal(credits.maxCaptures, FREE_TRIAL_MAX_CAPTURES);
        assert.equal(credits.nextRefillAt, null);
        assert.equal(credits.nextRefillRemainingSeconds, 0);

        const acc = registerRegularToken({
          token: "CP-TRIAL1-000001-AAAA",
          label: "New Candidate",
          email: "new-candidate@example.com",
        });

        assert.equal(acc.planTier, "free_trial");
        assert.equal(acc.planType, "Free Trial");
        assert.equal(acc.remainingSeconds, 300);
        assert.equal(acc.promptLimit, 100);
        assert.equal(acc.captureLimit, 100);
        assert.equal(acc.nextRefillAt, null);
      }
    );

    await runTest(
      "2. Demo Quota Enforcement blocks 101st question, 101st capture, and 5-min exhaustion & starts 15-min cooldown",
      () => {
        resetAdminStoreForTest();
        resetTrialCreditsStoreForTest();

        const t0 = 1_750_000_000_000;

        // 2A: Question quota (100 allowed, 101st blocked, nextRefillAt = t0 + 15m)
        const qTok = "CP-QUEST1-000002-BBBB";
        registerRegularToken({
          token: qTok,
          label: "Question Tester",
          email: "q-tester@example.com",
        });

        for (let i = 1; i <= FREE_TRIAL_MAX_QUESTIONS; i++) {
          const check = checkQuotaForAction(qTok, "answer", t0);
          assert.equal(check.allowed, true, `Question #${i} should be allowed`);
          const snap = consumeAccountUsage(qTok, { addPrompts: 1 }, t0);
          assert.ok(snap);
          assert.equal(snap.promptsUsed, i);
          assert.equal(snap.capturesUsed, 0);
        }

        const blockedQ = checkQuotaForAction(qTok, "answer", t0);
        assert.equal(blockedQ.allowed, false, "101st question must be blocked");
        assert.ok(blockedQ.quota);
        assert.equal(blockedQ.quota.nextRefillAt, t0 + FREE_TRIAL_REFILL_COOLDOWN_MS);
        assert.match(blockedQ.reason, /Free 5-Min Demo Complete/i);

        // 2B: Capture quota (100 allowed independently of prompts, 101st blocked, nextRefillAt = t0 + 15m)
        const cTok = "CP-CAPTR1-000003-CCCC";
        registerRegularToken({
          token: cTok,
          label: "Capture Tester",
          email: "c-tester@example.com",
        });

        for (let i = 1; i <= FREE_TRIAL_MAX_CAPTURES; i++) {
          const check = checkQuotaForAction(cTok, "capture", t0);
          assert.equal(check.allowed, true, `Capture #${i} should be allowed`);
          const snap = consumeAccountUsage(cTok, { addCaptures: 1 }, t0);
          assert.ok(snap);
          assert.equal(snap.capturesUsed, i);
          assert.equal(snap.promptsUsed, 0, "Captures must not increment prompts");
        }

        const blockedC = checkQuotaForAction(cTok, "capture", t0);
        assert.equal(blockedC.allowed, false, "101st capture must be blocked");
        assert.ok(blockedC.quota);
        assert.equal(blockedC.quota.nextRefillAt, t0 + FREE_TRIAL_REFILL_COOLDOWN_MS);

        // 2C: 5-minute time exhaustion (300s elapsed -> 0 remaining, cooldown = +15m)
        const tTok = "CP-TIMER1-000004-DDDD";
        registerRegularToken({
          token: tTok,
          label: "Timer Tester",
          email: "t-tester@example.com",
        });
        const exhaustedSnap = consumeAccountUsage(
          tTok,
          { elapsedSeconds: 300 },
          t0
        );
        assert.ok(exhaustedSnap);
        assert.equal(exhaustedSnap.remainingSeconds, 0);
        assert.equal(exhaustedSnap.nextRefillAt, t0 + FREE_TRIAL_REFILL_COOLDOWN_MS);
        assert.ok(exhaustedSnap.blockedReason);
      }
    );

    await runTest(
      "3. 15-Minute Auto-Refill restores 5 mins, 0/5 questions, 0/5 captures after +900,000 ms",
      () => {
        resetAdminStoreForTest();
        resetTrialCreditsStoreForTest();

        const t0 = 1_750_000_000_000;
        const tok = "CP-REFIL1-000005-EEEE";
        registerRegularToken({
          token: tok,
          label: "Refill Tester",
          email: "refill@example.com",
        });

        consumeAccountUsage(tok, { elapsedSeconds: 300, addPrompts: 100, addCaptures: 100 }, t0);

        // At +14 minutes: still in cooldown (~60s remaining)
        const t14 = t0 + 14 * 60 * 1000;
        const blockedAt14 = checkQuotaForAction(tok, "answer", t14);
        assert.equal(blockedAt14.allowed, false);
        assert.ok(blockedAt14.quota);
        assert.equal(blockedAt14.quota.nextRefillRemainingSeconds, 60);

        // At +15 minutes (+900,000 ms): auto-refills cleanly
        const t15 = t0 + FREE_TRIAL_REFILL_COOLDOWN_MS;
        const refilledAcc = findAccountByToken(tok, t15);
        assert.ok(refilledAcc);
        const refilledSnap = buildQuotaSnapshot(refilledAcc, t15);
        assert.equal(refilledSnap.planTier, "free_trial");
        assert.equal(refilledSnap.remainingSeconds, 300);
        assert.equal(refilledSnap.remainingMinutes, 5);
        assert.equal(refilledSnap.promptsUsed, 0);
        assert.equal(refilledSnap.promptLimit, 100);
        assert.equal(refilledSnap.capturesUsed, 0);
        assert.equal(refilledSnap.captureLimit, 100);
        assert.equal(refilledSnap.nextRefillAt, null);
        assert.equal(refilledSnap.blockedReason, null);

        const allowedAt15 = checkQuotaForAction(tok, "answer", t15);
        assert.equal(allowedAt15.allowed, true);

        // Also verify standalone user-level credit store refill
        const userRec = getOrInitUserTrialCredits("refill@example.com", {
          nowMs: t15,
        });
        syncUserTrialCredits(userRec, t15);
        assert.equal(userRec.remainingMinutes, 5);
        assert.equal(userRec.usedQuestions, 0);
        assert.equal(userRec.usedCaptures, 0);
        assert.equal(userRec.nextRefillAt, null);
      }
    );

    await runTest(
      "4. Paid Plan Upgrade (1 Hour ₹799 Razorpay verification) upgrades to PRO PLAN with 60+ mins, 20+ captures, nextRefillAt: null",
      async () => {
        resetAdminStoreForTest();
        resetTrialCreditsStoreForTest();

        const t0 = 1_750_000_000_000;
        const email = "pro-buyer@example.com";
        const tok = "CP-UPGRD1-000006-FFFF";

        getOrInitUserTrialCredits(email, { nowMs: t0 });
        registerRegularToken({
          token: tok,
          label: "Pro Buyer",
          email,
        });

        // Exhaust free trial first so cooldown is active
        consumeAccountUsage(tok, { elapsedSeconds: 300, addPrompts: 5, addCaptures: 5 }, t0);
        const exhausted = findAccountByToken(tok, t0);
        assert.ok(exhausted?.nextRefillAt);

        // Create and verify a 1 Hour (stepIndex: 1, INR ₹799) Razorpay order
        const created = await createServerRazorpayOrder({
          stepIndex: 1,
          currency: "INR",
          token: tok,
          email,
        });
        assert.equal(created.order.durationMinutes, 60);
        assert.ok(
          created.order.captureQuota >= 20,
          "1 Hour pack must grant 20+ captures"
        );
        assert.ok(created.testPaymentHint);

        const verified = verifyServerRazorpayPayment({
          razorpay_order_id: created.order.orderId,
          razorpay_payment_id: created.testPaymentHint.paymentId,
          razorpay_signature: created.testPaymentHint.signature,
          token: tok,
          email,
        });
        assert.equal(verified.ok, true);

        const upgradedAccount = creditPurchasedPlan({
          token: tok,
          minutes: created.order.durationMinutes,
          captures: created.order.captureQuota,
          email,
        });
        const upgradedCredits = upgradeUserCreditsToPro({
          email,
          addMinutes: created.order.durationMinutes,
          addCaptures: created.order.captureQuota,
          nowMs: t0,
        });

        assert.equal(upgradedAccount.planTier, "pro");
        assert.equal(upgradedAccount.planType, "Pro Plan");
        assert.equal(upgradedAccount.paymentStatus, "Paid");
        assert.ok(upgradedAccount.remainingSeconds >= 60 * 60);
        assert.ok(upgradedAccount.captureLimit >= 20);
        assert.equal(upgradedAccount.nextRefillAt, null);

        assert.equal(upgradedCredits.planTier, "pro");
        assert.ok(upgradedCredits.remainingMinutes >= 60);
        assert.ok(upgradedCredits.maxCaptures >= 20);
        assert.equal(upgradedCredits.nextRefillAt, null);

        // Pro user must never be downgraded or capped back to 5 free-trial mins on future reads
        const laterRead = getOrInitUserTrialCredits(email, {
          nowMs: t0 + 2 * 60 * 60 * 1000,
        });
        assert.equal(laterRead.planTier, "pro");
        assert.ok(laterRead.remainingMinutes >= 60);
        assert.equal(laterRead.nextRefillAt, null);
      }
    );

    await runTest(
      "5. Case-insensitive trimmed token lookup & hardened Firebase private key normalization",
      () => {
        resetAdminStoreForTest();
        const tok = "CP-CASE01-ABCDEF-1234";
        registerRegularToken({
          token: tok,
          label: "Case Test",
          email: "case@example.com",
        });

        const lowerLookup = findAccountByToken(`  ${tok.toLowerCase()}  `);
        assert.ok(lowerLookup, "Lowercase trimmed token should resolve");
        assert.equal(lowerLookup.token, tok);

        const afterUse = consumeAccountUsage(tok.toLowerCase(), { addPrompts: 2 });
        assert.ok(afterUse);
        assert.equal(afterUse.promptsUsed, 2);

        // Firebase private key normalization tests
        const { privateKey } = crypto.generateKeyPairSync("rsa", {
          modulusLength: 2048,
        });
        const validPem = privateKey
          .export({ type: "pkcs8", format: "pem" })
          .toString();

        // Escaped \n inside double quotes
        const escapedQuoted = `"${validPem.replace(/\n/g, "\\n")}"`;
        const norm1 = normalizeFirebasePrivateKey(escapedQuoted);
        assert.ok(norm1.startsWith("-----BEGIN PRIVATE KEY-----"));
        assert.doesNotThrow(() => crypto.createPrivateKey(norm1));

        // Base64-encoded PEM
        const b64Pem = Buffer.from(validPem, "utf8").toString("base64");
        const norm2 = normalizeFirebasePrivateKey(b64Pem);
        assert.ok(norm2.startsWith("-----BEGIN PRIVATE KEY-----"));
        assert.doesNotThrow(() => crypto.createPrivateKey(norm2));

        // Full service account JSON pasted into FIREBASE_PRIVATE_KEY
        const jsonSa = JSON.stringify({ private_key: validPem });
        const norm3 = normalizeFirebasePrivateKey(jsonSa);
        assert.ok(norm3.startsWith("-----BEGIN PRIVATE KEY-----"));

        // Invalid / malformed / placeholder values MUST return "" and NEVER throw
        assert.equal(normalizeFirebasePrivateKey(""), "");
        assert.equal(normalizeFirebasePrivateKey("your-private-key-here"), "");
        assert.equal(
          normalizeFirebasePrivateKey("-----BEGIN PRIVATE KEY-----\nBROKEN!!!\n-----END PRIVATE KEY-----"),
          ""
        );
      }
    );

    console.log("\nALL 5 FREE TRIAL, TOKEN SYNC & FIREBASE KEY TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void main();
