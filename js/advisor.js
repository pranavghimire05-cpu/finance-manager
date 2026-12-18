// Local advisor engine. It answers from the live profile and timeline
// calculations in this app. It does not call any external AI service.

import {
  allocationForPotential, fmt, fmtDate, ordinal, parseAmount, pct,
} from "./finance.js";

export const QUICK_QUESTIONS = [
  "How much will I have next month?",
  "Can I afford Rs. 10,000?",
  "How much can I save or invest?",
  "What should I do on salary day?",
  "Where can I cut expenses?",
];

export function advisorOpening(p, c, t) {
  const remaining = t.people
    .filter((d) => d.remaining > 0)
    .map((d) => `${d.name || "Someone"} still remains ${fmt(d.remaining)}`)
    .join(". ");
  return [
    `You have **${fmt(p.currentCash)}** now.`,
    `Rent ${fmt(p.rent)} is due ${fmtDate(t.rent1)}, salary ${fmt(c.income)} arrives ${fmtDate(t.salary1)}.`,
    `After salary and planned repayments of ${fmt(t.plannedTotal)}, you will have **${fmt(t.balanceAfterRepay)}** before other spending.`,
    remaining ? `${remaining}.` : "Everyone you borrowed from is fully cleared in this plan.",
    `Truly usable after reserving next rent and remaining debt: **${fmt(t.trulyUsable)}**.`,
    "Ask me about affording something, saving, investing, rent, salary, or a person you owe.",
  ].join("\n");
}

function balanceAnswer(p, c, t) {
  const lines = [
    `Cash now: **${fmt(p.currentCash)}**`,
  ];
  if (t.rentBeforeSalary) {
    lines.push(`Rent on ${fmtDate(t.rent1)}: -${fmt(p.rent)}`);
    lines.push(`Left before salary: **${fmt(t.lowestBeforeSalary)}**`);
  }
  lines.push(`Salary on ${fmtDate(t.salary1)}: +${fmt(c.income)}`);
  for (const d of t.repayOrder.filter((x) => x.planned > 0)) {
    lines.push(`Repay ${d.name || "person"}: -${fmt(d.planned)}`);
  }
  lines.push(`After salary and repayments: **${fmt(t.balanceAfterRepay)}**`);
  lines.push(`Reserve next rent (${fmtDate(t.nextRentAfterSalary)}): -${fmt(p.rent)}`);
  if (t.remainingTotal > 0) {
    lines.push(`Reserve remaining people debt: -${fmt(t.remainingTotal)}`);
  }
  lines.push(`Truly usable: **${fmt(t.trulyUsable)}** before monthly living expenses of about ${fmt(t.living)}.`);
  if (t.potential > 0) {
    lines.push(`That leaves about **${fmt(t.potential)}** to save or invest.`);
  } else {
    lines.push(`Living expenses may use all of it, shortfall about **${fmt(Math.abs(t.potential))}**. Trim wants first.`);
  }
  return lines.join("\n");
}

function affordAnswer(amount, p, c, t) {
  if (!amount) return "Tell me the amount, for example: Can I afford 10k?";
  const afterUsable = t.trulyUsable - amount;
  const afterCashNow = p.currentCash - amount;
  const lines = [
    `Spending **${fmt(amount)}** leaves **${fmt(afterUsable)}** from your truly usable money.`,
  ];
  if (afterUsable < 0) {
    lines.push("That eats into next rent or money reserved for people you owe. Do not buy it yet.");
    lines.push(`Wait until after ${fmtDate(t.salary2)} salary, or reduce the amount by at least ${fmt(Math.abs(afterUsable))}.`);
  } else if (t.potential - amount < 0) {
    lines.push(`You can pay for it, but it uses your save/invest money and part of living expenses. Monthly living is about ${fmt(t.living)}.`);
    lines.push("Only do it if it is important, then cut wants this month.");
  } else {
    lines.push(`After living expenses you would still have about **${fmt(t.potential - amount)}** to save or invest.`);
    lines.push("Yes, this fits your plan.");
  }
  if (afterCashNow < p.rent && t.rentBeforeSalary) {
    lines.push(`If you spend it before rent day, cash falls to ${fmt(afterCashNow)}, below rent ${fmt(p.rent)}. Wait until salary arrives.`);
  }
  return lines.join("\n");
}

function personAnswer(person, t) {
  const lines = [
    `You borrowed **${fmt(person.borrowed)}** from ${person.name || "this person"}.`,
    `Planned payment after salary on ${fmtDate(t.salary1)}: **${fmt(person.planned)}**.`,
  ];
  if (person.remaining > 0) {
    lines.push(`Remaining after that: **${fmt(person.remaining)}**.`);
    lines.push(`Clear it after the following salary on ${fmtDate(t.salary2)}, before investing extra.`);
    lines.push("Keep that amount reserved, do not treat it as free money.");
  } else {
    lines.push("That fully clears them. No amount remains.");
  }
  return lines.join("\n");
}

function saveInvestAnswer(p, c, t) {
  const a = allocationForPotential(p, c, t);
  if (t.potential <= 0) {
    return [
      `Do not invest yet. After rent reserve, remaining people debt, and living expenses, you are short about **${fmt(Math.abs(t.potential))}**.`,
      `First clear remaining people debt ${fmt(t.remainingTotal)}, then build emergency fund.`,
      `Your largest expense is ${c.largestExpense.label} at ${fmt(c.largestExpense.amount)}. Start trimming there or in wants (${fmt(c.wants)}).`,
    ].join("\n");
  }
  const lines = [
    `You can put aside about **${fmt(t.potential)}** this cycle.`,
  ];
  if (a.emergencyAmount > 0) {
    lines.push(`Emergency fund: **${fmt(a.emergencyAmount)}** (you have ${c.emergencyMonths.toFixed(1)} months, target 3 months = ${fmt(c.emergencyTarget)}).`);
  }
  lines.push(`Invest (${p.risk}): **${fmt(a.investAmount)}**`);
  for (const s of a.investSplit) {
    lines.push(`- ${s.label}: ${fmt(s.amount)} (${pct(s.share)})`);
  }
  if (t.remainingTotal > 0) {
    lines.push(`This already reserves ${fmt(t.remainingTotal)} for remaining people debt, so do not invest that part.`);
  }
  return lines.join("\n");
}

function salaryDayAnswer(p, c, t) {
  const lines = [`On salary day, ${fmtDate(t.salary1)}, do this in order:`];
  let step = 1;
  for (const d of t.repayOrder.filter((x) => x.planned > 0)) {
    lines.push(`${step}. Repay ${d.name || "person"} ${fmt(d.planned)}${d.remaining > 0 ? `, ${fmt(d.remaining)} remains` : ", fully cleared"}.`);
    step += 1;
  }
  lines.push(`${step}. Reserve next rent ${fmt(p.rent)} for ${fmtDate(t.nextRentAfterSalary)}.`);
  step += 1;
  if (t.remainingTotal > 0) {
    lines.push(`${step}. Reserve remaining people debt ${fmt(t.remainingTotal)}.`);
    step += 1;
  }
  lines.push(`${step}. Keep living budget ${fmt(t.living)}, about ${fmt(t.living / 4)} per week.`);
  step += 1;
  if (t.potential > 0) {
    lines.push(`${step}. Move ${fmt(t.potential)} to emergency fund / investing the same day, before spending starts.`);
  } else {
    lines.push(`${step}. No investing this cycle until living expenses are trimmed.`);
  }
  return lines.join("\n");
}

export function advisorReply(input, p, c, t) {
  const q = String(input).toLowerCase();
  const amount = parseAmount(q);

  const person = t.people.find(
    (d) => d.name && q.includes(d.name.toLowerCase()),
  );
  if (person) return personAnswer(person, t);

  if (/(afford|buy|spend|purchase|phone|laptop|bike)/.test(q)) {
    return affordAnswer(amount, p, c, t);
  }
  if (/(next month|after salary|how much will i have|balance|left)/.test(q)) {
    return balanceAnswer(p, c, t);
  }
  if (/(salary day|on salary|what should i do|plan)/.test(q)) {
    return salaryDayAnswer(p, c, t);
  }
  if (/(save|invest|sip|mutual|fixed deposit|fd\b)/.test(q)) {
    return saveInvestAnswer(p, c, t);
  }
  if (/(rent)/.test(q)) {
    return [
      `Rent is **${fmt(p.rent)}** on the ${ordinal(p.rentDay)} of the month.`,
      `Next rent: **${fmtDate(t.rent1)}**. Cash after it, before salary, is about **${fmt(t.lowestBeforeSalary)}**.`,
      `After salary, reserve the following rent on ${fmtDate(t.nextRentAfterSalary)} immediately.`,
    ].join("\n");
  }
  if (/(when.*salary|salary.*when|payday)/.test(q)) {
    return `Salary **${fmt(c.income)}** arrives on the ${ordinal(p.payday)}. Next salary is **${fmtDate(t.salary1)}**, then ${fmtDate(t.salary2)}.`;
  }
  if (/(expense|budget|cut|spending|where.*money)/.test(q)) {
    const cut = Math.max(0, Math.round(c.wants * 0.3));
    return [
      `Monthly expenses total **${fmt(c.expenses)}**: rent ${fmt(p.rent)} plus living ${fmt(t.living)}.`,
      `Largest category: **${c.largestExpense.label} ${fmt(c.largestExpense.amount)}**.`,
      `Wants are ${fmt(c.wants)} (${pct(c.wantsShare)} of income). Cutting wants by 30% frees about **${fmt(cut)}** per month.`,
      `Weekly living limit that fits your plan: about **${fmt(t.living / 4)}**.`,
    ].join("\n");
  }
  if (/(debt|borrow|owe|loan|emi)/.test(q)) {
    const lines = [
      `Borrowed from people: **${fmt(t.borrowedTotal)}**. Paying after next salary: ${fmt(t.plannedTotal)}. Remaining: **${fmt(t.remainingTotal)}**.`,
    ];
    if (c.totalDebt > 0) {
      lines.push(`EMI loans: balance ${fmt(c.totalDebt)}, EMI ${fmt(c.totalEmi)} per month (${pct(c.dti)} of income). Pay highest interest first.`);
    } else {
      lines.push("No EMI loans in the app. People debt is the priority.");
    }
    return lines.join("\n");
  }
  if (/(emergency)/.test(q)) {
    return [
      `Emergency fund: **${fmt(p.emergencyFund)}**, covering ${c.emergencyMonths.toFixed(1)} months.`,
      `Target is 3 months of expenses and EMI: **${fmt(c.emergencyTarget)}**.`,
      t.potential > 0
        ? `From this cycle you can add about ${fmt(allocationForPotential(p, c, t).emergencyAmount)}.`
        : "Build it after people debt is cleared and monthly cash flow is positive.",
    ].join("\n");
  }
  if (/^(hi|hello|hey|help)\b/.test(q)) {
    return `${advisorOpening(p, c, t)}\nTry: Can I afford 10k?`;
  }
  return [
    `Current position: cash ${fmt(p.currentCash)}, after salary and repayments **${fmt(t.balanceAfterRepay)}**, truly usable **${fmt(t.trulyUsable)}**.`,
    "I can answer about your balance next month, affording an amount, a person you owe, rent, salary day, cutting expenses, emergency fund, saving, or investing.",
    "Try: Can I afford 10k?",
  ].join("\n");
}
