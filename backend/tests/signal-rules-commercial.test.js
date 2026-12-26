const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateSignalRules, bidCommercials, laneMarketBand, bidTotalCost, SIGNAL_RULES } = require('../dist/src/services/shipmentIntelligence/signalRules');
const { analyzeMarketRate } = require('../dist/src/services/shipmentIntelligence/marketRateService');

const NOW = new Date('2027-03-10T12:00:00.000Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const lane = { laneId: 'lane-oh-pa', originRegion: 'OH', destinationRegion: 'PA', mode: 'FTL', equipmentType: 'DRY_VAN' };
const load = (extra = {}) => ({
  loadId: 'L-1', customerId: 'cust-1', origin: { state: 'OH' }, destination: { state: 'PA' }, mode: 'FTL', equipmentType: 'DRY_VAN',
  status: 'BIDDING', source: 'manual', ...extra,
});
const bid = (extra = {}) => ({
  bidId: 'B-1', postingId: 'P-1', loadId: 'L-1', carrierId: 'car-1', bidRate: 1000, currency: 'USD', status: 'RECEIVED', receivedAt: daysAgo(0), ...extra,
});
// Three recent rates whose band is 900-1100 (median 1000).
const rates = (extra = []) => [
  { observationId: 'm1', laneId: lane.laneId, source: 'MANUAL', lowRate: 900, medianRate: 1000, highRate: 1100, currency: 'USD', observedAt: daysAgo(2) },
  { observationId: 'm2', laneId: lane.laneId, source: 'MANUAL', lowRate: 880, medianRate: 990, highRate: 1080, currency: 'USD', observedAt: daysAgo(10) },
  { observationId: 'm3', laneId: lane.laneId, source: 'MANUAL', lowRate: 920, medianRate: 1010, highRate: 1120, currency: 'USD', observedAt: daysAgo(20) },
  ...extra,
];

function run({ loads = [load()], bids = [bid()], marketRates = rates(), lanes = [lane] } = {}) {
  return evaluateSignalRules({ now: NOW, workspaceId: 'acme', loads, postings: [], bids, shipments: [], tenderQueue: [], carrierNames: { 'car-1': 'Test Carrier One' }, lanes, marketRates });
}
const ofType = (result, type) => result.signals.filter((s) => s.signalType === type);

test('the market band needs 3 rates on the lane from the last 30 days', () => {
  const band = laneMarketBand(lane.laneId, rates(), NOW);
  assert.deepEqual({ low: band.low, median: band.median, high: band.high, points: band.points, enough: band.enough }, { low: 900, median: 1000, high: 1100, points: 3, enough: true });

  const stale = rates().map((item, i) => (i === 2 ? { ...item, observedAt: daysAgo(SIGNAL_RULES.marketWindowDays + 1) } : item));
  assert.equal(laneMarketBand(lane.laneId, stale, NOW).enough, false, 'a rate older than 30 days does not count');
  const otherLane = rates().map((item, i) => (i === 0 ? { ...item, laneId: 'lane-other' } : item));
  assert.equal(laneMarketBand(lane.laneId, otherLane, NOW).points, 2, 'only this lane counts');

  const result = run({ bids: [bid({ bidRate: 2000 })], marketRates: stale });
  assert.equal(ofType(result, 'LANE_RATE_EXCEPTION').length, 0, 'no exception without enough market data');
});

test('a bid outside the band raises a lane rate exception: under 8% medium, 8% high, 18% critical', () => {
  for (const [bidRate, severity, percent, direction] of [[1150, 'MEDIUM', 4.5, 'ABOVE'], [1200, 'HIGH', 9.1, 'ABOVE'], [1300, 'CRITICAL', 18.2, 'ABOVE'], [810, 'HIGH', 10, 'BELOW']]) {
    const [signal, ...rest] = ofType(run({ bids: [bid({ bidRate })] }), 'LANE_RATE_EXCEPTION');
    assert.equal(rest.length, 0);
    assert.equal(signal.severity, severity, `bid ${bidRate}`);
    assert.equal(signal.metrics.outside_band_percent, percent, `bid ${bidRate}`);
    assert.equal(signal.metrics.direction, direction);
    assert.equal(signal.metrics.market_points, 3);
    assert.deepEqual(signal.affectedEntities, { loads: ['L-1'], carriers: ['car-1'], customers: ['cust-1'], lanes: ['lane-oh-pa'] });
    assert.ok(signal.tags.includes('sil-rule') && signal.tags.includes('lane-rate-band'));
  }
  const [above] = ofType(run({ bids: [bid({ bidRate: 1200 })] }), 'LANE_RATE_EXCEPTION');
  assert.equal(above.description, "Test Carrier One's bid of $1,200 on load L-1 is 9.1% above the lane's market band ($900–$1,100, 3 rates in the last 30 days).");
  assert.equal(ofType(run({ bids: [bid({ bidRate: 1050 })] }), 'LANE_RATE_EXCEPTION').length, 0, 'within the band');
});

test("the bid's total cost counts its charges, and an accepted counteroffer replaces the linehaul", () => {
  assert.equal(bidTotalCost(bid({ bidRate: 1000, fuelSurcharge: 150, lumperFee: 50 })), 1200);
  assert.equal(bidTotalCost(bid({ bidRate: 1000, totalCost: 1180 })), 1180);
  assert.equal(bidTotalCost(bid({ bidRate: 1300, fuelSurcharge: 50, counterOfferRate: 1000, counterOfferStatus: 'ACCEPTED' })), 1050);
  assert.equal(bidTotalCost(bid({ bidRate: 1300, counterOfferRate: 1000, counterOfferStatus: 'PENDING' })), 1300);

  const withCharges = ofType(run({ bids: [bid({ bidRate: 1000, fuelSurcharge: 200 })] }), 'LANE_RATE_EXCEPTION');
  assert.equal(withCharges[0].metrics.bid_total_cost, 1200);
  const countered = ofType(run({ bids: [bid({ bidRate: 1400, counterOfferRate: 1000, counterOfferStatus: 'ACCEPTED' })] }), 'LANE_RATE_EXCEPTION');
  assert.equal(countered.length, 0, 'the accepted counteroffer is within the band');
});

test('broker margin: below target medium, under half high, zero or less critical, unknown without a sell rate', () => {
  const cases = [
    [{ targetSellRate: 1150, marginTarget: 200 }, 'BELOW_TARGET', 'MEDIUM', 150],
    [{ targetSellRate: 1080, marginTarget: 200 }, 'WELL_BELOW_TARGET', 'HIGH', 80],
    [{ targetSellRate: 1000, marginTarget: 200 }, 'NO_MARGIN', 'CRITICAL', 0],
    [{ targetSellRate: 950, marginTarget: 200 }, 'NO_MARGIN', 'CRITICAL', -50],
    [{ targetSellRate: 950 }, 'NO_MARGIN', 'CRITICAL', -50],
    [{ targetSellRate: 1300, marginTarget: 200 }, 'ON_TARGET', null, 300],
    [{ targetSellRate: 1100 }, 'NO_TARGET', null, 100],
    [{ marginTarget: 200 }, 'UNKNOWN', null, null],
  ];
  for (const [loadExtra, status, severity, margin] of cases) {
    const view = bidCommercials(load(loadExtra), bid(), null);
    assert.equal(view.marginStatus, status, JSON.stringify(loadExtra));
    assert.equal(view.projectedMargin, margin);
    const signals = ofType(run({ loads: [load(loadExtra)] }), 'BROKER_MARGIN_RISK');
    if (!severity) { assert.equal(signals.length, 0, JSON.stringify(loadExtra)); continue; }
    assert.equal(signals.length, 1);
    assert.equal(signals[0].severity, severity);
    assert.equal(signals[0].metrics.margin_status, status);
    assert.equal(signals[0].metrics.projected_margin, margin);
  }
  const [low] = ofType(run({ loads: [load({ targetSellRate: 1080, marginTarget: 200 })] }), 'BROKER_MARGIN_RISK');
  assert.equal(low.description, 'Projected margin on load L-1 with Test Carrier One is $80, under half the $200 target.');
  const [none] = ofType(run({ loads: [load({ targetSellRate: 950 })] }), 'BROKER_MARGIN_RISK');
  assert.equal(none.description, "Projected margin on load L-1 with Test Carrier One is -$50: the carrier's cost of $1,000 is more than the sell rate of $950.");
});

test("the customer's recoverable charges count toward the sell side", () => {
  const view = bidCommercials(load({ targetSellRate: 1000, fuelSurcharge: 150, accessorialEstimate: 50, marginTarget: 100 }), bid(), null);
  assert.equal(view.sellTotal, 1200);
  assert.equal(view.projectedMargin, 200);
  assert.equal(view.marginStatus, 'ON_TARGET');
});

test('only bids still in play on open loads are checked, one signal of each kind per bid', () => {
  const pricey = { bidRate: 1400 };
  const thin = load({ targetSellRate: 1300, marginTarget: 200 });
  for (const status of ['REJECTED', 'WITHDRAWN', 'EXPIRED']) {
    assert.equal(run({ loads: [thin], bids: [bid({ ...pricey, status })] }).signals.length, 0, status);
  }
  for (const status of ['DELIVERED', 'INVOICED', 'CLOSED', 'CANCELED']) {
    assert.equal(run({ loads: [load({ status, targetSellRate: 1300, marginTarget: 200 })], bids: [bid(pricey)] }).signals.length, 0, status);
  }
  // car-1 is far over the band and loses money; car-2 sits at the top of the band, $50 short of the target.
  const both = run({ loads: [load({ targetSellRate: 1250, marginTarget: 200 })], bids: [bid({ ...pricey, status: 'AWARDED' }), bid({ bidId: 'B-2', carrierId: 'car-2', bidRate: 1100 })] });
  assert.deepEqual(both.signals.map((s) => `${s.signalType}:${s.affectedEntities.carriers[0]}`).sort(),
    ['BROKER_MARGIN_RISK:car-1', 'BROKER_MARGIN_RISK:car-2', 'LANE_RATE_EXCEPTION:car-1']);
  assert.equal(run({ lanes: [], bids: [bid(pricey)] }).signals.length, 0, 'no lane, no band to compare with');
});

test('the market rate check shows the same result as the rules and saves nothing itself', () => {
  const thin = load({ targetSellRate: 1250, marginTarget: 200 });
  const pricey = bid({ bidRate: 1200 });
  const analysis = analyzeMarketRate({ load: thin, bid: pricey, lane, observations: rates(), carrierNames: { 'car-1': 'Test Carrier One' }, now: NOW });
  assert.equal(analysis.pressureLevel, 'HIGH');
  assert.equal(analysis.laneRateStatus, 'ABOVE_BAND');
  assert.equal(analysis.marginStatus, 'WELL_BELOW_TARGET');
  assert.deepEqual(analysis.marketBand, { low: 900, median: 1000, high: 1100, points: 3, enough: true });
  assert.deepEqual(analysis.signals.map((s) => s.signalType).sort(), ['BROKER_MARGIN_RISK', 'LANE_RATE_EXCEPTION']);
  const fromRules = run({ loads: [thin], bids: [pricey] }).signals.map((s) => [s.signalType, s.severity, s.description]).sort();
  assert.deepEqual(analysis.signals.map((s) => [s.signalType, s.severity, s.description]).sort(), fromRules);

  const unknown = analyzeMarketRate({ load: load(), bid: bid(), lane, observations: rates().slice(0, 2), now: NOW });
  assert.equal(unknown.marginStatus, 'UNKNOWN');
  assert.equal(unknown.laneRateStatus, 'NOT_ENOUGH_MARKET_DATA');
  assert.equal(unknown.pressureLevel, 'LOW');
  assert.ok(unknown.evidence.includes('Margin unknown: the load has no sell rate'));
  assert.ok(unknown.evidence.some((line) => line.startsWith('Market band unavailable: needs at least 3 rates')));
});
