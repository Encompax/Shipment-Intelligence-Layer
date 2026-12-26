import { SIGNAL_RULES, SignalRuleInput } from "./signalRules";
import { LocationRef, SilSeverity } from "./types";

// SIL's calendar: the dates SIL already holds (load windows, stop
// appointments, tender and quote deadlines), listed for a date range. Nothing
// is stored; the items are built from the records each time, so the calendar
// cannot disagree with the loads. Read-only: no item changes a record.

export const CALENDAR_FEED_LIMITS = { maxRangeDays: 62, maxItems: 500 } as const;

export const CALENDAR_ITEM_KINDS = [
  "PICKUP_WINDOW",
  "DELIVERY_WINDOW",
  "APPOINTMENT",
  "TENDER_RESPONSE_DUE",
  "QUOTE_RESPONSE_DUE",
  "AWARD_ACCEPTANCE_DUE",
  "PLANNED_PICKUP",
  "PLANNED_DELIVERY",
] as const;
export type CalendarItemKind = (typeof CALENDAR_ITEM_KINDS)[number];

export type CalendarItem = {
  id: string;
  kind: CalendarItemKind;
  title: string;
  start: string;
  end: string | null;
  status: string | null;
  place: string | null;
  loadId: string;
  shipmentId: string | null;
  // The highest open signal on the load, if any.
  severity: SilSeverity | null;
  signalTypes: string[];
};

export type LoadRisk = Record<string, { severity: SilSeverity; signalTypes: string[] }>;

const HOUR = 3_600_000;
const CLOSED_LOADS = new Set(["CANCELED"]);
const at = (value: unknown) => {
  const parsed = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const iso = (ms: number) => new Date(ms).toISOString();
const place = (location?: Partial<LocationRef> | null) => {
  const text = [location?.city, location?.state].filter(Boolean).join(", ");
  return text || null;
};

export function calendarRange(fromValue: unknown, toValue: unknown, now = new Date()) {
  const from = at(fromValue) ?? now.getTime() - 7 * 24 * HOUR;
  const to = at(toValue) ?? now.getTime() + 30 * 24 * HOUR;
  if (to <= from) return { error: "to must be after from." as const };
  if (to - from > CALENDAR_FEED_LIMITS.maxRangeDays * 24 * HOUR) return { error: `The range can be at most ${CALENDAR_FEED_LIMITS.maxRangeDays} days.` as const };
  return { from, to };
}

export function buildCalendarItems(input: SignalRuleInput, range: { from: number; to: number }, risk: LoadRisk = {}) {
  const items: CalendarItem[] = [];
  const overlaps = (start: number, end: number | null) => start <= range.to && (end ?? start) >= range.from;
  const push = (item: Omit<CalendarItem, "severity" | "signalTypes">, startMs: number, endMs: number | null) => {
    if (!overlaps(startMs, endMs)) return;
    const loadRisk = risk[item.loadId];
    items.push({ ...item, severity: loadRisk?.severity ?? null, signalTypes: loadRisk?.signalTypes ?? [] });
  };
  const carrierName = (id?: string | null) => (id && input.carrierNames?.[id]) || "the carrier";

  for (const load of input.loads) {
    if (CLOSED_LOADS.has(load.status)) continue;
    const route = [place(load.origin), place(load.destination)].filter(Boolean).join(" → ");
    const windows: Array<[CalendarItemKind, string, unknown, unknown, LocationRef | undefined]> = [
      ["PICKUP_WINDOW", "Pickup window", load.pickupWindowStart, load.pickupWindowEnd, load.origin],
      ["DELIVERY_WINDOW", "Delivery window", load.deliveryWindowStart, load.deliveryWindowEnd, load.destination],
    ];
    for (const [kind, label, startValue, endValue, location] of windows) {
      const start = at(startValue) ?? at(endValue);
      if (start === null) continue;
      const end = at(endValue);
      push({
        id: `${kind}:${load.loadId}`, kind, title: `${label} · ${load.loadId}${route ? ` · ${route}` : ""}`,
        start: iso(start), end: end && end > start ? iso(end) : null, status: load.status, place: place(location), loadId: load.loadId, shipmentId: null,
      }, start, end);
    }
  }

  for (const shipment of input.shipments) {
    const loadId = shipment.loadId || shipment.shipmentId;
    for (const stop of shipment.stops || []) {
      const start = at(stop.appointmentStart);
      if (start === null) continue;
      const end = at(stop.appointmentEnd);
      const type = stop.type === "PICKUP" ? "Pickup" : stop.type === "DELIVERY" ? "Delivery" : "Stop";
      push({
        id: `APPOINTMENT:${shipment.shipmentId}:${stop.stopId}`, kind: "APPOINTMENT",
        title: `${type} appointment · ${loadId}${place(stop.location) ? ` · ${place(stop.location)}` : ""}`,
        start: iso(start), end: end && end > start ? iso(end) : null,
        status: stop.status === "MISSED" ? "MISSED" : stop.appointmentStatus ?? null, place: place(stop.location), loadId, shipmentId: shipment.shipmentId,
      }, start, end);
    }
  }

  for (const posting of input.postings) {
    if (posting.status !== "POSTED") continue;
    const answered = new Set(input.bids.filter((bid) => bid.postingId === posting.postingId).map((bid) => bid.carrierId));
    const waiting = (posting.inviteCommunications || []).filter((invite) => invite.status === "SENT" && !answered.has(invite.carrierId));
    const sent = waiting.map((invite) => at(invite.sentAt)).filter((value): value is number => value !== null);
    if (!sent.length) continue;
    const due = Math.min(...sent) + SIGNAL_RULES.spotInviteResponseHours * HOUR;
    push({
      id: `QUOTE_RESPONSE_DUE:${posting.postingId}`, kind: "QUOTE_RESPONSE_DUE",
      title: `Quotes due · ${posting.loadId} · ${waiting.length} carrier${waiting.length === 1 ? "" : "s"} waiting`,
      start: iso(due), end: null, status: "WAITING", place: null, loadId: posting.loadId, shipmentId: null,
    }, due, null);
  }

  for (const bid of input.bids) {
    if (bid.status !== "AWARDED") continue;
    const awarded = at(bid.awardedAt);
    const answered = (bid.tenderResponses || []).some((response) => response.responseType === "ACCEPT_TENDER" || response.responseType === "DECLINE_TENDER");
    if (awarded === null || answered) continue;
    const due = awarded + SIGNAL_RULES.awardAcceptHours * HOUR;
    push({
      id: `AWARD_ACCEPTANCE_DUE:${bid.bidId}`, kind: "AWARD_ACCEPTANCE_DUE",
      title: `Award acceptance due · ${bid.loadId} · ${carrierName(bid.carrierId)}`,
      start: iso(due), end: null, status: "WAITING", place: null, loadId: bid.loadId, shipmentId: null,
    }, due, null);
  }

  for (const entry of input.tenderQueue) {
    const label = entry.load.displayId || entry.load.loadId;
    const active = entry.state.status === "AWAITING_RESPONSE" ? entry.tenders.find((tender) => tender.tenderId === entry.state.activeTenderId) : undefined;
    if (active) {
      const due = at(active.responseDueAt) ?? (at(active.issuedAt) ?? 0) + SIGNAL_RULES.routingGuideResponseHours * HOUR;
      push({
        id: `TENDER_RESPONSE_DUE:${active.tenderId}`, kind: "TENDER_RESPONSE_DUE",
        title: `Tender response due · ${label} · ${active.carrier?.name || "the carrier"}`,
        start: iso(due), end: null, status: "AWAITING_RESPONSE", place: null, loadId: entry.load.loadId, shipmentId: null,
      }, due, null);
    }
    const planned: Array<[CalendarItemKind, string, unknown]> = [
      ["PLANNED_PICKUP", "Planned pickup", entry.load.plannedPickup],
      ["PLANNED_DELIVERY", "Planned delivery", entry.load.plannedDelivery],
    ];
    for (const [kind, title, value] of planned) {
      const start = at(value);
      if (start === null) continue;
      push({
        id: `${kind}:${entry.load.loadId}`, kind, title: `${title} · ${label}`,
        start: iso(start), end: null, status: entry.state.status, place: null, loadId: entry.load.loadId, shipmentId: null,
      }, start, null);
    }
  }

  items.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  return { items: items.slice(0, CALENDAR_FEED_LIMITS.maxItems), truncated: items.length > CALENDAR_FEED_LIMITS.maxItems };
}
