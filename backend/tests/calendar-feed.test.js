const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCalendarItems, calendarRange, CALENDAR_FEED_LIMITS } = require('../dist/src/services/shipmentIntelligence/calendarFeed');

const NOW = new Date('2027-03-10T12:00:00.000Z');
const at = (hours) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const range = { from: NOW.getTime() - 48 * 3_600_000, to: NOW.getTime() + 7 * 24 * 3_600_000 };
const input = (overrides = {}) => ({ now: NOW, workspaceId: 'acme', loads: [], postings: [], bids: [], shipments: [], tenderQueue: [], carrierNames: {}, ...overrides });
const load = (extra = {}) => ({
  loadId: 'L-1', customerId: 'C-1', status: 'POSTED', origin: { city: 'Columbus', state: 'OH' }, destination: { city: 'Dayton', state: 'OH' },
  pickupWindowStart: at(5), pickupWindowEnd: at(8), deliveryWindowStart: at(20), deliveryWindowEnd: at(24), ...extra,
});

test('load windows become calendar items with the route, and a canceled load has none', () => {
  const { items } = buildCalendarItems(input({ loads: [load(), load({ loadId: 'L-2', status: 'CANCELED' })] }), range);
  assert.deepEqual(items.map((item) => item.kind), ['PICKUP_WINDOW', 'DELIVERY_WINDOW']);
  assert.equal(items[0].title, 'Pickup window · L-1 · Columbus, OH → Dayton, OH');
  assert.equal(items[0].start, at(5));
  assert.equal(items[0].end, at(8));
  assert.equal(items[0].place, 'Columbus, OH');
});

test('only items that overlap the range are listed', () => {
  const { items } = buildCalendarItems(input({ loads: [load({ pickupWindowStart: at(-100), pickupWindowEnd: at(-90), deliveryWindowStart: at(400), deliveryWindowEnd: at(410) })] }), range);
  assert.equal(items.length, 0);
});

test('stop appointments carry their status, and a missed stop reads as missed', () => {
  const shipments = [{ shipmentId: 'S-1', loadId: 'L-1', state: 'BOOKED', stops: [
    { stopId: 'p', sequence: 1, type: 'PICKUP', location: { city: 'Columbus', state: 'OH' }, status: 'PENDING', appointmentStart: at(6), appointmentEnd: at(7), appointmentStatus: 'REQUESTED' },
    { stopId: 'd', sequence: 2, type: 'DELIVERY', location: { city: 'Dayton', state: 'OH' }, status: 'MISSED', appointmentStart: at(-2), appointmentStatus: 'CONFIRMED' },
    { stopId: 'x', sequence: 3, type: 'DELIVERY', location: { city: 'Dayton', state: 'OH' }, status: 'PENDING' },
  ] }];
  const { items } = buildCalendarItems(input({ shipments }), range);
  assert.deepEqual(items.map((item) => [item.title, item.status]), [
    ['Delivery appointment · L-1 · Dayton, OH', 'MISSED'],
    ['Pickup appointment · L-1 · Columbus, OH', 'REQUESTED'],
  ]);
  assert.equal(items[0].shipmentId, 'S-1');
});

test('quote, award acceptance and routing-guide tender deadlines are listed', () => {
  const postings = [{ postingId: 'P-1', loadId: 'L-1', status: 'POSTED', inviteCommunications: [
    { carrierId: 'c1', sentAt: at(-1), status: 'SENT' }, { carrierId: 'c2', sentAt: at(-3), status: 'SENT' }, { carrierId: 'c3', sentAt: at(-5), status: 'DECLINED' },
  ] }];
  const bids = [
    { bidId: 'b1', postingId: 'P-1', loadId: 'L-1', carrierId: 'c2', status: 'RECEIVED', receivedAt: at(-2) },
    { bidId: 'b2', postingId: 'P-9', loadId: 'L-9', carrierId: 'c9', status: 'AWARDED', receivedAt: at(-5), awardedAt: at(-1), tenderResponses: [] },
    { bidId: 'b3', postingId: 'P-8', loadId: 'L-8', carrierId: 'c9', status: 'AWARDED', receivedAt: at(-5), awardedAt: at(-1), tenderResponses: [{ responseType: 'ACCEPT_TENDER' }] },
  ];
  const tenderQueue = [{
    load: { loadId: 'PL-1', displayId: 'PLAN-1', plannedPickup: at(30), plannedDelivery: at(50) },
    state: { status: 'AWAITING_RESPONSE', activeTenderId: 't1' },
    tenders: [{ tenderId: 't1', issuedAt: at(-1), responseDueAt: at(1), carrier: { name: 'Primary Co' } }],
    responses: [],
  }];
  const { items } = buildCalendarItems(input({ postings, bids, tenderQueue, carrierNames: { c9: 'Carrier Nine' } }), range);
  const byKind = Object.fromEntries(items.map((item) => [item.kind, item]));
  assert.equal(byKind.QUOTE_RESPONSE_DUE.start, at(3), 'c1 still waiting, sent 1 h ago, due 4 h after');
  assert.match(byKind.QUOTE_RESPONSE_DUE.title, /1 carrier waiting$/);
  assert.equal(byKind.AWARD_ACCEPTANCE_DUE.title, 'Award acceptance due · L-9 · Carrier Nine');
  assert.equal(items.filter((item) => item.kind === 'AWARD_ACCEPTANCE_DUE').length, 1, 'an accepted award is not listed');
  assert.equal(byKind.TENDER_RESPONSE_DUE.title, 'Tender response due · PLAN-1 · Primary Co');
  assert.equal(byKind.TENDER_RESPONSE_DUE.start, at(1));
  assert.equal(byKind.PLANNED_PICKUP.start, at(30));
  assert.equal(byKind.PLANNED_DELIVERY.title, 'Planned delivery · PLAN-1');
});

test('open signals on a load are attached to its items', () => {
  const { items } = buildCalendarItems(input({ loads: [load()] }), range, { 'L-1': { severity: 'CRITICAL', signalTypes: ['LOAD_AT_RISK'] } });
  assert.ok(items.every((item) => item.severity === 'CRITICAL' && item.signalTypes[0] === 'LOAD_AT_RISK'));
});

test('items are sorted by time and capped', () => {
  const loads = Array.from({ length: CALENDAR_FEED_LIMITS.maxItems }, (_, i) => load({ loadId: `L-${i}`, pickupWindowStart: at(i % 100), pickupWindowEnd: undefined }));
  const result = buildCalendarItems(input({ loads }), range);
  assert.equal(result.items.length, CALENDAR_FEED_LIMITS.maxItems);
  assert.equal(result.truncated, true);
  assert.ok(result.items.every((item, i, list) => i === 0 || list[i - 1].start <= item.start));
});

test('the requested range is checked', () => {
  assert.deepEqual(calendarRange(at(0), at(24), NOW), { from: NOW.getTime(), to: NOW.getTime() + 24 * 3_600_000 });
  assert.match(calendarRange(at(10), at(0), NOW).error, /after/);
  assert.match(calendarRange(at(0), at(24 * 70), NOW).error, /at most 62 days/);
  const defaults = calendarRange(undefined, undefined, NOW);
  assert.equal(defaults.to - defaults.from, 37 * 24 * 3_600_000);
});
