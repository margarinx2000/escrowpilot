# EscrowPilot

Autonomous escrow for freelance deals. A deal agent turns a plain-language
brief into structured escrow terms with priced milestones and checkable
acceptance criteria. Before any deal exists, the buyer and seller agents
negotiate the price and one soft term (revision rounds or deadline days)
over up to three rounds of offers, each with a reason derived from the
draft's numbers - only the agreed terms become a deal. The buyer funds a
simulated ledger, the seller delivers against each milestone, a
deterministic verifier checks the delivery against the promised criteria,
and money is released only when the checks pass. On disagreement, an
arbiter freezes the deal, assembles an evidence pack, and resolves by
release, refund or a 50/50 split. An "Agent activity" feed renders the
agents' decision record from the values they actually computed.

Built for the Zyrelyx Global AI Hackathon (Devpost), theme: AI agents /
autonomous SaaS. Plain JavaScript (ES modules), zero dependencies, no
build step, no runtime network calls.

## Run it

Open `app/index.html` in a browser. That is all: no install, no server.
(Any static file server pointed at `app/` works too.)

Then:

1. Click **Load demo deals**. Two deals appear, each with the negotiation
   transcript that produced it in its detail panel and timeline:
   - *Landing page for Kopi Senja coffee brand* ($600, happy path), with a
     ready-made passing deliverable stored on each milestone.
   - *Logo design for Evergreen Studio* ($300, dispute path), whose stored
     deliverable fails verification on file type, a missing keyword and
     word count.
2. Click **Run the happy path** and watch the first deal go negotiate,
   fund, deliver, verify, release for both milestones in under two
   minutes, with balances, milestone states, verifier reports, the Agent
   activity feed and the event timeline updating at each step.
3. For the dispute path: select the logo deal, fund it, start work, submit
   the stored deliverable, read the failing verifier report, open a
   dispute, and resolve it from the arbiter panel (try the 50/50 split).
4. Or create your own deal: pick a template, or describe the job in plain
   language and let the deal agent read the price and deadline out of
   your text. The draft then opens in the negotiation panel: step
   through the buyer/seller offers one at a time or auto-run the
   exchange, then create the deal on the agreed terms. Use the
   Buyer/Seller switcher in the header to act in either role.

## Run the tests

```text
node tests/run-tests.mjs   # 127 unit tests: state machine, ledger, verifier, deal agent, negotiation, reasoning
node tests/e2e.mjs         # end-to-end trace through the real orchestrator
```

Both exit non-zero on failure and need nothing but Node.

## Architecture

One file per module in `app/js/`:

| Module | Job |
| --- | --- |
| `store.js` | `Store`: in-memory deals, balances and event log; persists to `localStorage` when available (try/catch everywhere), plain in-memory in Node. |
| `events.js` | Append-only event log with sequence numbers and timestamps; events are never mutated or deleted; filterable per deal. |
| `vault.js` | Deal state machine (`TRANSITIONS` table, `transition()` returning `{ ok }` or `{ ok, reason }`) and the simulated ledger in integer cents with a conservation assertion on every operation. |
| `dealAgent.js` | Deal agent: template library plus free-form brief parsing (price and deadline heuristics with form-value fallbacks); draft builders that produce the terms the negotiation runs over. |
| `negotiation.js` | The buyer/seller negotiation: a deterministic, step-driven 3-round exchange over the price and one soft term, with per-offer reasons and floor/ceiling bounds. |
| `verifier.js` | Criteria engine: one plain-language check per criterion, each carrying its measured and required values. Also the `LlmVerifier` plug-in point (see honest notes). |
| `arbiter.js` | Dispute freeze, evidence pack, and release / refund / split resolution with a logged rationale. |
| `reasoning.js` | Reasoning renderer: turns real intermediate values (split percentages, measured vs required, arbiter evidence) into the Agent activity decision record. |
| `orchestrator.js` | DOM-free coordinator holding the store and one ledger per deal; routes the negotiation and every lifecycle action and logs every step. Driven by both the UI and the e2e test. |
| `seed.js` | The two demo deals described above. |
| `ui.js`, `main.js` | The single-page interface (plus `app/index.html` and `app/style.css`). |

Deal states: CREATED, FUNDED, IN_PROGRESS, DELIVERED, VERIFIED, RELEASED,
DISPUTED, REFUNDED. Milestones carry their own status: PENDING, DELIVERED,
VERIFIED, RELEASED, DISPUTED, REFUNDED. The full diagram is in DESIGN.md.

## How each agent works

**Deal agent** (`dealAgent.js`). Templates: logo-design, article-writing,
landing-page, data-entry. Each template fixes a milestone split (percent
of the total, converted to integer cents that always sum exactly to the
total) and acceptance criteria per milestone. Free-form mode scans the
brief for the first `$` amount and the first "N days" (or "N weeks")
phrase, matches a template by keyword, and falls back to the form values
for anything the text does not state. Criterion types: `minWords`,
`requiredKeywords` (`all` / `any`), `fileTypes`, `deadlineDays`,
`minSections`.

**Negotiation** (`negotiation.js`). Before a deal exists, the buyer and
seller agents exchange offer packages - a price plus the draft's soft
term (revision rounds for design and writing templates, deadline days
for the others). The seller opens at the buyer's ceiling (draft price
+ 10%) citing the scope: the draft's milestone and acceptance-check
counts. The buyer counters at draft - 5% citing the brief budget. Both
sides concede through midpoints, and in round 3 the seller settles at
the brief price with the middle term value, which the buyer accepts.
Every offer is clamped between the seller's floor (draft - 10%) and
the buyer's ceiling (draft + 10%), the arithmetic is deterministic
(same draft, same transcript), and every offer lands in the new deal's
event log with its reason. The agreed price becomes the deal total
exactly; an agreed deadline replaces the draft deadline, and agreed
revision rounds are recorded on the deal.

**Verifier** (`verifier.js`). `verify(milestone, deliverable, deal)` runs
one check per criterion and returns `{ pass, checks: [{ criterion, pass,
reason, measuredValue, requiredValue }] }`. The verdict passes only if
every check passes, and each reason states the measured value next to
the promised one, for example "Word count 812 meets the minimum of 800"
or "File type .jpg is not in the promised types: svg, png".

**Reasoning** (`reasoning.js`). The Agent activity feed in each deal's
detail is rendered from the values the agents computed: the deal
agent's split explained with real amounts and percentages, each
verifier check restated as measured-versus-required (for example "the
deliverable has 412 words; the criterion requires at least 300, so it
passes with 112 to spare"), and the arbiter's evidence (how many checks
failed, whether the deadline held, what was at stake, and the shares a
resolution paid). It is a renderer over computed values, presented as
the agents' decision record - not language-model output.

**Arbiter** (`arbiter.js`). Opening a dispute transitions the deal to
DISPUTED, which freezes the normal lifecycle. The evidence pack bundles
the deal terms, the disputed milestone, its verifier report and the
deal's events. `resolve(deal, milestone, choice)` applies release, refund
or a 50/50 split through the ledger (odd cent: seller gets the floor
half, buyer the remainder, total conserved) and returns the rationale
that the orchestrator writes into the event log.

**Orchestrator** (`orchestrator.js`). Owns the lifecycle:
`draftFromTemplate / draftFromBrief` (proposed terms), `negotiate...` /
`createFromNegotiation` (the haggling, logged into the new deal's
timeline ahead of `deal_created`), then `createDeal, fundDeal,
startWork, submitDeliverable` (runs the verifier and advances
DELIVERED to VERIFIED only on a pass), `releaseMilestone` (refused
unless the milestone is verified), `openDispute`, `resolveDispute`.
Every action appends an event.

## Honest notes

- **Simulated ledger.** No real money moves. Balances are per-deal
  integer cents in memory (and `localStorage` in the browser), and the
  conservation rule buyer + escrow + seller = total is asserted after
  every operation.
- **The verifier is a deterministic criteria engine, not an LLM.** It
  checks exactly the criteria agreed at deal creation: word counts,
  keywords, file types, deadlines, section counts. It does not judge
  taste, originality or quality beyond those checkable terms, and the UI
  and reports say so.
- **LLM plug-in interface.** `LlmVerifier` in `verifier.js` has the same
  `verify(milestone, deliverable, deal)` signature as the criteria
  engine, so a model-backed verifier can be swapped in without touching
  the orchestrator. The shipped implementation is a stub that delegates
  to the criteria engine and labels its reports accordingly.
- **Heuristics are heuristics.** The brief parser reads the first price
  and deadline it finds; ambiguous briefs should use the form fields,
  which the parser falls back to.
- **Persistence is a convenience.** If `localStorage` is unavailable or
  blocked, the app runs fully in memory.

## Rubric mapping

- **Technical Architecture (35%)**: one module per responsibility, an
  explicit transition table, integer-cent ledger math with conservation
  assertions, an append-only audit log, and a DOM-free orchestrator
  shared by the UI and the tests.
- **Innovation (25%)**: the agents are chained: the deal agent writes the
  contract, the buyer and seller agents bargain over its price and soft
  term with reasons tied to the scope and budget, the verifier enforces
  exactly the contract that bargaining produced, and the arbiter decides
  from the evidence the earlier agents created. Criteria are data,
  generated per template and explained in plain language, and the Agent
  activity feed quotes the computed values behind every decision.
- **Real-World Utility (25%)**: vague terms, unverifiable delivery and
  deadlocked disputes are the three ways small freelance jobs go wrong;
  EscrowPilot addresses each with priced milestones, criteria agreed
  before funding, and an evidence-based dispute path with a split option.
- **Execution & Demo Clarity (15%)**: open one HTML file, load the demo
  deals (negotiation transcripts included), run the guided happy path;
  the dispute path is three more clicks. Headless tests and an e2e trace
  cover the same flows.

See DESIGN.md for the full design and state diagram, and BUILD-LOG.md
for the rules findings and build history.
