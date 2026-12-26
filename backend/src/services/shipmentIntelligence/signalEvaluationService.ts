// Runs the operational signal rules for one organization, stores what changed,
// and resolves rule signals whose condition has cleared.
//
// There is no scheduler: rules run when someone opens SIL's signals or
// overview, at most every few minutes per organization, and sooner after any
// change in that organization.
import type { NextFunction, Request, Response } from "express";
import type { AuthenticatedSilRequest } from "../../middleware/requireSilAuth";
import { listTenderQueue } from "../tenderQueueService";
import {
  governanceSignalId,
  listSilBids,
  listSilCarriers,
  listSilGovernanceSignalEnvelopes,
  listSilLanes,
  listSilLoads,
  listSilMarketRates,
  listSilPostings,
  listSilShipments,
  persistSilGovernanceSignal,
  updateSilGovernanceSignalStatus,
} from "./silPersistenceService";
import { evaluateSignalRules, RULE_TAG, SignalRuleInput, tenderPerformance } from "./signalRules";
import { buildCalendarItems, LoadRisk } from "./calendarFeed";
import type { SilGovernanceSignalDraft } from "./types";

export const EVALUATION_INTERVAL_MS = 5 * 60_000;
const RESOLVED = "RESOLVED";
const lastRun = new Map<string, number>();
const stale = new Set<string>();

export function markSignalsStale(workspaceId?: string | null) {
  if (workspaceId) stale.add(workspaceId);
}

// After any successful change in an organization (SIL routes, tenders, lanes,
// a carrier answering a tender), the next read re-checks the rules.
export function markSignalsStaleAfterWrites(req: Request, res: Response, next: NextFunction) {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      const auth = (req as AuthenticatedSilRequest).silAuth;
      markSignalsStale(auth?.orgScope);
      markSignalsStale(auth?.partnerContext?.clientOrgScope);
    });
  }
  next();
}

async function loadRuleInput(workspaceId: string, now: Date): Promise<SignalRuleInput> {
  const [loads, postings, bids, shipments, carriers, tenderQueue, lanes, marketRates] = await Promise.all([
    listSilLoads({ workspaceId }),
    listSilPostings({ workspaceId }),
    listSilBids({ workspaceId }),
    listSilShipments({ workspaceId }),
    listSilCarriers({ workspaceId }),
    listTenderQueue(workspaceId),
    listSilLanes({ workspaceId }),
    listSilMarketRates({ workspaceId }),
  ]);
  return {
    now,
    workspaceId,
    loads,
    postings,
    bids,
    shipments,
    tenderQueue,
    carrierNames: Object.fromEntries(carriers.map((carrier) => [carrier.carrierId, carrier.carrierName])),
    lanes,
    marketRates,
    carriers: carriers.map((carrier) => ({ carrierId: carrier.carrierId, carrierName: carrier.carrierName, falloffRate: carrier.falloffRate })),
  };
}

// Before the lane rate and margin rules, the bid review and the market rate
// check raised these two signal types per bid with their own thresholds. The
// rules own them now, so evaluation also resolves those older signals when
// the rule doesn't raise the same one.
const SUPERSEDED_TAGS = ["matching-engine", "market-rate"];
const SUPERSEDED_TYPES = ["LANE_RATE_EXCEPTION", "BROKER_MARGIN_RISK"];
const ruleOwned = (signal: SilGovernanceSignalDraft) =>
  Boolean(signal.tags?.includes(RULE_TAG)) ||
  (SUPERSEDED_TYPES.includes(signal.signalType) && Boolean(signal.tags?.some((tag) => SUPERSEDED_TAGS.includes(tag))));

const comparable = (signal: SilGovernanceSignalDraft) =>
  JSON.stringify([signal.severity, signal.description, signal.metrics, signal.affectedEntities]);

export async function evaluateOperationalSignals(workspaceId: string | undefined, options: { force?: boolean; now?: Date } = {}) {
  if (!workspaceId) return null;
  const now = options.now ?? new Date();
  const due = options.force || stale.has(workspaceId) || now.getTime() - (lastRun.get(workspaceId) ?? 0) >= EVALUATION_INTERVAL_MS;
  if (!due) return null;
  stale.delete(workspaceId);
  lastRun.set(workspaceId, now.getTime());

  const input = await loadRuleInput(workspaceId, now);
  const { signals, performance } = evaluateSignalRules(input);
  const existing = new Map(
    (await listSilGovernanceSignalEnvelopes({ workspaceId }))
      .filter((envelope) => ruleOwned(envelope.signal))
      .map((envelope) => [envelope.signalId, envelope])
  );

  const current = new Set<string>();
  let saved = 0;
  for (const signal of signals) {
    const id = governanceSignalId(signal);
    current.add(id);
    const previous = existing.get(id);
    if (previous && previous.status !== RESOLVED && comparable(previous.signal) === comparable({ ...signal, workspaceId })) continue;
    // Keep a status someone already moved the signal to; a cleared signal that
    // comes back starts again as a draft.
    await persistSilGovernanceSignal(signal, previous && previous.status !== RESOLVED ? previous.status : "DRAFT");
    saved += 1;
  }
  let resolved = 0;
  for (const [id, envelope] of existing) {
    if (current.has(id) || envelope.status === RESOLVED) continue;
    await updateSilGovernanceSignalStatus(id, RESOLVED, workspaceId);
    resolved += 1;
  }
  return { evaluatedAt: now.toISOString(), active: signals.length, saved, resolved, signals, performance };
}

export async function getTenderPerformance(workspaceId: string, windowDays: number, now = new Date()) {
  return tenderPerformance(await loadRuleInput(workspaceId, now), windowDays);
}

const SEVERITY_ORDER = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

// SIL's calendar for a date range, with the highest open signal on each load.
export async function getCalendarFeed(workspaceId: string, range: { from: number; to: number }, now = new Date()) {
  try {
    await evaluateOperationalSignals(workspaceId, { now });
  } catch (error) {
    console.error("SIL signal rules failed", error instanceof Error ? error.message : error);
  }
  const [input, envelopes] = await Promise.all([loadRuleInput(workspaceId, now), listSilGovernanceSignalEnvelopes({ workspaceId })]);
  const risk: LoadRisk = {};
  for (const envelope of envelopes) {
    if (envelope.status === "RESOLVED") continue;
    for (const loadId of envelope.signal.affectedEntities?.loads ?? []) {
      const current = risk[loadId];
      const severity = envelope.signal.severity;
      if (!current) risk[loadId] = { severity, signalTypes: [envelope.signal.signalType] };
      else {
        if (SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(current.severity)) current.severity = severity;
        if (!current.signalTypes.includes(envelope.signal.signalType)) current.signalTypes.push(envelope.signal.signalType);
      }
    }
  }
  return buildCalendarItems(input, range, risk);
}

