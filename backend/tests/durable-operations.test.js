const test = require('node:test');
const assert = require('node:assert/strict');
const { checkBidAward, SilBidConflictError } = require('../dist/src/services/shipmentIntelligence/silPersistenceService');

const bid = (bidId, status, loadId = 'L-1') => ({ bidId, status, loadId, workspaceId: 'acme' });
const refused = (fn, code) => assert.throws(fn, (error) => error instanceof SilBidConflictError && error.message === code);

test('a bid can be awarded when no other bid on the load is', () => {
  assert.doesNotThrow(() => checkBidAward(bid('a', 'RECEIVED'), [bid('a', 'RECEIVED'), bid('b', 'SHORTLISTED'), bid('c', 'EXPIRED')]));
  assert.doesNotThrow(() => checkBidAward(bid('a', 'SHORTLISTED'), [bid('z', 'AWARDED', 'L-2')]), 'an award on another load does not count');
});

test('a load has at most one awarded bid', () => {
  refused(() => checkBidAward(bid('a', 'RECEIVED'), [bid('a', 'RECEIVED'), bid('b', 'AWARDED')]), 'BID_ALREADY_AWARDED');
});

test('an expired, withdrawn or rejected bid cannot be awarded', () => {
  for (const status of ['EXPIRED', 'WITHDRAWN', 'REJECTED']) refused(() => checkBidAward(bid('a', status), []), 'BID_CLOSED');
});
