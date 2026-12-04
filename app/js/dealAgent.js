// dealAgent.js - turns a plain-language brief into structured escrow terms.
//
// Entry points:
//  - draftFromTemplate(templateId, options) / draftFromBrief(text, options):
//    build a DRAFT - the proposed terms before any deal exists. A draft
//    carries the proposed price, the deadline, and the soft term the
//    buyer and seller agents will negotiate over (revision rounds or
//    deadline days, fixed per template), plus a scope summary the
//    negotiation reasons cite.
//  - createDealFromDraft(draft, agreed): turn a draft plus the agreed
//    terms (from the negotiation module) into the deal object the vault
//    holds. The agreed price becomes the deal total exactly; an agreed
//    deadline-days term becomes the deal deadline; an agreed revisions
//    term is recorded on the deal as revisionRounds.
//  - createDealFromTemplate(templateId, options): pick a template from the
//    library; each template carries default milestone splits (percent of
//    the total) and acceptance criteria per milestone. Skips negotiation
//    and builds straight from the draft terms.
//  - createDealFromBrief(text, options): free-form mode. A small parser
//    extracts a price ($ amounts) and a deadline (in days) from the text
//    with simple heuristics; anything it cannot find falls back to the
//    values the caller supplied from a form. It then builds the deal on
//    the closest matching template (keyword match), or a generic
//    two-milestone shape when nothing matches.
//
// A deal object:
// {
//   id, title, description, templateId, buyer, seller,
//   totalCents, deadlineDays, state: 'CREATED', createdAtISO, updatedAtISO,
//   milestones: [{ id, title, amountCents, criteria: [...], status: 'PENDING',
//                  deliverable: null, verifierReport: null }]
// }
//
// Criterion shapes:
//   { type: 'minWords', value }
//   { type: 'requiredKeywords', words: [...], mode: 'all' | 'any' }
//   { type: 'fileTypes', extensions: [...] }
//   { type: 'deadlineDays', value }
//   { type: 'minSections', value }

function splitAmounts(totalCents, percents) {
  // Integer cents that always sum exactly to totalCents: every milestone
  // but the last is floored, the last takes the remainder.
  const amounts = [];
  let used = 0;
  percents.forEach((pct, i) => {
    if (i === percents.length - 1) {
      amounts.push(totalCents - used);
    } else {
      const amt = Math.floor((totalCents * pct) / 100);
      amounts.push(amt);
      used += amt;
    }
  });
  return amounts;
}

function milestoneSpecs(template, deadlineDays) {
  // Build fresh criterion objects per deal so deals never share references.
  return template.milestones.map((m) => ({
    title: m.title,
    percent: m.percent,
    criteria: m.criteria.map((c) => {
      const copy = JSON.parse(JSON.stringify(c));
      if (copy.type === 'deadlineDays' && copy.value == null) {
        copy.value = deadlineDays;
      }
      return copy;
    }),
  }));
}

export const TEMPLATES = {
  'logo-design': {
    id: 'logo-design',
    label: 'Logo design',
    keywords: ['logo', 'brand mark', 'branding'],
    defaultDeadlineDays: 10,
    softTerm: { kind: 'revisions', draftValue: 2 },
    milestones: [
      {
        title: 'Initial concepts',
        percent: 50,
        criteria: [
          { type: 'fileTypes', extensions: ['svg', 'png'] },
          { type: 'requiredKeywords', words: ['evergreen'], mode: 'all' },
          { type: 'minWords', value: 50 },
        ],
      },
      {
        title: 'Final files and handover',
        percent: 50,
        criteria: [
          { type: 'fileTypes', extensions: ['svg', 'png'] },
          { type: 'minWords', value: 30 },
          { type: 'deadlineDays', value: null },
        ],
      },
    ],
  },
  'article-writing': {
    id: 'article-writing',
    label: 'Article writing',
    keywords: ['article', 'blog post', 'write', 'writing', 'essay'],
    defaultDeadlineDays: 7,
    softTerm: { kind: 'revisions', draftValue: 1 },
    milestones: [
      {
        title: 'Outline and draft opening',
        percent: 30,
        criteria: [
          { type: 'minWords', value: 100 },
          { type: 'minSections', value: 3 },
        ],
      },
      {
        title: 'Full article',
        percent: 70,
        criteria: [
          { type: 'minWords', value: 800 },
          { type: 'requiredKeywords', words: ['guide'], mode: 'any' },
          { type: 'deadlineDays', value: null },
        ],
      },
    ],
  },
  'landing-page': {
    id: 'landing-page',
    label: 'Landing page',
    keywords: ['landing page', 'web page', 'website', 'homepage'],
    defaultDeadlineDays: 14,
    softTerm: { kind: 'deadlineDays' },
    milestones: [
      {
        title: 'Hero and first sections',
        percent: 40,
        criteria: [
          { type: 'minWords', value: 120 },
          { type: 'minSections', value: 3 },
          { type: 'requiredKeywords', words: ['coffee'], mode: 'all' },
        ],
      },
      {
        title: 'Complete page with checkout',
        percent: 60,
        criteria: [
          { type: 'minWords', value: 300 },
          { type: 'minSections', value: 5 },
          { type: 'requiredKeywords', words: ['coffee', 'checkout'], mode: 'all' },
          { type: 'deadlineDays', value: null },
        ],
      },
    ],
  },
  'data-entry': {
    id: 'data-entry',
    label: 'Data entry',
    keywords: ['data entry', 'spreadsheet', 'csv', 'records', 'transcribe'],
    defaultDeadlineDays: 5,
    softTerm: { kind: 'deadlineDays' },
    milestones: [
      {
        title: 'Sample batch',
        percent: 50,
        criteria: [
          { type: 'fileTypes', extensions: ['csv', 'xlsx'] },
          { type: 'minWords', value: 40 },
        ],
      },
      {
        title: 'Complete dataset',
        percent: 50,
        criteria: [
          { type: 'fileTypes', extensions: ['csv', 'xlsx'] },
          { type: 'minWords', value: 100 },
          { type: 'deadlineDays', value: null },
        ],
      },
    ],
  },
};

export function listTemplates() {
  return Object.values(TEMPLATES).map((t) => ({
    id: t.id,
    label: t.label,
    defaultDeadlineDays: t.defaultDeadlineDays,
    milestoneCount: t.milestones.length,
  }));
}

function buildDeal({ id, title, description, templateId, template, buyer, seller, totalCents, deadlineDays }) {
  const specs = milestoneSpecs(template, deadlineDays);
  const percents = specs.map((s) => s.percent);
  const amounts = splitAmounts(totalCents, percents);
  const now = new Date().toISOString();
  return {
    id: id || null,
    title,
    description: description || '',
    templateId,
    buyer: buyer || 'buyer',
    seller: seller || 'seller',
    totalCents,
    deadlineDays,
    state: 'CREATED',
    createdAtISO: now,
    updatedAtISO: now,
    milestones: specs.map((spec, i) => ({
      id: `m${i + 1}`,
      title: spec.title,
      amountCents: amounts[i],
      criteria: spec.criteria,
      status: 'PENDING',
      deliverable: null,
      verifierReport: null,
    })),
  };
}

// ------------------------------------------------------------------
// Drafts: the proposed terms the buyer and seller agents negotiate over
// before a deal exists. A draft is plain serialisable data:
// {
//   id, title, description, templateId, buyer, seller,
//   priceCents,            // the price named in the brief / form
//   deadlineDays,          // the deadline in the draft
//   softTerm: {            // the one non-price term under negotiation
//     kind: 'revisions' | 'deadlineDays',
//     label,               // 'revision rounds' | 'deadline'
//     draftValue,          // the value in the draft
//     sellerAsk,           // where the seller opens
//     buyerAsk,            // where the buyer opens
//   },
//   scope: { milestoneCount, criteriaCount },
// }
//
// Ask rules (deterministic, derived from the draft value):
//  - revisions: the seller opens one round under the draft, the buyer
//    one round over it (more revisions cost the seller, help the buyer).
//  - deadlineDays: the seller opens 3 days over the draft (more time),
//    the buyer 2 days under it (faster), never below 1 day.
// ------------------------------------------------------------------

function softTermFor(template, deadlineDays) {
  const spec = template.softTerm || { kind: 'deadlineDays' };
  if (spec.kind === 'revisions') {
    const draftValue = spec.draftValue;
    return {
      kind: 'revisions',
      label: 'revision rounds',
      draftValue,
      sellerAsk: Math.max(0, draftValue - 1),
      buyerAsk: draftValue + 1,
    };
  }
  return {
    kind: 'deadlineDays',
    label: 'deadline',
    draftValue: deadlineDays,
    sellerAsk: deadlineDays + 3,
    buyerAsk: Math.max(1, deadlineDays - 2),
  };
}

function scopeOf(template) {
  return {
    milestoneCount: template.milestones.length,
    criteriaCount: template.milestones.reduce((n, m) => n + m.criteria.length, 0),
  };
}

function buildDraft({ id, title, description, template, buyer, seller, priceCents, deadlineDays }) {
  return {
    id: id || null,
    title,
    description: description || '',
    templateId: template.id,
    buyer: buyer || 'buyer',
    seller: seller || 'seller',
    priceCents,
    deadlineDays,
    softTerm: softTermFor(template, deadlineDays),
    scope: scopeOf(template),
  };
}

export function draftFromTemplate(templateId, options) {
  const opts = options || {};
  const template = TEMPLATES[templateId];
  if (!template) {
    throw new Error(`Unknown template "${templateId}". Known: ${Object.keys(TEMPLATES).join(', ')}`);
  }
  const deadlineDays =
    Number.isInteger(opts.deadlineDays) && opts.deadlineDays > 0
      ? opts.deadlineDays
      : template.defaultDeadlineDays;
  return buildDraft({
    id: opts.id || null,
    title: opts.title || template.label,
    description: opts.description || '',
    template,
    buyer: opts.buyer,
    seller: opts.seller,
    priceCents: resolveTotalCents(opts),
    deadlineDays,
  });
}

export function draftFromBrief(text, options) {
  const opts = options || {};
  const parsed = parseBrief(text);
  const matched = matchTemplate(text);
  const template = matched || GENERIC_TEMPLATE;

  const priceCents =
    parsed.priceCents != null
      ? parsed.priceCents
      : resolveTotalCents(opts);
  const deadlineDays =
    parsed.deadlineDays != null && parsed.deadlineDays > 0
      ? parsed.deadlineDays
      : Number.isInteger(opts.deadlineDays) && opts.deadlineDays > 0
        ? opts.deadlineDays
        : template.defaultDeadlineDays;

  const firstLine = String(text || '').split('\n').map((s) => s.trim()).find(Boolean);
  return buildDraft({
    id: opts.id || null,
    title: opts.title || (firstLine ? firstLine.slice(0, 80) : template.label),
    description: String(text || ''),
    template,
    buyer: opts.buyer,
    seller: opts.seller,
    priceCents,
    deadlineDays,
  });
}

// Turn a draft plus the negotiated agreement into the deal object.
// agreed = { priceCents, termKind, termValue }. The agreed price becomes
// the deal total exactly. An agreed deadline term replaces the draft
// deadline; an agreed revisions term is recorded on the deal.
export function createDealFromDraft(draft, agreed) {
  if (!draft) throw new Error('createDealFromDraft: a draft is required');
  if (!agreed || !Number.isInteger(agreed.priceCents) || agreed.priceCents <= 0) {
    throw new Error('createDealFromDraft: agreed.priceCents must be a positive integer');
  }
  const template = TEMPLATES[draft.templateId] || GENERIC_TEMPLATE;
  const deadlineDays =
    agreed.termKind === 'deadlineDays' ? agreed.termValue : draft.deadlineDays;
  const deal = buildDeal({
    id: draft.id || null,
    title: draft.title,
    description: draft.description,
    templateId: template.id,
    template,
    buyer: draft.buyer,
    seller: draft.seller,
    totalCents: agreed.priceCents,
    deadlineDays,
  });
  if (agreed.termKind === 'revisions') {
    deal.revisionRounds = agreed.termValue;
  }
  return deal;
}

export function createDealFromTemplate(templateId, options) {
  const draft = draftFromTemplate(templateId, options);
  return createDealFromDraft(draft, {
    priceCents: draft.priceCents,
    termKind: draft.softTerm.kind,
    termValue: draft.softTerm.draftValue,
  });
}

function resolveTotalCents(opts) {
  if (Number.isInteger(opts.totalCents) && opts.totalCents > 0) return opts.totalCents;
  if (typeof opts.totalDollars === 'number' && opts.totalDollars > 0) {
    return Math.round(opts.totalDollars * 100);
  }
  return 50000; // $500 default when nothing is supplied
}

// Parse a free-form brief. Returns { priceCents, deadlineDays } where each
// field is null when the text does not state it. Heuristics, kept honest:
//  - price: the first "$<number>" amount in the text.
//  - deadline: the first "<n> day(s)" phrase, or "<n> week(s)" times 7.
export function parseBrief(text) {
  const out = { priceCents: null, deadlineDays: null };
  if (typeof text !== 'string' || !text.trim()) return out;

  const priceMatch = text.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
  if (priceMatch) {
    const dollars = Number(priceMatch[1].replace(/,/g, ''));
    if (Number.isFinite(dollars) && dollars > 0) {
      out.priceCents = Math.round(dollars * 100);
    }
  }

  const dayMatch = text.match(/(\d+)\s*days?\b/i);
  if (dayMatch) {
    out.deadlineDays = Number(dayMatch[1]);
  } else {
    const weekMatch = text.match(/(\d+)\s*weeks?\b/i);
    if (weekMatch) out.deadlineDays = Number(weekMatch[1]) * 7;
  }
  return out;
}

function matchTemplate(text) {
  const lower = ` ${String(text || '').toLowerCase()} `;
  for (const template of Object.values(TEMPLATES)) {
    if (template.keywords.some((k) => lower.includes(k))) return template;
  }
  return null;
}

const GENERIC_TEMPLATE = {
  id: 'generic',
  label: 'General job',
  defaultDeadlineDays: 14,
  softTerm: { kind: 'deadlineDays' },
  milestones: [
    {
      title: 'First delivery',
      percent: 50,
      criteria: [{ type: 'minWords', value: 50 }],
    },
    {
      title: 'Final delivery',
      percent: 50,
      criteria: [
        { type: 'minWords', value: 100 },
        { type: 'deadlineDays', value: null },
      ],
    },
  ],
};

export function createDealFromBrief(text, options) {
  const draft = draftFromBrief(text, options);
  return createDealFromDraft(draft, {
    priceCents: draft.priceCents,
    termKind: draft.softTerm.kind,
    termValue: draft.softTerm.draftValue,
  });
}

// Human-readable summary of one criterion, used in the UI and reports.
export function describeCriterion(criterion) {
  switch (criterion.type) {
    case 'minWords':
      return `At least ${criterion.value} words`;
    case 'requiredKeywords':
      return `Text mentions ${criterion.mode === 'any' ? 'at least one of' : 'all of'}: ${criterion.words.join(', ')}`;
    case 'fileTypes':
      return `File type is one of: ${criterion.extensions.join(', ')}`;
    case 'deadlineDays':
      return `Delivered within ${criterion.value} days of the deal starting`;
    case 'minSections':
      return `At least ${criterion.value} sections`;
    default:
      return `Criterion: ${criterion.type}`;
  }
}
