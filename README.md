# EscrowPilot

Autonomous escrow for freelance deals. A deal agent turns a plain-language
brief into structured escrow terms with priced milestones and checkable
acceptance criteria. The buyer funds a simulated ledger, the seller
delivers against each milestone, a deterministic verifier checks the
delivery against the promised criteria, and money is released only when
the checks pass. On disagreement, an arbiter freezes the deal, assembles
an evidence pack, and resolves by release, refund or a 50/50 split.

Built for the Zyrelyx Global AI Hackathon (Devpost), theme: AI agents /
autonomous SaaS. Plain JavaScript (ES modules), zero dependencies, no
build step, no runtime network calls.

## Run it

Open `app/index.html` in a browser. That is all: no install, no server.
(Any static file server pointed at `app/` works too.)

Then:

1. Click **Load demo deals**. Two deals appear:
   - *Landing page for Kopi Senja coffee brand* ($600, happy path), with a
     ready-made passing deliverable stored on each milestone.
   - *Logo design for Evergreen Studio* ($300, dispute path), whose stored
     deliverable fails verification on file type, a missing keyword and
     word count.
2. Click **Run the happy path** and watch the first deal go fund, deliver,
   verify, release for both milestones in under two minutes, with
   balances, milestone states, verifier reports and the event timeline
   updating at each step.
3. For the dispute path: select the logo deal, fund it, start work, submit
   the stored deliverable, read the failing verifier report, open a
   dispute, and resolve it from the arbiter panel (try the 50/50 split).
4. Or create your own deal: pick a template, or describe the job in plain
   language and let the deal agent read the price and deadline out of
   your text. Use the Buyer/Seller switcher in the header to act in
   either role.

## Run the tests

```text
node tests/run-tests.mjs   # 68 unit tests: state machine, ledger, verifier, deal agent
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
| `dealAgent.js` | Deal agent: template library plus free-form brief parsing (price and deadline heuristics with form-value fallbacks). |
| `verifier.js` | Criteria engine: one plain-language check per criterion. Also the `LlmVerifier` plug-in point (see honest notes). |
| `arbiter.js` | Dispute freeze, evidence pack, and release / refund / split resolution with a logged rationale. |
| `orchestrator.js` | DOM-free coordinator holding the store and one ledger per deal; routes every lifecycle action and logs every step. Driven by both the UI and the e2e test. |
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

**Verifier** (`verifier.js`). `verify(milestone, deliverable, deal)` runs
one check per criterion and returns `{ pass, checks: [{ criterion, pass,
reason }] }`. The verdict passes only if every check passes, and each
reason states the measured value next to the promised one, for example
"Word count 812 meets the minimum of 800" or "File type .jpg is not in
the promised types: svg, png".

**Arbiter** (`arbiter.js`). Opening a dispute transitions the deal to
DISPUTED, which freezes the normal lifecycle. The evidence pack bundles
the deal terms, the disputed milestone, its verifier report and the
deal's events. `resolve(deal, milestone, choice)` applies release, refund
or a 50/50 split through the ledger (odd cent: seller gets the floor
half, buyer the remainder, total conserved) and returns the rationale
that the orchestrator writes into the event log.

**Orchestrator** (`orchestrator.js`). Owns the lifecycle:
`createDeal, fundDeal, startWork, submitDeliverable` (runs the verifier
and advances DELIVERED to VERIFIED only on a pass), `releaseMilestone`
(refused unless the milestone is verified), `openDispute`,
`resolveDispute`. Every action appends an event.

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
  contract, the verifier enforces exactly that contract, and the arbiter
  decides from the evidence the first two produced. Criteria are data,
  generated per template and explained in plain language.
- **Real-World Utility (25%)**: vague terms, unverifiable delivery and
  deadlocked disputes are the three ways small freelance jobs go wrong;
  EscrowPilot addresses each with priced milestones, criteria agreed
  before funding, and an evidence-based dispute path with a split option.
- **Execution & Demo Clarity (15%)**: open one HTML file, load the demo
  deals, run the guided happy path; the dispute path is three more
  clicks. Headless tests and an e2e trace cover the same flows.

See DESIGN.md for the full design and state diagram, and BUILD-LOG.md
for the rules findings and build history.
