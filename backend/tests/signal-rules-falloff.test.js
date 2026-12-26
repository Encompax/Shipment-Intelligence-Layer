const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateSignalRules, postAwardFalloff, SIGNAL_RULES } = require('../dist/src/services/shipmentIntelligence/signalRules');

const NOW = new Date('2027-03-10T12:00:00.000Z');
const at = (hours) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const days = (d) => d * 24;

const load = (id, extra = {}) => ({ loadId: id, customerId: 'cust-1', origin: { state: 'OH' }, destination: { state: 'PA' }, mode: 'FTL', equipmentType: 'DRY_VAN', status: 'BIDDING', source: 'manual', pickupWindowStart: at(days(4)), ...extra });
const response = (type, hours) => ({ responseId: `r-${type}-${hours}`, bidId: 'x', carrierId: 'car-1', responseType: type, status: 'RECEIVED', respondedAt: at(hours), evidence: [] });
// An awarded bid; `answers` are [responseType, hoursFromNow] after the award.
const awarded = (id, loadId, { carrierId = 'car-1', awardedHours = -48, answers = [['ACCEPT_TENDER', -47]], status } = {}) => ({
  bidId: id, postingId: 'p', loadId, carrierId, bidRate: 1000, currency: 'USD', receivedAt: at(awardedHours - 2), awardedAt: at(awardedHours),
  status: status ?? (answers.some(([t]) => t === 'DECLINE_TENDER') ? 'WITHDRAWN' : 'AWARDED'),
  tenderResponses: answers.map(([type, hours]) => response(type, hours)),
});
const inPlay = (id, loadId, carrierId = 'car-1') => ({ bidId: id, postingId: 'p', loadId, carrierId, bidRate: 1000, currency: 'USD', status: 'RECEIVED', receivedAt: at(-1) });

function run({ loads = [], bids = [], carriers = [], tenderQueue = [] } = {}) {
  return evaluateSignalRules({ now: NOW, workspaceId: 'acme', loads, postings: [], bids, shipments: [], tenderQueue, carrierNames: { 'car-1': 'Test Carrier One', 'car-2': 'Backup Freight' }, carriers });
}
const falloff = (result, carrierId = 'car-1') => result.signals.find((s) => s.signalType === 'CARRIER_FALLOFF_RISK' && s.affectedEntities.carriers[0] === carrierId);

test('a decline after the award is a falloff; after accepting, it is a backout; before the award, neither', () => {
  assert.equal(postAwardFalloff(awarded('b', 'L', { answers: [['DECLINE_TENDER', -47]] })).kind, 'DECLINED_AFTER_AWARD');
  assert.equal(postAwardFalloff(awarded('b', 'L', { answers: [['ACCEPT_TENDER', -47], ['DECLINE_TENDER', -20]] })).kind, 'BACKED_OUT');
  assert.equal(postAwardFalloff(awarded('b', 'L', { answers: [['DECLINE_TENDER', -50]] })), null, 'a decline before the award');
  assert.equal(postAwardFalloff(awarded('b', 'L')), null);
  assert.equal(postAwardFalloff(inPlay('b', 'L')), null, 'never awarded');
});

test('the awarded carrier declining an open load is critical, and the load is at risk', () => {
  const result = run({ loads: [load('L-1')], bids: [awarded('b1', 'L-1', { answers: [['DECLINE_TENDER', -2]] })] });
  const signal = falloff(result);
  assert.equal(signal.severity, 'CRITICAL');
  assert.equal(signal.metrics.open_falloff_loads, 'L-1');
  assert.equal(signal.metrics.declined_after_award, 1);
  assert.equal(signal.recommendedActions[0].actionType, 'RECOVER_FALLEN_OFF_LOAD');
  assert.equal(signal.description, 'Test Carrier One is a falloff risk: declined load L-1 after it was awarded.');
  assert.deepEqual(signal.affectedEntities, { carriers: ['car-1'] });

  const risk = result.signals.find((s) => s.signalType === 'LOAD_AT_RISK' && s.affectedEntities.loads[0] === 'L-1');
  assert.ok(risk.metrics.reasons.split(',').includes('CARRIER_FELL_OFF'), risk.metrics.reasons);
  assert.equal(risk.severity, 'HIGH', 'pickup is 4 days out');
  assert.match(risk.description, /Test Carrier One declined it after the award and it hasn't been re-covered\./);

  // The load keeps its "carrier selected" status after the decline; it still isn't covered.
  const selected = run({ loads: [load('L-1', { status: 'CARRIER_SELECTED', pickupWindowStart: at(5) })], bids: [awarded('b1', 'L-1', { answers: [['DECLINE_TENDER', -2]] })] });
  const selectedRisk = selected.signals.find((s) => s.signalType === 'LOAD_AT_RISK');
  assert.equal(selectedRisk.severity, 'CRITICAL', 'pickup in 5 h with no carrier');
  assert.deepEqual(selectedRisk.metrics.reasons.split(',').sort(), ['CARRIER_FELL_OFF', 'NO_CARRIER']);

  const backout = falloff(run({ loads: [load('L-1', { pickupWindowStart: at(3) })], bids: [awarded('b1', 'L-1', { answers: [['ACCEPT_TENDER', -40], ['DECLINE_TENDER', -2]] })] }));
  assert.equal(backout.severity, 'CRITICAL');
  assert.match(backout.description, /backed out of load L-1 after accepting it\./);
});

test('once the load is re-covered or closed, the falloff is history, not critical', () => {
  const fell = awarded('b1', 'L-1', { answers: [['DECLINE_TENDER', -30]] });
  const recovered = run({ loads: [load('L-1')], bids: [fell, awarded('b2', 'L-1', { carrierId: 'car-2', awardedHours: -20, answers: [['ACCEPT_TENDER', -19]] })] });
  assert.equal(falloff(recovered), undefined, 'one falloff and nothing in play: no signal');
  assert.ok(!recovered.signals.some((s) => s.signalType === 'LOAD_AT_RISK' && s.metrics.reasons.includes('CARRIER_FELL_OFF')));
  const closed = run({ loads: [load('L-1', { status: 'CANCELED' })], bids: [fell] });
  assert.equal(falloff(closed), undefined);
});

test('two falloffs in 90 days is high for a carrier with a bid in play; older ones do not count', () => {
  const history = [
    awarded('h1', 'H-1', { awardedHours: -days(30), answers: [['DECLINE_TENDER', -days(30) + 1]] }),
    awarded('h2', 'H-2', { awardedHours: -days(60), answers: [['ACCEPT_TENDER', -days(60) + 1], ['DECLINE_TENDER', -days(59)]] }),
  ];
  const loads = [load('H-1', { status: 'DELIVERED' }), load('H-2', { status: 'DELIVERED' }), load('NEW')];
  const signal = falloff(run({ loads, bids: [...history, inPlay('n1', 'NEW')] }));
  assert.equal(signal.severity, 'HIGH');
  assert.equal(signal.metrics.falloffs_in_window, 2);
  assert.equal(signal.metrics.backed_out, 1);
  assert.equal(signal.metrics.loads_in_play, 'NEW');
  assert.match(signal.description, /fell off 2 awarded loads in the last 90 days\./);

  assert.equal(falloff(run({ loads, bids: history })), undefined, 'nothing in play now: no signal');
  const old = [history[0], awarded('h3', 'H-2', { awardedHours: -days(SIGNAL_RULES.falloffWindowDays + 5), answers: [['DECLINE_TENDER', -days(SIGNAL_RULES.falloffWindowDays + 4)]] })];
  assert.equal(falloff(run({ loads, bids: [...old, inPlay('n1', 'NEW')] })), undefined, 'one in the window is not repeated');
});

test("the falloff rate: 10% medium, 20% high, from history with 5 awards, otherwise the carrier's imported rate", () => {
  const loads = [load('NEW'), ...Array.from({ length: 10 }, (_, i) => load(`D-${i}`, { status: 'DELIVERED' }))];
  const history = (fell) => Array.from({ length: 10 }, (_, i) => awarded(`a${i}`, `D-${i}`, { awardedHours: -days(10 + i), answers: i < fell ? [['DECLINE_TENDER', -days(10 + i) + 1]] : [['ACCEPT_TENDER', -days(10 + i) + 1]] }));
  const oneOfTen = falloff(run({ loads, bids: [...history(1), inPlay('n', 'NEW')] }));
  assert.equal(oneOfTen.severity, 'MEDIUM');
  assert.equal(oneOfTen.metrics.falloff_rate, 0.1);
  assert.equal(oneOfTen.metrics.falloff_rate_source, 'HISTORY');
  assert.match(oneOfTen.description, /falls off 10% of awarded loads \(1 of 10\)\./);
  assert.equal(falloff(run({ loads, bids: [...history(0), inPlay('n', 'NEW')], carriers: [{ carrierId: 'car-1', carrierName: 'Test Carrier One', falloffRate: 0.3 }] })), undefined, 'history outranks the imported rate');

  const fewAwards = [awarded('a0', 'D-0', { awardedHours: -days(5) }), inPlay('n', 'NEW')];
  for (const [rate, severity] of [[0.12, 'MEDIUM'], [12, 'MEDIUM'], [0.25, 'HIGH'], [0.05, null]]) {
    const signal = falloff(run({ loads, bids: fewAwards, carriers: [{ carrierId: 'car-1', carrierName: 'Test Carrier One', falloffRate: rate }] }));
    if (!severity) { assert.equal(signal, undefined, `rate ${rate}`); continue; }
    assert.equal(signal.severity, severity, `rate ${rate}`);
    assert.equal(signal.metrics.falloff_rate_source, 'PROFILE');
  }
  const profileOnly = falloff(run({ loads, bids: fewAwards, carriers: [{ carrierId: 'car-1', carrierName: 'Test Carrier One', falloffRate: 0.12 }] }));
  assert.match(profileOnly.description, /has an imported falloff rate of 12%\./);
  assert.equal(falloff(run({ loads, bids: [], carriers: [{ carrierId: 'car-1', carrierName: 'Test Carrier One', falloffRate: 0.4 }] })), undefined, 'not in play: no signal');
});

test("a primary routing-guide carrier's low acceptance adds to its falloff risk", () => {
  const award = { awardId: 'aw', awardType: 'PRIMARY', routingRank: 1, rate: 900, currency: 'USD', rateUnit: 'PER_LOAD', effectiveFrom: '2027-01-01', carrier: { externalPartnerId: 'car-1', name: 'Test Carrier One' } };
  const tenderQueue = ['REJECTED', 'REJECTED', 'ACCEPTED', 'ACCEPTED', 'REJECTED'].map((outcome, i) => ({
    load: { loadId: `PL-${i}`, laneId: 'lane-1', plannedPickup: at(-days(5 + i)), plannedDelivery: at(-days(4 + i)), carrier: award.carrier, award },
    state: { workspaceId: 'acme', loadId: `PL-${i}`, status: outcome, activeTenderId: null, lastTenderId: `t${i}`, attemptCount: 1, updatedAt: at(-1) },
    tenders: [{ tenderId: `t${i}`, loadId: `PL-${i}`, issuedAt: at(-days(6 + i)), responseDueAt: at(-days(6 + i) + 2), carrier: award.carrier, award, attemptNumber: 1, laneId: 'lane-1' }],
    responses: [{ responseId: `r${i}`, tenderId: `t${i}`, loadId: `PL-${i}`, response: outcome, respondedAt: at(-days(6 + i) + 1) }],
  }));
  const signal = falloff(run({ loads: [load('NEW')], bids: [inPlay('n', 'NEW')], tenderQueue }));
  assert.equal(signal.severity, 'MEDIUM');
  assert.equal(signal.metrics.primary_acceptance_rate, 0.4);
  assert.match(signal.description, /accepts 40% of its primary routing-guide tenders\./);
});
