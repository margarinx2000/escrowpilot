// vault.js - the funds state machine and the simulated ledger.
//
// Two responsibilities:
//  1. Deal states and the TRANSITIONS table that says which moves are
//     legal. transition() is the only sanctioned way to change a deal's
//     state, and it refuses illegal moves with a plain reason.
//  2. A per-deal ledger in integer cents. Money only ever moves between
//     buyerAvailable, escrowHeld and sellerEarned, and every operation
//     asserts that the three still add up to the deal total.
//
// The ledger is simulated: no real money, no network, no wallets.

export const DEAL_STATES = [
  'CREATED',
  'FUNDED',
  'IN_PROGRESS',
  'DELIVERED',
  'VERIFIED',
  'RELEASED',
  'DISPUTED',
  'REFUNDED',
];

// Allowed next states per current state. RELEASED and REFUNDED are
// terminal. VERIFIED -> IN_PROGRESS exists so a multi-milestone deal can
// go back to work after a mid-deal milestone release.
export const TRANSITIONS = {
  CREATED: ['FUNDED', 'REFUNDED'],
  FUNDED: ['IN_PROGRESS', 'DISPUTED', 'REFUNDED'],
  IN_PROGRESS: ['DELIVERED', 'DISPUTED', 'REFUNDED'],
  DELIVERED: ['VERIFIED', 'IN_PROGRESS', 'DISPUTED'],
  VERIFIED: ['RELEASED', 'IN_PROGRESS', 'DISPUTED'],
  RELEASED: [],
  DISPUTED: ['RELEASED', 'REFUNDED', 'IN_PROGRESS'],
  REFUNDED: [],
};

export const MILESTONE_STATUSES = [
  'PENDING',
  'DELIVERED',
  'VERIFIED',
  'RELEASED',
  'DISPUTED',
  'REFUNDED',
];

export function isLegalTransition(from, to) {
  const allowed = TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

// Attempt to move a deal to a new state.
// Returns { ok: true } and mutates deal.state on success, or
// { ok: false, reason } and changes nothing on failure.
export function transition(deal, next, actor) {
  if (!deal || typeof deal.state !== 'string') {
    return { ok: false, reason: 'transition: deal has no state' };
  }
  if (!DEAL_STATES.includes(next)) {
    return { ok: false, reason: `Unknown state "${next}"` };
  }
  if (deal.state === next) {
    return { ok: false, reason: `Deal is already in state ${next}` };
  }
  const allowed = TRANSITIONS[deal.state] || [];
  if (!allowed.includes(next)) {
    const list = allowed.length ? allowed.join(', ') : 'none (terminal state)';
    return {
      ok: false,
      reason: `Illegal transition ${deal.state} -> ${next}. Allowed from ${deal.state}: ${list}`,
    };
  }
  deal.state = next;
  deal.updatedAtISO = new Date().toISOString();
  deal.lastActor = actor == null ? deal.lastActor || null : String(actor);
  return { ok: true };
}

function assertAmount(amountCents, op) {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new Error(`${op}: amount must be a non-negative integer number of cents, got ${amountCents}`);
  }
}

// The conservation invariant: the three balances always sum to the total
// the ledger was created with. Throws if it is ever broken.
export function assertConserved(ledger) {
  const sum =
    ledger.balances.buyerAvailable +
    ledger.balances.escrowHeld +
    ledger.balances.sellerEarned;
  if (sum !== ledger.totalCents) {
    throw new Error(
      `Ledger conservation broken: balances sum to ${sum} but total is ${ledger.totalCents}`
    );
  }
  return true;
}

export class Ledger {
  constructor(totalCents) {
    assertAmount(totalCents, 'Ledger');
    this.totalCents = totalCents;
    this.balances = {
      buyerAvailable: totalCents,
      escrowHeld: 0,
      sellerEarned: 0,
    };
    assertConserved(this);
  }

  // Move amount from the buyer into escrow (funding a milestone).
  fund(amountCents) {
    assertAmount(amountCents, 'fund');
    if (amountCents > this.balances.buyerAvailable) {
      return {
        ok: false,
        reason: `fund: buyer has ${this.balances.buyerAvailable} cents available, cannot fund ${amountCents}`,
      };
    }
    this.balances.buyerAvailable -= amountCents;
    this.balances.escrowHeld += amountCents;
    assertConserved(this);
    return { ok: true };
  }

  // Move amount from escrow to the seller (a verified milestone pays out).
  release(amountCents) {
    assertAmount(amountCents, 'release');
    if (amountCents > this.balances.escrowHeld) {
      return {
        ok: false,
        reason: `release: escrow holds ${this.balances.escrowHeld} cents, cannot release ${amountCents}`,
      };
    }
    this.balances.escrowHeld -= amountCents;
    this.balances.sellerEarned += amountCents;
    assertConserved(this);
    return { ok: true };
  }

  // Move amount from escrow back to the buyer.
  refund(amountCents) {
    assertAmount(amountCents, 'refund');
    if (amountCents > this.balances.escrowHeld) {
      return {
        ok: false,
        reason: `refund: escrow holds ${this.balances.escrowHeld} cents, cannot refund ${amountCents}`,
      };
    }
    this.balances.escrowHeld -= amountCents;
    this.balances.buyerAvailable += amountCents;
    assertConserved(this);
    return { ok: true };
  }

  // Split an escrowed amount 50/50 between seller and buyer. On an odd
  // cent the seller gets the floor half and the buyer gets the remainder,
  // so the total is conserved exactly.
  split(amountCents) {
    assertAmount(amountCents, 'split');
    if (amountCents > this.balances.escrowHeld) {
      return {
        ok: false,
        reason: `split: escrow holds ${this.balances.escrowHeld} cents, cannot split ${amountCents}`,
      };
    }
    const sellerShare = Math.floor(amountCents / 2);
    const buyerShare = amountCents - sellerShare;
    this.balances.escrowHeld -= amountCents;
    this.balances.sellerEarned += sellerShare;
    this.balances.buyerAvailable += buyerShare;
    assertConserved(this);
    return { ok: true, sellerShare, buyerShare };
  }

  snapshot() {
    return { ...this.balances };
  }
}

export function createLedger(totalCents) {
  return new Ledger(totalCents);
}

// Standalone operation helpers, for callers that prefer functions.
export function fundAmount(ledger, amountCents) {
  return ledger.fund(amountCents);
}
export function releaseAmount(ledger, amountCents) {
  return ledger.release(amountCents);
}
export function refundAmount(ledger, amountCents) {
  return ledger.refund(amountCents);
}
export function splitAmount(ledger, amountCents) {
  return ledger.split(amountCents);
}
