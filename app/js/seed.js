// seed.js - two seeded demo deals.
//
// 1. Happy path: a landing page for a coffee brand, $600, two milestones.
//    Each milestone has a ready-made passing deliverable stored on the
//    deal as demoDeliverables, so the guided demo can submit it and watch
//    verification pass and the money release.
// 2. Dispute path: a logo design, $300, two milestones. The stored
//    deliverable for milestone 1 fails verification three ways (wrong
//    file type, missing required keyword, below the minimum word count),
//    so it can be taken to a dispute and resolved by the arbiter.
//
// buildSeedDeals() returns the plain deal objects (used by the unit
// tests). loadSeedDeals() is what the app runs: each deal is DRAFTED
// and NEGOTIATED through the orchestrator first, so a judge opening a
// demo deal sees the buyer/seller negotiation transcript in its
// timeline and detail panel before any money moves. The negotiation
// settles at the brief price, so the demo totals stay $600 and $300.

import { createDealFromTemplate } from './dealAgent.js';
import { runNegotiation } from './negotiation.js';

function repeatSentence(sentence, times) {
  return Array(times).fill(sentence).join(' ');
}

const COFFEE_SENTENCE =
  'Our coffee is roasted in small batches every morning so each cup tastes fresh, warm and honest for the people who gather around our table.';

const HAPPY_M1_TEXT = [
  '## Hero',
  'Kopi Senja, coffee for slow mornings. ' +
    repeatSentence(COFFEE_SENTENCE, 4),
  '## Our story',
  repeatSentence(COFFEE_SENTENCE, 3) +
    ' The shop began as a family stall and still buys beans directly from farmers we know by name.',
  '## Menu',
  repeatSentence(COFFEE_SENTENCE, 3) +
    ' Espresso, tubruk, cold brew and single origin pour overs are served all day with homemade snacks.',
].join('\n\n');

const HAPPY_M2_TEXT = [
  '## Hero',
  'Kopi Senja, coffee for slow mornings. ' +
    repeatSentence(COFFEE_SENTENCE, 5),
  '## Our story',
  repeatSentence(COFFEE_SENTENCE, 4),
  '## Menu',
  repeatSentence(COFFEE_SENTENCE, 4) +
    ' Every coffee on the menu lists its origin, roast level and tasting notes so guests can choose with confidence.',
  '## Reviews',
  repeatSentence(COFFEE_SENTENCE, 4) +
    ' Regulars describe the room as calm, the staff as kind and the coffee as the best start to a working day.',
  '## Checkout',
  repeatSentence(COFFEE_SENTENCE, 5) +
    ' At checkout, guests confirm their coffee order, pick a pickup time, and pay at the counter or by card. The checkout summary repeats the order before payment so there are no surprises.',
].join('\n\n');

// The failing deliverable: a .jpg file (promised svg or png), no mention
// of the required keyword "evergreen", and far below 50 words.
const FAILING_DELIVERABLE = {
  text: 'Here is a quick logo draft.',
  fileName: 'logo-draft.jpg',
  fileSizeBytes: 48210,
};

export function buildSeedDeals() {
  const happy = createDealFromTemplate('landing-page', {
    title: 'Landing page for Kopi Senja coffee brand',
    description:
      'A one-page site for a small coffee brand: hero, story, menu, reviews and a simple checkout section.',
    totalCents: 60000,
    deadlineDays: 14,
    buyer: 'buyer',
    seller: 'seller',
  });
  happy.demoDeliverables = {
    m1: {
      text: HAPPY_M1_TEXT,
      fileName: 'index.html',
      fileSizeBytes: HAPPY_M1_TEXT.length,
    },
    m2: {
      text: HAPPY_M2_TEXT,
      fileName: 'index.html',
      fileSizeBytes: HAPPY_M2_TEXT.length,
    },
  };

  const dispute = createDealFromTemplate('logo-design', {
    title: 'Logo design for Evergreen Studio',
    description:
      'A clean evergreen logo for a small design studio, delivered as vector and png files.',
    totalCents: 30000,
    deadlineDays: 10,
    buyer: 'buyer',
    seller: 'seller',
  });
  dispute.demoDeliverables = {
    m1: { ...FAILING_DELIVERABLE },
  };

  return [
    { key: 'happy', deal: happy },
    { key: 'dispute', deal: dispute },
  ];
}

const SEED_SPECS = [
  {
    key: 'happy',
    templateId: 'landing-page',
    options: {
      title: 'Landing page for Kopi Senja coffee brand',
      description:
        'A one-page site for a small coffee brand: hero, story, menu, reviews and a simple checkout section.',
      totalCents: 60000,
      deadlineDays: 14,
      buyer: 'buyer',
      seller: 'seller',
    },
    demoDeliverables: () => ({
      m1: {
        text: HAPPY_M1_TEXT,
        fileName: 'index.html',
        fileSizeBytes: HAPPY_M1_TEXT.length,
      },
      m2: {
        text: HAPPY_M2_TEXT,
        fileName: 'index.html',
        fileSizeBytes: HAPPY_M2_TEXT.length,
      },
    }),
  },
  {
    key: 'dispute',
    templateId: 'logo-design',
    options: {
      title: 'Logo design for Evergreen Studio',
      description:
        'A clean evergreen logo for a small design studio, delivered as vector and png files.',
      totalCents: 30000,
      deadlineDays: 10,
      buyer: 'buyer',
      seller: 'seller',
    },
    demoDeliverables: () => ({
      m1: { ...FAILING_DELIVERABLE },
    }),
  },
];

// Load both seed deals onto an orchestrator the way a real deal is
// born: draft, negotiate, then create on the agreed terms. The demo
// deliverables are attached to the created deals. Returns the deals.
export function loadSeedDeals(orchestrator) {
  return SEED_SPECS.map((spec) => {
    const draft = orchestrator.draftFromTemplate(spec.templateId, spec.options);
    const deal = orchestrator.createFromNegotiation(draft, runNegotiation(draft), 'system');
    deal.demoDeliverables = spec.demoDeliverables();
    return deal;
  });
}

export const SEED_TEXTS = { HAPPY_M1_TEXT, HAPPY_M2_TEXT, FAILING_DELIVERABLE };
