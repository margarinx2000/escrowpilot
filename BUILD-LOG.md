# EscrowPilot - Build Log

Project: EscrowPilot, entry for the Zyrelyx Global AI Hackathon (Devpost),
theme AI agents / autonomous SaaS.

## Rules findings (verified by the coordinator from the official Devpost rules page)

- All core code must be developed in the Dec 1-7, 2026 sprint window.
  Build started Dec 4, 2026, so all commits are in-window.
- Solo or teams of up to 4.
- Participants retain IP.
- Tickets 0 USD, no payment.
- No country or employment exclusion appears in the published rules.
- Judging Dec 8-12, 2026 on this rubric:
  - Technical Architecture 35%
  - Innovation 25%
  - Real-World Utility 25%
  - Execution & Demo Clarity 15%
- Winners announced Dec 13, 2026.

## Build stages

- Stage 1: design doc, build log, scaffold (package.json, .gitignore,
  index.html skeleton).
- Stage 2: core modules store.js, events.js, vault.js. Smoke-checked in
  Node: ledger fund/release/split conserve the total, illegal transition
  CREATED -> RELEASED rejected with a reason.
- Stage 3: agents dealAgent.js, verifier.js, arbiter.js. Smoke-checked:
  all four templates produce milestones summing exactly to the total;
  brief parser extracts $1,250 / 10 days and converts 2 weeks to 14 days;
  a passing article deliverable passes all checks.
- Stage 4: orchestrator.js and seed.js. Smoke-checked the full happy
  path headlessly: fund, start, submit, verify, release for both
  milestones, ending RELEASED with seller at $600.00 and escrow at $0.
  The seeded failing deliverable fails exactly its 3 checks (file type
  .jpg, missing keyword "evergreen", 6 of 50 words).
- Stage 5: UI (ui.js, main.js, style.css, finished index.html). All JS
  files pass node --check. A headless smoke test with stub elements
  confirmed the header, balances bar, create form, demo buttons, deal
  list and timeline render, and that loading the demo deals lists both
  seeded deals.
- Stage 6: tests. Results on Dec 4, 2026:
  - `node tests/run-tests.mjs`: 68 tests, 68 passed, 0 failed.
    Coverage: every legal state transition accepted; 10 illegal ones
    rejected with reasons; ledger fund/release/refund/split move exact
    cents and conserve the total (including an odd-cent split); verifier
    passes the seeded passing deliverables, fails the seeded failing
    deliverable on exactly the 3 expected checks with accurate reasons,
    and fails a near-miss deliverable on exactly 1 check; deal agent
    template sums and free-form price/deadline parsing with fallbacks.
  - `node tests/e2e.mjs`: PASSED. Happy path trace: CREATED -> FUNDED
    ($600 into escrow) -> IN_PROGRESS -> milestone 1 verified (3/3
    checks) and released ($240 to seller) -> milestone 2 verified (4/4
    checks) and released ($360) -> RELEASED, final balances buyer $0,
    escrow $0, seller $600, 9 events logged. Dispute path trace: failing
    delivery stays DELIVERED, release refused, dispute freezes the deal
    in DISPUTED with an evidence pack carrying the failing report,
    arbiter split of the $150 milestone pays seller $75 and returns $75
    to the buyer while escrow keeps the untouched $150 milestone 2,
    total conserved, decision and rationale logged, deal back to
    IN_PROGRESS for the remaining milestone.
- Stage 7: README.md written; this log completed.
- Stage 8 (coordinator): root index.html redirect added so GitHub Pages
  can serve the repo root and land visitors on app/ (Pages only serves
  the root or /docs folder, and the app lives in app/). Tests re-run by
  the coordinator after the final build commit: 68/68 unit tests pass,
  e2e passes, working tree clean.

REMAINING FOR SUBMISSION (not part of the build):
- Create the public GitHub repo margarinx2000/escrowpilot and push this
  history (gh CLI is not authenticated on this VM, so repo creation goes
  through the GitHub web UI), then enable GitHub Pages on main / root.
  Expected live demo URL: https://margarinx2000.github.io/escrowpilot/
  (redirects to /app/).
- Devpost submission form for Zyrelyx Global AI Hackathon (project name,
  tagline, description, repo link, live demo link) before
  Dec 7, 2026 00:00 EST.
- A technical walkthrough video showing the app running (judges review
  codebase + live deployment + video).

## Publication (4 Dec 2026, by the parent agent)
- Public repo created: https://github.com/margarinx2000/escrowpilot
- Pushed: master branch, all commits, via the VM SSH route.
- GitHub Pages enabled (master / root). Verified live by direct fetch 4 Dec 12:43 WIB:
  - https://margarinx2000.github.io/escrowpilot/ returns 200 (redirect page to ./app/)
  - https://margarinx2000.github.io/escrowpilot/app/ serves the app (title "EscrowPilot - autonomous escrow for freelance deals")
- Remaining for submission (deadline 7 Dec 12:00 WIB): technical walkthrough video (show to Mantri before upload) and the Devpost submission form.
