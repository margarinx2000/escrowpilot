// e2e.mjs - end-to-end trace driving the real Orchestrator (no mocks).
// Run: node tests/e2e.mjs   (exits non-zero on any failed assertion)
//
// Path 1 (happy): seeded landing-page deal, creation -> funded -> work ->
// deliver -> verify -> release for both milestones -> RELEASED, with the
// final balances asserted to the cent.
// Path 2 (dispute): seeded logo deal, failing delivery -> dispute ->
// arbiter 50/50 split on milestone 1, with balances asserted.

import { Store } from '../app/js/store.js';
import { Orchestrator } from '../app/js/orchestrator.js';
import { buildSeedDeals, loadSeedDeals } from '../app/js/seed.js';

let failed = 0;
function assert(label, condition, detail) {
  console.log(`${condition ? '  ok' : '  ASSERT FAILED'}  ${label}${detail ? ` (${detail})` : ''}`);
  if (!condition) failed += 1;
}
function balancesLine(orch, deal) {
  const b = orch.getBalances(deal.id);
  return `buyer $${(b.buyerAvailable / 100).toFixed(2)} | escrow $${(b.escrowHeld / 100).toFixed(2)} | seller $${(b.sellerEarned / 100).toFixed(2)}`;
}
function freshOrchestrator() {
  return new Orchestrator({ store: new Store({ autoload: false }) });
}

// ---------------------------------------------------------------- happy path
console.log('\n=== Happy path: landing page for Kopi Senja ($600) ===');
{
  const orch = freshOrchestrator();
  const deals = loadSeedDeals(orch);
  const deal = deals.find((d) => d.templateId === 'landing-page');
  console.log(`created deal ${deal.id} "${deal.title}" state=${deal.state}`);
  console.log(`  balances: ${balancesLine(orch, deal)}`);
  assert('deal starts CREATED', deal.state === 'CREATED');
  assert('demo deal was negotiated before it was created',
    Boolean(deal.negotiation) && deal.negotiation.agreedPriceCents === 60000,
    deal.negotiation ? `agreed ${deal.negotiation.agreedPriceCents}` : 'no negotiation record');
  assert('negotiation moved the deadline term (14 draft days -> 15 agreed days)',
    deal.negotiation.termValue === 15 && deal.deadlineDays === 15,
    `term=${deal.negotiation.termValue} deadline=${deal.deadlineDays}`);
  console.log('  negotiation transcript:');
  for (const e of deal.negotiation.transcript) console.log(`    ${e.side} ${e.kind}: ${e.reason}`);
  assert('buyer starts with the full $600', orch.getBalances(deal.id).buyerAvailable === 60000);

  let r = orch.fundDeal(deal.id, 'buyer');
  console.log(`fund -> ok=${r.ok} state=${deal.state}; balances: ${balancesLine(orch, deal)}`);
  assert('funding moves the deal to FUNDED', r.ok && deal.state === 'FUNDED');
  assert('escrow holds the full $600 after funding', orch.getBalances(deal.id).escrowHeld === 60000);

  r = orch.startWork(deal.id, 'seller');
  console.log(`start work -> ok=${r.ok} state=${deal.state}`);
  assert('work starts', r.ok && deal.state === 'IN_PROGRESS');

  for (const milestone of deal.milestones) {
    const sub = orch.submitDeliverable(deal.id, milestone.id, deal.demoDeliverables[milestone.id], 'seller');
    console.log(`submit "${milestone.title}" -> pass=${sub.report && sub.report.pass} state=${deal.state}`);
    for (const c of sub.report.checks) console.log(`    ${c.pass ? 'PASS' : 'FAIL'}  ${c.reason}`);
    assert(`milestone "${milestone.title}" verifies`, sub.ok && sub.report.pass === true && deal.state === 'VERIFIED');
    const rel = orch.releaseMilestone(deal.id, milestone.id, 'buyer');
    console.log(`release "${milestone.title}" -> ok=${rel.ok} state=${deal.state}; balances: ${balancesLine(orch, deal)}`);
    assert(`milestone "${milestone.title}" releases`, rel.ok && milestone.status === 'RELEASED');
  }

  const b = orch.getBalances(deal.id);
  assert('deal ends RELEASED', deal.state === 'RELEASED');
  assert('final balances: buyer $0, escrow $0, seller $600',
    b.buyerAvailable === 0 && b.escrowHeld === 0 && b.sellerEarned === 60000,
    JSON.stringify(b));
  const events = orch.getEvents(deal.id);
  console.log(`event log for this deal: ${events.length} events`);
  assert('every lifecycle step was logged', events.length >= 9, `${events.length} events`);
  const negEvents = events.filter(
    (e) => e.type === 'negotiation_offer' || e.type === 'negotiation_agreed'
  );
  assert('the negotiation is in the deal timeline (5 offers + 1 agreement)',
    negEvents.length === 6, `${negEvents.length} negotiation events`);
  assert('the negotiation precedes deal creation in the log',
    events[0].type === 'negotiation_offer' &&
      events.findIndex((e) => e.type === 'deal_created') >
        events.findIndex((e) => e.type === 'negotiation_agreed'));
}

// ---------------------------------------------------------------- dispute path
console.log('\n=== Dispute path: logo design for Evergreen Studio ($300) ===');
{
  const orch = freshOrchestrator();
  const [seedEntry] = [buildSeedDeals().find((s) => s.key === 'dispute')];
  const deal = orch.registerDeal(seedEntry.deal, 'buyer');
  console.log(`created deal ${deal.id} "${deal.title}" state=${deal.state}, milestones: ${deal.milestones.map((m) => `${m.title} $${(m.amountCents / 100).toFixed(2)}`).join('; ')}`);

  let r = orch.fundDeal(deal.id, 'buyer');
  console.log(`fund -> ok=${r.ok} state=${deal.state}; balances: ${balancesLine(orch, deal)}`);
  assert('funding works on the dispute deal', r.ok && deal.state === 'FUNDED');

  r = orch.startWork(deal.id, 'seller');
  assert('work starts on the dispute deal', r.ok && deal.state === 'IN_PROGRESS');

  const milestone = deal.milestones[0];
  const sub = orch.submitDeliverable(deal.id, milestone.id, deal.demoDeliverables[milestone.id], 'seller');
  console.log(`submit failing deliverable -> pass=${sub.report && sub.report.pass} state=${deal.state}`);
  for (const c of sub.report.checks) console.log(`    ${c.pass ? 'PASS' : 'FAIL'}  ${c.reason}`);
  assert('failing delivery does not verify', sub.ok && sub.report.pass === false);
  assert('deal stays DELIVERED after a failed verification', deal.state === 'DELIVERED');
  assert('milestone stays DELIVERED after a failed verification', milestone.status === 'DELIVERED');

  const blocked = orch.releaseMilestone(deal.id, milestone.id, 'buyer');
  console.log(`release attempt on unverified milestone -> ok=${blocked.ok} (${blocked.reason})`);
  assert('unverified milestone cannot be released', blocked.ok === false);

  const dispute = orch.openDispute(deal.id, milestone.id, 'buyer', 'Delivered a jpg with no evergreen concept and almost no notes');
  console.log(`open dispute -> ok=${dispute.ok} state=${deal.state}, evidence events=${dispute.evidence ? dispute.evidence.events.length : 0}`);
  assert('deal freezes in DISPUTED', dispute.ok && deal.state === 'DISPUTED');
  assert('evidence pack carries the verifier report',
    Boolean(dispute.evidence && dispute.evidence.verifierReport && dispute.evidence.verifierReport.pass === false));

  const resolved = orch.resolveDispute(deal.id, milestone.id, 'split', 'arbiter');
  console.log(`arbiter split -> ok=${resolved.ok} state=${deal.state}; balances: ${balancesLine(orch, deal)}`);
  console.log(`  rationale: ${resolved.rationale}`);
  assert('split resolution succeeds', resolved.ok === true);
  const b = orch.getBalances(deal.id);
  // Milestone 1 is $150 of the $300 total. Split: $75 seller, $75 buyer.
  // Milestone 2 ($150) is untouched and still sits in escrow.
  assert('split balances: seller $75, buyer $75 back, escrow still holds milestone 2 ($150)',
    b.sellerEarned === 7500 && b.buyerAvailable === 7500 && b.escrowHeld === 15000,
    JSON.stringify(b));
  assert('total is conserved after the split',
    b.buyerAvailable + b.escrowHeld + b.sellerEarned === 30000);
  assert('deal returns to IN_PROGRESS for the remaining milestone', deal.state === 'IN_PROGRESS');
  const events = orch.getEvents(deal.id);
  const resolutionEvent = events.find((e) => e.type === 'dispute_resolved');
  assert('the arbiter decision was logged with its rationale',
    Boolean(resolutionEvent && resolutionEvent.data.rationale));
  console.log(`event log for this deal: ${events.length} events`);
}

// ---------------------------------------------------------------- summary
console.log('');
if (failed > 0) {
  console.log(`E2E FAILED: ${failed} assertion(s) failed`);
  process.exit(1);
}
console.log('E2E PASSED: happy path reaches RELEASED, dispute path resolves by split, all balances exact.');
