// verifier.js - the criteria engine.
//
// verify(milestone, deliverable, deal) runs one check per criterion on the
// milestone and returns:
// {
//   pass: boolean,               // true only if every check passes
//   checks: [{ criterion, pass, reason, measuredValue, requiredValue }],
//   checkedAtISO
// }
//
// measuredValue is what the check actually measured in the deliverable
// (a word count, a file extension, the keywords found, elapsed days);
// requiredValue is what the criterion demanded. The reasoning renderer
// (reasoning.js) builds the agents' decision record from these two
// fields, so explanations always quote real numbers, never invented
// ones. Either field is null when a check cannot produce it (unknown
// criterion type, or a deadline with no usable timestamps).
//
// deliverable = { text, fileName, fileSizeBytes, submittedAtISO }
//
// This is a deterministic criteria engine: same input, same verdict, and
// every reason states the measured value next to the promised value. It
// is NOT a language model and does not judge taste or quality beyond the
// agreed, checkable criteria.
//
// Plug-in point: LlmVerifier below has exactly the same verify signature.
// A future model-backed verifier can implement that class and be swapped
// in wherever a verifier is accepted, without touching the orchestrator.
// The shipped stub delegates to the criteria engine, so behaviour today
// is identical and honestly labelled.

export function countWords(text) {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function countSections(text) {
  if (typeof text !== 'string') return 0;
  const headings = text.match(/(^|\n)#{1,6}\s+\S/g) || [];
  const sectionTags = text.match(/<section\b/gi) || [];
  return headings.length + sectionTags.length;
}

export function fileExtension(fileName) {
  if (typeof fileName !== 'string') return '';
  const clean = fileName.trim().toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1);
}

function checkMinWords(criterion, deliverable) {
  const count = countWords(deliverable.text);
  const pass = count >= criterion.value;
  return {
    criterion,
    pass,
    measuredValue: count,
    requiredValue: criterion.value,
    reason: pass
      ? `Word count ${count} meets the minimum of ${criterion.value}`
      : `Word count ${count} is below the minimum of ${criterion.value}`,
  };
}

function checkRequiredKeywords(criterion, deliverable) {
  const haystack = `${deliverable.text || ''} ${deliverable.fileName || ''}`.toLowerCase();
  const words = criterion.words || [];
  const found = words.filter((w) => haystack.includes(String(w).toLowerCase()));
  const missing = words.filter((w) => !found.includes(w));
  const mode = criterion.mode === 'any' ? 'any' : 'all';
  const pass = mode === 'any' ? found.length > 0 : missing.length === 0;
  let reason;
  if (pass) {
    reason =
      mode === 'any'
        ? `Found required keyword(s): ${found.join(', ')} (any one of: ${words.join(', ')})`
        : `All required keywords present: ${words.join(', ')}`;
  } else {
    reason =
      mode === 'any'
        ? `None of the required keywords found. Expected at least one of: ${words.join(', ')}`
        : `Missing required keyword(s): ${missing.join(', ')} (required: ${words.join(', ')})`;
  }
  return {
    criterion,
    pass,
    measuredValue: found.length ? found.join(', ') : 'none of the required words',
    requiredValue: words.join(', '),
    reason,
  };
}

function checkFileTypes(criterion, deliverable) {
  const ext = fileExtension(deliverable.fileName);
  const allowed = (criterion.extensions || []).map((e) => String(e).toLowerCase());
  const pass = ext !== '' && allowed.includes(ext);
  return {
    criterion,
    pass,
    measuredValue: ext ? `.${ext}` : '(none)',
    requiredValue: allowed.join(', '),
    reason: pass
      ? `File type .${ext} is one of the promised types: ${allowed.join(', ')}`
      : `File type ${ext ? '.' + ext : '(none)'} is not in the promised types: ${allowed.join(', ')}`,
  };
}

function checkDeadlineDays(criterion, deliverable, deal) {
  const submitted = Date.parse(deliverable.submittedAtISO || '');
  const created = deal ? Date.parse(deal.createdAtISO || '') : NaN;
  if (!Number.isFinite(submitted) || !Number.isFinite(created)) {
    return {
      criterion,
      pass: false,
      measuredValue: null,
      requiredValue: criterion.value,
      reason: 'Deadline cannot be checked: missing deal start or submission time',
    };
  }
  const elapsedDays = (submitted - created) / 86400000;
  const pass = elapsedDays <= criterion.value;
  const shown = Math.max(0, Math.round(elapsedDays * 10) / 10);
  return {
    criterion,
    pass,
    measuredValue: shown,
    requiredValue: criterion.value,
    reason: pass
      ? `Delivered ${shown} day(s) after the deal started, within the ${criterion.value} day deadline`
      : `Delivered ${shown} day(s) after the deal started, past the ${criterion.value} day deadline`,
  };
}

function checkMinSections(criterion, deliverable) {
  const count = countSections(deliverable.text);
  const pass = count >= criterion.value;
  return {
    criterion,
    pass,
    measuredValue: count,
    requiredValue: criterion.value,
    reason: pass
      ? `Section count ${count} meets the minimum of ${criterion.value}`
      : `Section count ${count} is below the minimum of ${criterion.value}`,
  };
}

const CHECKERS = {
  minWords: checkMinWords,
  requiredKeywords: checkRequiredKeywords,
  fileTypes: checkFileTypes,
  deadlineDays: checkDeadlineDays,
  minSections: checkMinSections,
};

export function verify(milestone, deliverable, deal) {
  const d = deliverable || {};
  const criteria = (milestone && milestone.criteria) || [];
  const checks = criteria.map((criterion) => {
    const checker = CHECKERS[criterion.type];
    if (!checker) {
      return {
        criterion,
        pass: false,
        measuredValue: null,
        requiredValue: null,
        reason: `Unknown criterion type "${criterion.type}" cannot be verified`,
      };
    }
    return checker(criterion, d, deal);
  });
  return {
    pass: checks.every((c) => c.pass),
    checks,
    checkedAtISO: new Date().toISOString(),
  };
}

export class CriteriaVerifier {
  verify(milestone, deliverable, deal) {
    return verify(milestone, deliverable, deal);
  }
}

// Plug-in point for a future model-backed verifier. Same signature as the
// criteria engine. The stub shipped here delegates to the criteria engine:
// it adds no model judgement of its own, and reports say so.
export class LlmVerifier {
  constructor(fallback) {
    this.fallback = fallback || new CriteriaVerifier();
    this.isStub = true;
  }

  verify(milestone, deliverable, deal) {
    const report = this.fallback.verify(milestone, deliverable, deal);
    return { ...report, engine: 'criteria-engine (LlmVerifier stub)' };
  }
}
