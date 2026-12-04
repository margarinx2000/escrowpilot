// arbiter.js - dispute handling.
//
// When a buyer or seller opens a dispute the arbiter:
//  1. freezes the deal (vault transition to DISPUTED, which blocks the
//     normal lifecycle because DISPUTED has no path back except a
//     resolution or a resume),
//  2. builds an evidence pack: the deal terms, the disputed milestone,
//     its verifier report and the events recorded for this deal, and
//  3. resolves on instruction: 'release' pays the seller the milestone
//     amount, 'refund' returns it to the buyer, 'split' divides it 50/50.
//     The decision and its rationale are returned so the caller can log
//     them into the event log.

import { transition } from './vault.js';
import { filterEventsForDeal } from './events.js';

export const RESOLUTION_CHOICES = ['release', 'refund', 'split'];

export function freezeDeal(deal, actor) {
  const result = transition(deal, 'DISPUTED', actor);
  if (!result.ok) return result;
  return { ok: true };
}

export function buildEvidencePack(deal, milestone, events) {
  const all = Array.isArray(events) ? events : [];
  return {
    dealId: deal.id,
    dealTitle: deal.title,
    dealState: deal.state,
    totalCents: deal.totalCents,
    terms: {
      templateId: deal.templateId,
      deadlineDays: deal.deadlineDays,
      buyer: deal.buyer,
      seller: deal.seller,
    },
    milestone: milestone
      ? {
          id: milestone.id,
          title: milestone.title,
          amountCents: milestone.amountCents,
          status: milestone.status,
          criteria: milestone.criteria,
          deliverable: milestone.deliverable,
        }
      : null,
    verifierReport: milestone ? milestone.verifierReport : null,
    events: filterEventsForDeal(all, deal.id),
    builtAtISO: new Date().toISOString(),
  };
}

function rationaleFor(choice, milestone, report) {
  const verdict = report
    ? report.pass
      ? 'The verifier report shows the delivery passed its criteria.'
      : 'The verifier report shows the delivery failed one or more criteria.'
    : 'No verifier report exists for this milestone.';
  if (choice === 'release') {
    return `Release chosen: the milestone amount goes to the seller. ${verdict}`;
  }
  if (choice === 'refund') {
    return `Refund chosen: the milestone amount returns to the buyer. ${verdict}`;
  }
  return `Split chosen: the milestone amount is divided 50/50 between buyer and seller. ${verdict}`;
}

// Resolve a disputed milestone against the deal's ledger.
// Mutates: ledger balances, milestone.status, deal.state.
// Returns { ok, reason? , rationale?, evidence? }.
export function resolve(deal, milestone, choice, ledger, events) {
  if (!RESOLUTION_CHOICES.includes(choice)) {
    return {
      ok: false,
      reason: `Unknown resolution "${choice}". Choose one of: ${RESOLUTION_CHOICES.join(', ')}`,
    };
  }
  if (!deal || deal.state !== 'DISPUTED') {
    return {
      ok: false,
      reason: `Deal must be in DISPUTED state to resolve, it is ${deal ? deal.state : 'missing'}`,
    };
  }
  if (!milestone) {
    return { ok: false, reason: 'resolve: a milestone is required' };
  }
  if (!ledger) {
    return { ok: false, reason: 'resolve: a ledger is required' };
  }

  const evidence = buildEvidencePack(deal, milestone, events || []);
  const rationale = rationaleFor(choice, milestone, milestone.verifierReport);
  const amount = milestone.amountCents;

  let money;
  if (choice === 'release') money = ledger.release(amount);
  else if (choice === 'refund') money = ledger.refund(amount);
  else money = ledger.split(amount);
  if (!money.ok) return { ok: false, reason: money.reason };

  milestone.status =
    choice === 'release' ? 'RELEASED' : choice === 'refund' ? 'REFUNDED' : 'RELEASED';
  milestone.resolution = {
    choice,
    rationale,
    resolvedAtISO: new Date().toISOString(),
    sellerShareCents:
      choice === 'release' ? amount : choice === 'split' ? money.sellerShare : 0,
    buyerShareCents:
      choice === 'refund' ? amount : choice === 'split' ? money.buyerShare : 0,
  };

  // Deal-level outcome: if unresolved milestones remain, the deal goes
  // back to work; otherwise it settles in the matching terminal state.
  const remaining = deal.milestones.some(
    (m) => m.id !== milestone.id && m.status !== 'RELEASED' && m.status !== 'REFUNDED'
  );
  const nextState = remaining ? 'IN_PROGRESS' : choice === 'refund' ? 'REFUNDED' : 'RELEASED';
  const moved = transition(deal, nextState, 'arbiter');
  if (!moved.ok) return { ok: false, reason: moved.reason };

  return { ok: true, rationale, evidence, nextState };
}

export class Arbiter {
  freeze(deal, actor) {
    return freezeDeal(deal, actor);
  }
  evidence(deal, milestone, events) {
    return buildEvidencePack(deal, milestone, events);
  }
  resolve(deal, milestone, choice, ledger, events) {
    return resolve(deal, milestone, choice, ledger, events);
  }
}
