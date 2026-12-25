const test = require('node:test');
const assert = require('node:assert/strict');
const { alreadyExecutedLocally, buildExecutionReport, decisionView, reportAccepted } = require('../dist/src/services/shipmentIntelligence/governedExecution');

const feed = (disposition, status, extra = {}) => ({ disposition, mayExecute: disposition === 'EXECUTE_ALLOWED', event: { status, decisions: [], ...extra } });

test('a proposal not yet in the feed, or still queued, is waiting for approval', () => {
  assert.equal(decisionView(undefined).state, 'WAITING');
  const waiting = decisionView(feed('HOLD', 'QUEUED_FOR_PLATFORM_REVIEW'));
  assert.equal(waiting.state, 'WAITING');
  assert.equal(waiting.label, 'Waiting for approval');
  assert.equal(waiting.canExecute, false);
  assert.equal(waiting.final, false);
});

test('only EXECUTE_ALLOWED with mayExecute lets SIL act', () => {
  assert.deepEqual([decisionView(feed('EXECUTE_ALLOWED', 'APPROVED')).state, decisionView(feed('EXECUTE_ALLOWED', 'APPROVED')).canExecute], ['APPROVED', true]);
  assert.equal(decisionView({ disposition: 'EXECUTE_ALLOWED', mayExecute: false, event: { status: 'APPROVED' } }).canExecute, false);
  assert.equal(decisionView(feed('CONDITIONAL', 'CONDITIONALLY_APPROVED')).canExecute, false);
  assert.equal(decisionView(feed('HOLD_CHARTER_PROVENANCE', 'APPROVED')).state, 'RESEND');
});

test('rejected, carried out and held proposals are final, with the approver note when rejected', () => {
  const rejected = decisionView(feed('HOLD', 'REJECTED', { decisions: [{ decision: 'REJECTED', reviewerSeat: 'ORGANIZATION', notes: 'Carrier insurance expired' }] }));
  assert.deepEqual([rejected.state, rejected.final, rejected.note], ['REJECTED', true, 'Carrier insurance expired']);
  assert.equal(decisionView(feed('EXECUTED', 'EXECUTED')).state, 'EXECUTED');
  const held = decisionView(feed('HOLD', 'EXECUTION_FAILED', { decisions: [1, 2, 3].map((n) => ({ decision: 'EXECUTION_FAILED_ATTEMPT', reviewerSeat: `MODULE_ATTEMPT_${n}` })) }));
  assert.deepEqual([held.state, held.final, held.failedAttempts], ['HELD_AFTER_FAILURES', true, 3]);
});

test('a failed attempt keeps the approval and counts attempts', () => {
  const view = decisionView(feed('EXECUTE_ALLOWED', 'APPROVED', { decisions: [{ decision: 'EXECUTION_FAILED_ATTEMPT', reviewerSeat: 'MODULE_ATTEMPT_1' }, { decision: 'APPROVED', reviewerSeat: 'ORGANIZATION', notes: 'ok' }] }));
  assert.deepEqual([view.canExecute, view.failedAttempts, view.note], [true, 1, null]);
});

test('the execution report says exactly what SIL changed', () => {
  const at = new Date('2026-12-26T10:00:00Z');
  assert.deepEqual(buildExecutionReport({ workspaceId: 'ws-1', signalId: 'sig-1', loadId: 'L-1001', nextState: 'RESCHEDULED', outcome: 'EXECUTED', at }), {
    outcome: 'EXECUTED',
    executionRef: 'sil:ws-1:sig-1',
    executedAction: { affectedEntities: { loads: ['L-1001'] }, metrics: { proposedState: 'RESCHEDULED' } },
  });
  const failed = buildExecutionReport({ workspaceId: 'ws-1', signalId: 'sig-1', loadId: 'L-1001', nextState: 'RESCHEDULED', outcome: 'FAILED', failureReason: 'Dock system offline', at });
  assert.deepEqual([failed.outcome, failed.failureReason, failed.executedAction], ['FAILED', 'Dock system offline', undefined]);
  assert.equal(failed.executionRef, 'sil:ws-1:sig-1:failed:2026-12-26T10:00:00.000Z');
  // A resent success report carries the same reference.
  assert.equal(buildExecutionReport({ workspaceId: 'ws-1', signalId: 'sig-1', loadId: 'L-1001', nextState: 'RESCHEDULED', outcome: 'EXECUTED' }).executionRef, 'sil:ws-1:sig-1');
  assert.ok(buildExecutionReport({ workspaceId: 'w'.repeat(200), signalId: 's', loadId: 'L', nextState: 'X', outcome: 'EXECUTED' }).executionRef.length <= 128);
});

test('a proposal applied in SIL is never applied again, even before Encompax confirms it', () => {
  assert.equal(alreadyExecutedLocally('EXECUTED'), true);
  assert.equal(alreadyExecutedLocally('EXECUTED_REPORT_PENDING'), true);
  assert.equal(alreadyExecutedLocally('SENT_TO_ENCOMPAX'), false);
});

test('Encompax has the execution on record after a 200, or a 409 saying it was already reported', () => {
  assert.equal(reportAccepted(200, undefined), true);
  assert.equal(reportAccepted(409, 'EXECUTION_ALREADY_REPORTED'), true);
  assert.equal(reportAccepted(409, 'EXECUTION_NOT_AUTHORIZED'), false);
  assert.equal(reportAccepted(undefined, 'fetch failed'), false);
});
