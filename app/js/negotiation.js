// negotiation.js - the buyer and seller agents haggle before funding.
//
// Given a draft from the deal agent (proposed price + one soft term),
// the two agents exchange offers for up to 3 rounds. An offer is a
// package: a price and a soft-term value (revision rounds or deadline
// days, whichever the draft's template put on the table).
//
// The rules are deterministic arithmetic over the draft's own numbers,
// never random and never a language model:
//
//   seller floor  = draft price - 10%
//   buyer ceiling = draft price + 10%
//   round 1: seller opens at the ceiling, citing the scope (milestone
//            and criteria counts from the draft); buyer counters at
//            draft - 5%, citing the brief budget.
//   round 2: each side moves to the midpoint between its own last
//            position and the draft (price) / the other side's ask
//            (term), closing the gap.
//   round 3: the seller settles at the brief price with the middle
//            term value, and the buyer accepts.
//
// A side accepts early whenever an offer lands on its side of the
// draft price (buyer: at or under it; seller: at or above it), which
// only happens for very small prices where rounding collapses the
// spread. Every offer is clamped into [floor, ceiling], so the bounds
// hold by construction, and the exchange always ends in an agreement
// inside 3 rounds.
//
// The class is step-driven so the UI can walk the exchange one offer
// at a time or auto-run it; runNegotiation() steps to completion and
// is what the orchestrator, the seeds and the tests use.

function money(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

function mid(a, b) {
  return Math.round((a + b) / 2);
}

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export const MAX_ROUNDS = 3;

export class Negotiation {
  constructor(draft) {
    if (!draft || !Number.isInteger(draft.priceCents) || draft.priceCents <= 0) {
      throw new Error('Negotiation: draft.priceCents must be a positive integer');
    }
    if (!draft.softTerm || typeof draft.softTerm !== 'object') {
      throw new Error('Negotiation: draft.softTerm is required');
    }
    this.draft = draft;
    const price = draft.priceCents;
    const term = draft.softTerm;

    this.bounds = {
      floorCents: Math.min(price, Math.round(price * 0.9)),
      ceilingCents: Math.max(price, Math.round(price * 1.1)),
    };
    const { floorCents, ceilingCents } = this.bounds;

    // Price ladder. The seller concedes ceiling -> midpoint -> draft;
    // the buyer concedes draft-5% -> midpoint -> (accepts).
    const buyerOpen = clamp(Math.round(price * 0.95), floorCents, ceilingCents);
    this._sellerPrices = [
      ceilingCents,
      clamp(mid(ceilingCents, price), floorCents, ceilingCents),
      price,
    ];
    this._buyerPrices = [buyerOpen, clamp(mid(buyerOpen, price), floorCents, ceilingCents)];

    // Term ladder. Both sides converge on the middle value between the
    // two opening asks; the seller reaches it in round 2 and holds it.
    const middleTerm = mid(term.sellerAsk, term.buyerAsk);
    this._sellerTerms = [term.sellerAsk, middleTerm, middleTerm];
    this._buyerTerms = [term.buyerAsk, mid(term.buyerAsk, middleTerm)];

    this._transcript = [];
    this._sellerIdx = 0;
    this._buyerIdx = 0;
    this._turn = 'seller';
    this._pendingAccept = null; // { by, offer } - an offer the other side takes
    this.agreed = null; // { priceCents, termKind, termValue, rounds }
  }

  get done() {
    return this.agreed !== null;
  }

  get transcript() {
    return this._transcript.map((e) => ({ ...e }));
  }

  get rounds() {
    return this._sellerIdx;
  }

  _termPhrase(value) {
    if (this.draft.softTerm.kind === 'deadlineDays') {
      return value === 1 ? '1 day' : `${value} days`;
    }
    return value === 1 ? '1 revision round' : `${value} revision rounds`;
  }

  _offerEntry(side, round, priceCents, termValue) {
    const draft = this.draft;
    const price = draft.priceCents;
    let reason;
    if (side === 'seller' && round === 1) {
      const scope = draft.scope || { milestoneCount: 0, criteriaCount: 0 };
      reason =
        `Seller opens at ${money(priceCents)} with ${this._termPhrase(termValue)}: ` +
        `the job spans ${scope.milestoneCount} milestones and ${scope.criteriaCount} acceptance checks, ` +
        `so the seller prices above the ${money(price)} named in the brief.`;
    } else if (side === 'seller' && round === 2) {
      reason =
        `Seller moves to ${money(priceCents)} with ${this._termPhrase(termValue)}: ` +
        `partway between the opening ${money(this._sellerPrices[0])} and the buyer's ${money(this._buyerPrices[0])}.`;
    } else if (side === 'seller') {
      reason =
        `Seller settles at the brief price ${money(priceCents)} with ${this._termPhrase(termValue)} to close the deal.`;
    } else if (round === 1) {
      reason =
        `Buyer counters at ${money(priceCents)} with ${this._termPhrase(termValue)}: ` +
        `the brief budget is ${money(price)}, and the buyer holds 5% back for costs outside the brief.`;
    } else {
      reason =
        `Buyer moves to ${money(priceCents)} with ${this._termPhrase(termValue)}: ` +
        `closing the gap toward the seller's ${money(this._sellerPrices[this._sellerIdx - 1])}.`;
    }
    return {
      round,
      side,
      kind: side === 'seller' ? 'offer' : 'counter',
      priceCents,
      termKind: draft.softTerm.kind,
      termValue,
      reason,
    };
  }

  _acceptEntry(by, offer) {
    const reason =
      by === 'buyer'
        ? `Buyer accepts ${money(offer.priceCents)} with ${this._termPhrase(offer.termValue)}: ` +
          `the price is inside the buyer's ceiling of ${money(this.bounds.ceilingCents)}.`
        : `Seller accepts ${money(offer.priceCents)} with ${this._termPhrase(offer.termValue)}: ` +
          `the price is at or above the seller's floor of ${money(this.bounds.floorCents)}.`;
    return {
      round: offer.round,
      side: by,
      kind: 'accept',
      priceCents: offer.priceCents,
      termKind: offer.termKind,
      termValue: offer.termValue,
      reason,
    };
  }

  // Advance the exchange by one entry. Returns the entry, or null when
  // the negotiation is already complete.
  step() {
    if (this.agreed) return null;

    if (this._pendingAccept) {
      const { by, offer } = this._pendingAccept;
      this._pendingAccept = null;
      const entry = this._acceptEntry(by, offer);
      this._transcript.push(entry);
      this.agreed = {
        priceCents: offer.priceCents,
        termKind: offer.termKind,
        termValue: offer.termValue,
        rounds: offer.round,
      };
      return entry;
    }

    if (this._turn === 'seller') {
      const idx = this._sellerIdx;
      const entry = this._offerEntry(
        'seller', idx + 1, this._sellerPrices[idx], this._sellerTerms[idx]
      );
      this._transcript.push(entry);
      this._sellerIdx += 1;
      // The buyer takes any offer at or under the brief price; the
      // round-3 offer is the brief price itself, so this always fires
      // by then at the latest.
      if (entry.priceCents <= this.draft.priceCents || idx === MAX_ROUNDS - 1) {
        this._pendingAccept = { by: 'buyer', offer: entry };
      } else {
        this._turn = 'buyer';
      }
      return entry;
    }

    const idx = this._buyerIdx;
    const entry = this._offerEntry(
      'buyer', idx + 1, this._buyerPrices[idx], this._buyerTerms[idx]
    );
    this._transcript.push(entry);
    this._buyerIdx += 1;
    // The seller takes any counter at or above the brief price (only
    // reachable when rounding collapses the spread on tiny prices).
    if (entry.priceCents >= this.draft.priceCents) {
      this._pendingAccept = { by: 'seller', offer: entry };
    } else {
      this._turn = 'seller';
    }
    return entry;
  }
}

// Run a negotiation to completion. Returns { agreed, transcript,
// bounds, rounds } - the same data the step-driven class produces.
export function runNegotiation(draft) {
  const negotiation = new Negotiation(draft);
  while (!negotiation.done) negotiation.step();
  return {
    agreed: negotiation.agreed,
    transcript: negotiation.transcript,
    bounds: { ...negotiation.bounds },
    rounds: negotiation.rounds,
  };
}
