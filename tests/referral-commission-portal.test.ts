import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  MIN_WITHDRAWAL_INR,
  RENEWAL_COMMISSION_INR,
  computeWithdrawableBalance,
} from "../src/utils/referralCommission.ts";
import {
  adminResetEmployeePassword,
  assignReferralToEmployee,
  configureReferralPortalStoreForTest,
  createPortalEmployee,
  getAdminPortalDashboard,
  getEmployeePortalDashboard,
  loginPortalEmployee,
  processRepeatRechargeRenewal,
  processWithdrawalDecision,
  registerEligibleCrackpilotCustomer,
  requestEmployeeWithdrawal,
  resetReferralPortalStoreForTest,
  updateEmployeeBankDetails,
} from "../server/referralPortalStore.ts";

const tempPortalFile = path.join(
  os.tmpdir(),
  `crackpilot-referral-portal-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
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
  configureReferralPortalStoreForTest(tempPortalFile);
  resetReferralPortalStoreForTest();

  console.log("\nRunning Referral & Commission Management Portal Tests...");

  let emp1Id = "";
  let emp2Id = "";

  // 1. Commission Slab Accuracy Test (₹100, ₹200, ₹400, ₹500 = ₹1,200)
  runTest("1. Exact first-purchase commission slabs (30m=₹100, 2h=₹200, 30h=₹400, 40h=₹500)", () => {
    const e1 = createPortalEmployee({
      name: "Meera Sales",
      email: "meera@crackpilot.app",
      password: "StartPassword1",
    });
    if (!e1.ok) throw new Error(e1.error);
    emp1Id = e1.employee.id;

    const e2 = createPortalEmployee({
      name: "Karan Partner",
      email: "karan@crackpilot.app",
      password: "StartPassword2",
    });
    if (!e2.ok) throw new Error(e2.error);
    emp2Id = e2.employee.id;

    // Seed 4 eligible Crackpilot buyers across all 4 slabs
    registerEligibleCrackpilotCustomer({
      email: "u30min@gmail.com",
      name: "Buyer Half Hour",
      planLabel: "30 Mins",
      durationMinutes: 30,
      hasApprovedPurchase: true,
    });
    registerEligibleCrackpilotCustomer({
      email: "u2hr@gmail.com",
      name: "Buyer Two Hours",
      planLabel: "2 Hours",
      durationMinutes: 120,
      hasApprovedPurchase: true,
    });
    registerEligibleCrackpilotCustomer({
      email: "u30hr@gmail.com",
      name: "Buyer Thirty Hours",
      planLabel: "30 Hours",
      durationMinutes: 1800,
      hasApprovedPurchase: true,
    });
    registerEligibleCrackpilotCustomer({
      email: "u40hr@gmail.com",
      name: "Buyer Forty Hours",
      planLabel: "40 Hours",
      durationMinutes: 2400,
      hasApprovedPurchase: true,
    });

    const a1 = assignReferralToEmployee({ employeeId: emp1Id, customerEmail: "u30min@gmail.com" });
    if (!a1.ok) throw new Error(a1.error);
    assert.equal(a1.commissionInr, 100);

    const a2 = assignReferralToEmployee({ employeeId: emp1Id, customerEmail: "u2hr@gmail.com" });
    if (!a2.ok) throw new Error(a2.error);
    assert.equal(a2.commissionInr, 200);

    const a3 = assignReferralToEmployee({ employeeId: emp1Id, customerEmail: "u30hr@gmail.com" });
    if (!a3.ok) throw new Error(a3.error);
    assert.equal(a3.commissionInr, 400);

    const a4 = assignReferralToEmployee({ employeeId: emp1Id, customerEmail: "u40hr@gmail.com" });
    if (!a4.ok) throw new Error(a4.error);
    assert.equal(a4.commissionInr, 500);

    const dash = getEmployeePortalDashboard(emp1Id);
    assert.ok(dash);
    assert.equal(dash!.employee.firstPurchaseCommission, 1200);
    assert.equal(dash!.employee.totalCommissionEarned, 1200);
    assert.equal(dash!.employee.walletBalance, 1200);
    assert.equal(dash!.ledger.filter((l) => l.type === "CREDIT").length, 4);
  });

  // 2. Repeat Recharge ₹100 Lifetime Rule
  runTest("2. Automatic ₹100 lifetime repeat recharge commission on ANY plan", () => {
    const r1 = processRepeatRechargeRenewal({
      customerEmail: "u2hr@gmail.com",
      planLabel: "1 Hour",
      durationMinutes: 60,
    });
    assert.equal(r1.credited, true);
    assert.equal(r1.commissionInr, RENEWAL_COMMISSION_INR);

    const r2 = processRepeatRechargeRenewal({
      customerEmail: "u2hr@gmail.com",
      planLabel: "30 Hours",
      durationMinutes: 1800,
    });
    assert.equal(r2.credited, true);
    assert.equal(r2.commissionInr, RENEWAL_COMMISSION_INR);
    assert.equal(r2.referral?.renewalsCount, 2);

    const dash = getEmployeePortalDashboard(emp1Id);
    assert.ok(dash);
    assert.equal(dash!.employee.renewalCommission, 200);
    assert.equal(dash!.employee.totalCommissionEarned, 1400);
    assert.equal(dash!.employee.walletBalance, 1400);
  });

  // 3. Duplicate Assignment Prevention
  runTest("3. Duplicate assignment strictly blocked with required check failure", () => {
    const dup = assignReferralToEmployee({
      employeeId: emp2Id,
      customerEmail: "u2hr@gmail.com",
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) {
      assert.equal(dup.status, 409);
      assert.match(dup.error, /Not already assigned to another (?:agent|employee)/i);
    }
  });

  // 4. Minimum ₹1000 Withdrawal Lock, DEBIT Ledger, Rejection Refund & Approval Payout
  runTest("4. Min ₹1000 withdrawal lock, DEBIT ledger, reject refund & approve payout", () => {
    assert.equal(computeWithdrawableBalance(500).withdrawable, 0);
    assert.equal(computeWithdrawableBalance(500).locked, true);
    assert.equal(computeWithdrawableBalance(MIN_WITHDRAWAL_INR).withdrawable, 1000);
    assert.equal(computeWithdrawableBalance(MIN_WITHDRAWAL_INR).locked, false);

    const lockedAttempt = requestEmployeeWithdrawal({
      employeeId: emp2Id,
      upiId: "karan@upi",
      amount: 1000,
    });
    assert.equal(lockedAttempt.ok, false);
    if (!lockedAttempt.ok) {
      assert.equal(lockedAttempt.status, 400);
      assert.match(lockedAttempt.error, /locked below minimum limit/i);
    }

    const bankSave = updateEmployeeBankDetails({
      employeeId: emp1Id,
      bankDetails: {
        accountHolderName: "Meera Sales",
        accountNumber: "123456789012",
        ifscCode: "HDFC0001234",
        bankName: "HDFC Bank",
        upiId: "meera@okhdfcbank",
      },
    });
    assert.equal(bankSave.ok, true);

    const w1 = requestEmployeeWithdrawal({
      employeeId: emp1Id,
      upiId: "meera@okhdfcbank",
      amount: 1000,
    });
    if (!w1.ok) throw new Error(w1.error);
    assert.equal(w1.withdrawal.status, "PENDING");
    assert.equal(w1.ledgerEntry.type, "DEBIT");
    assert.equal(w1.employee.walletBalance, 400);

    const rejected = processWithdrawalDecision({
      withdrawalId: w1.withdrawal.id,
      decision: "REJECTED",
      remarks: "Incorrect UPI handle — please verify",
      adminEmail: "admin@crackpilot.app",
    });
    if (!rejected.ok) throw new Error(rejected.error);
    assert.equal(rejected.withdrawal.status, "DECLINED");
    assert.equal(rejected.withdrawal.remarks, "Incorrect UPI handle — please verify");
    assert.equal(rejected.employee.walletBalance, 1400);

    const w2 = requestEmployeeWithdrawal({
      employeeId: emp1Id,
      upiId: "meera@okhdfcbank",
      amount: 1200,
    });
    if (!w2.ok) throw new Error(w2.error);

    const approved = processWithdrawalDecision({
      withdrawalId: w2.withdrawal.id,
      decision: "APPROVED",
      remarks: "UTR 432987654321 paid via IMPS",
      adminEmail: "admin@crackpilot.app",
    });
    if (!approved.ok) throw new Error(approved.error);
    assert.equal(approved.withdrawal.status, "APPROVED");
    assert.equal(approved.employee.approvedPayouts, 1200);
    assert.equal(approved.employee.walletBalance, 200);
  });

  // 5. Admin Child-Agent Management, Password Reset & Activity Logs
  runTest("5. Admin resets employee password, plaintext is never exposed, new login works & activity logged", () => {
    const adminDashBefore = getAdminPortalDashboard();
    const empRow = adminDashBefore.employees.find((e) => e.id === emp2Id);
    assert.ok(empRow);
    assert.equal("adminVisiblePassword" in empRow!, false);

    const initialLogin = loginPortalEmployee({
      email: "karan@crackpilot.app",
      password: "StartPassword2",
    });
    assert.equal(initialLogin.ok, true);

    const reset = adminResetEmployeePassword({
      employeeId: emp2Id,
      newPassword: "ResetPassword999",
      adminEmail: "admin@crackpilot.app",
    });
    assert.equal(reset.ok, true);

    const oldLogin = loginPortalEmployee({
      email: "karan@crackpilot.app",
      password: "StartPassword2",
    });
    assert.equal(oldLogin.ok, false);

    const newLogin = loginPortalEmployee({
      email: "karan@crackpilot.app",
      password: "ResetPassword999",
    });
    assert.equal(newLogin.ok, true);

    const adminDashAfter = getAdminPortalDashboard();
    const updatedRow = adminDashAfter.employees.find((e) => e.id === emp2Id);
    assert.ok(updatedRow);
    assert.equal("adminVisiblePassword" in updatedRow!, false);
    assert.ok(
      adminDashAfter.activityLogs.some((l) => l.action === "Password Reset"),
      "Admin password reset must be recorded in activity logs"
    );
  });

  console.log(`\nAll ${passed} Referral & Commission Portal tests PASSED!\n`);
} finally {
  resetReferralPortalStoreForTest();
}
