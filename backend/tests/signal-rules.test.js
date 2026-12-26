const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateSignalRules, tenderPerformance, routingRole, SIGNAL_RULES } = require('../dist/src/services/shipmentIntelligence/signalRules');

const NOW = new Date('2027-03-10T12:00:00.000Z');
const at = (hours) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

function input(overrides = {}) {
  return { now: NOW, workspaceId: 'acme', loads: [], postings: [], bids: [], shipments: [], tenderQueue: [], carrierNames: {}, ...overrides };
}

const award = (awardType, extra = {}) => ({ awardId: `aw-${awardType}`, awardType, rate: 900, currency: 'USD', rateUnit: 'PER_LOAD', effectiveFrom: '2027-01-01', carrier: { externalPartnerId: 'p-1', name: 'Test Carrier One' }, ...extra });

// One planned load with its tender history. `tenders` items: { id, issued, due, outcome, award }
function plannedLoad(id, { pickup = 48, delivery = 72, tenders = [], status, carrierAward = award('PRIMARY') } = {}) {
  const issued = tenders.map((t) => ({
    tenderId: t.id, loadId: id, issuedAt: at(t.issued), responseDueAt: t.due === undefined ? null : at(t.due),
    carrier: (t.award ?? carrierAward).carrier, award: t.award ?? carrierAward, attemptNumber: t.attempt ?? 1, laneId: 'lane-1',
  }));
  const responses = tenders.filter((t) => ['ACCEPTED', 'REJECTED', 'EXPIRED'].includes(t.outcome))
    .map((t) => ({ responseId: `r-${t.id}`, tenderId: t.id, loadId: id, response: t.outcome, respondedAt: at(t.issued + 1) }));
  const last = tenders[tenders.length - 1];
  const active = last && !responses.some((r) => r.tenderId === last.id) ? last.id : null;
  return {
    load: { loadId: id, displayId: `PL-${id}`, laneId: 'lane-1', plannedPickup: at(pickup), plannedDelivery: at(delivery), carrier: carrierAward.carrier, award: carrierAward },
    state: { workspaceId: 'acme', loadId: id, status: status ?? (active ? 'AWAITING_RESPONSE' : last ? last.outcome : 'READY_TO_TENDER'), activeTenderId: active, lastTenderId: last?.id ?? null, attemptCount: tenders.length, updatedAt: at(-1) },
    tenders: issued,
    responses,
  };
}

const ofType = (result, type, rule) => result.signals.filter((s) => s.signalType === type && (!rule || s.tags.includes(rule)));

test('routing rank 1 is primary, any other rank secondary; award type is the fallback', () => {
  assert.equal(routingRole({ awardType: 'BACKUP', routingRank: 1 }), 'PRIMARY');
  assert.equal(routingRole({ awardType: 'PRIMARY', routingRank: 999 }), 'SECONDARY');
  assert.equal(routingRole({ awardType: 'PRIMARY' }), 'PRIMARY');
  assert.equal(routingRole({ awardType: 'SPOT' }), 'SECONDARY');
});

test('a routing-guide tender past its response time raises a delay, stronger as pickup nears', () => {
  const onTime = evaluateSignalRules(input({ tenderQueue: [plannedLoad('a', { tenders: [{ id: 't1', issued: -1, due: 1 }] })] }));
  assert.equal(ofType(onTime, 'TENDER_RESPONSE_DELAY').length, 0);

  for (const [pickup, severity] of [[48, 'MEDIUM'], [20, 'HIGH'], [4, 'CRITICAL']]) {
    const result = evaluateSignalRules(input({ tenderQueue: [plannedLoad('a', { pickup, tenders: [{ id: 't1', issued: -3, due: -1 }] })] }));
    const [signal] = ofType(result, 'TENDER_RESPONSE_DELAY', 'routing-guide-tender');
    assert.equal(signal.severity, severity, `pickup in ${pickup} h`);
    assert.equal(signal.metrics.tender_method, 'ROUTING_GUIDE');
    assert.equal(signal.metrics.routing_role, 'PRIMARY');
    assert.match(signal.description, /^Primary carrier Test Carrier One hasn't answered the tender for load PL-a, 1 h past/);
  }
  const noDue = evaluateSignalRules(input({ tenderQueue: [plannedLoad('a', { tenders: [{ id: 't1', issued: -(SIGNAL_RULES.routingGuideResponseHours + 0.5) }] })] }));
  assert.equal(ofType(noDue, 'TENDER_RESPONSE_DELAY').length, 1, 'a tender without a due time uses the default window');
});

test("a primary carrier's acceptance record is counted and raises its late tenders", () => {
  const history = ['REJECTED', 'EXPIRED', 'REJECTED', 'ACCEPTED', 'ACCEPTED', 'REJECTED'].map((outcome, i) =>
    plannedLoad(`h${i}`, { tenders: [{ id: `h${i}`, issued: -100 - i * 24, due: -99 - i * 24, outcome }] }));
  const secondary = plannedLoad('s', { carrierAward: award('BACKUP', { routingRank: 999, carrier: { externalPartnerId: 'p-2', name: 'Backup Co' } }), tenders: [{ id: 's1', issued: -50, due: -49, outcome: 'REJECTED' }] });
  const late = plannedLoad('late', { tenders: [{ id: 'late', issued: -3, due: -1 }] });
  const result = evaluateSignalRules(input({ tenderQueue: [...history, secondary, late] }));

  const primary = result.performance.routingGuide.primary;
  assert.deepEqual(primary.totals, { tendered: 7, accepted: 2, notAccepted: 5, acceptanceRate: 0.286 });
  assert.equal(primary.carriers[0].rejected, 3);
  assert.equal(primary.carriers[0].expired, 1);
  assert.equal(primary.carriers[0].overdue, 1);
  assert.deepEqual(result.performance.routingGuide.secondary.totals, { tendered: 1, accepted: 0, notAccepted: 1, acceptanceRate: 0 });

  const [signal] = ofType(result, 'TENDER_RESPONSE_DELAY', 'routing-guide-tender');
  assert.equal(signal.severity, 'HIGH', 'medium, raised one level for a poor primary record');
  assert.equal(signal.metrics.below_primary_acceptance_target, true);
  assert.match(signal.description, /It has not accepted 5 of its last 7 primary tenders \(90 days\)\./);
});

test('a retendered attempt is not counted twice, and tenders outside the window are ignored', () => {
  const retendered = plannedLoad('r', { tenders: [
    { id: 'r1', issued: -10, due: -9, outcome: 'EXPIRED' },
    { id: 'r2', issued: -5, due: 5, attempt: 2 },
  ] });
  const old = plannedLoad('o', { tenders: [{ id: 'o1', issued: -24 * 120, due: -24 * 120 + 1, outcome: 'REJECTED' }] });
  const perf = tenderPerformance(input({ tenderQueue: [retendered, old] }));
  assert.deepEqual(perf.routingGuide.primary.totals, { tendered: 2, accepted: 0, notAccepted: 1, acceptanceRate: 0 });
});

test('spot quote invites without a quote or decline are a separate delay and metric', () => {
  const load = { loadId: 'L-1', customerId: 'C-1', status: 'POSTED', pickupWindowStart: at(5), deliveryWindowEnd: at(30), origin: {}, destination: {} };
  const posting = {
    postingId: 'P-1', loadId: 'L-1', status: 'POSTED', board: 'INTERNAL', visibility: 'INVITED_CARRIERS', bidCount: 1,
    inviteCommunications: [
      { carrierId: 'c1', sentAt: at(-6), status: 'SENT' },
      { carrierId: 'c2', sentAt: at(-6), status: 'DECLINED' },
      { carrierId: 'c3', sentAt: at(-6), status: 'SENT' },
      { carrierId: 'c4', sentAt: at(-1), status: 'SENT' },
    ],
  };
  const bids = [{ bidId: 'b1', postingId: 'P-1', loadId: 'L-1', carrierId: 'c1', bidRate: 800, status: 'RECEIVED', receivedAt: at(-4) }];
  const result = evaluateSignalRules(input({ loads: [load], postings: [posting], bids, carrierNames: { c1: 'Carrier A' } }));
  const [signal] = ofType(result, 'TENDER_RESPONSE_DELAY', 'spot-quote-invites');
  assert.equal(signal.metrics.tender_method, 'SPOT_QUOTE');
  assert.equal(signal.metrics.not_responded, 1, 'c3 only: c1 quoted, c2 declined, c4 is still inside its window');
  assert.equal(signal.severity, 'MEDIUM', 'a quote has arrived, so pickup pressure does not apply');

  const totals = result.performance.spotQuote.totals;
  assert.equal(totals.invited, 4);
  assert.equal(totals.responded, 2);
  assert.equal(totals.noResponse, 1);
  assert.equal(totals.responseRate, 0.667);
  assert.equal(result.performance.spotQuote.carriers.find((c) => c.carrierId === 'c1').medianResponseHours, 2);

  const none = evaluateSignalRules(input({ loads: [load], postings: [posting], bids: [] }));
  assert.equal(ofType(none, 'TENDER_RESPONSE_DELAY', 'spot-quote-invites')[0].severity, 'CRITICAL', 'no quotes and pickup in 5 h');
});

test('an awarded spot bid the carrier has not accepted raises a delay', () => {
  const load = { loadId: 'L-2', customerId: 'C-1', status: 'CARRIER_SELECTED', pickupWindowStart: at(40), origin: {}, destination: {} };
  const bid = { bidId: 'b2', postingId: 'P-2', loadId: 'L-2', carrierId: 'c9', bidRate: 900, status: 'AWARDED', receivedAt: at(-10), awardedAt: at(-3), tenderResponses: [] };
  const result = evaluateSignalRules(input({ loads: [load], bids: [bid], carrierNames: { c9: 'Carrier Nine' } }));
  const [signal] = ofType(result, 'TENDER_RESPONSE_DELAY', 'spot-award-acceptance');
  assert.match(signal.description, /^Carrier Nine was awarded load L-2 3 h ago/);
  assert.equal(result.performance.spotQuote.totals.awardNotAnswered, 1);

  const accepted = { ...bid, tenderResponses: [{ responseType: 'ACCEPT_TENDER', respondedAt: at(-2.5) }] };
  const after = evaluateSignalRules(input({ loads: [load], bids: [accepted] }));
  assert.equal(ofType(after, 'TENDER_RESPONSE_DELAY').length, 0);
  assert.equal(after.performance.spotQuote.totals.awardAccepted, 1);
});

const brokerLoad = (extra = {}) => ({
  loadId: 'L-3', customerId: 'C-1', status: 'ACCEPTED', origin: { city: 'Columbus', state: 'OH' }, destination: { city: 'Dayton', state: 'OH' },
  pickupWindowStart: at(2), pickupWindowEnd: at(6), deliveryWindowStart: at(20), deliveryWindowEnd: at(26), ...extra,
});
const shipment = (stops, extra = {}) => ({ shipmentId: 'S-3', loadId: 'L-3', carrierId: 'c1', state: 'BOOKED', stops, ...extra });
const stop = (type, extra = {}) => ({ stopId: `${type}-1`, sequence: type === 'PICKUP' ? 1 : 2, type, location: { city: type === 'PICKUP' ? 'Columbus' : 'Dayton', state: 'OH' }, status: 'PENDING', ...extra });

test('appointment risk: unconfirmed, no arrival, missing, and missed', () => {
  const cases = [
    [[stop('PICKUP', { appointmentStart: at(3), appointmentEnd: at(4), appointmentStatus: 'REQUESTED' })], 'HIGH', 'UNCONFIRMED'],
    [[stop('PICKUP', { appointmentStart: at(-1), appointmentEnd: at(0.5), appointmentStatus: 'CONFIRMED' })], 'CRITICAL', 'NO_ARRIVAL'],
    [[stop('PICKUP', { status: 'MISSED', appointmentStart: at(3) })], 'CRITICAL', 'MISSED'],
    [[stop('DELIVERY', {})], 'MEDIUM', 'NO_APPOINTMENT'],
  ];
  for (const [stops, severity, finding] of cases) {
    const result = evaluateSignalRules(input({ loads: [brokerLoad({ pickupWindowStart: at(-3) })], shipments: [shipment(stops)] }));
    const [signal] = ofType(result, 'APPOINTMENT_BREACH_RISK');
    assert.equal(signal?.severity, severity, finding);
    assert.equal(signal.metrics.findings, finding);
  }
  const confirmed = evaluateSignalRules(input({ loads: [brokerLoad()], shipments: [shipment([stop('PICKUP', { appointmentStart: at(3), appointmentEnd: at(4), appointmentStatus: 'CONFIRMED' })])] }));
  assert.equal(ofType(confirmed, 'APPOINTMENT_BREACH_RISK').length, 0);
  const moving = evaluateSignalRules(input({ loads: [brokerLoad()], shipments: [shipment([stop('PICKUP', { appointmentStart: at(-5), appointmentStatus: 'CONFIRMED' })], { state: 'IN_TRANSIT' })] }));
  assert.equal(ofType(moving, 'APPOINTMENT_BREACH_RISK').length, 0, 'a pickup is done once the shipment is in transit');
});

test('an appointment outside the load window flags both the appointment and the load', () => {
  const stops = [stop('DELIVERY', { appointmentStart: at(28), appointmentEnd: at(29), appointmentStatus: 'CONFIRMED' })];
  const result = evaluateSignalRules(input({ loads: [brokerLoad()], shipments: [shipment(stops)] }));
  const [appointment] = ofType(result, 'APPOINTMENT_BREACH_RISK');
  const [load] = ofType(result, 'LOAD_AT_RISK');
  assert.equal(appointment.metrics.appointment_and_load_window_disagree, true);
  assert.match(appointment.description, /outside the load's delivery window\. Check which one is correct\./);
  assert.equal(appointment.metrics.related_signal, 'LOAD_AT_RISK:L-3');
  assert.equal(load.metrics.appointment_and_load_window_disagree, true);
  assert.match(load.description, /an appointment and the load's window disagree, so one of them is wrong/);
});

test('a high appointment risk is also a reason the load is at risk', () => {
  const stops = [stop('PICKUP', { appointmentStart: at(-1), appointmentStatus: 'CONFIRMED' })];
  const result = evaluateSignalRules(input({ loads: [brokerLoad({ pickupWindowStart: at(-3) })], shipments: [shipment(stops)] }));
  const [load] = ofType(result, 'LOAD_AT_RISK');
  assert.equal(load.severity, 'CRITICAL');
  assert.equal(load.metrics.reasons, 'APPOINTMENT_AT_RISK');
});

test('load at risk: no carrier near pickup, delivery window passed, and nothing once delivered', () => {
  const uncovered = evaluateSignalRules(input({ loads: [brokerLoad({ status: 'POSTED', pickupWindowStart: at(5) })] }));
  assert.equal(ofType(uncovered, 'LOAD_AT_RISK')[0].severity, 'CRITICAL');
  assert.equal(ofType(uncovered, 'LOAD_AT_RISK')[0].metrics.reasons, 'NO_CARRIER');
  const later = evaluateSignalRules(input({ loads: [brokerLoad({ status: 'POSTED', pickupWindowStart: at(48), deliveryWindowEnd: at(72) })] }));
  assert.equal(ofType(later, 'LOAD_AT_RISK').length, 0);
  const late = evaluateSignalRules(input({ loads: [brokerLoad({ status: 'IN_TRANSIT', deliveryWindowEnd: at(-1) })] }));
  assert.equal(ofType(late, 'LOAD_AT_RISK')[0].metrics.reasons, 'DELIVERY_WINDOW_PASSED');
  const delivered = evaluateSignalRules(input({ loads: [brokerLoad({ status: 'IN_TRANSIT', deliveryWindowEnd: at(-1) })], shipments: [shipment([], { state: 'DELIVERED' })] }));
  assert.equal(ofType(delivered, 'LOAD_AT_RISK').length, 0);
});

test('a planned load whose primary carrier rejected and was not retendered is at risk', () => {
  const rejected = plannedLoad('x', { pickup: 10, tenders: [{ id: 'x1', issued: -3, due: -2, outcome: 'REJECTED' }] });
  const [signal] = ofType(evaluateSignalRules(input({ tenderQueue: [rejected] })), 'LOAD_AT_RISK');
  assert.equal(signal.severity, 'HIGH');
  assert.equal(signal.metrics.reasons, 'TENDER_REJECTED');
  assert.match(signal.description, /primary carrier Test Carrier One rejected and it hasn't been retendered/);
  const accepted = plannedLoad('y', { pickup: 10, tenders: [{ id: 'y1', issued: -3, due: -2, outcome: 'ACCEPTED' }] });
  assert.equal(ofType(evaluateSignalRules(input({ tenderQueue: [accepted] })), 'LOAD_AT_RISK').length, 0);
});
