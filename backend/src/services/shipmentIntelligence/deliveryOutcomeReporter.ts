// Reports delivery outcomes to Encompax (phase 5). When a load is delivered,
// every request SIL carried out on that load gets its on-time or late result,
// and Encompax uses the track record to score later requests of the same type.
// Reporting is best effort: a failure never blocks the delivery, and Encompax
// treats a resend of the same result as the same report.

import { listEncompaxModuleDecisions, reportEncompaxOutcome } from "./encompaxPlatformBridge";
import { buildOutcomeReport, LOCAL_EXECUTED, outcomeAccepted, DeliveryOutcomeBody } from "./governedExecution";
import { listSilGovernanceSignalEnvelopes } from "./silPersistenceService";

export type DeliveryOutcomeResult = {
  signalId: string;
  eventId?: string;
  outcome?: DeliveryOutcomeBody["outcome"];
  confirmed: boolean;
  error?: string;
};

type Deps = {
  listEnvelopes: typeof listSilGovernanceSignalEnvelopes;
  listDecisions: typeof listEncompaxModuleDecisions;
  report: typeof reportEncompaxOutcome;
};

const defaults: Deps = {
  listEnvelopes: listSilGovernanceSignalEnvelopes,
  listDecisions: listEncompaxModuleDecisions,
  report: reportEncompaxOutcome,
};

export async function reportDeliveryOutcomes(
  input: { workspaceId: string; loadId: string; deliveredAt: string; committedBy?: string | null; authorization: string },
  deps: Deps = defaults,
): Promise<DeliveryOutcomeResult[]> {
  if (!input.loadId) return [];
  const envelopes = (await deps.listEnvelopes({ workspaceId: input.workspaceId }))
    .filter((item) => item.status === LOCAL_EXECUTED && (item.signal?.affectedEntities?.loads || []).includes(input.loadId));
  // Nothing SIL carried out on this load: no call to Encompax.
  if (!envelopes.length) return [];

  let decisions: Awaited<ReturnType<typeof listEncompaxModuleDecisions>>;
  try {
    decisions = await deps.listDecisions(input.authorization);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Encompax decisions unavailable";
    return envelopes.map((item) => ({ signalId: item.signalId, confirmed: false, error: message }));
  }

  const results: DeliveryOutcomeResult[] = [];
  for (const envelope of envelopes) {
    const decision = decisions.find((item) => item.event.signalId === envelope.signalId);
    if (!decision || decision.disposition !== "EXECUTED") {
      results.push({ signalId: envelope.signalId, confirmed: false, error: "ENCOMPAX_EXECUTION_NOT_RECORDED" });
      continue;
    }
    const body = buildOutcomeReport({
      workspaceId: input.workspaceId,
      signalId: envelope.signalId,
      loadId: input.loadId,
      deliveredAt: input.deliveredAt,
      committedBy: input.committedBy,
    });
    const sent = await deps.report(decision.event.id, body, input.authorization);
    const confirmed = outcomeAccepted(sent.responseStatus, sent.error);
    results.push({ signalId: envelope.signalId, eventId: decision.event.id, outcome: body.outcome, confirmed, error: confirmed ? undefined : sent.error });
  }
  return results;
}
