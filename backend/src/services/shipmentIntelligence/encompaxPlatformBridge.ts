import { SilGovernanceSignalDraft } from "./types";

export type EncompaxPlatformOverviewPayload = {
  sourceModule: SilGovernanceSignalDraft["sourceModule"];
  signalId: string;
  signalType: SilGovernanceSignalDraft["signalType"];
  severity: SilGovernanceSignalDraft["severity"];
  confidenceScore: number;
  description: string;
  businessDomains: SilGovernanceSignalDraft["businessDomains"];
  affectedEntities: SilGovernanceSignalDraft["affectedEntities"];
  metrics: SilGovernanceSignalDraft["metrics"];
  tags: string[];
  recommendedActions: SilGovernanceSignalDraft["recommendedActions"];
  rawPayloadRef?: string;
  correlationId: string;
  routingReason: string;
  payload: SilGovernanceSignalDraft & {
    silSignalId: string;
  };
};

export type EncompaxBridgeResult = {
  sent: boolean;
  endpoint: string;
  payload: EncompaxPlatformOverviewPayload;
  responseStatus?: number;
  responseBody?: unknown;
  error?: string;
};

export type EncompaxModuleDecision = {
  event: {
    id: string;
    signalId: string;
    status: string;
    sourceModule: string;
    updatedAt: string;
    payload?: {
      affectedEntities?: { loads?: string[] };
      metrics?: { proposedState?: string };
    };
    decisions?: Array<{ decision?: string; notes?: string | null; reviewerSeat?: string; executedAt?: string }>;
  };
  disposition: "EXECUTE_ALLOWED" | "CONDITIONAL" | "HOLD" | "EXECUTED" | "HOLD_CHARTER_PROVENANCE";
  mayExecute: boolean;
  conditions: string | null;
};

const defaultApiBase = "http://localhost:4000/api";

function apiBaseUrl() {
  return (process.env.ENCOMPAX_API_BASE_URL || defaultApiBase).replace(/\/$/, "");
}

export function buildEncompaxPlatformOverviewPayload(
  signalId: string,
  signal: SilGovernanceSignalDraft
): EncompaxPlatformOverviewPayload {
  const workspaceId = signal.workspaceId || "workspace-shipment-operations";

  return {
    sourceModule: signal.sourceModule,
    signalId,
    signalType: signal.signalType,
    severity: signal.severity,
    confidenceScore: signal.confidenceScore,
    description: signal.description,
    businessDomains: signal.businessDomains,
    affectedEntities: signal.affectedEntities,
    metrics: signal.metrics,
    tags: Array.from(new Set(["sil", "shipment-intelligence", ...signal.tags])),
    recommendedActions: signal.recommendedActions,
    rawPayloadRef: signal.rawPayloadRef,
    correlationId: `sil:${workspaceId}:${signalId}`,
    routingReason: "SIL routed a governed transportation decision to Encompax Platform Overview.",
    payload: {
      ...signal,
      silSignalId: signalId,
    },
  };
}

export async function sendSignalToEncompaxPlatformOverview(
  signalId: string,
  signal: SilGovernanceSignalDraft,
  authorization: string
): Promise<EncompaxBridgeResult> {
  const payload = buildEncompaxPlatformOverviewPayload(signalId, signal);
  const endpoint = `${apiBaseUrl()}/platform-overview/intake`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
        "X-Encompax-Module": "sil",
      },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    let responseBody: unknown = text;

    try {
      responseBody = text ? JSON.parse(text) : null;
    } catch {
      responseBody = text;
    }

    return {
      sent: response.ok,
      endpoint,
      payload,
      responseStatus: response.status,
      responseBody,
      error: response.ok ? undefined : `Encompax API returned ${response.status}`,
    };
  } catch (error) {
    return {
      sent: false,
      endpoint,
      payload,
      error: error instanceof Error ? error.message : "Unknown Encompax bridge error",
    };
  }
}

export async function listEncompaxModuleDecisions(authorization: string): Promise<EncompaxModuleDecision[]> {
  const endpoint = `${apiBaseUrl()}/platform-overview/module-decisions`;
  const response = await fetch(endpoint, {
    headers: { Authorization: authorization, "X-Encompax-Module": "sil" },
  });
  if (!response.ok) throw new Error(`Encompax decision feed returned ${response.status}`);
  const body = await response.json() as { decisions?: EncompaxModuleDecision[] };
  return Array.isArray(body.decisions) ? body.decisions : [];
}

export type EncompaxExecutionReportResult = {
  sent: boolean;
  responseStatus?: number;
  error?: string;
  body?: unknown;
};

// Tells Encompax that SIL carried out (or failed to carry out) an approved
// request, so the approval can't be used again. Never throws: the caller keeps
// the local result and resends a report that didn't get through.
// Delivery outcome of a request SIL carried out (phase 5).
export async function reportEncompaxOutcome(
  eventId: string,
  report: unknown,
  authorization: string
): Promise<EncompaxExecutionReportResult> {
  const endpoint = `${apiBaseUrl()}/platform-overview/events/${encodeURIComponent(eventId)}/outcome`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: authorization, "X-Encompax-Module": "sil" },
      body: JSON.stringify(report),
    });
    const body = await response.json().catch(() => null) as { error?: string } | null;
    return { sent: response.ok, responseStatus: response.status, error: response.ok ? undefined : body?.error || `Encompax API returned ${response.status}`, body };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : "Unknown Encompax bridge error" };
  }
}

export async function reportEncompaxExecution(
  eventId: string,
  report: unknown,
  authorization: string
): Promise<EncompaxExecutionReportResult> {
  const endpoint = `${apiBaseUrl()}/platform-overview/events/${encodeURIComponent(eventId)}/execution`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: authorization, "X-Encompax-Module": "sil" },
      body: JSON.stringify(report),
    });
    const body = await response.json().catch(() => null) as { error?: string } | null;
    return { sent: response.ok, responseStatus: response.status, error: response.ok ? undefined : body?.error || `Encompax API returned ${response.status}`, body };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : "Unknown Encompax bridge error" };
  }
}
