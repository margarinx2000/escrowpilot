// orchestrator.js - DOM-free lifecycle coordinator.
//
// The Orchestrator holds the Store, one Ledger per deal, the verifier and
// the arbiter, and routes every lifecycle action:
//
//   negotiate -> createDeal -> fundDeal -> startWork -> submitDeliverable
//              -> releaseMilestone            (happy path)
//              -> openDispute -> resolveDispute (dispute path)
//
// Negotiation runs BEFORE the vault deal exists: the deal agent drafts
// the terms, the buyer and seller agents haggle over the price and one
// soft term (negotiation.js), and only the agreed terms become a deal.
// Every offer is written into the event log under the new deal's id, so
// the haggling is part of the deal's audit trail. The vault state
// machine itself has no negotiation states and is untouched by this.
//
// Every action appends events to the log, and money only moves through
// the vault ledger. Both the browser UI and the Node end-to-end test
// drive this same class; nothing here touches the DOM.

import { Store } from './store.js';
import { Ledger, transition, isLegalTransition } from './vault.js';
import { verify as criteriaVerify, CriteriaVerifier } from './verifier.js';
import { Arbiter } from './arbiter.js';
import {
  createDealFromTemplate,
  createDealFromBrief,
  draftFromTemplate,
  draftFromBrief,
  createDealFromDraft,
} from './dealAgent.js';
import { runNegotiation } from './negotiation.js';

export class Orchestrator {
  constructor(options) {
    const opts = options || {};
    this.store = opts.store || new Store();
    this.verifier = opts.verifier || new CriteriaVerifier();
    this.arbiter = opts.arbiter || new Arbiter();
    this.ledgers = new Map();
    // Rebuild ledgers for any deals a persisted store brought back. The
    // balances snapshot says where the money currently sits.
    for (const deal of this.store.listDeals()) {
      const ledger = new Ledger(deal.totalCents);
      const saved = this.store.getBalances(deal.id);
      if (saved) ledger.balances = { ...saved };
      this.ledgers.set(deal.id, ledger);
    }
  }

  _log(type, actor, message, data) {
    const event = this.store.events.append(type, actor, message, data);
    this.store.save();
    return event;
  }

  _syncBalances(dealId) {
    const ledger = this.ledgers.get(dealId);
    if (ledger) this.store.setBalances(dealId, ledger.snapshot());
  }

  _requireDeal(dealId) {
    const deal = this.store.getDeal(dealId);
    if (!deal) throw new Error(`Unknown deal "${dealId}"`);
    return deal;
  }

  _requireMilestone(deal, milestoneId) {
    const milestone = deal.milestones.find((m) => m.id === milestoneId);
    if (!milestone) throw new Error(`Deal ${deal.id} has no milestone "${milestoneId}"`);
    return milestone;
  }

  // Register a fully built deal object (from the deal agent or the seed).
  registerDeal(deal, actor) {
    if (!deal.id) deal.id = this.store.nextDealId();
    this.store.addDeal(deal);
    this.ledgers.set(deal.id, new Ledger(deal.totalCents));
    this._syncBalances(deal.id);
    this._log('deal_created', actor || deal.buyer || 'buyer',
      `Deal created: "${deal.title}" for $${(deal.totalCents / 100).toFixed(2)} with ${deal.milestones.length} milestone(s)`,
      { dealId: deal.id, totalCents: deal.totalCents, templateId: deal.templateId });
    return deal;
  }

  createFromTemplate(templateId, options, actor) {
    return this.registerDeal(createDealFromTemplate(templateId, options || {}), actor);
  }

  createFromBrief(text, options, actor) {
    return this.registerDeal(createDealFromBrief(text, options || {}), actor);
  }

  // Draft builders: the proposed terms, before any negotiation or deal.
  draftFromTemplate(templateId, options) {
    return draftFromTemplate(templateId, options || {});
  }

  draftFromBrief(text, options) {
    return draftFromBrief(text, options || {});
  }

  // Create a deal from a completed negotiation (a Negotiation instance
  // or the result of runNegotiation). The transcript is logged first,
  // under the new deal's id, so the deal's timeline reads: offers,
  // agreement, then deal_created. The agreed record is stored on the
  // deal (deal.negotiation) for the UI's negotiation panel.
  createFromNegotiation(draft, negotiation, actor) {
    if (!negotiation || !negotiation.agreed) {
      throw new Error('createFromNegotiation: the negotiation has not reached an agreement');
    }
    const { agreed, transcript, bounds } = negotiation;
    const deal = createDealFromDraft(draft, agreed);
    if (!deal.id) deal.id = this.store.nextDealId();
    deal.negotiation = {
      agreedPriceCents: agreed.priceCents,
      termKind: agreed.termKind,
      termValue: agreed.termValue,
      rounds: agreed.rounds,
      floorCents: bounds.floorCents,
      ceilingCents: bounds.ceilingCents,
      transcript: transcript.map((e) => ({ ...e })),
    };
    for (const entry of transcript) {
      this._log(
        entry.kind === 'accept' ? 'negotiation_agreed' : 'negotiation_offer',
        entry.side === 'seller' ? deal.seller : deal.buyer,
        entry.reason,
        {
          dealId: deal.id,
          round: entry.round,
          priceCents: entry.priceCents,
          termKind: entry.termKind,
          termValue: entry.termValue,
        }
      );
    }
    return this.registerDeal(deal, actor);
  }

  // Draft, negotiate to completion, and create the deal in one call.
  negotiateFromTemplate(templateId, options, actor) {
    const draft = this.draftFromTemplate(templateId, options);
    return this.createFromNegotiation(draft, runNegotiation(draft), actor);
  }

  negotiateFromBrief(text, options, actor) {
    const draft = this.draftFromBrief(text, options);
    return this.createFromNegotiation(draft, runNegotiation(draft), actor);
  }

  // Generic entry: accepts an already-built deal object.
  createDeal(deal, actor) {
    return this.registerDeal(deal, actor);
  }

  listDeals() {
    return this.store.listDeals();
  }

  getDeal(dealId) {
    return this.store.getDeal(dealId);
  }

  getBalances(dealId) {
    const ledger = this.ledgers.get(dealId);
    return ledger ? ledger.snapshot() : this.store.getBalances(dealId);
  }

  getEvents(dealId) {
    if (dealId) return this.store.events.forDeal(dealId);
    return this.store.events.all();
  }

  fundDeal(dealId, actor) {
    const deal = this._requireDeal(dealId);
    const who = actor || deal.buyer;
    if (!isLegalTransition(deal.state, 'FUNDED')) {
      const r = transition({ state: deal.state }, 'FUNDED', who);
      this._log('fund_rejected', who, `Funding rejected for "${deal.title}": ${r.reason}`, { dealId });
      return { ok: false, reason: r.reason };
    }
    const ledger = this.ledgers.get(dealId);
    const money = ledger.fund(deal.totalCents);
    if (!money.ok) {
      this._log('fund_rejected', who, `Funding rejected for "${deal.title}": ${money.reason}`, { dealId });
      return money;
    }
    const moved = transition(deal, 'FUNDED', who);
    if (!moved.ok) return moved;
    this._syncBalances(dealId);
    this._log('deal_funded', who,
      `Buyer funded "${deal.title}": $${(deal.totalCents / 100).toFixed(2)} moved into escrow`,
      { dealId, amountCents: deal.totalCents });
    return { ok: true };
  }

  startWork(dealId, actor) {
    const deal = this._requireDeal(dealId);
    const who = actor || deal.seller;
    const moved = transition(deal, 'IN_PROGRESS', who);
    if (!moved.ok) {
      this._log('start_rejected', who, `Start rejected for "${deal.title}": ${moved.reason}`, { dealId });
      return moved;
    }
    this._log('work_started', who, `Seller started work on "${deal.title}"`, { dealId });
    return { ok: true };
  }

  // Submit a deliverable for one milestone. Runs the verifier, stores the
  // report on the milestone, and advances the deal state: DELIVERED, then
  // VERIFIED when every check passes. A failing delivery stays DELIVERED
  // so it can be revised or disputed.
  submitDeliverable(dealId, milestoneId, deliverable, actor) {
    const deal = this._requireDeal(dealId);
    const milestone = this._requireMilestone(deal, milestoneId);
    const who = actor || deal.seller;
    const submission = {
      text: deliverable && deliverable.text ? String(deliverable.text) : '',
      fileName: deliverable && deliverable.fileName ? String(deliverable.fileName) : '',
      fileSizeBytes:
        deliverable && Number.isFinite(deliverable.fileSizeBytes) ? deliverable.fileSizeBytes : 0,
      submittedAtISO:
        deliverable && deliverable.submittedAtISO
          ? String(deliverable.submittedAtISO)
          : new Date().toISOString(),
    };

    if (deal.state === 'DELIVERED') {
      // A revision of a delivery that failed verification: step back to
      // IN_PROGRESS first so the normal transition path applies.
      const back = transition(deal, 'IN_PROGRESS', who);
      if (!back.ok) return { ok: false, reason: back.reason };
    }
    const moved = transition(deal, 'DELIVERED', who);
    if (!moved.ok) {
      this._log('delivery_rejected', who,
        `Delivery rejected for milestone "${milestone.title}": ${moved.reason}`,
        { dealId, milestoneId });
      return { ok: false, reason: moved.reason };
    }
    milestone.status = 'DELIVERED';
    milestone.deliverable = submission;
    this._log('deliverable_submitted', who,
      `Seller submitted a deliverable for milestone "${milestone.title}"`,
      { dealId, milestoneId, fileName: submission.fileName });

    const report = this.verifier.verify(milestone, submission, deal);
    milestone.verifierReport = report;
    const passedCount = report.checks.filter((c) => c.pass).length;
    this._log('verification_run', 'verifier',
      `Verifier checked milestone "${milestone.title}": ${passedCount}/${report.checks.length} checks passed, verdict ${report.pass ? 'PASS' : 'FAIL'}`,
      { dealId, milestoneId, pass: report.pass });

    if (report.pass) {
      const verified = transition(deal, 'VERIFIED', 'verifier');
      if (!verified.ok) return { ok: false, reason: verified.reason, report };
      milestone.status = 'VERIFIED';
    }
    this.store.save();
    return { ok: true, report };
  }

  releaseMilestone(dealId, milestoneId, actor) {
    const deal = this._requireDeal(dealId);
    const milestone = this._requireMilestone(deal, milestoneId);
    const who = actor || deal.buyer;
    if (milestone.status !== 'VERIFIED' || deal.state !== 'VERIFIED') {
      const reason = `Milestone "${milestone.title}" is not verified (milestone: ${milestone.status}, deal: ${deal.state}), so it cannot be released`;
      this._log('release_rejected', who, `Release rejected: ${reason}`, { dealId, milestoneId });
      return { ok: false, reason };
    }
    const ledger = this.ledgers.get(dealId);
    const money = ledger.release(milestone.amountCents);
    if (!money.ok) return money;
    milestone.status = 'RELEASED';
    const allSettled = deal.milestones.every(
      (m) => m.status === 'RELEASED' || m.status === 'REFUNDED'
    );
    const moved = transition(deal, allSettled ? 'RELEASED' : 'IN_PROGRESS', who);
    if (!moved.ok) return moved;
    this._syncBalances(dealId);
    this._log('milestone_released', who,
      `Released $${(milestone.amountCents / 100).toFixed(2)} to the seller for milestone "${milestone.title}"${allSettled ? '. Deal complete.' : '. More milestones remain.'}`,
      { dealId, milestoneId, amountCents: milestone.amountCents });
    return { ok: true };
  }

  openDispute(dealId, milestoneId, actor, reasonText) {
    const deal = this._requireDeal(dealId);
    const milestone = this._requireMilestone(deal, milestoneId);
    const who = actor || deal.buyer;
    const frozen = this.arbiter.freeze(deal, who);
    if (!frozen.ok) {
      this._log('dispute_rejected', who, `Dispute rejected for "${deal.title}": ${frozen.reason}`, { dealId, milestoneId });
      return frozen;
    }
    milestone.status = 'DISPUTED';
    milestone.dispute = {
      openedBy: who,
      reason: reasonText || 'No reason given',
      openedAtISO: new Date().toISOString(),
    };
    const evidence = this.arbiter.evidence(deal, milestone, this.store.events.all());
    this._log('dispute_opened', who,
      `Dispute opened on milestone "${milestone.title}" of "${deal.title}": ${milestone.dispute.reason}. Deal frozen, evidence pack assembled (${evidence.events.length} events).`,
      { dealId, milestoneId });
    return { ok: true, evidence };
  }

  resolveDispute(dealId, milestoneId, choice, actor) {
    const deal = this._requireDeal(dealId);
    const milestone = this._requireMilestone(deal, milestoneId);
    const who = actor || 'arbiter';
    const ledger = this.ledgers.get(dealId);
    const result = this.arbiter.resolve(
      deal, milestone, choice, ledger, this.store.events.all()
    );
    if (!result.ok) {
      this._log('resolution_rejected', who,
        `Resolution rejected for milestone "${milestone.title}": ${result.reason}`,
        { dealId, milestoneId, choice });
      return result;
    }
    this._syncBalances(dealId);
    this._log('dispute_resolved', who,
      `Arbiter resolved the dispute on milestone "${milestone.title}" with "${choice}". ${result.rationale}`,
      { dealId, milestoneId, choice, rationale: result.rationale });
    return result;
  }
}

// Re-export the raw criteria verify for convenience in tests and tools.
export { criteriaVerify };
