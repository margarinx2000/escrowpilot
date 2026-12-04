# EscrowPilot - Design

## Product summary

EscrowPilot is an autonomous escrow desk for small freelance deals. A buyer
describes a job in plain language, an agent turns that brief into structured
escrow terms with priced milestones and checkable acceptance criteria, and
then - before any deal exists - the buyer and seller agents negotiate the
price and one soft term (revision rounds or deadline days) over up to three
rounds of offers, each with a reason derived from the draft's numbers. Only
the agreed terms become a deal. The buyer funds a simulated ledger, the
seller delivers against each milestone, a deterministic verifier checks the
delivery against the promised criteria, and money is released only when the
checks pass. If buyer and seller disagree, an arbiter freezes the deal,
assembles an evidence pack from the deal terms, the verifier report and
the event log, and resolves the dispute by release, refund or an even split.
Throughout, a reasoning renderer turns the agents' real intermediate values
into a plain-language decision record (the "Agent activity" feed), so a
reader can see not just what happened but what each agent measured and
concluded.

The whole lifecycle is visible in one page: balances, milestone states,
verifier reports and a full event timeline. Nothing is hidden behind a
server. The ledger is simulated and all amounts are integer cents, so the
demo is safe to run anywhere and the money math can be checked exactly.

## Agent architecture

The code is plain JavaScript (ES modules), with no dependencies, no build
step and no runtime network calls. Each module has one job:

- `app/js/store.js` - `Store`: in-memory deals, balances and the event log.
  Persists to `localStorage` when that exists (browser) and is a plain
  in-memory store in Node. Every storage access is wrapped in try/catch.
- `app/js/events.js` - append-only event log. Events carry a sequence
  number and a timestamp, are never mutated or deleted, and can be
  filtered per deal.
- `app/js/vault.js` - the funds state machine and the simulated ledger.
  Holds the deal-state transition table, the milestone statuses, and the
  ledger operations (fund, release, refund, split) which assert that the
  total across buyer, escrow and seller never changes.
- `app/js/dealAgent.js` - the deal agent. Turns a plain-language brief
  into structured terms: a template library (logo design, article writing,
  landing page, data entry) with default milestone splits and acceptance
  criteria, plus a free-form mode that extracts a price and a deadline
  from the text with simple heuristics and falls back to form values.
  Its draft builders (`draftFromTemplate`, `draftFromBrief`) produce the
  proposed terms the negotiation runs over, including the soft term and
  each side's opening ask; `createDealFromDraft` turns a draft plus the
  agreed terms into the deal.
- `app/js/negotiation.js` - the negotiation. A step-driven exchange of
  offer packages (price + soft term) between the buyer and seller
  agents: the seller opens at the buyer's ceiling (draft + 10%) citing
  the scope counts, the buyer counters at draft - 5% citing the budget,
  both concede through midpoints, and the seller settles at the brief
  price with the middle term value. Offers are clamped to the
  [floor, ceiling] band by construction, the rules are deterministic
  arithmetic over the draft's numbers, and every entry carries a
  one-line reason generated from those numbers. The vault state machine
  has no negotiation states: the haggling happens entirely before a
  deal is created, and its transcript is written into the new deal's
  event log.
- `app/js/verifier.js` - the criteria engine. Checks a deliverable against
  each criterion (minimum words, required keywords, file types, deadline,
  minimum sections) and returns one plain-language result per check,
  including the measured value and the required value for that check.
  It is a deterministic criteria engine, not a language model. An
  `LlmVerifier` class with the same `verify` signature is the documented
  plug-in point for a future model-backed verifier; the shipped stub
  delegates to the criteria engine.
- `app/js/arbiter.js` - the arbiter. On dispute it freezes the deal,
  builds an evidence pack (terms, milestone, verifier report, relevant
  events) and resolves by release, refund or 50/50 split, logging the
  decision and its rationale.
- `app/js/reasoning.js` - the reasoning renderer. Pure functions that
  turn real intermediate values into the agents' decision record: why
  the deal agent split the money the way it did (actual amounts and
  percentages), what the verifier measured against what each criterion
  required, and what evidence the arbiter weighed (failures counted,
  deadline outcome, amount at stake, resolution shares). It renders
  computed values only; it is not language-model output.
- `app/js/orchestrator.js` - DOM-free coordinator. Holds the store,
  creates one ledger per deal, routes the negotiation and every
  lifecycle action, runs the verifier on submission, and appends an
  event for every action and every negotiation offer. The browser UI
  and the Node end-to-end test drive the same orchestrator.
- `app/js/seed.js` - two seeded demo deals: a happy path that passes
  verification, and a dispute path whose deliverable fails verification.
  When loaded into the app, each is drafted and negotiated through the
  orchestrator first, so its transcript is part of the demo.
- `app/js/ui.js` and `app/js/main.js` - the single-page interface.

## Criterion types

- `minWords` - `{ value }`: the deliverable text has at least this many words.
- `requiredKeywords` - `{ words, mode }`: the text contains the words,
  `mode: 'all'` or `mode: 'any'`, case-insensitive.
- `fileTypes` - `{ extensions }`: the deliverable file name ends in one of
  the promised extensions.
- `deadlineDays` - `{ value }`: the deliverable was submitted within this
  many days of the deal being created.
- `minSections` - `{ value }`: the text has at least this many sections,
  counted from markdown headings or `<section>` tags.

## State machine

Deal states: CREATED, FUNDED, IN_PROGRESS, DELIVERED, VERIFIED, RELEASED,
DISPUTED, REFUNDED.

```text
CREATED --> FUNDED --> IN_PROGRESS --> DELIVERED --> VERIFIED --> RELEASED
   |           |            |              |             |
   |           +------------+--------------+-------------+--> DISPUTED
   |           |                                               |  |  |
   +-----------+-----------------------------------------------+  |  |
               (refund paths)          DISPUTED --> RELEASED -----+  |
                                       DISPUTED --> REFUNDED --------+
                                       DISPUTED --> IN_PROGRESS (resume)

VERIFIED --> IN_PROGRESS   (next milestone after a mid-deal release)
RELEASED and REFUNDED are terminal: no outgoing transitions.
```

The authoritative table is `TRANSITIONS` in `app/js/vault.js`. Every move
goes through `transition(deal, next, actor)`, which returns `{ ok: true }`
or `{ ok: false, reason }`. Illegal moves change nothing.

Milestones have their own status: PENDING, DELIVERED, VERIFIED, RELEASED,
DISPUTED, REFUNDED. A milestone moves independently; the deal state follows
the milestone currently in play, and the deal reaches RELEASED only when
its last milestone is released (or a dispute resolution settles it).

## Ledger

Per deal, amounts in integer cents:

```text
buyerAvailable + escrowHeld + sellerEarned = deal total   (always)
fund(amount):    buyerAvailable -= amount,  escrowHeld += amount
release(amount): escrowHeld -= amount,      sellerEarned += amount
refund(amount):  escrowHeld -= amount,      buyerAvailable += amount
split(amount):   escrowHeld -= amount,      half to sellerEarned,
                                            remainder to buyerAvailable
```

Every operation checks the escrow balance first and re-asserts the
conservation equation afterwards, so a failed operation moves nothing.

## Rubric mapping

### Technical Architecture (35%)

One module per responsibility, a DOM-free orchestrator shared by the UI
and the tests, an explicit transition table instead of scattered if
statements, integer-cent ledger math with a conservation assertion, and
an append-only event log that makes every action auditable. The store is
environment-agnostic, so the same code runs in the browser and in Node.

### Innovation (25%)

The agents are chained, not decorative: the deal agent writes the
contract, the buyer and seller agents then actually bargain over it -
price and a soft term, with reasons tied to the scope and the budget -
the verifier enforces exactly the contract that came out of that
bargaining, and the arbiter decides from the evidence the earlier
agents produced. Acceptance criteria are data, generated per template,
checked mechanically, and explained in plain language. The reasoning
renderer makes the whole chain legible: every decision in the Agent
activity feed quotes the values it was computed from. The verifier
interface is the honest plug-in point where a model-backed judge could
later replace or extend the rules.

### Real-World Utility (25%)

Freelance escrow fails in practice on vague terms, unverifiable delivery
and deadlocked disputes. EscrowPilot attacks all three with priced
milestones, criteria agreed before funding, and a dispute path with an
evidence pack and a split option. The two seeded deals mirror the two
outcomes a real user cares about: a clean job that pays out, and a bad
delivery that does not.

### Execution & Demo Clarity (15%)

No install, no build, no network: open `app/index.html`. "Load demo
deals" seeds both scenarios - each arrives with its negotiation
transcript already in its timeline - and "Run the happy path" opens
with the negotiation, then steps fund, deliver, verify and release with
short delays so the full lifecycle plays out in under two minutes, with
balances, milestone states, verifier reports, the Agent activity feed
and the event timeline updating at each step. Creating a deal by hand
shows the negotiation live: step through the offers one at a time or
auto-run the exchange, then create the deal on the agreed terms. Unit
tests and an end-to-end trace (`tests/`) show the same flows
headlessly.
