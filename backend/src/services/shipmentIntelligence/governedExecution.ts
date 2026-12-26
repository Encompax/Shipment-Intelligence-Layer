// How SIL reads an Encompax decision and reports a governed execution back.
// Pure helpers; routes/shipment-intelligence.ts calls them.
//
// Contract: Encompax Core docs/module-agent-governance-contract.md,
// "Reporting execution back". Only EXECUTE_ALLOWED lets SIL act. After acting,
// SIL reports EXECUTED (or FAILED) so Core marks the approval used; Core raises
// a Sentinel alert if SIL reports something it didn't approve.

export type DecisionState =
  | "WAITING"
  | "APPROVED"
  | "CONDITIONAL"
  | "REJECTED"
  | "EXECUTED"
  | "HELD_AFTER_FAILURES"
  | "RESEND"
  | "HELD";

export type DecisionView = {
  state: DecisionState;
  label: string;
  canExecute: boolean;
  final: boolean;
  note: string | null;
  failedAttempts: number;
};

type DecisionLike = {
  disposition?: string;
  mayExecute?: boolean;
  event?: { status?: string; decisions?: Array<{ decision?: string; notes?: string | null; reviewerSeat?: string }> };
} | null | undefined;

const LABELS: Record<DecisionState, string> = {
  WAITING: "Waiting for approval",
  APPROVED: "Approved",
  CONDITIONAL: "Approved with conditions; Encompax review needed before it can run",
  REJECTED: "Not approved",
  EXECUTED: "Carried out",
  HELD_AFTER_FAILURES: "Held after repeated failed attempts; send a new proposal",
  RESEND: "Held: checked under an older charter; send the proposal again",
  HELD: "Held",
};

// Plain-language state of a proposal from the Encompax decision feed.
export function decisionView(decision: DecisionLike): DecisionView {
  const status = decision?.event?.status || "";
  const disposition = decision?.disposition || "";
  const decisions = decision?.event?.decisions || [];
  const failedAttempts = decisions.filter((item) => item.decision === "EXECUTION_FAILED_ATTEMPT").length;
  // The latest person's decision (not a module report) carries the approver's note.
  const human = decisions.find((item) => !String(item.reviewerSeat || "").startsWith("MODULE_"));
  let state: DecisionState;
  if (!decision) state = "WAITING";
  else if (disposition === "HOLD_CHARTER_PROVENANCE") state = "RESEND";
  else if (disposition === "EXECUTE_ALLOWED" && decision.mayExecute === true) state = "APPROVED";
  else if (disposition === "EXECUTED" || status === "EXECUTED") state = "EXECUTED";
  else if (disposition === "CONDITIONAL") state = "CONDITIONAL";
  else if (status === "QUEUED_FOR_PLATFORM_REVIEW") state = "WAITING";
  else if (status === "REJECTED") state = "REJECTED";
  else if (status === "EXECUTION_FAILED") state = "HELD_AFTER_FAILURES";
  else state = "HELD";
  return {
    state,
    label: LABELS[state],
    canExecute: state === "APPROVED",
    final: ["REJECTED", "EXECUTED", "HELD_AFTER_FAILURES", "RESEND"].includes(state),
    note: state === "REJECTED" || state === "CONDITIONAL" ? (human?.notes || null) : null,
    failedAttempts,
  };
}

export type ExecutionReportBody = {
  outcome: "EXECUTED" | "FAILED";
  executionRef: string;
  executedAction?: { affectedEntities: { loads: string[] }; metrics: { proposedState: string } };
  failureReason?: string;
  notes?: string;
};

// The report Core expects. executedAction says exactly what SIL changed, so
// Core can compare it with what was approved.
export function buildExecutionReport(input: {
  workspaceId: string;
  signalId: string;
  loadId: string;
  nextState: string;
  outcome: "EXECUTED" | "FAILED";
  failureReason?: string;
  at?: Date;
}): ExecutionReportBody {
  const at = (input.at || new Date()).toISOString();
  if (input.outcome === "FAILED") {
    const executionRef = `sil:${input.workspaceId}:${input.signalId}:failed:${at}`.slice(0, 128);
    return { outcome: "FAILED", executionRef, failureReason: String(input.failureReason || "SIL could not apply the change").slice(0, 500) };
  }
  // A proposal is carried out once, so its reference is stable: a resent
  // report carries the same one, and Encompax recognizes it as the same report.
  const executionRef = `sil:${input.workspaceId}:${input.signalId}`.slice(0, 128);
  return {
    outcome: "EXECUTED",
    executionRef,
    executedAction: { affectedEntities: { loads: [input.loadId] }, metrics: { proposedState: input.nextState } },
  };
}

// Local proposal statuses SIL keeps alongside Encompax's.
export const LOCAL_EXECUTED = "EXECUTED";
// Applied in SIL, but Encompax hasn't confirmed the report yet; SIL resends it.
export const LOCAL_EXECUTED_REPORT_PENDING = "EXECUTED_REPORT_PENDING";

export function alreadyExecutedLocally(status: string | null | undefined) {
  return status === LOCAL_EXECUTED || status === LOCAL_EXECUTED_REPORT_PENDING;
}

// Whether Core's answer to a report means it has the execution on record.
// 409 EXECUTION_ALREADY_REPORTED means an earlier send got through.
export function reportAccepted(status: number | undefined, error: string | undefined) {
  if (status === 200) return true;
  return status === 409 && error === "EXECUTION_ALREADY_REPORTED";
}

// Delivery outcomes (phase 5). When a load SIL changed under an approved
// request is delivered, SIL tells Encompax whether it arrived on time.
// Encompax works the outcome out again from the two times, with no grace
// period: one minute after the window is late.
export type DeliveryOutcomeBody = {
  outcome: "ON_TIME" | "LATE" | "NO_COMMITMENT";
  outcomeRef: string;
  deliveredAt: string;
  committedBy: string | null;
  loadId: string;
};

const isoOrNull = (value: string | null | undefined) => {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

export function buildOutcomeReport(input: {
  workspaceId: string;
  signalId: string;
  loadId: string;
  deliveredAt: string;
  committedBy?: string | null;
}): DeliveryOutcomeBody {
  const deliveredAt = isoOrNull(input.deliveredAt) || new Date().toISOString();
  const committedBy = isoOrNull(input.committedBy);
  const minutesLate = committedBy ? Math.ceil((new Date(deliveredAt).getTime() - new Date(committedBy).getTime()) / 60000) : null;
  return {
    outcome: committedBy === null ? "NO_COMMITMENT" : minutesLate! > 0 ? "LATE" : "ON_TIME",
    // One outcome per request, so the reference is stable and a resend matches.
    outcomeRef: `sil:${input.workspaceId}:${input.signalId}:outcome`.slice(0, 128),
    deliveredAt,
    committedBy,
    loadId: input.loadId,
  };
}

// The delivery window SIL committed to: the delivery stop's appointment,
// else the shipment's estimate, else the load's delivery window.
export function committedDeliveryTime(input: {
  shipment?: { stops?: Array<{ type?: string; appointmentEnd?: string }>; estimatedDelivery?: string } | null;
  load?: { deliveryWindowEnd?: string } | null;
}) {
  const stop = input.shipment?.stops?.find((item) => item.type === "DELIVERY");
  return stop?.appointmentEnd || input.shipment?.estimatedDelivery || input.load?.deliveryWindowEnd || null;
}

export function outcomeAccepted(status: number | undefined, error: string | undefined) {
  if (status === 200) return true;
  return status === 409 && error === "OUTCOME_ALREADY_REPORTED";
}
