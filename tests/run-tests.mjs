// run-tests.mjs - unit tests for EscrowPilot. Plain Node, no dependencies.
// Run: node tests/run-tests.mjs   (exits non-zero on any failure)

import { TRANSITIONS, DEAL_STATES, transition, Ledger, assertConserved } from '../app/js/vault.js';
import { verify } from '../app/js/verifier.js';
import {
  createDealFromTemplate,
  createDealFromBrief,
  parseBrief,
  listTemplates,
} from '../app/js/dealAgent.js';
import { buildSeedDeals } from '../app/js/seed.js';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

function eq(a, b) {
  return a === b;
}

// ---------------------------------------------------------------- (a) state machine
console.log('\n-- State machine --');
for (const [from, targets] of Object.entries(TRANSITIONS)) {
  for (const to of targets) {
    const deal = { state: from };
    const r = transition(deal, to, 'tester');
    check(`legal ${from} -> ${to} accepted`, r.ok === true && deal.state === to, r.reason);
  }
}
const illegalCases = [
  ['CREATED', 'RELEASED'],
  ['CREATED', 'IN_PROGRESS'],
  ['CREATED', 'VERIFIED'],
  ['RELEASED', 'FUNDED'],
  ['RELEASED', 'DISPUTED'],
  ['REFUNDED', 'IN_PROGRESS'],
  ['REFUNDED', 'FUNDED'],
  ['FUNDED', 'RELEASED'],
  ['DELIVERED', 'RELEASED'],
  ['IN_PROGRESS', 'VERIFIED'],
];
for (const [from, to] of illegalCases) {
  const deal = { state: from };
  const r = transition(deal, to, 'tester');
  check(
    `illegal ${from} -> ${to} rejected with reason`,
    r.ok === false && typeof r.reason === 'string' && r.reason.length > 0 && deal.state === from,
    r.reason
  );
}
check('all documented states appear in the transition table',
  DEAL_STATES.every((s) => Object.prototype.hasOwnProperty.call(TRANSITIONS, s)));
check('terminal states have no outgoing transitions',
  TRANSITIONS.RELEASED.length === 0 && TRANSITIONS.REFUNDED.length === 0);

// ---------------------------------------------------------------- (b) ledger math
console.log('\n-- Ledger math --');
{
  const ledger = new Ledger(10000);
  check('ledger starts with everything available to the buyer',
    eq(ledger.balances.buyerAvailable, 10000) && eq(ledger.balances.escrowHeld, 0) && eq(ledger.balances.sellerEarned, 0));
  check('fund moves exact cents buyer -> escrow',
    ledger.fund(10000).ok && eq(ledger.balances.buyerAvailable, 0) && eq(ledger.balances.escrowHeld, 10000));
  check('release moves exact cents escrow -> seller',
    ledger.release(4000).ok && eq(ledger.balances.escrowHeld, 6000) && eq(ledger.balances.sellerEarned, 4000));
  check('total conserved after fund + release', assertConserved(ledger) === true);
  check('over-release is refused and moves nothing',
    ledger.release(6001).ok === false && eq(ledger.balances.escrowHeld, 6000));
}
{
  const ledger = new Ledger(5000);
  ledger.fund(5000);
  check('refund moves exact cents escrow -> buyer',
    ledger.refund(2000).ok && eq(ledger.balances.escrowHeld, 3000) && eq(ledger.balances.buyerAvailable, 2000));
  check('total conserved after refund', assertConserved(ledger) === true);
}
{
  const ledger = new Ledger(9999); // odd total to exercise the cent remainder
  ledger.fund(9999);
  const r = ledger.split(9999);
  check('split divides 50/50 and conserves odd cents',
    r.ok && eq(r.sellerShare, 4999) && eq(r.buyerShare, 5000) &&
    eq(ledger.balances.sellerEarned, 4999) && eq(ledger.balances.buyerAvailable, 5000) &&
    eq(ledger.balances.escrowHeld, 0) && assertConserved(ledger) === true,
    JSON.stringify(r));
}
{
  const ledger = new Ledger(12000);
  ledger.fund(7000);
  ledger.release(3000);
  ledger.refund(1000);
  ledger.split(3000);
  const sum = ledger.balances.buyerAvailable + ledger.balances.escrowHeld + ledger.balances.sellerEarned;
  check('mixed operations conserve the total', eq(sum, 12000), `sum=${sum}`);
  check('mixed operations land on exact balances',
    eq(ledger.balances.buyerAvailable, 5000 + 1000 + 1500) &&
    eq(ledger.balances.escrowHeld, 0) &&
    eq(ledger.balances.sellerEarned, 3000 + 1500),
    JSON.stringify(ledger.balances));
}

// ---------------------------------------------------------------- (c) verifier
console.log('\n-- Verifier --');
const seedDeals = buildSeedDeals();
const happy = seedDeals.find((s) => s.key === 'happy').deal;
const dispute = seedDeals.find((s) => s.key === 'dispute').deal;
{
  const deliverable = { ...happy.demoDeliverables.m1, submittedAtISO: happy.createdAtISO };
  const report = verify(happy.milestones[0], deliverable, happy);
  check('seeded passing deliverable passes overall', report.pass === true);
  check('seeded passing deliverable passes every check',
    report.checks.length === happy.milestones[0].criteria.length && report.checks.every((c) => c.pass),
    JSON.stringify(report.checks.map((c) => c.reason)));
  check('every check carries a plain-language reason',
    report.checks.every((c) => typeof c.reason === 'string' && c.reason.length > 10));
}
{
  const deliverable = { ...happy.demoDeliverables.m2, submittedAtISO: happy.createdAtISO };
  const report = verify(happy.milestones[1], deliverable, happy);
  check('seeded passing deliverable for milestone 2 also passes', report.pass === true,
    JSON.stringify(report.checks.map((c) => c.reason)));
}
{
  const deliverable = { ...dispute.demoDeliverables.m1, submittedAtISO: dispute.createdAtISO };
  const report = verify(dispute.milestones[0], deliverable, dispute);
  check('seeded failing deliverable fails overall', report.pass === false);
  check('seeded failing deliverable has exactly 3 checks, all failing',
    report.checks.length === 3 && report.checks.every((c) => !c.pass),
    JSON.stringify(report.checks.map((c) => `${c.criterion.type}: ${c.pass}`)));
  const byType = Object.fromEntries(report.checks.map((c) => [c.criterion.type, c]));
  check('failing checks are fileTypes, requiredKeywords and minWords',
    Boolean(byType.fileTypes) && Boolean(byType.requiredKeywords) && Boolean(byType.minWords));
  check('fileTypes reason names the actual and promised types',
    byType.fileTypes.reason.includes('.jpg') && byType.fileTypes.reason.includes('svg') && byType.fileTypes.reason.includes('png'),
    byType.fileTypes.reason);
  check('keyword reason names the missing keyword',
    byType.requiredKeywords.reason.toLowerCase().includes('evergreen'), byType.requiredKeywords.reason);
  check('minWords reason states the measured count',
    byType.minWords.reason.includes('6') && byType.minWords.reason.includes('50'), byType.minWords.reason);
}
{
  // A deliverable that passes file type and keywords but is too short
  // must fail exactly the minWords check.
  const deliverable = {
    text: 'evergreen mark, first draft notes',
    fileName: 'mark.svg',
    fileSizeBytes: 100,
    submittedAtISO: dispute.createdAtISO,
  };
  const report = verify(dispute.milestones[0], deliverable, dispute);
  const failedTypes = report.checks.filter((c) => !c.pass).map((c) => c.criterion.type);
  check('near-miss deliverable fails exactly the minWords check',
    failedTypes.length === 1 && failedTypes[0] === 'minWords', JSON.stringify(failedTypes));
}

// ---------------------------------------------------------------- (d) deal agent
console.log('\n-- Deal agent --');
for (const t of listTemplates()) {
  const deal = createDealFromTemplate(t.id, { totalCents: 10001 }); // odd cents on purpose
  const sum = deal.milestones.reduce((a, m) => a + m.amountCents, 0);
  check(`template ${t.id}: milestone amounts sum to the deal total`,
    eq(sum, 10001), `sum=${sum}`);
  check(`template ${t.id}: every milestone has criteria and starts PENDING`,
    deal.milestones.every((m) => m.criteria.length > 0 && m.status === 'PENDING'));
}
{
  const parsed = parseBrief('Please write my article, budget is $1,250 and I need it in 10 days.');
  check('free-form parse extracts the price', eq(parsed.priceCents, 125000), JSON.stringify(parsed));
  check('free-form parse extracts the deadline in days', eq(parsed.deadlineDays, 10), JSON.stringify(parsed));
  const parsedWeeks = parseBrief('Landing page needed within 2 weeks, paying $900');
  check('free-form parse converts weeks to days', eq(parsedWeeks.deadlineDays, 14), JSON.stringify(parsedWeeks));
  check('free-form parse extracts a whole-dollar price', eq(parsedWeeks.priceCents, 90000), JSON.stringify(parsedWeeks));
  const empty = parseBrief('just some words with no numbers');
  check('free-form parse returns nulls when nothing is stated',
    empty.priceCents === null && empty.deadlineDays === null);
}
{
  const deal = createDealFromBrief('I need a landing page for my shop, $600, done in 14 days', {});
  check('brief deal uses the parsed price', eq(deal.totalCents, 60000));
  check('brief deal uses the parsed deadline', eq(deal.deadlineDays, 14));
  check('brief deal matches the landing-page template', eq(deal.templateId, 'landing-page'));
  const sum = deal.milestones.reduce((a, m) => a + m.amountCents, 0);
  check('brief deal milestones sum to the total', eq(sum, deal.totalCents));
}
{
  const deal = createDealFromBrief('Help with a thing please', { totalDollars: 250, deadlineDays: 9 });
  check('brief falls back to form values when the text states none',
    eq(deal.totalCents, 25000) && eq(deal.deadlineDays, 9),
    `total=${deal.totalCents} deadline=${deal.deadlineDays}`);
}

// ---------------------------------------------------------------- summary
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
if (failures.length) {
  console.log(`Failing: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('ALL TESTS PASSED');
