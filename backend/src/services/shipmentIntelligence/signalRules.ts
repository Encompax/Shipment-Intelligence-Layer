// Operational signal rules: tender response delay, appointment breach risk,
// load at risk, lane rate exception, broker margin risk and carrier falloff
// risk, plus tender performance (primary carrier acceptance and spot quote response). Pure functions of the records and the current time, so every
// rule can be tested on a fixed clock. Signals are advisory: nothing here changes
// a load, tender, bid or shipment.
import type { PlannedLoadRecord } from "../orderPlanningDecisionService";
import type { TenderIssuanceRecord, TenderQueueState, TenderResponseRecord } from "../tenderQueueService";
import type {
  SilBid,
  SilCarrierProfile,
  SilGovernanceSignalDraft,
  SilLaneProfile,
  SilLoad,
  SilLoadPosting,
  SilMarketRateObservation,
  SilSeverity,
  SilShipment,
  SilStop,
} from "./types";

export const SIGNAL_RULES = {
  // Routing-guide tender with no response due time set.
  routingGuideResponseHours: 2,
  // Spot quote / request for bid: an invited carrier has this long to quote or decline.
  spotInviteResponseHours: 4,
  // An awarded load-board bid: the carrier has this long to accept the tender.
  awardAcceptHours: 2,
  pickupSoonHours: 24,
  pickupImminentHours: 6,
  appointmentMissingHours: 24,
  appointmentMissingUrgentHours: 6,
  appointmentUnconfirmedHours: 12,
  appointmentGraceMinutes: 30,
  // Primary carrier acceptance: below this rate, over at least minTenders in the
  // window, a primary carrier's late tender is raised one severity level.
  performanceWindowDays: 90,
  primaryAcceptanceThreshold: 0.8,
  primaryAcceptanceMinTenders: 5,
  // Routing guide rank of the primary carrier. Any other rank (TMS exports often
  // use 999) is a secondary carrier.
  primaryRoutingRank: 1,
  // Lane rate exception: a bid's total cost outside the lane's market band.
  // The band needs enough recent market rates to be worth comparing against.
  marketWindowDays: 30,
  marketMinPoints: 3,
  laneRateHighPercent: 8,
  laneRateCriticalPercent: 18,
  // Carrier falloff: a carrier declining a load after it was awarded, or backing
  // out after accepting. The rate needs enough awards in the window to mean
  // anything; with fewer, the carrier profile's imported falloff rate is used.
  falloffWindowDays: 90,
  falloffMediumRate: 0.1,
  falloffHighRate: 0.2,
  falloffHighEvents: 2,
  falloffMinAwards: 5,
} as const;

export const RULE_SIGNAL_TYPES = [
  "TENDER_RESPONSE_DELAY",
  "APPOINTMENT_BREACH_RISK",
  "LOAD_AT_RISK",
  "LANE_RATE_EXCEPTION",
  "BROKER_MARGIN_RISK",
  "CARRIER_FALLOFF_RISK",
] as const;
export const RULE_TAG = "sil-rule";

export type TenderQueueEntry = {
  load: PlannedLoadRecord;
  state: TenderQueueState;
  tenders: TenderIssuanceRecord[];
  responses: TenderResponseRecord[];
};

export type SignalRuleInput = {
  now: Date;
  workspaceId: string;
  loads: SilLoad[];
  postings: SilLoadPosting[];
  bids: SilBid[];
  shipments: SilShipment[];
  tenderQueue: TenderQueueEntry[];
  carrierNames?: Record<string, string>;
  lanes?: SilLaneProfile[];
  marketRates?: SilMarketRateObservation[];
  carriers?: Pick<SilCarrierProfile, "carrierId" | "carrierName" | "falloffRate">[];
};

const HOUR = 3_600_000;
const ORDER: SilSeverity[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const maxSeverity = (...values: Array<SilSeverity | null | undefined>): SilSeverity =>
  values.reduce<SilSeverity>((best, value) => (value && ORDER.indexOf(value) > ORDER.indexOf(best) ? value : best), "LOW");
const raise = (severity: SilSeverity): SilSeverity => ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(severity) + 1)];
const atLeastHigh = (severity: SilSeverity) => ORDER.indexOf(severity) >= ORDER.indexOf("HIGH");
const time = (value: unknown) => {
  const parsed = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const hoursUntil = (now: Date, value: unknown) => {
  const at = time(value);
  return at === null ? null : (at - now.getTime()) / HOUR;
};
const round1 = (value: number) => Math.round(value * 10) / 10;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Pickup within the "soon" window raises a coverage problem to HIGH, within the
// imminent window (or already past) to CRITICAL.
function pickupPressure(hoursToPickup: number | null): SilSeverity | null {
  if (hoursToPickup === null) return null;
  if (hoursToPickup <= SIGNAL_RULES.pickupImminentHours) return "CRITICAL";
  if (hoursToPickup <= SIGNAL_RULES.pickupSoonHours) return "HIGH";
  return null;
}

// ---------------------------------------------------------------------------
// Tender performance

export type RoutingRole = "PRIMARY" | "SECONDARY";

export function routingRole(award: unknown): RoutingRole {
  const record = (award ?? {}) as { routingRank?: unknown; awardType?: unknown };
  if (typeof record.routingRank === "number" && Number.isFinite(record.routingRank)) {
    return record.routingRank === SIGNAL_RULES.primaryRoutingRank ? "PRIMARY" : "SECONDARY";
  }
  return record.awardType === "PRIMARY" ? "PRIMARY" : "SECONDARY";
}

type TenderOutcome = "ACCEPTED" | "REJECTED" | "EXPIRED" | "OVERDUE" | "AWAITING" | "SUPERSEDED";

function tenderDueAt(tender: TenderIssuanceRecord) {
  return time(tender.responseDueAt) ?? (time(tender.issuedAt) ?? 0) + SIGNAL_RULES.routingGuideResponseHours * HOUR;
}

function tenderOutcome(entry: TenderQueueEntry, tender: TenderIssuanceRecord, now: Date): TenderOutcome {
  const response = entry.responses.find((item) => item.tenderId === tender.tenderId);
  if (response) return response.response;
  if (entry.state.activeTenderId !== tender.tenderId) return "SUPERSEDED";
  return now.getTime() > tenderDueAt(tender) ? "OVERDUE" : "AWAITING";
}

export type RoutingGuideCarrierStats = {
  carrierId: string;
  carrierName: string;
  role: RoutingRole;
  tendered: number;
  accepted: number;
  rejected: number;
  expired: number;
  overdue: number;
  awaiting: number;
  notAccepted: number;
  acceptanceRate: number | null;
};

export type SpotCarrierStats = {
  carrierId: string;
  carrierName: string;
  invited: number;
  quoted: number;
  declined: number;
  noResponse: number;
  awaiting: number;
  responseRate: number | null;
  medianResponseHours: number | null;
  awarded: number;
  awardAccepted: number;
  awardDeclined: number;
  awardNotAnswered: number;
};

const rate = (good: number, decided: number) => (decided > 0 ? Math.round((good / decided) * 1000) / 1000 : null);
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return round1(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
};

function routingGuideStats(input: SignalRuleInput, since: number) {
  const stats = new Map<string, RoutingGuideCarrierStats>();
  for (const entry of input.tenderQueue) {
    for (const tender of entry.tenders) {
      if ((time(tender.issuedAt) ?? 0) < since) continue;
      const outcome = tenderOutcome(entry, tender, input.now);
      if (outcome === "SUPERSEDED") continue;
      const carrier = tender.carrier as { externalPartnerId?: string; name?: string; scac?: string } | undefined;
      const carrierId = carrier?.externalPartnerId || "unknown";
      const role = routingRole(tender.award);
      const key = `${role}:${carrierId}`;
      const row = stats.get(key) ?? {
        carrierId, carrierName: carrier?.name || carrier?.scac || carrierId, role,
        tendered: 0, accepted: 0, rejected: 0, expired: 0, overdue: 0, awaiting: 0, notAccepted: 0, acceptanceRate: null,
      };
      row.tendered += 1;
      if (outcome === "ACCEPTED") row.accepted += 1;
      if (outcome === "REJECTED") row.rejected += 1;
      if (outcome === "EXPIRED") row.expired += 1;
      if (outcome === "OVERDUE") row.overdue += 1;
      if (outcome === "AWAITING") row.awaiting += 1;
      stats.set(key, row);
    }
  }
  for (const row of stats.values()) {
    row.notAccepted = row.rejected + row.expired + row.overdue;
    row.acceptanceRate = rate(row.accepted, row.accepted + row.notAccepted);
  }
  return [...stats.values()].sort((a, b) => b.notAccepted - a.notAccepted || b.tendered - a.tendered);
}

type Invite = { carrierId: string; sentAt: number; status?: string };

function postingInvites(posting: SilLoadPosting): Invite[] {
  const byCarrier = new Map<string, Invite>();
  for (const item of posting.inviteCommunications ?? []) {
    const sentAt = time(item.sentAt);
    if (sentAt === null) continue;
    const previous = byCarrier.get(item.carrierId);
    if (!previous || sentAt < previous.sentAt || (sentAt === previous.sentAt && item.status !== "SENT")) {
      byCarrier.set(item.carrierId, { carrierId: item.carrierId, sentAt: previous ? Math.min(previous.sentAt, sentAt) : sentAt, status: item.status });
    } else if (item.status && item.status !== "SENT" && item.status !== "QUEUED") {
      previous.status = item.status;
    }
  }
  const invitedAt = time(posting.invitedAt) ?? time(posting.postedAt);
  if (invitedAt !== null) {
    for (const carrierId of posting.invitedCarrierIds ?? []) {
      if (!byCarrier.has(carrierId)) byCarrier.set(carrierId, { carrierId, sentAt: invitedAt });
    }
  }
  return [...byCarrier.values()];
}

const ACCEPTANCES = new Set(["ACCEPT_TENDER", "COUNTER_ACCEPTED"]);
const DECLINES = new Set(["DECLINE_TENDER"]);

function awardAnswer(bid: SilBid): "ACCEPTED" | "DECLINED" | null {
  const awardedAt = time(bid.awardedAt) ?? 0;
  for (const response of bid.tenderResponses ?? []) {
    if ((time(response.respondedAt) ?? 0) < awardedAt) continue;
    if (ACCEPTANCES.has(response.responseType)) return "ACCEPTED";
    if (DECLINES.has(response.responseType)) return "DECLINED";
  }
  return null;
}

function spotStats(input: SignalRuleInput, since: number) {
  const name = (id: string) => input.carrierNames?.[id] ?? id;
  const stats = new Map<string, SpotCarrierStats & { responseHours: number[] }>();
  const row = (carrierId: string) => {
    const existing = stats.get(carrierId);
    if (existing) return existing;
    const created = {
      carrierId, carrierName: name(carrierId), invited: 0, quoted: 0, declined: 0, noResponse: 0, awaiting: 0,
      responseRate: null, medianResponseHours: null, awarded: 0, awardAccepted: 0, awardDeclined: 0, awardNotAnswered: 0,
      responseHours: [] as number[],
    };
    stats.set(carrierId, created);
    return created;
  };
  const now = input.now.getTime();
  for (const posting of input.postings) {
    for (const invite of postingInvites(posting)) {
      if (invite.sentAt < since) continue;
      const entry = row(invite.carrierId);
      entry.invited += 1;
      const firstBid = input.bids
        .filter((bid) => bid.postingId === posting.postingId && bid.carrierId === invite.carrierId)
        .map((bid) => time(bid.receivedAt))
        .filter((value): value is number => value !== null)
        .sort((a, b) => a - b)[0];
      if (firstBid !== undefined) {
        entry.quoted += 1;
        entry.responseHours.push(Math.max(0, (firstBid - invite.sentAt) / HOUR));
      } else if (invite.status === "DECLINED") {
        entry.declined += 1;
      } else if (invite.status === "ACKNOWLEDGED" || (posting.status === "POSTED" && now <= invite.sentAt + SIGNAL_RULES.spotInviteResponseHours * HOUR)) {
        entry.awaiting += 1;
      } else {
        entry.noResponse += 1;
      }
    }
  }
  for (const bid of input.bids) {
    const awardedAt = time(bid.awardedAt);
    if (awardedAt === null || awardedAt < since) continue;
    const entry = row(bid.carrierId);
    entry.awarded += 1;
    const answer = awardAnswer(bid);
    if (answer === "ACCEPTED") entry.awardAccepted += 1;
    else if (answer === "DECLINED") entry.awardDeclined += 1;
    else if (now > awardedAt + SIGNAL_RULES.awardAcceptHours * HOUR) entry.awardNotAnswered += 1;
  }
  return [...stats.values()]
    .map(({ responseHours, ...entry }) => ({
      ...entry,
      responseRate: rate(entry.quoted + entry.declined, entry.quoted + entry.declined + entry.noResponse),
      medianResponseHours: median(responseHours),
    }))
    .sort((a, b) => b.noResponse - a.noResponse || b.invited - a.invited);
}

const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((total, item) => total + pick(item), 0);

export function tenderPerformance(input: SignalRuleInput, windowDays: number = SIGNAL_RULES.performanceWindowDays) {
  const since = input.now.getTime() - windowDays * 24 * HOUR;
  const routing = routingGuideStats(input, since);
  const spot = spotStats(input, since);
  const roleTotals = (role: RoutingRole) => {
    const rows = routing.filter((item) => item.role === role);
    const accepted = sum(rows, (item) => item.accepted);
    const notAccepted = sum(rows, (item) => item.notAccepted);
    return { tendered: sum(rows, (item) => item.tendered), accepted, notAccepted, acceptanceRate: rate(accepted, accepted + notAccepted) };
  };
  const responded = sum(spot, (item) => item.quoted + item.declined);
  return {
    windowDays,
    since: new Date(since).toISOString(),
    routingGuide: {
      primary: { totals: roleTotals("PRIMARY"), carriers: routing.filter((item) => item.role === "PRIMARY") },
      secondary: { totals: roleTotals("SECONDARY"), carriers: routing.filter((item) => item.role === "SECONDARY") },
    },
    spotQuote: {
      totals: {
        invited: sum(spot, (item) => item.invited),
        responded,
        noResponse: sum(spot, (item) => item.noResponse),
        responseRate: rate(responded, responded + sum(spot, (item) => item.noResponse)),
        awarded: sum(spot, (item) => item.awarded),
        awardAccepted: sum(spot, (item) => item.awardAccepted),
        awardDeclined: sum(spot, (item) => item.awardDeclined),
        awardNotAnswered: sum(spot, (item) => item.awardNotAnswered),
      },
      carriers: spot,
    },
  };
}

export type TenderPerformance = ReturnType<typeof tenderPerformance>;

// ---------------------------------------------------------------------------
// Signals

function draft(input: {
  workspaceId: string;
  signalType: (typeof RULE_SIGNAL_TYPES)[number];
  rule: string;
  severity: SilSeverity;
  description: string;
  domains: SilGovernanceSignalDraft["businessDomains"];
  entities: SilGovernanceSignalDraft["affectedEntities"];
  metrics: SilGovernanceSignalDraft["metrics"];
  action: { type: string; description: string };
  ref: string;
}): SilGovernanceSignalDraft {
  return {
    workspaceId: input.workspaceId,
    signalType: input.signalType,
    sourceModule: "SHIPMENT_INTELLIGENCE_LAYER",
    severity: input.severity,
    confidenceScore: 0.9,
    description: input.description,
    businessDomains: input.domains,
    affectedEntities: input.entities,
    metrics: input.metrics,
    tags: ["sil", RULE_TAG, input.rule],
    recommendedActions: [{
      actionType: input.action.type,
      targetModule: "SHIPMENT_INTELLIGENCE_LAYER",
      priority: input.severity,
      description: input.action.description,
    }],
    rawPayloadRef: input.ref,
  };
}

function tenderDelaySignals(input: SignalRuleInput, performance: TenderPerformance) {
  const signals: SilGovernanceSignalDraft[] = [];
  const now = input.now.getTime();
  const primaryByCarrier = new Map(performance.routingGuide.primary.carriers.map((item) => [item.carrierId, item]));

  // Built and tendered out: a routing-guide tender to the lane's awarded carrier.
  for (const entry of input.tenderQueue) {
    if (entry.state.status !== "AWAITING_RESPONSE" || !entry.state.activeTenderId) continue;
    const tender = entry.tenders.find((item) => item.tenderId === entry.state.activeTenderId);
    if (!tender) continue;
    const issuedAt = time(tender.issuedAt) ?? now;
    const due = tenderDueAt(tender);
    if (now <= due) continue;
    const window = Math.max(due - issuedAt, HOUR / 4);
    const hoursOverdue = (now - due) / HOUR;
    const hoursToPickup = hoursUntil(input.now, entry.load.plannedPickup);
    const role = routingRole(tender.award);
    const carrier = tender.carrier as { externalPartnerId?: string; name?: string; scac?: string } | undefined;
    const carrierId = carrier?.externalPartnerId || "unknown";
    const carrierName = carrier?.name || carrier?.scac || carrierId;
    const history = role === "PRIMARY" ? primaryByCarrier.get(carrierId) : undefined;
    const poorRecord = Boolean(
      history && history.acceptanceRate !== null &&
      history.accepted + history.notAccepted >= SIGNAL_RULES.primaryAcceptanceMinTenders &&
      history.acceptanceRate < SIGNAL_RULES.primaryAcceptanceThreshold
    );
    let severity: SilSeverity = now - issuedAt >= 2 * window ? "HIGH" : "MEDIUM";
    severity = maxSeverity(severity, pickupPressure(hoursToPickup));
    if (poorRecord) severity = raise(severity);
    const who = role === "PRIMARY" ? `Primary carrier ${carrierName}` : `Secondary carrier ${carrierName}`;
    const record = history
      ? ` It has not accepted ${history.notAccepted} of its last ${history.tendered} primary tenders (${SIGNAL_RULES.performanceWindowDays} days).`
      : "";
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "TENDER_RESPONSE_DELAY",
      rule: "routing-guide-tender",
      severity,
      description: `${who} hasn't answered the tender for load ${entry.load.displayId || entry.load.loadId}, ${round1(hoursOverdue)} h past the response time.${record}`,
      domains: ["TRANSPORTATION", "FREIGHT_BROKERAGE", "RISK"],
      entities: { loads: [entry.load.loadId], carriers: [carrierId], lanes: [entry.load.laneId] },
      metrics: {
        tender_method: "ROUTING_GUIDE",
        routing_role: role,
        carrier_name: carrierName,
        hours_overdue: round1(hoursOverdue),
        hours_to_pickup: hoursToPickup === null ? null : round1(hoursToPickup),
        attempt_number: tender.attemptNumber,
        primary_tenders_window: history?.tendered ?? null,
        primary_not_accepted_window: history?.notAccepted ?? null,
        primary_acceptance_rate: history?.acceptanceRate ?? null,
        below_primary_acceptance_target: poorRecord,
      },
      action: {
        type: "FOLLOW_UP_OR_RETENDER",
        description: "Contact the carrier, or expire the tender and retender to the next carrier in the routing guide.",
      },
      ref: `sil:tender:${tender.tenderId}`,
    }));
  }

  // Spot quote / request for bid: invited carriers that haven't quoted or declined.
  for (const posting of input.postings) {
    if (posting.status !== "POSTED") continue;
    const invites = postingInvites(posting);
    if (!invites.length) continue;
    const postingBids = input.bids.filter((bid) => bid.postingId === posting.postingId);
    const pending = invites.filter((invite) =>
      !postingBids.some((bid) => bid.carrierId === invite.carrierId) &&
      invite.status !== "DECLINED" && invite.status !== "ACKNOWLEDGED" &&
      now > invite.sentAt + SIGNAL_RULES.spotInviteResponseHours * HOUR
    );
    if (!pending.length) continue;
    const load = input.loads.find((item) => item.loadId === posting.loadId);
    const hoursToPickup = hoursUntil(input.now, load?.pickupWindowStart);
    const oldest = Math.min(...pending.map((invite) => invite.sentAt));
    const noQuotes = postingBids.length === 0;
    const severity = maxSeverity("MEDIUM", noQuotes ? pickupPressure(hoursToPickup) : null);
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "TENDER_RESPONSE_DELAY",
      rule: "spot-quote-invites",
      severity,
      description: `Spot quote for load ${posting.loadId}: ${pending.length} of ${plural(invites.length, "invited carrier")} haven't quoted or declined after ${SIGNAL_RULES.spotInviteResponseHours} h${noQuotes ? ", and no quotes have arrived" : ""}.`,
      domains: ["FREIGHT_BROKERAGE", "TRANSPORTATION"],
      entities: { loads: [posting.loadId] },
      metrics: {
        tender_method: "SPOT_QUOTE",
        invited: invites.length,
        quotes_received: postingBids.length,
        not_responded: pending.length,
        hours_since_first_invite: round1((now - oldest) / HOUR),
        hours_to_pickup: hoursToPickup === null ? null : round1(hoursToPickup),
      },
      action: {
        type: "WIDEN_OR_FOLLOW_UP_SPOT_QUOTE",
        description: "Follow up with the invited carriers, or invite more carriers before the pickup window.",
      },
      ref: `sil:posting:${posting.postingId}`,
    }));
  }

  // An awarded spot bid the carrier hasn't accepted.
  for (const bid of input.bids) {
    if (bid.status !== "AWARDED") continue;
    const awardedAt = time(bid.awardedAt);
    if (awardedAt === null || awardAnswer(bid) || now <= awardedAt + SIGNAL_RULES.awardAcceptHours * HOUR) continue;
    const load = input.loads.find((item) => item.loadId === bid.loadId);
    if (load && ["ACCEPTED", "DISPATCHED", "IN_TRANSIT", "DELIVERED", "INVOICED", "CLOSED", "CANCELED"].includes(load.status)) continue;
    const hoursToPickup = hoursUntil(input.now, load?.pickupWindowStart);
    const hoursWaiting = (now - awardedAt) / HOUR;
    const severity = maxSeverity(hoursWaiting >= 2 * SIGNAL_RULES.awardAcceptHours ? "HIGH" : "MEDIUM", pickupPressure(hoursToPickup));
    const carrierName = input.carrierNames?.[bid.carrierId] ?? bid.carrierId;
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "TENDER_RESPONSE_DELAY",
      rule: "spot-award-acceptance",
      severity,
      description: `${carrierName} was awarded load ${bid.loadId} ${round1(hoursWaiting)} h ago and hasn't accepted the tender.`,
      domains: ["FREIGHT_BROKERAGE", "TRANSPORTATION", "RISK"],
      entities: { loads: [bid.loadId], carriers: [bid.carrierId] },
      metrics: {
        tender_method: "SPOT_AWARD",
        carrier_name: carrierName,
        hours_since_award: round1(hoursWaiting),
        hours_to_pickup: hoursToPickup === null ? null : round1(hoursToPickup),
      },
      action: {
        type: "CONFIRM_AWARD_ACCEPTANCE",
        description: "Confirm the carrier will haul the load, or award the next best bid.",
      },
      ref: `sil:bid:${bid.bidId}`,
    }));
  }
  return signals;
}

type AppointmentFinding = { code: string; severity: SilSeverity; text: string };

function stopWindow(load: SilLoad | undefined, stop: SilStop) {
  if (!load) return { start: null, end: null };
  return stop.type === "PICKUP"
    ? { start: time(load.pickupWindowStart), end: time(load.pickupWindowEnd) }
    : stop.type === "DELIVERY"
      ? { start: time(load.deliveryWindowStart), end: time(load.deliveryWindowEnd) }
      : { start: null, end: null };
}

const PAST_PICKUP: SilShipment["state"][] = ["IN_TRANSIT", "AT_DELIVERY", "DELIVERED"];

function stopFindings(input: SignalRuleInput, shipment: SilShipment, load: SilLoad | undefined, stop: SilStop): AppointmentFinding[] {
  if (stop.status === "COMPLETED" || stop.status === "CANCELED") return [];
  if (stop.type === "PICKUP" && (PAST_PICKUP.includes(shipment.state) || stop.departedAt || stop.loadedUnloadedAt)) return [];
  if (stop.type === "DELIVERY" && shipment.state === "DELIVERED") return [];
  const label = `${stop.type === "PICKUP" ? "Pickup" : stop.type === "DELIVERY" ? "Delivery" : "Stop"} at ${stop.location?.city ?? "stop"} ${stop.sequence}`;
  const arrived = Boolean(stop.arrivedAt) ||
    (stop.type === "PICKUP" && shipment.state === "AT_PICKUP") ||
    (stop.type === "DELIVERY" && shipment.state === "AT_DELIVERY");
  const findings: AppointmentFinding[] = [];
  const start = time(stop.appointmentStart);
  const end = time(stop.appointmentEnd) ?? start;
  const now = input.now.getTime();

  if (stop.status === "MISSED" || stop.appointmentStatus === "MISSED") {
    findings.push({ code: "MISSED", severity: "CRITICAL", text: `${label}: the appointment was missed.` });
  } else if (start !== null && !arrived && now > start + SIGNAL_RULES.appointmentGraceMinutes * 60_000) {
    findings.push({ code: "NO_ARRIVAL", severity: "CRITICAL", text: `${label}: no arrival ${round1((now - start) / HOUR)} h after the appointment time.` });
  } else if (start !== null && stop.appointmentStatus === "REQUESTED" && (start - now) / HOUR <= SIGNAL_RULES.appointmentUnconfirmedHours) {
    findings.push({ code: "UNCONFIRMED", severity: "HIGH", text: `${label}: the appointment is still only requested, ${round1((start - now) / HOUR)} h before it.` });
  }

  const window = stopWindow(load, stop);
  if (start === null && window.start !== null) {
    const hours = (window.start - now) / HOUR;
    if (hours <= SIGNAL_RULES.appointmentMissingHours) {
      findings.push({
        code: "NO_APPOINTMENT",
        severity: hours <= SIGNAL_RULES.appointmentMissingUrgentHours ? "HIGH" : "MEDIUM",
        text: `${label}: no appointment, and the load's window opens in ${round1(Math.max(0, hours))} h.`,
      });
    }
  }
  // The appointment and the load's window are two records of the same
  // commitment. If they disagree, one of them is wrong, and both the appointment
  // and the load are at risk until it's corrected.
  if (start !== null && end !== null && window.start !== null && window.end !== null && (start < window.start || end > window.end)) {
    findings.push({
      code: "OUTSIDE_LOAD_WINDOW",
      severity: "MEDIUM",
      text: `${label}: the appointment falls outside the load's ${stop.type === "PICKUP" ? "pickup" : "delivery"} window. Check which one is correct.`,
    });
  }
  return findings;
}

function appointmentSignals(input: SignalRuleInput) {
  const results: Array<{ signal: SilGovernanceSignalDraft; findings: AppointmentFinding[]; loadId?: string }> = [];
  for (const shipment of input.shipments) {
    if (shipment.state === "DELIVERED" || shipment.state === "CANCELED") continue;
    const load = input.loads.find((item) => item.loadId === shipment.loadId);
    const findings = shipment.stops.flatMap((stop) => stopFindings(input, shipment, load, stop));
    if (!findings.length) continue;
    const severity = maxSeverity(...findings.map((item) => item.severity));
    const mismatch = findings.some((item) => item.code === "OUTSIDE_LOAD_WINDOW");
    results.push({
      loadId: shipment.loadId,
      findings,
      signal: draft({
        workspaceId: input.workspaceId,
        signalType: "APPOINTMENT_BREACH_RISK",
        rule: "stop-appointments",
        severity,
        description: findings.map((item) => item.text).join(" "),
        domains: ["SHIPMENT_VISIBILITY", "WAREHOUSE_OPERATIONS", "CUSTOMER_SERVICE"],
        entities: {
          loads: shipment.loadId ? [shipment.loadId] : [],
          shipments: [shipment.shipmentId],
          carriers: shipment.carrierId ? [shipment.carrierId] : [],
        },
        metrics: {
          findings: findings.map((item) => item.code).join(","),
          stops_at_risk: findings.length,
          appointment_and_load_window_disagree: mismatch,
          related_signal: shipment.loadId ? `LOAD_AT_RISK:${shipment.loadId}` : null,
        },
        action: {
          type: "CONFIRM_APPOINTMENT",
          description: mismatch
            ? "Confirm the appointment with the facility and correct either the appointment or the load's window."
            : "Confirm the appointment with the facility and the carrier's arrival time.",
        },
        ref: `sil:shipment:${shipment.shipmentId}`,
      }),
    });
  }
  return results;
}

type LoadReason = { code: string; severity: SilSeverity; text: string };

const CLOSED_LOAD: SilLoad["status"][] = ["DELIVERED", "INVOICED", "CLOSED", "CANCELED"];
const COVERED_LOAD: SilLoad["status"][] = ["CARRIER_SELECTED", "TENDERED", "ACCEPTED", "DISPATCHED", "IN_TRANSIT"];

// One load-at-risk signal per load: the carrier goes in the metrics, not the
// signal's identity, so awarding a carrier updates the same signal.
function loadAtRiskSignal(input: SignalRuleInput, loadId: string, label: string, reasons: LoadReason[], entities: SilGovernanceSignalDraft["affectedEntities"], carrierId: string | null, ref: string) {
  const severity = maxSeverity(...reasons.map((item) => item.severity));
  return draft({
    workspaceId: input.workspaceId,
    signalType: "LOAD_AT_RISK",
    rule: "load-commitment",
    severity,
    description: `Load ${label} is at risk: ${reasons.map((item) => item.text).join(" ")}`,
    domains: ["TRANSPORTATION", "SHIPMENT_VISIBILITY", "CUSTOMER_SERVICE", "RISK"],
    entities: { ...entities, loads: [loadId] },
    metrics: {
      reasons: reasons.map((item) => item.code).join(","),
      carrier_id: carrierId,
      appointment_and_load_window_disagree: reasons.some((item) => item.code === "APPOINTMENT_WINDOW_MISMATCH"),
    },
    action: {
      type: "RECOVER_LOAD_COMMITMENT",
      description: "Secure coverage and a confirmed appointment, or tell the customer about the new expected time.",
    },
    ref,
  });
}

function loadSignals(
  input: SignalRuleInput,
  tenderSignals: SilGovernanceSignalDraft[],
  appointments: ReturnType<typeof appointmentSignals>
) {
  const signals: SilGovernanceSignalDraft[] = [];
  const now = input.now.getTime();
  const relatedFor = (loadId: string): LoadReason[] => {
    const reasons: LoadReason[] = [];
    for (const signal of tenderSignals) {
      if (signal.affectedEntities.loads?.[0] !== loadId || !atLeastHigh(signal.severity)) continue;
      reasons.push({ code: "TENDER_NOT_ANSWERED", severity: signal.severity, text: "the carrier hasn't answered the tender." });
    }
    for (const item of appointments) {
      if (item.loadId !== loadId) continue;
      if (atLeastHigh(item.signal.severity)) {
        reasons.push({ code: "APPOINTMENT_AT_RISK", severity: item.signal.severity, text: "an appointment is at risk." });
      }
      if (item.findings.some((finding) => finding.code === "OUTSIDE_LOAD_WINDOW")) {
        reasons.push({ code: "APPOINTMENT_WINDOW_MISMATCH", severity: "MEDIUM", text: "an appointment and the load's window disagree, so one of them is wrong." });
      }
    }
    return reasons;
  };

  for (const load of input.loads) {
    if (CLOSED_LOAD.includes(load.status)) continue;
    if (input.shipments.some((item) => item.loadId === load.loadId && item.state === "DELIVERED")) continue;
    const reasons: LoadReason[] = [];
    // A load stays "carrier selected" after the awarded carrier declines, so a
    // falloff with no carrier awarded since means it isn't covered.
    const fell = openFalloffOn(input, load.loadId);
    const covered = !fell && (COVERED_LOAD.includes(load.status) || input.bids.some((bid) => bid.loadId === load.loadId && bid.status === "AWARDED"));
    const hoursToPickup = hoursUntil(input.now, load.pickupWindowStart);
    const pressure = covered ? null : pickupPressure(hoursToPickup);
    if (pressure) {
      reasons.push({
        code: "NO_CARRIER",
        severity: pressure,
        text: hoursToPickup !== null && hoursToPickup < 0
          ? "the pickup window has opened and no carrier is awarded."
          : `no carrier is awarded and pickup opens in ${round1(hoursToPickup ?? 0)} h.`,
      });
    }
    if (fell) {
      const who = input.carrierNames?.[fell.carrierId] || fell.carrierId;
      reasons.push({
        code: "CARRIER_FELL_OFF",
        severity: maxSeverity("HIGH", pressure),
        text: fell.kind === "BACKED_OUT" ? `${who} backed out after accepting and it hasn't been re-covered.` : `${who} declined it after the award and it hasn't been re-covered.`,
      });
    }
    const deliveryEnd = time(load.deliveryWindowEnd);
    if (deliveryEnd !== null && now > deliveryEnd) {
      reasons.push({ code: "DELIVERY_WINDOW_PASSED", severity: "CRITICAL", text: "the delivery window has closed and it isn't delivered." });
    }
    reasons.push(...relatedFor(load.loadId));
    if (!reasons.length) continue;
    const awarded = input.bids.find((bid) => bid.loadId === load.loadId && bid.status === "AWARDED");
    signals.push(loadAtRiskSignal(input, load.loadId, load.loadId, reasons, { customers: [load.customerId] }, awarded?.carrierId ?? null, `sil:load:${load.loadId}`));
  }

  for (const entry of input.tenderQueue) {
    if (entry.state.status === "ACCEPTED") continue;
    const reasons: LoadReason[] = [];
    const hoursToPickup = hoursUntil(input.now, entry.load.plannedPickup);
    const pressure = pickupPressure(hoursToPickup);
    const lastTender = entry.tenders.find((item) => item.tenderId === (entry.state.lastTenderId ?? entry.state.activeTenderId)) ?? entry.tenders[0];
    const carrier = (lastTender?.carrier ?? entry.load.carrier) as { externalPartnerId?: string; name?: string; scac?: string } | undefined;
    const carrierName = carrier?.name || carrier?.scac || carrier?.externalPartnerId || "the carrier";
    const role = routingRole(lastTender?.award ?? entry.load.award);
    if (entry.state.status === "REJECTED" || entry.state.status === "EXPIRED") {
      reasons.push({
        code: entry.state.status === "REJECTED" ? "TENDER_REJECTED" : "TENDER_EXPIRED",
        severity: maxSeverity("MEDIUM", pressure),
        text: `${role === "PRIMARY" ? "primary" : "secondary"} carrier ${carrierName} ${entry.state.status === "REJECTED" ? "rejected" : "let the tender expire"} and it hasn't been retendered.`,
      });
    } else if (entry.state.status === "READY_TO_TENDER" && pressure) {
      reasons.push({ code: "NOT_TENDERED", severity: pressure, text: `it hasn't been tendered and pickup is in ${round1(Math.max(0, hoursToPickup ?? 0))} h.` });
    }
    const deliveryAt = time(entry.load.plannedDelivery);
    if (deliveryAt !== null && now > deliveryAt) {
      reasons.push({ code: "PLANNED_DELIVERY_PASSED", severity: "CRITICAL", text: "the planned delivery time has passed without an accepted tender." });
    }
    reasons.push(...relatedFor(entry.load.loadId));
    if (!reasons.length) continue;
    signals.push(loadAtRiskSignal(input, entry.load.loadId, entry.load.displayId || entry.load.loadId, reasons, { lanes: [entry.load.laneId] }, carrier?.externalPartnerId ?? null, `sil:planned-load:${entry.load.loadId}`));
  }
  return signals;
}

// ---------------------------------------------------------------------------
// Commercial signals: lane rate exception and broker margin risk, one of each at
// most per bid still in play (received, shortlisted or awarded) on an open load.

const BID_IN_PLAY: SilBid["status"][] = ["RECEIVED", "SHORTLISTED", "AWARDED"];
const round2 = (value: number) => Math.round(value * 100) / 100;
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const middleValue = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const usd = (value: number) => `${value < 0 ? "-" : ""}$${Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function laneForLoad(load: SilLoad, lanes: SilLaneProfile[] = []) {
  return lanes.find((lane) =>
    lane.originRegion === load.origin?.state &&
    lane.destinationRegion === load.destination?.state &&
    lane.mode === load.mode &&
    lane.equipmentType === load.equipmentType);
}

// What the carrier costs: an accepted counteroffer replaces the bid's linehaul.
export function bidTotalCost(bid: SilBid) {
  const extras = (bid.fuelSurcharge ?? 0) + (bid.accessorialTotal ?? 0) + (bid.lumperFee ?? 0) + (bid.detentionEstimate ?? 0);
  if (bid.counterOfferStatus === "ACCEPTED" && num(bid.counterOfferRate)) return round2(bid.counterOfferRate + extras);
  return round2(num(bid.totalCost) ? bid.totalCost : bid.bidRate + extras);
}

export type MarketBand = {
  laneId: string;
  points: number;
  enough: boolean;
  low: number | null;
  median: number | null;
  high: number | null;
};

// The lane's market band from rates observed in the last marketWindowDays: the
// middle of the observed lows, medians and highs. Fewer than marketMinPoints
// rates is not enough to call a bid an exception.
export function laneMarketBand(laneId: string, observations: SilMarketRateObservation[] = [], now: Date): MarketBand {
  const since = now.getTime() - SIGNAL_RULES.marketWindowDays * 24 * HOUR;
  const points = observations.filter((item) => {
    const at = time(item.observedAt);
    return item.laneId === laneId && at !== null && at >= since && at <= now.getTime() && num(item.medianRate) && item.medianRate > 0;
  });
  if (points.length < SIGNAL_RULES.marketMinPoints) return { laneId, points: points.length, enough: false, low: null, median: null, high: null };
  const mid = middleValue(points.map((item) => item.medianRate as number));
  const low = middleValue(points.map((item) => (num(item.lowRate) && item.lowRate > 0 ? item.lowRate : (item.medianRate as number))));
  const high = middleValue(points.map((item) => (num(item.highRate) && item.highRate > 0 ? item.highRate : (item.medianRate as number))));
  return { laneId, points: points.length, enough: true, low: round2(Math.min(low, mid)), median: round2(mid), high: round2(Math.max(high, mid)) };
}

export type MarginStatus = "UNKNOWN" | "NO_TARGET" | "ON_TARGET" | "BELOW_TARGET" | "WELL_BELOW_TARGET" | "NO_MARGIN";
export type LaneRateStatus = "NOT_ENOUGH_MARKET_DATA" | "NO_LANE" | "WITHIN_BAND" | "ABOVE_BAND" | "BELOW_BAND";

export function bidCommercials(load: SilLoad, bid: SilBid, band: MarketBand | null) {
  const totalCost = bidTotalCost(bid);
  const customerCharges = (load.fuelSurcharge ?? 0) + (load.accessorialEstimate ?? 0) + (load.lumperEstimate ?? 0);
  const sellTotal = num(load.targetSellRate) ? round2(load.targetSellRate + customerCharges) : null;
  const projectedMargin = sellTotal === null ? null : round2(sellTotal - totalCost);
  const marginTarget = num(load.marginTarget) && load.marginTarget > 0 ? load.marginTarget : null;

  let marginStatus: MarginStatus = "UNKNOWN";
  let marginSeverity: SilSeverity | null = null;
  if (projectedMargin !== null) {
    if (projectedMargin <= 0) [marginStatus, marginSeverity] = ["NO_MARGIN", "CRITICAL"];
    else if (marginTarget === null) marginStatus = "NO_TARGET";
    else if (projectedMargin < marginTarget / 2) [marginStatus, marginSeverity] = ["WELL_BELOW_TARGET", "HIGH"];
    else if (projectedMargin < marginTarget) [marginStatus, marginSeverity] = ["BELOW_TARGET", "MEDIUM"];
    else marginStatus = "ON_TARGET";
  }

  let laneRateStatus: LaneRateStatus = band ? "NOT_ENOUGH_MARKET_DATA" : "NO_LANE";
  let outsideBandPercent: number | null = null;
  let laneRateSeverity: SilSeverity | null = null;
  if (band?.enough && band.low !== null && band.high !== null) {
    if (totalCost > band.high) [laneRateStatus, outsideBandPercent] = ["ABOVE_BAND", round1(((totalCost - band.high) / band.high) * 100)];
    else if (totalCost < band.low) [laneRateStatus, outsideBandPercent] = ["BELOW_BAND", round1(((band.low - totalCost) / band.low) * 100)];
    else laneRateStatus = "WITHIN_BAND";
    if (outsideBandPercent !== null) {
      laneRateSeverity = outsideBandPercent >= SIGNAL_RULES.laneRateCriticalPercent ? "CRITICAL"
        : outsideBandPercent >= SIGNAL_RULES.laneRateHighPercent ? "HIGH" : "MEDIUM";
    }
  }
  return { totalCost, customerCharges, sellTotal, projectedMargin, marginTarget, marginStatus, marginSeverity, laneRateStatus, outsideBandPercent, laneRateSeverity };
}

export type BidCommercials = ReturnType<typeof bidCommercials>;

export function commercialSignalsForBid(
  input: Pick<SignalRuleInput, "workspaceId" | "carrierNames">,
  load: SilLoad,
  bid: SilBid,
  lane: SilLaneProfile | undefined,
  band: MarketBand | null,
  view: BidCommercials = bidCommercials(load, bid, band),
) {
  const signals: SilGovernanceSignalDraft[] = [];
  const carrier = input.carrierNames?.[bid.carrierId] || bid.carrierId;
  const entities = { loads: [load.loadId], carriers: [bid.carrierId], customers: [load.customerId], lanes: lane ? [lane.laneId] : [] };
  const bidMetrics = { bid_id: bid.bidId, bid_status: bid.status, bid_total_cost: view.totalCost };

  if (view.laneRateSeverity && band && view.outsideBandPercent !== null) {
    const above = view.laneRateStatus === "ABOVE_BAND";
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "LANE_RATE_EXCEPTION",
      rule: "lane-rate-band",
      severity: view.laneRateSeverity,
      description: `${carrier}'s bid of ${usd(view.totalCost)} on load ${load.loadId} is ${view.outsideBandPercent}% ${above ? "above" : "below"} the lane's market band (${usd(band.low!)}–${usd(band.high!)}, ${plural(band.points, "rate")} in the last ${SIGNAL_RULES.marketWindowDays} days).`,
      domains: ["TRANSPORTATION", "FREIGHT_BROKERAGE", "FINANCE"],
      entities,
      metrics: {
        ...bidMetrics,
        market_band_low: band.low,
        market_band_median: band.median,
        market_band_high: band.high,
        market_points: band.points,
        outside_band_percent: view.outsideBandPercent,
        direction: above ? "ABOVE" : "BELOW",
      },
      action: {
        type: "REVIEW_BUY_RATE",
        description: above
          ? "Negotiate the rate or check the bid's charges before awarding: recent market rates on this lane are lower."
          : "Check the carrier can cover the load at this rate before awarding: buys well under market fall off more often.",
      },
      ref: `sil:bid:${bid.bidId}`,
    }));
  }

  if (view.marginSeverity && view.projectedMargin !== null && view.sellTotal !== null) {
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "BROKER_MARGIN_RISK",
      rule: "broker-margin",
      severity: view.marginSeverity,
      description: view.marginStatus === "NO_MARGIN"
        ? `Projected margin on load ${load.loadId} with ${carrier} is ${usd(view.projectedMargin)}: the carrier's cost of ${usd(view.totalCost)} is ${view.projectedMargin === 0 ? "the same as" : "more than"} the sell rate of ${usd(view.sellTotal)}.`
        : `Projected margin on load ${load.loadId} with ${carrier} is ${usd(view.projectedMargin)}, ${view.marginStatus === "WELL_BELOW_TARGET" ? "under half" : "below"} the ${usd(view.marginTarget!)} target.`,
      domains: ["FREIGHT_BROKERAGE", "FINANCE"],
      entities,
      metrics: {
        ...bidMetrics,
        sell_total: view.sellTotal,
        projected_margin: view.projectedMargin,
        margin_target: view.marginTarget,
        margin_status: view.marginStatus,
      },
      action: {
        type: "REVIEW_MARGIN",
        description: "Before awarding, renegotiate the buy, review the sell rate or accessorials with the customer, or accept the lower margin.",
      },
      ref: `sil:bid:${bid.bidId}`,
    }));
  }
  return signals;
}

function commercialSignals(input: SignalRuleInput) {
  const signals: SilGovernanceSignalDraft[] = [];
  const bands = new Map<string, MarketBand>();
  for (const bid of input.bids) {
    if (!BID_IN_PLAY.includes(bid.status)) continue;
    const load = input.loads.find((item) => item.loadId === bid.loadId);
    if (!load || CLOSED_LOAD.includes(load.status)) continue;
    const lane = laneForLoad(load, input.lanes);
    let band: MarketBand | null = null;
    if (lane) {
      band = bands.get(lane.laneId) ?? laneMarketBand(lane.laneId, input.marketRates, input.now);
      bands.set(lane.laneId, band);
    }
    signals.push(...commercialSignalsForBid(input, load, bid, lane, band));
  }
  return signals;
}

// ---------------------------------------------------------------------------
// Carrier falloff risk: one signal per carrier, from what it did after being
// awarded load-board loads, its imported falloff rate, and (when it is also a
// primary routing-guide carrier under the same ID) its primary acceptance.

export type FalloffEvent = { carrierId: string; bidId: string; loadId: string; kind: "DECLINED_AFTER_AWARD" | "BACKED_OUT"; at: number };

// A decline recorded after the award: before any acceptance it's a decline
// after award, after one it's a backout.
export function postAwardFalloff(bid: SilBid): FalloffEvent | null {
  const awardedAt = time(bid.awardedAt);
  if (awardedAt === null) return null;
  const responses = (bid.tenderResponses ?? [])
    .map((response) => ({ response, at: time(response.respondedAt) }))
    .filter((item): item is { response: NonNullable<SilBid["tenderResponses"]>[number]; at: number } => item.at !== null && item.at >= awardedAt)
    .sort((a, b) => a.at - b.at);
  let accepted = false;
  for (const { response, at } of responses) {
    if (ACCEPTANCES.has(response.responseType)) accepted = true;
    else if (DECLINES.has(response.responseType)) {
      return { carrierId: bid.carrierId, bidId: bid.bidId, loadId: bid.loadId, kind: accepted ? "BACKED_OUT" : "DECLINED_AFTER_AWARD", at };
    }
  }
  return null;
}

// The latest falloff on a load that is still open and has no carrier awarded since.
function openFalloffOn(input: SignalRuleInput, loadId: string) {
  const load = input.loads.find((item) => item.loadId === loadId);
  if (!load || CLOSED_LOAD.includes(load.status)) return null;
  if (input.bids.some((bid) => bid.loadId === loadId && bid.status === "AWARDED")) return null;
  return input.bids
    .filter((bid) => bid.loadId === loadId)
    .map(postAwardFalloff)
    .filter((event): event is FalloffEvent => Boolean(event))
    .sort((a, b) => b.at - a.at)[0] ?? null;
}

// Imported rates are usually a fraction (0.12); a whole number is a percent.
const asFraction = (value: unknown) => (num(value) && value >= 0 ? (value > 1 ? value / 100 : value) : null);
const pct = (value: number) => `${Math.round(value * 1000) / 10}%`;

function carrierFalloffSignals(input: SignalRuleInput, performance: TenderPerformance) {
  const signals: SilGovernanceSignalDraft[] = [];
  const since = input.now.getTime() - SIGNAL_RULES.falloffWindowDays * 24 * HOUR;
  const openLoad = (loadId: string) => {
    const load = input.loads.find((item) => item.loadId === loadId);
    return Boolean(load && !CLOSED_LOAD.includes(load.status));
  };
  const carrierIds = new Set<string>([...input.bids.map((bid) => bid.carrierId), ...(input.carriers ?? []).map((item) => item.carrierId)]);

  for (const carrierId of carrierIds) {
    const name = input.carrierNames?.[carrierId] || input.carriers?.find((item) => item.carrierId === carrierId)?.carrierName || carrierId;
    const bids = input.bids.filter((bid) => bid.carrierId === carrierId);
    const awards = bids.filter((bid) => (time(bid.awardedAt) ?? -1) >= since);
    const events = awards.map(postAwardFalloff).filter((event): event is FalloffEvent => Boolean(event) && event!.at >= since);
    const open = events.filter((event) => openFalloffOn(input, event.loadId)?.bidId === event.bidId);
    const historyRate = awards.length >= SIGNAL_RULES.falloffMinAwards ? events.length / awards.length : null;
    const profileRate = asFraction(input.carriers?.find((item) => item.carrierId === carrierId)?.falloffRate);
    const falloffRate = historyRate ?? profileRate;
    const primary = performance.routingGuide.primary.carriers.find((item) => item.carrierId === carrierId);
    const primaryLow = primary && primary.acceptanceRate !== null && primary.accepted + primary.notAccepted >= SIGNAL_RULES.primaryAcceptanceMinTenders
      && primary.acceptanceRate < SIGNAL_RULES.primaryAcceptanceThreshold;
    // Only carriers that matter now: one with a bid in play or a load awarded,
    // unless it has just left a load uncovered.
    const exposure = bids.filter((bid) => BID_IN_PLAY.includes(bid.status) && openLoad(bid.loadId));

    const reasons: LoadReason[] = [];
    for (const event of open) {
      reasons.push({
        code: event.kind,
        severity: "CRITICAL",
        text: event.kind === "BACKED_OUT" ? `backed out of load ${event.loadId} after accepting it.` : `declined load ${event.loadId} after it was awarded.`,
      });
    }
    if (events.length >= SIGNAL_RULES.falloffHighEvents) {
      reasons.push({ code: "REPEATED_FALLOFF", severity: "HIGH", text: `fell off ${plural(events.length, "awarded load")} in the last ${SIGNAL_RULES.falloffWindowDays} days.` });
    }
    if (falloffRate !== null && falloffRate >= SIGNAL_RULES.falloffMediumRate) {
      reasons.push({
        code: "FALLOFF_RATE",
        severity: falloffRate >= SIGNAL_RULES.falloffHighRate ? "HIGH" : "MEDIUM",
        text: historyRate !== null
          ? `falls off ${pct(falloffRate)} of awarded loads (${events.length} of ${awards.length}).`
          : `has an imported falloff rate of ${pct(falloffRate)}.`,
      });
    }
    if (primaryLow && primary) {
      reasons.push({ code: "LOW_PRIMARY_ACCEPTANCE", severity: "MEDIUM", text: `accepts ${pct(primary.acceptanceRate!)} of its primary routing-guide tenders.` });
    }
    if (!reasons.length || (!open.length && !exposure.length)) continue;

    const severity = maxSeverity(...reasons.map((item) => item.severity));
    signals.push(draft({
      workspaceId: input.workspaceId,
      signalType: "CARRIER_FALLOFF_RISK",
      rule: "carrier-falloff",
      severity,
      description: `${name} is a falloff risk: ${reasons.map((item) => item.text).join(" ")}`,
      domains: ["TRANSPORTATION", "FREIGHT_BROKERAGE", "RISK"],
      entities: { carriers: [carrierId] },
      metrics: {
        reasons: reasons.map((item) => item.code).join(","),
        falloff_rate: falloffRate === null ? null : Math.round(falloffRate * 1000) / 1000,
        falloff_rate_source: historyRate !== null ? "HISTORY" : profileRate !== null ? "PROFILE" : null,
        awards_in_window: awards.length,
        falloffs_in_window: events.length,
        declined_after_award: events.filter((event) => event.kind === "DECLINED_AFTER_AWARD").length,
        backed_out: events.filter((event) => event.kind === "BACKED_OUT").length,
        open_falloff_loads: open.map((event) => event.loadId).join(",") || null,
        loads_in_play: exposure.map((bid) => bid.loadId).filter((id, i, all) => all.indexOf(id) === i).join(",") || null,
        primary_acceptance_rate: primary?.acceptanceRate ?? null,
      },
      action: open.length
        ? { type: "RECOVER_FALLEN_OFF_LOAD", description: "Re-cover the load with another carrier now, and review this carrier before awarding it more loads." }
        : { type: "REVIEW_CARRIER_RELIABILITY", description: "Before awarding, weigh this carrier's falloff record: prefer a carrier that holds its loads, or confirm capacity in writing." },
      ref: `sil:carrier:${carrierId}`,
    }));
  }
  return signals;
}

export function evaluateSignalRules(input: SignalRuleInput) {
  const performance = tenderPerformance(input);
  const tender = tenderDelaySignals(input, performance);
  const appointments = appointmentSignals(input);
  const loads = loadSignals(input, tender, appointments);
  const commercial = commercialSignals(input);
  const falloff = carrierFalloffSignals(input, performance);
  return { signals: [...tender, ...appointments.map((item) => item.signal), ...loads, ...commercial, ...falloff], performance };
}
