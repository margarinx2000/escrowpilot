// events.js - append-only event log.
//
// Every meaningful action in EscrowPilot appends one event. Events are
// never mutated or deleted after they are appended: the log is the audit
// trail the arbiter's evidence pack is built from, so history has to be
// trustworthy. Each event gets a monotonically increasing sequence number
// and an ISO timestamp at append time.

export class EventLog {
  constructor(seedEvents) {
    this._events = [];
    this._seq = 0;
    if (Array.isArray(seedEvents)) {
      for (const e of seedEvents) {
        this._events.push({ ...e });
        if (typeof e.seq === 'number' && e.seq > this._seq) this._seq = e.seq;
      }
    }
  }

  // Append one event. Returns the stored event (a copy, so callers cannot
  // mutate the log through the reference they receive).
  append(type, actor, message, data) {
    this._seq += 1;
    const event = {
      seq: this._seq,
      timestampISO: new Date().toISOString(),
      type: String(type),
      actor: actor == null ? 'system' : String(actor),
      message: String(message),
      data: data == null ? {} : { ...data },
    };
    this._events.push(event);
    return { ...event, data: { ...event.data } };
  }

  // All events in append order. Returns copies.
  all() {
    return this._events.map((e) => ({ ...e, data: { ...e.data } }));
  }

  get length() {
    return this._events.length;
  }

  // Events that belong to one deal, in append order.
  forDeal(dealId) {
    return filterEventsForDeal(this._events, dealId);
  }

  // Plain serialisable snapshot, used by the store for persistence.
  toJSON() {
    return this.all();
  }
}

// Filter a raw event array down to the events for one deal. An event
// belongs to a deal when its data carries that dealId.
export function filterEventsForDeal(events, dealId) {
  if (!Array.isArray(events)) return [];
  return events
    .filter((e) => e && e.data && e.data.dealId === dealId)
    .map((e) => ({ ...e, data: { ...e.data } }));
}

// Render events as plain text lines, one per event. Used by the Node
// traces and as the text fallback for the timeline in the UI.
export function renderEvents(events) {
  if (!Array.isArray(events)) return '';
  return events
    .map((e) => `#${e.seq} [${e.timestampISO}] ${e.actor} - ${e.message}`)
    .join('\n');
}
