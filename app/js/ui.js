// ui.js - the single-page interface.
//
// Renders the whole app from orchestrator state and re-renders after
// every action. All dynamic text goes through escapeHtml and is inserted
// as markup built here; user-entered strings are never trusted as HTML.
//
// Layout:
//   header    - product name, tagline, buyer/seller role switcher
//   toolbar   - Load demo deals, Run the happy path, status line
//   balances  - buyer available / escrow held / seller earned for the
//               selected deal (or totals across deals)
//   create    - new deal form (template or free-form brief)
//   negotiate - while a draft is pending: the buyer/seller negotiation
//               panel, step-through or auto-run, then create the deal
//   deals     - deal list next to the selected deal's detail
//   detail    - the deal's negotiation transcript, milestones with
//               criteria, deliverable form, verifier report, dispute
//               and arbiter panel, and the Agent activity feed (the
//               agents' decision record, from reasoning.js)
//   timeline  - the append-only event log for the selected deal

import { listTemplates, describeCriterion } from './dealAgent.js';
import { Negotiation } from './negotiation.js';
import { agentActivityForDeal } from './reasoning.js';

export function termPhrase(kind, value) {
  if (kind === 'deadlineDays') return value === 1 ? '1 day' : `${value} days`;
  if (kind === 'revisions') {
    return value === 1 ? '1 revision round' : `${value} revision rounds`;
  }
  return `${value}`;
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function money(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class AppUI {
  constructor(headerEl, mainEl, orchestrator) {
    this.headerEl = headerEl;
    this.mainEl = mainEl;
    this.orch = orchestrator;
    this.role = 'buyer';
    this.selectedDealId = null;
    this.status = 'Load the demo deals, or create a deal of your own below.';
    this.running = false;
    this.pendingDraft = null;
    this.pendingNegotiation = null;
    this.negotiating = false;
  }

  get selectedDeal() {
    if (this.selectedDealId) {
      const deal = this.orch.getDeal(this.selectedDealId);
      if (deal) return deal;
    }
    const deals = this.orch.listDeals();
    return deals.length ? deals[deals.length - 1] : null;
  }

  setStatus(text) {
    this.status = text;
  }

  render() {
    this.renderHeader();
    this.renderMain();
  }

  renderHeader() {
    this.headerEl.innerHTML = `
      <div class="header-inner">
        <div>
          <h1>EscrowPilot</h1>
          <p class="tagline">Autonomous escrow for freelance deals: buyer and seller agents negotiate the terms, a verifier checks the delivery, an arbiter settles disputes.</p>
        </div>
        <div class="role-switcher" role="group" aria-label="Acting role">
          <span class="role-label">Acting as</span>
          <button type="button" data-role="buyer" class="${this.role === 'buyer' ? 'active' : ''}">Buyer</button>
          <button type="button" data-role="seller" class="${this.role === 'seller' ? 'active' : ''}">Seller</button>
        </div>
      </div>`;
    this.headerEl.querySelectorAll('[data-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.role = btn.getAttribute('data-role');
        this.setStatus(`You are now acting as the ${this.role}. Actions are logged under this role.`);
        this.render();
      });
    });
  }

  balancesHtml() {
    const deal = this.selectedDeal;
    let balances;
    let label;
    if (deal) {
      balances = this.orch.getBalances(deal.id) || { buyerAvailable: 0, escrowHeld: 0, sellerEarned: 0 };
      label = `Balances for "${escapeHtml(deal.title)}" (simulated ledger, cents-exact)`;
    } else {
      balances = { buyerAvailable: 0, escrowHeld: 0, sellerEarned: 0 };
      label = 'Balances (no deals yet)';
    }
    return `
      <section class="balances" aria-label="Balances">
        <h2>${label}</h2>
        <div class="balance-row">
          <div class="balance"><span class="balance-name">Buyer available</span><strong>${money(balances.buyerAvailable)}</strong></div>
          <div class="balance"><span class="balance-name">Held in escrow</span><strong>${money(balances.escrowHeld)}</strong></div>
          <div class="balance"><span class="balance-name">Seller earned</span><strong>${money(balances.sellerEarned)}</strong></div>
          <div class="balance"><span class="balance-name">Total (conserved)</span><strong>${money(balances.buyerAvailable + balances.escrowHeld + balances.sellerEarned)}</strong></div>
        </div>
      </section>`;
  }

  createFormHtml() {
    const options = listTemplates()
      .map((t) => `<option value="${t.id}">${escapeHtml(t.label)}</option>`)
      .join('');
    return `
      <section class="panel" aria-label="Create a deal">
        <h2>Create a deal</h2>
        <form id="create-form">
          <label>Template
            <select name="templateId">${options}</select>
          </label>
          <label>Title
            <input name="title" type="text" placeholder="Landing page for my shop">
          </label>
          <label>Total (USD)
            <input name="totalDollars" type="number" min="1" step="1" value="500">
          </label>
          <label>Deadline (days)
            <input name="deadlineDays" type="number" min="1" step="1" value="14">
          </label>
          <label class="wide">Or describe the job in plain language (the deal agent reads a $ price and a deadline from the text)
            <textarea name="brief" rows="3" placeholder="I need a landing page for my coffee shop, $600, finished in 14 days"></textarea>
          </label>
          <button type="submit" class="primary">Create deal</button>
        </form>
      </section>`;
  }

  // The negotiation transcript as alternating buyer/seller messages.
  // Used by the live negotiation panel and by the record kept on a
  // created deal.
  transcriptHtml(transcript) {
    if (!transcript || !transcript.length) {
      return '<p class="muted">No offers yet. Step through the exchange or auto-run it.</p>';
    }
    const rows = transcript
      .map(
        (e) => `
        <div class="msg msg-${e.side} ${e.kind === 'accept' ? 'msg-accept' : ''}">
          <div class="msg-head">
            <span class="msg-side">${e.side === 'seller' ? 'Seller agent' : 'Buyer agent'}${e.kind === 'accept' ? ' - accepts' : ''}</span>
            <span class="msg-offer">Round ${e.round}: ${money(e.priceCents)} - ${escapeHtml(termPhrase(e.termKind, e.termValue))}</span>
          </div>
          <p>${escapeHtml(e.reason)}</p>
        </div>`
      )
      .join('');
    return `<div class="transcript">${rows}</div>`;
  }

  negotiationPanelHtml() {
    if (!this.pendingDraft || !this.pendingNegotiation) return '';
    const draft = this.pendingDraft;
    const negotiation = this.pendingNegotiation;
    const agreed = negotiation.agreed;
    return `
      <section class="panel negotiation" aria-label="Negotiation">
        <h2>Negotiation: ${escapeHtml(draft.title)}</h2>
        <p class="muted">The draft proposes ${money(draft.priceCents)} with ${escapeHtml(termPhrase(draft.softTerm.kind, draft.softTerm.draftValue))} (${escapeHtml(draft.softTerm.label)}). The seller's floor is ${money(negotiation.bounds.floorCents)} and the buyer's ceiling is ${money(negotiation.bounds.ceilingCents)}. No deal exists until you create it on the agreed terms.</p>
        ${this.transcriptHtml(negotiation.transcript)}
        ${
          agreed
            ? `<p class="agreed">Agreed: <strong>${money(agreed.priceCents)}</strong> with ${escapeHtml(termPhrase(agreed.termKind, agreed.termValue))}, after ${agreed.rounds} round(s).</p>`
            : ''
        }
        <div class="actions">
          <button type="button" id="neg-step" ${agreed || this.negotiating ? 'disabled' : ''}>Next offer</button>
          <button type="button" id="neg-auto" ${agreed || this.negotiating ? 'disabled' : ''}>Auto-run negotiation</button>
          ${agreed ? '<button type="button" id="neg-create" class="primary">Create deal on these terms</button>' : ''}
          <button type="button" id="neg-discard">Discard draft</button>
        </div>
      </section>`;
  }

  // The negotiation record kept on a created deal, shown in its detail.
  negotiationRecordHtml(deal) {
    if (!deal.negotiation) return '';
    const n = deal.negotiation;
    return `
      <section class="negotiation-record">
        <h3>Negotiation</h3>
        <p class="muted">Before this deal existed, the buyer and seller agents negotiated: agreed <strong>${money(n.agreedPriceCents)}</strong> with ${escapeHtml(termPhrase(n.termKind, n.termValue))} after ${n.rounds} round(s), between the seller's floor of ${money(n.floorCents)} and the buyer's ceiling of ${money(n.ceilingCents)}.</p>
        ${this.transcriptHtml(n.transcript)}
      </section>`;
  }

  // The agents' decision record for the selected deal, rendered from
  // the real values by reasoning.js.
  activityHtml(deal) {
    const entries = agentActivityForDeal(deal);
    if (!entries.length) return '';
    const rows = entries
      .map(
        (e) => `
        <li>
          <span class="agent-badge">${escapeHtml(e.agent)}</span>
          <span>${escapeHtml(e.text)}</span>
        </li>`
      )
      .join('');
    return `
      <section class="activity">
        <h3>Agent activity</h3>
        <p class="muted">The agents' decision record, written from the values they actually computed.</p>
        <ul class="activity-list">${rows}</ul>
      </section>`;
  }

  dealListHtml() {
    const deals = this.orch.listDeals();
    if (!deals.length) {
      return `<section class="panel"><h2>Deals</h2><p class="muted">No deals yet. Load the demo deals or create one above.</p></section>`;
    }
    const selected = this.selectedDeal;
    const items = deals
      .map(
        (d) => `
        <li>
          <button type="button" class="deal-item ${selected && d.id === selected.id ? 'active' : ''}" data-deal="${d.id}">
            <span class="deal-item-title">${escapeHtml(d.title)}</span>
            <span class="deal-item-meta">${money(d.totalCents)} - <span class="badge state-${d.state}">${d.state}</span></span>
          </button>
        </li>`
      )
      .join('');
    return `<section class="panel"><h2>Deals</h2><ul class="deal-list">${items}</ul></section>`;
  }

  verifierReportHtml(milestone) {
    const report = milestone.verifierReport;
    if (!report) return '';
    const rows = report.checks
      .map(
        (c) => `
        <li class="${c.pass ? 'pass' : 'fail'}">
          <span class="check-mark">${c.pass ? 'PASS' : 'FAIL'}</span>
          <span>${escapeHtml(c.reason)}</span>
        </li>`
      )
      .join('');
    return `
      <div class="verifier-report">
        <h4>Verifier report: ${report.pass ? 'PASS' : 'FAIL'}</h4>
        <ul class="checks">${rows}</ul>
        <p class="muted">Checked by the deterministic criteria engine against the criteria agreed at deal creation.</p>
      </div>`;
  }

  milestoneHtml(deal, milestone) {
    const criteria = milestone.criteria
      .map((c) => `<li>${escapeHtml(describeCriterion(c))}</li>`)
      .join('');
    const demo = deal.demoDeliverables && deal.demoDeliverables[milestone.id];
    const canSubmit = deal.state === 'IN_PROGRESS' || deal.state === 'DELIVERED';
    const canRelease = deal.state === 'VERIFIED' && milestone.status === 'VERIFIED';
    const canDispute =
      ['FUNDED', 'IN_PROGRESS', 'DELIVERED', 'VERIFIED'].includes(deal.state) &&
      milestone.status !== 'RELEASED' &&
      milestone.status !== 'REFUNDED';
    return `
      <article class="milestone">
        <header class="milestone-head">
          <h3>${escapeHtml(milestone.title)}</h3>
          <span class="milestone-amount">${money(milestone.amountCents)}</span>
          <span class="badge state-${milestone.status}">${milestone.status}</span>
        </header>
        <h4>Acceptance criteria</h4>
        <ul class="criteria">${criteria}</ul>
        ${this.verifierReportHtml(milestone)}
        ${
          milestone.resolution
            ? `<p class="resolution">Arbiter decision: <strong>${escapeHtml(milestone.resolution.choice)}</strong> - ${escapeHtml(milestone.resolution.rationale)}</p>`
            : ''
        }
        <form class="deliver-form" data-milestone="${milestone.id}">
          <label>Deliverable text
            <textarea name="text" rows="5" placeholder="Paste the delivered work or a summary the criteria can check">${demo ? escapeHtml(demo.text) : ''}</textarea>
          </label>
          <label>File name
            <input name="fileName" type="text" value="${demo ? escapeHtml(demo.fileName) : ''}" placeholder="index.html, logo.svg, article.md">
          </label>
          <div class="actions">
            <button type="submit" ${canSubmit ? '' : 'disabled'}>Submit deliverable as ${this.role === 'seller' ? 'seller' : 'seller (switch role to Seller)'}</button>
            <button type="button" data-action="release" data-milestone="${milestone.id}" ${canRelease ? '' : 'disabled'}>Release payment</button>
          </div>
        </form>
        ${
          canDispute
            ? `<form class="dispute-form" data-milestone="${milestone.id}">
                 <label>Dispute reason
                   <input name="reason" type="text" placeholder="The delivery does not match what was promised">
                 </label>
                 <button type="submit">Open dispute</button>
               </form>`
            : ''
        }
      </article>`;
  }

  arbiterHtml(deal) {
    if (deal.state !== 'DISPUTED') return '';
    const disputed = deal.milestones.find((m) => m.status === 'DISPUTED');
    if (!disputed) return '';
    const report = disputed.verifierReport;
    const verdict = report
      ? report.pass
        ? 'Verifier verdict on the disputed milestone: PASS'
        : `Verifier verdict on the disputed milestone: FAIL (${report.checks.filter((c) => !c.pass).length} check(s) failed)`
      : 'No verifier report for the disputed milestone.';
    return `
      <section class="panel arbiter" aria-label="Arbiter panel">
        <h2>Arbiter panel</h2>
        <p>The deal is frozen. Evidence pack: deal terms, milestone "${escapeHtml(disputed.title)}" (${money(disputed.amountCents)}), its verifier report and the event timeline below.</p>
        <p><strong>${escapeHtml(verdict)}</strong></p>
        <div class="actions">
          <button type="button" data-resolve="release" data-milestone="${disputed.id}">Resolve: release to seller</button>
          <button type="button" data-resolve="refund" data-milestone="${disputed.id}">Resolve: refund buyer</button>
          <button type="button" data-resolve="split" data-milestone="${disputed.id}">Resolve: split 50/50</button>
        </div>
      </section>`;
  }

  dealDetailHtml() {
    const deal = this.selectedDeal;
    if (!deal) {
      return `<section class="panel"><h2>Deal detail</h2><p class="muted">Select or create a deal to see its milestones.</p></section>`;
    }
    const milestones = deal.milestones.map((m) => this.milestoneHtml(deal, m)).join('');
    return `
      <section class="panel deal-detail" aria-label="Deal detail">
        <div class="deal-head">
          <h2>${escapeHtml(deal.title)}</h2>
          <span class="badge state-${deal.state}">${deal.state}</span>
        </div>
        <p class="muted">${escapeHtml(deal.description || '')}</p>
        <p>Total ${money(deal.totalCents)} - deadline ${deal.deadlineDays} days${deal.revisionRounds != null ? ` - ${deal.revisionRounds} revision round(s) included` : ''} - buyer: ${escapeHtml(deal.buyer)} - seller: ${escapeHtml(deal.seller)} - template: ${escapeHtml(deal.templateId)}</p>
        ${this.negotiationRecordHtml(deal)}
        <div class="actions">
          <button type="button" data-action="fund" ${deal.state === 'CREATED' ? '' : 'disabled'}>Fund deal (buyer)</button>
          <button type="button" data-action="start" ${deal.state === 'FUNDED' ? '' : 'disabled'}>Start work (seller)</button>
        </div>
        ${milestones}
        ${this.activityHtml(deal)}
      </section>
      ${this.arbiterHtml(deal)}`;
  }

  timelineHtml() {
    const deal = this.selectedDeal;
    const events = deal ? this.orch.getEvents(deal.id) : this.orch.getEvents();
    if (!events.length) {
      return `<section class="panel"><h2>Event timeline</h2><p class="muted">No events yet.</p></section>`;
    }
    const rows = events
      .slice()
      .reverse()
      .map(
        (e) => `
        <li>
          <span class="event-seq">#${e.seq}</span>
          <span class="event-time">${escapeHtml(e.timestampISO)}</span>
          <span class="event-actor">${escapeHtml(e.actor)}</span>
          <span class="event-message">${escapeHtml(e.message)}</span>
        </li>`
      )
      .join('');
    return `<section class="panel"><h2>Event timeline ${deal ? `for "${escapeHtml(deal.title)}"` : ''}</h2><ol class="timeline">${rows}</ol></section>`;
  }

  renderMain() {
    this.mainEl.innerHTML = `
      <section class="toolbar panel">
        <div class="actions">
          <button type="button" id="load-demo" class="primary">Load demo deals</button>
          <button type="button" id="run-happy" class="primary" ${this.running ? 'disabled' : ''}>Run the happy path</button>
        </div>
        <p class="status" id="status-line">${escapeHtml(this.status)}</p>
      </section>
      ${this.balancesHtml()}
      ${this.createFormHtml()}
      ${this.negotiationPanelHtml()}
      <div class="columns">
        <div class="col-list">${this.dealListHtml()}</div>
        <div class="col-detail">${this.dealDetailHtml()}</div>
      </div>
      ${this.timelineHtml()}`;
    this.bindMain();
  }

  bindMain() {
    const loadBtn = this.mainEl.querySelector('#load-demo');
    if (loadBtn) loadBtn.addEventListener('click', () => this.loadDemoDeals());
    const runBtn = this.mainEl.querySelector('#run-happy');
    if (runBtn) runBtn.addEventListener('click', () => this.runHappyPath());

    const form = this.mainEl.querySelector('#create-form');
    if (form) {
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const data = new FormData(form);
        const brief = String(data.get('brief') || '').trim();
        const totalDollars = Number(data.get('totalDollars')) || 500;
        const deadlineDays = Number(data.get('deadlineDays')) || 14;
        let draft;
        if (brief) {
          draft = this.orch.draftFromBrief(brief, { totalDollars, deadlineDays, buyer: 'buyer', seller: 'seller' });
          this.setStatus(`Deal agent read your brief and drafted "${draft.title}" (${money(draft.priceCents)}, ${draft.deadlineDays} days, template: ${draft.templateId}). The buyer and seller agents now negotiate it below.`);
        } else {
          draft = this.orch.draftFromTemplate(
            String(data.get('templateId')),
            { title: String(data.get('title') || '').trim() || undefined, totalDollars, deadlineDays, buyer: 'buyer', seller: 'seller' }
          );
          this.setStatus(`Draft ready: "${draft.title}" (${money(draft.priceCents)}). The buyer and seller agents now negotiate the price and the ${draft.softTerm.label} below. No deal exists yet.`);
        }
        this.pendingDraft = draft;
        this.pendingNegotiation = new Negotiation(draft);
        this.render();
      });
    }

    const negStep = this.mainEl.querySelector('#neg-step');
    if (negStep) negStep.addEventListener('click', () => this.stepNegotiation());
    const negAuto = this.mainEl.querySelector('#neg-auto');
    if (negAuto) negAuto.addEventListener('click', () => this.autoNegotiation());
    const negCreate = this.mainEl.querySelector('#neg-create');
    if (negCreate) negCreate.addEventListener('click', () => this.createFromPending());
    const negDiscard = this.mainEl.querySelector('#neg-discard');
    if (negDiscard) negDiscard.addEventListener('click', () => {
      this.pendingDraft = null;
      this.pendingNegotiation = null;
      this.setStatus('Draft discarded. No deal was created.');
      this.render();
    });

    this.mainEl.querySelectorAll('[data-deal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedDealId = btn.getAttribute('data-deal');
        this.render();
      });
    });

    const deal = this.selectedDeal;
    if (!deal) return;

    const fundBtn = this.mainEl.querySelector('[data-action="fund"]');
    if (fundBtn) fundBtn.addEventListener('click', () => {
      const r = this.orch.fundDeal(deal.id, 'buyer');
      this.setStatus(r.ok ? `Funded "${deal.title}". The full amount is now held in escrow.` : `Funding failed: ${r.reason}`);
      this.render();
    });
    const startBtn = this.mainEl.querySelector('[data-action="start"]');
    if (startBtn) startBtn.addEventListener('click', () => {
      const r = this.orch.startWork(deal.id, 'seller');
      this.setStatus(r.ok ? 'Work started. The seller can now submit deliverables.' : `Start failed: ${r.reason}`);
      this.render();
    });

    this.mainEl.querySelectorAll('.deliver-form').forEach((f) => {
      f.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const milestoneId = f.getAttribute('data-milestone');
        const data = new FormData(f);
        const r = this.orch.submitDeliverable(
          deal.id,
          milestoneId,
          { text: String(data.get('text') || ''), fileName: String(data.get('fileName') || '') },
          'seller'
        );
        if (!r.ok) this.setStatus(`Submission failed: ${r.reason}`);
        else if (r.report.pass) this.setStatus('The verifier passed every check. The buyer can release this milestone.');
        else this.setStatus('The verifier found problems. Read the report on the milestone: revise and resubmit, or open a dispute.');
        this.render();
      });
    });

    this.mainEl.querySelectorAll('[data-action="release"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = this.orch.releaseMilestone(deal.id, btn.getAttribute('data-milestone'), 'buyer');
        this.setStatus(r.ok ? 'Milestone released and paid to the seller.' : `Release failed: ${r.reason}`);
        this.render();
      });
    });

    this.mainEl.querySelectorAll('.dispute-form').forEach((f) => {
      f.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const data = new FormData(f);
        const r = this.orch.openDispute(
          deal.id,
          f.getAttribute('data-milestone'),
          this.role,
          String(data.get('reason') || '').trim() || 'Delivery does not match the agreed criteria'
        );
        this.setStatus(r.ok ? 'Dispute opened. The deal is frozen and the arbiter panel is ready below the deal detail.' : `Dispute failed: ${r.reason}`);
        this.render();
      });
    });

    this.mainEl.querySelectorAll('[data-resolve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = this.orch.resolveDispute(deal.id, btn.getAttribute('data-milestone'), btn.getAttribute('data-resolve'), 'arbiter');
        this.setStatus(r.ok ? `Dispute resolved: ${r.rationale}` : `Resolution failed: ${r.reason}`);
        this.render();
      });
    });
  }

  stepNegotiation() {
    if (!this.pendingNegotiation || this.pendingNegotiation.done) return;
    this.pendingNegotiation.step();
    if (this.pendingNegotiation.done) {
      const a = this.pendingNegotiation.agreed;
      this.setStatus(`The agents agreed: ${money(a.priceCents)} with ${termPhrase(a.termKind, a.termValue)}. Create the deal on these terms, or discard the draft.`);
    }
    this.render();
  }

  async autoNegotiation() {
    if (this.negotiating || !this.pendingNegotiation) return;
    this.negotiating = true;
    try {
      while (this.pendingNegotiation && !this.pendingNegotiation.done) {
        this.pendingNegotiation.step();
        this.render();
        await sleep(650);
      }
      if (this.pendingNegotiation) {
        const a = this.pendingNegotiation.agreed;
        this.setStatus(`The agents agreed: ${money(a.priceCents)} with ${termPhrase(a.termKind, a.termValue)}. Create the deal on these terms, or discard the draft.`);
      }
    } finally {
      this.negotiating = false;
      this.render();
    }
  }

  createFromPending() {
    if (!this.pendingDraft || !this.pendingNegotiation || !this.pendingNegotiation.done) return;
    const deal = this.orch.createFromNegotiation(this.pendingDraft, this.pendingNegotiation, this.role);
    this.pendingDraft = null;
    this.pendingNegotiation = null;
    this.selectedDealId = deal.id;
    this.setStatus(`Deal created on the negotiated terms: "${deal.title}" (${money(deal.totalCents)}). Fund it to begin.`);
    this.render();
  }

  async loadDemoDeals() {
    const { loadSeedDeals } = await import('./seed.js');
    const deals = loadSeedDeals(this.orch);
    this.selectedDealId = deals[0].id;
    this.setStatus('Demo deals loaded: the Kopi Senja landing page (happy path) and the Evergreen logo (dispute path). Each was negotiated by the agents first - the transcript is in its detail panel. Pick "Run the happy path" to watch the first one complete.');
    this.render();
    return deals;
  }

  findHappyDeal() {
    return (
      this.orch.listDeals().find((d) => d.templateId === 'landing-page' && d.demoDeliverables) || null
    );
  }

  // Guided demo: fund -> start -> deliver -> verify -> release for both
  // milestones of the seeded landing-page deal, with short delays so a
  // judge can follow each step. Runs in well under two minutes.
  async runHappyPath() {
    if (this.running) return;
    let deal = this.findHappyDeal();
    if (!deal || deal.state === 'RELEASED') {
      const deals = await this.loadDemoDeals();
      deal = deals[0];
    }
    this.selectedDealId = deal.id;
    this.running = true;
    let stepNo = 0;
    const step = async (text) => {
      stepNo += 1;
      this.setStatus(`Step ${stepNo}: ${text}`);
      this.render();
      await sleep(900);
    };
    try {
      if (deal.negotiation && deal.state === 'CREATED') {
        const n = deal.negotiation;
        await step(`before any money moved, the buyer and seller agents negotiated this deal: agreed ${money(n.agreedPriceCents)} with ${termPhrase(n.termKind, n.termValue)} after ${n.rounds} rounds. The full transcript is in the deal detail below.`);
      }
      if (deal.state === 'CREATED') {
        this.orch.fundDeal(deal.id, 'buyer');
        await step(`buyer funded "${deal.title}". ${money(deal.totalCents)} is held in escrow.`);
      }
      if (deal.state === 'FUNDED') {
        this.orch.startWork(deal.id, 'seller');
        await step('seller started work.');
      }
      for (const milestone of deal.milestones) {
        if (milestone.status === 'RELEASED') continue;
        if (deal.state === 'IN_PROGRESS' || deal.state === 'DELIVERED') {
          const demo = deal.demoDeliverables[milestone.id];
          const r = this.orch.submitDeliverable(deal.id, milestone.id, demo, 'seller');
          await step(
            `Deliverable submitted for "${milestone.title}". Verifier verdict: ${r.report && r.report.pass ? 'PASS, every check green.' : 'see the report.'}`
          );
        }
        if (deal.state === 'VERIFIED' && milestone.status === 'VERIFIED') {
          this.orch.releaseMilestone(deal.id, milestone.id, 'buyer');
          await step(`Buyer released ${money(milestone.amountCents)} for "${milestone.title}" to the seller.`);
        }
      }
      const b = this.orch.getBalances(deal.id);
      this.setStatus(
        `Happy path complete. Deal state: ${deal.state}. Seller earned ${money(b.sellerEarned)}, escrow holds ${money(b.escrowHeld)}. The full story is in the event timeline.`
      );
    } finally {
      this.running = false;
      this.render();
    }
  }
}

export function mountApp(headerEl, mainEl, orchestrator) {
  const ui = new AppUI(headerEl, mainEl, orchestrator);
  ui.render();
  return ui;
}
