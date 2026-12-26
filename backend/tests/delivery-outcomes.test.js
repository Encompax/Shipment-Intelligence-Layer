const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOutcomeReport, committedDeliveryTime, outcomeAccepted } = require('../dist/src/services/shipmentIntelligence/governedExecution');
const { reportDeliveryOutcomes } = require('../dist/src/services/shipmentIntelligence/deliveryOutcomeReporter');

const window = '2026-12-20T17:00:00.000Z';
const build = (deliveredAt, committedBy = window) => buildOutcomeReport({ workspaceId: 'acme', signalId: 'sig-1', loadId: 'L-1', deliveredAt, committedBy });

test('on time, late and no window, with no grace period', () => {
  assert.equal(build('2026-12-20T16:00:00Z').outcome, 'ON_TIME');
  assert.equal(build(window).outcome, 'ON_TIME', 'at the end of the window is on time');
  assert.equal(build('2026-12-20T17:00:30Z').outcome, 'LATE', '30 seconds after is late');
  assert.equal(build('2026-12-20T16:00:00Z', null).outcome, 'NO_COMMITMENT');
  const body = build('2026-12-20T16:00:00Z');
  assert.equal(body.outcomeRef, 'sil:acme:sig-1:outcome', 'one stable reference per request, so a resend matches');
  assert.deepEqual([body.deliveredAt, body.committedBy, body.loadId], ['2026-12-20T16:00:00.000Z', window, 'L-1']);
});

test('the commitment is the delivery appointment, then the estimate, then the load window', () => {
  const load = { deliveryWindowEnd: 'load' };
  assert.equal(committedDeliveryTime({ shipment: { stops: [{ type: 'PICKUP', appointmentEnd: 'pickup' }, { type: 'DELIVERY', appointmentEnd: 'appt' }], estimatedDelivery: 'est' }, load }), 'appt');
  assert.equal(committedDeliveryTime({ shipment: { stops: [{ type: 'DELIVERY' }], estimatedDelivery: 'est' }, load }), 'est');
  assert.equal(committedDeliveryTime({ shipment: null, load }), 'load');
  assert.equal(committedDeliveryTime({}), null);
});

test('Encompax already having the outcome counts as accepted', () => {
  assert.equal(outcomeAccepted(200), true);
  assert.equal(outcomeAccepted(409, 'OUTCOME_ALREADY_REPORTED'), true);
  assert.equal(outcomeAccepted(409, 'OUTCOME_REQUIRES_EXECUTION'), false);
  assert.equal(outcomeAccepted(undefined, 'network'), false);
});

const envelope = (signalId, status, loads) => ({ signalId, status, updatedAt: '', signal: { affectedEntities: { loads } } });
const decision = (signalId, disposition) => ({ disposition, mayExecute: false, conditions: null, event: { id: `evt-${signalId}`, signalId, status: disposition, sourceModule: 'sil', updatedAt: '' } });

test('only requests SIL carried out on the delivered load are reported', async () => {
  const sent = [];
  const deps = {
    listEnvelopes: async () => [envelope('a', 'EXECUTED', ['L-1']), envelope('b', 'EXECUTED', ['L-2']), envelope('c', 'READY_FOR_ENCOMPAX', ['L-1']), envelope('d', 'EXECUTED', ['L-1'])],
    listDecisions: async () => [decision('a', 'EXECUTED'), decision('d', 'EXECUTE_ALLOWED')],
    report: async (eventId, body) => { sent.push([eventId, body.outcome]); return { sent: true, responseStatus: 200 }; },
  };
  const results = await reportDeliveryOutcomes({ workspaceId: 'acme', loadId: 'L-1', deliveredAt: '2026-12-20T19:00:00Z', committedBy: window, authorization: 'Bearer t' }, deps);
  assert.deepEqual(sent, [['evt-a', 'LATE']]);
  assert.deepEqual(results.map((item) => [item.signalId, item.confirmed, item.error || null]), [['a', true, null], ['d', false, 'ENCOMPAX_EXECUTION_NOT_RECORDED']]);
});

test('a load with nothing carried out makes no call to Encompax', async () => {
  let called = false;
  const deps = { listEnvelopes: async () => [envelope('b', 'EXECUTED', ['L-2'])], listDecisions: async () => { called = true; return []; }, report: async () => { called = true; return {}; } };
  assert.deepEqual(await reportDeliveryOutcomes({ workspaceId: 'acme', loadId: 'L-1', deliveredAt: window, authorization: '' }, deps), []);
  assert.equal(called, false);
});

test('Encompax being unreachable is reported, not thrown', async () => {
  const deps = { listEnvelopes: async () => [envelope('a', 'EXECUTED', ['L-1'])], listDecisions: async () => { throw new Error('Encompax API returned 503'); }, report: async () => ({}) };
  const results = await reportDeliveryOutcomes({ workspaceId: 'acme', loadId: 'L-1', deliveredAt: window, authorization: '' }, deps);
  assert.deepEqual(results, [{ signalId: 'a', confirmed: false, error: 'Encompax API returned 503' }]);
  const failing = { ...deps, listDecisions: async () => [decision('a', 'EXECUTED')], report: async () => ({ sent: false, error: 'fetch failed' }) };
  const second = await reportDeliveryOutcomes({ workspaceId: 'acme', loadId: 'L-1', deliveredAt: window, authorization: '' }, failing);
  assert.deepEqual([second[0].confirmed, second[0].error], [false, 'fetch failed']);
});
