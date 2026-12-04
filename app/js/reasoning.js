// reasoning.js - turns the agents' real intermediate values into
// short natural-language explanations: the decision record a judge
// reads in the "Agent activity" feed.
//
// Every sentence here is built from numbers the system actually
// computed: milestone amounts and percentages from the deal, the
// verifier's measuredValue vs requiredValue per check, the arbiter's
// failure counts, deadline outcome and resolution shares. Nothing is
// invented and nothing here is language-model output - it is a
// renderer over the same deterministic values the rest of the app
// runs on. Checks from older persisted reports (which predate the
// measuredValue fields) fall back to the verifier's own reason text.

function money(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

function termPhrase(kind, value) {
  if (kind === 'deadlineDays') return value === 1 ? '1 day' : `${value} days`;
  if (kind === 'revisions') {
    return value === 1 ? '1 revision round' : `${value} revision rounds`;
  }
  return `${value}`;
}

// Why the deal agent split the money the way it did: one line per
// milestone with its real amount and percentage, plus a closing line
// about where the weight of the money sits.
export function explainMilestoneSplit(deal) {
  const total = deal.totalCents || 0;
  const milestones = deal.milestones || [];
  const lines = [
    `Deal Agent split ${money(total)} across ${milestones.length} milestones using the ${deal.templateId} template's percentage split.`,
  ];
  let largest = null;
  for (const m of milestones) {
    const pct = total > 0 ? Math.round((m.amountCents / total) * 100) : 0;
    lines.push(`"${m.title}" carries ${money(m.amountCents)} (${pct}% of the deal).`);
    if (!largest || m.amountCents > largest.amountCents) largest = m;
  }
  if (largest && milestones.length > 1) {
    const pct = total > 0 ? Math.round((largest.amountCents / total) * 100) : 0;
    if (largest === milestones[milestones.length - 1]) {
      lines.push(
        `The largest share (${pct}%) sits on the final milestone "${largest.title}", so most of the money moves only when the full job lands.`
      );
    } else if (largest === milestones[0]) {
      lines.push(
        `The largest share (${pct}%) sits on the first milestone "${largest.title}", so the seller is funded to start; the rest moves only as later milestones pass.`
      );
    } else {
      lines.push(`The largest share (${pct}%) sits mid-job on "${largest.title}".`);
    }
  }
  lines.push('Each share is released only when that milestone\'s own criteria pass.');
  return lines;
}

// One check, explained from its measured and required values.
export function explainCheck(check) {
  if (!check || check.measuredValue === undefined) {
    return check ? String(check.reason || '') : '';
  }
  const criterion = check.criterion || {};
  const m = check.measuredValue;
  const r = check.requiredValue;
  switch (criterion.type) {
    case 'minWords': {
      const tail = check.pass
        ? `, so it passes with ${m - r} to spare.`
        : `, so it is ${r - m} short.`;
      return `Word count: the deliverable has ${m} words; the criterion requires at least ${r}${tail}`;
    }
    case 'minSections': {
      const tail = check.pass
        ? `, so it passes with ${m - r} to spare.`
        : `, so it is ${r - m} short.`;
      return `Sections: the deliverable has ${m}; the criterion requires at least ${r}${tail}`;
    }
    case 'deadlineDays': {
      if (m === null) return `Deadline: ${check.reason}`;
      const tail = check.pass ? ', inside the deadline.' : ', past the deadline.';
      return `Deadline: the deliverable arrived ${m} day(s) after the deal started; the limit was ${r} day(s)${tail}`;
    }
    case 'fileTypes':
      return check.pass
        ? `File type: the deliverable is ${m}, one of the promised types (${r}).`
        : `File type: the deliverable is ${m}, but the deal promised one of: ${r}.`;
    case 'requiredKeywords': {
      const modeText = criterion.mode === 'any' ? 'at least one of' : 'all of';
      const tail = check.pass ? '.' : ', so the check fails.';
      return `Keywords: the text mentions ${m}; the criterion asked for ${modeText}: ${r}${tail}`;
    }
    default:
      return String(check.reason || '');
  }
}

// A whole verifier report, explained: the tally, then one line per
// check with its measured vs required values.
export function explainVerifierReport(report, milestoneTitle) {
  if (!report || !Array.isArray(report.checks)) return [];
  const failed = report.checks.filter((c) => !c.pass).length;
  const lines = [
    `Verifier ran ${report.checks.length} checks on "${milestoneTitle}": ` +
      `${report.checks.length - failed} passed, ${failed} failed, verdict ${report.pass ? 'PASS' : 'FAIL'}.`,
  ];
  for (const check of report.checks) lines.push(explainCheck(check));
  return lines;
}

// The evidence behind an arbiter's position on one milestone: how
// many checks failed, whether the deadline held, what was at stake,
// and the resolution once one exists.
export function explainArbiter(deal, milestone) {
  const lines = [];
  const amount = money(milestone.amountCents);
  const report = milestone.verifierReport;
  if (report) {
    const failedChecks = report.checks.filter((c) => !c.pass);
    lines.push(
      `Arbiter weighed the evidence on "${milestone.title}" (${amount} at stake): ` +
        `${failedChecks.length} of ${report.checks.length} verifier checks failed.`
    );
    if (failedChecks.length) {
      lines.push(
        `Failed checks: ${failedChecks.map((c) => c.criterion.type).join(', ')}.`
      );
    }
    const deadline = report.checks.find((c) => c.criterion.type === 'deadlineDays');
    if (deadline) {
      lines.push(
        deadline.pass
          ? 'The deadline check passed: the delivery was inside the agreed window.'
          : 'The deadline check failed: the delivery was late.'
      );
    } else {
      lines.push('No deadline criterion applied to this milestone.');
    }
  } else {
    lines.push(
      `Arbiter weighed the evidence on "${milestone.title}" (${amount} at stake): ` +
        'no verifier report exists, so the evidence pack rests on the deal terms and the event log.'
    );
  }
  const res = milestone.resolution;
  if (res) {
    if (res.choice === 'release') {
      lines.push(`Resolution: release. The full ${amount} went to the seller.`);
    } else if (res.choice === 'refund') {
      lines.push(`Resolution: refund. The full ${amount} went back to the buyer.`);
    } else {
      lines.push(
        `Resolution: split. ${money(res.sellerShareCents)} went to the seller and ${money(res.buyerShareCents)} back to the buyer.`
      );
    }
  } else if (milestone.status === 'DISPUTED') {
    lines.push('The deal is frozen until the arbiter resolves this dispute.');
  }
  return lines;
}

// The full decision record for one deal, as { agent, text } entries
// in lifecycle order: deal agent, negotiation, verifier, arbiter.
export function agentActivityForDeal(deal) {
  const entries = [];
  for (const text of explainMilestoneSplit(deal)) {
    entries.push({ agent: 'Deal Agent', text });
  }
  if (deal.negotiation) {
    const n = deal.negotiation;
    entries.push({
      agent: 'Negotiation',
      text:
        `Buyer and seller agents negotiated for ${n.rounds} round(s) and agreed ` +
        `${money(n.agreedPriceCents)} with ${termPhrase(n.termKind, n.termValue)}, ` +
        `between the seller's floor of ${money(n.floorCents)} and the buyer's ceiling of ${money(n.ceilingCents)}.`,
    });
  }
  for (const milestone of deal.milestones || []) {
    if (milestone.verifierReport) {
      for (const text of explainVerifierReport(milestone.verifierReport, milestone.title)) {
        entries.push({ agent: 'Verifier', text });
      }
    }
  }
  for (const milestone of deal.milestones || []) {
    if (milestone.status === 'DISPUTED' || milestone.resolution || milestone.dispute) {
      for (const text of explainArbiter(deal, milestone)) {
        entries.push({ agent: 'Arbiter', text });
      }
    }
  }
  return entries;
}
