import assert from "node:assert/strict";
import {
  SAMPLE_PROFILE, calcProfile, computeTimeline, parseAmount,
  sanitizeProfile, simulateLoans,
} from "../js/finance.js";
import { advisorReply } from "../js/advisor.js";

// Fixed date: 18 Dec 2026. Rent on 20th, salary on 5th.
const today = new Date(2026, 11, 18);
const p = sanitizeProfile(SAMPLE_PROFILE);
const c = calcProfile(p);
const t = computeTimeline(p, today);

assert.equal(t.rent1.getDate(), 20);
assert.equal(t.salary1.getFullYear(), 2027);
assert.equal(t.salary1.getMonth(), 0);
assert.equal(t.salary1.getDate(), 5);
assert.equal(t.lowestBeforeSalary, 25000);       // 40,000 - 15,000 rent
assert.equal(t.balanceAfterSalary, 115000);      // 25,000 + 90,000 salary
assert.equal(t.balanceAfterRepay, 65000);        // -20,000 -10,000 -20,000
assert.equal(t.remainingTotal, 10000);           // Bikash remainder
assert.equal(t.trulyUsable, 40000);              // 65,000 -15,000 rent -10,000 debt
assert.equal(t.living, 29500);
assert.equal(t.potential, 10500);
assert.equal(c.income, 90000);
assert.equal(c.expenses, 44500);

assert.equal(parseAmount("Can I afford 10k?"), 10000);
assert.equal(parseAmount("spend Rs. 5,000 now"), 5000);
assert.equal(parseAmount("1.5 lakh"), 150000);
assert.equal(parseAmount("no amount here"), null);

// Planned repayment can never exceed borrowed amount.
const clamped = sanitizeProfile({
  peopleDebts: [{ id: "x", name: "Test", borrowed: 10000, planned: 99999 }],
});
assert.equal(clamped.peopleDebts[0].planned, 10000);

// Advisor answers use the same numbers.
assert.match(advisorReply("How much will I have next month?", p, c, t), /65,000/);
assert.match(advisorReply("Can I afford 10k?", p, c, t), /30,000/);
assert.match(advisorReply("When should I clear Bikash?", p, c, t), /10,000/);

// EMI simulation clears a normal loan.
const sim = simulateLoans(
  [{ id: "l1", name: "Bike", balance: 100000, rate: 12, emi: 5000 }],
  0,
  today,
);
assert.equal(sim.cleared, true);
assert.ok(sim.months > 20 && sim.months < 30);
assert.ok(sim.totalInterest > 0);

console.log("All finance tests passed.");
