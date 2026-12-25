/**
 * API base URL.
 * Local Vite uses /api through its proxy. Hosted SIL can point this at
 * api.encompax.io or a Cloud Run URL through VITE_API_BASE_URL.
 */
import { auth } from "../lib/firebase";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers ?? {});
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  return window.fetch(input, {
    ...init,
    headers,
  });
}

const fetch = apiFetch;

async function readJsonResponse(res: Response, label: string) {
  const text = await res.text();
  let body: any = null;

  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    throw new Error(body?.error ?? `${label}: ${res.status}`);
  }

  if (body === null) {
    throw new Error(`${label}: API unavailable or returned a non-JSON response`);
  }

  return body;
}

export async function fetchDatasources() {
 const res = await fetch(`${API_BASE}/datasources`);
 return readJsonResponse(res, "Failed to fetch datasources");
}

export async function createDatasource(payload: {
 name: string;
 type: string;
 description?: string;
}) {
 const res = await fetch(`${API_BASE}/datasources`, {
   method: "POST",
   headers: { "Content-Type": "application/json" },
   body: JSON.stringify(payload),
 });
 return readJsonResponse(res, "Failed to create datasource");
}

export async function fetchOrders() {
  const res = await fetch(`${API_BASE}/orders`);
  return readJsonResponse(res, "Failed to fetch orders");
}

export async function generateOrderTestMeid(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/generate-test-meid`, { method: "POST" });
  return readJsonResponse(res, "Failed to generate SIL test MEID");
}

export async function createOrder(payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to create order");
}

export async function removeOrders(orderIds: string[], reason?: string) {
  const res = await fetch(`${API_BASE}/orders`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderIds, reason }),
  });
  return readJsonResponse(res, "Failed to remove selected orders");
}

export async function correctOrder(orderId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to correct order");
}

export async function createShipmentJourney(orderIds: string[]) {
  const res = await fetch(`${API_BASE}/orders/journeys`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderIds }) });
  return readJsonResponse(res, "Failed to build shipment journey");
}

export async function fetchOrderJourney(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/journey`);
  return readJsonResponse(res, "Failed to load shipment journey");
}

export async function fetchEdiConfigurations() {
  const res = await fetch(`${API_BASE}/edi/configurations`);
  return readJsonResponse(res, "Failed to load EDI configurations");
}

export async function createEdiConfiguration(payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/edi/configurations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to save EDI configuration");
}

export async function matchOrderToLane(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-match`, { method: "POST" });
  return readJsonResponse(res, "Failed to match order to lanes");
}

export async function runPlanningCoordinator(orderIds: string[]) {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/run`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderIds }) });
  return readJsonResponse(res, "The Planning Coordinator could not prepare the workflow");
}

export async function fetchPlanningCoordinatorRuns() {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/runs`);
  return readJsonResponse(res, "Failed to load Planning Coordinator runs");
}

export async function fetchPlanningCoordinatorDraft(draftId: string) {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/drafts/${encodeURIComponent(draftId)}`);
  return readJsonResponse(res, "Failed to load planning action draft");
}

export async function revisePlanningCoordinatorDraft(draftId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/drafts/${encodeURIComponent(draftId)}/revisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to revise planning action draft");
}

export async function validatePlanningCoordinatorDraft(draftId: string) {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/drafts/${encodeURIComponent(draftId)}/validate`, { method: "POST" });
  return readJsonResponse(res, "Failed to validate planning action draft");
}

export async function approvePlanningCoordinatorValidation(validationId: string, reason = "") {
  const res = await fetch(`${API_BASE}/orders/planning-coordinator/validations/${encodeURIComponent(validationId)}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
  return readJsonResponse(res, "Failed to approve validated planning draft");
}

export async function fetchOrderPlanningMatch(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-match`);
  return readJsonResponse(res, "Failed to fetch order planning match");
}

export async function fetchOrderPlanningHistory(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-matches`);
  return readJsonResponse(res, "Failed to fetch order planning history");
}

export async function fetchPlanningResolution(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-resolution`);
  return readJsonResponse(res, "Failed to load planning resolution assistance");
}

export async function createPlanningResolutionDraft(orderId: string, optionId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-resolution/drafts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ optionId }) });
  return readJsonResponse(res, "Failed to prepare planning resolution");
}

export async function decidePlanningResolutionDraft(orderId: string, draftId: string, decision: "APPROVED" | "REJECTED", reason = "") {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-resolution/drafts/${encodeURIComponent(draftId)}/decision`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, reason }) });
  return readJsonResponse(res, "Failed to decide planning resolution");
}

export async function decideOrderPlanningProposal(orderId: string, payload: { proposalId: string; decision: "APPROVED" | "REJECTED"; reason?: string }) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-decisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to record planning decision");
}

export async function fetchOrderPlanningDecisions(orderId: string) {
  const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/planning-decisions`);
  return readJsonResponse(res, "Failed to fetch planning decisions");
}

export async function createOrderConsolidationProposal() {
  const res = await fetch(`${API_BASE}/orders/consolidation-proposals`, { method: "POST" });
  return readJsonResponse(res, "Failed to build consolidation proposal");
}

export async function createCargoNestingProposal(payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/orders/cargo-nesting-proposals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to build cargo nesting proposal");
}

export async function fetchCargoNestingProposals() {
  const res = await fetch(`${API_BASE}/orders/cargo-nesting-proposals`);
  return readJsonResponse(res, "Failed to load cargo nesting proposals");
}

export async function approveCargoNestingProposal(proposalId: string) {
  const res = await fetch(`${API_BASE}/orders/cargo-nesting-proposals/${encodeURIComponent(proposalId)}/approve`, { method: "POST" });
  return readJsonResponse(res, "Failed to release cargo nesting plan");
}

export async function fetchOrderConsolidationProposals() {
  const res = await fetch(`${API_BASE}/orders/consolidation-proposals`);
  return readJsonResponse(res, "Failed to fetch consolidation proposals");
}

export async function decideOrderConsolidationProposal(proposalId: string, payload: { decision: "APPROVED" | "REJECTED"; reason?: string }) {
  const res = await fetch(`${API_BASE}/orders/consolidation-proposals/${encodeURIComponent(proposalId)}/decisions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to record consolidation decision");
}

export async function askConsolidationAssistant(proposalId: string, message: string) {
  const res = await fetch(`${API_BASE}/orders/consolidation-proposals/${encodeURIComponent(proposalId)}/assistant`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
  return readJsonResponse(res, "Consolidation Assistant request failed");
}

export async function fetchTenderQueue() {
  const res = await fetch(`${API_BASE}/tenders`);
  return readJsonResponse(res, "Failed to fetch tender queue");
}

export async function issuePlannedLoadTender(loadId: string, payload: { responseDueAt?: string; note?: string }) {
  const res = await fetch(`${API_BASE}/tenders/${encodeURIComponent(loadId)}/issue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to issue tender");
}

export async function expireTender(tenderId: string, reason?: string) {
  const res = await fetch(`${API_BASE}/tenders/${encodeURIComponent(tenderId)}/expire`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
  return readJsonResponse(res, "Failed to expire tender");
}

export async function retenderPlannedLoad(loadId: string, payload: { reason: string; responseDueAt?: string; note?: string }) {
  const res = await fetch(`${API_BASE}/tenders/${encodeURIComponent(loadId)}/retender`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to retender load");
}

export async function fetchPartnerTenders() {
  const res = await fetch(`${API_BASE}/partner/tenders`);
  return readJsonResponse(res, "Failed to fetch partner tenders");
}

export async function respondToPartnerTender(tenderId: string, payload: { response: "ACCEPTED" | "REJECTED"; reason?: string }) {
  const res = await fetch(`${API_BASE}/partner/tenders/${encodeURIComponent(tenderId)}/respond`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to record tender response");
}

export async function fetchPartnerLoads() {
  const res = await fetch(`${API_BASE}/partner/loads`);
  return readJsonResponse(res, "Failed to fetch partner loads");
}

export async function createPartnerLoadEvent(loadId: string, payload: { eventType: string; estimatedArrival?: string; location?: string; note?: string; occurredAt?: string }) {
  const res = await fetch(`${API_BASE}/partner/loads/${encodeURIComponent(loadId)}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to record execution update");
}

export async function fetchExecutionLoads() {
  const res = await fetch(`${API_BASE}/execution/loads`);
  return readJsonResponse(res, "Failed to fetch shipment execution");
}

export async function createOrderIntakeReview(payload: { rows?: Record<string, unknown>[]; uploadId?: number; sourceName?: string; profileName?: string; profileId?: string; mapping?: Record<string, string> }) {
  const res = await fetch(`${API_BASE}/orders/intake-reviews`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to review order intake");
}

export async function approveOrderIntakeReview(reviewId: string) {
  const res = await fetch(`${API_BASE}/orders/intake-reviews/${encodeURIComponent(reviewId)}/approve`, { method: "POST" });
  return readJsonResponse(res, "Failed to approve order intake");
}

export async function fetchOrderIntakeProfiles() {
  const res = await fetch(`${API_BASE}/orders/intake-profiles`);
  return readJsonResponse(res, "Failed to fetch order intake profiles");
}

export async function createOrderIntakeProfile(payload: { name: string; headers: string[]; mapping?: Record<string, string> }) {
  const res = await fetch(`${API_BASE}/orders/intake-profiles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return readJsonResponse(res, "Failed to create order intake profile");
}

// ── SIL (Shipment Intelligence Layer) ────────────────────────────────────────

const SIL_BASE = `${API_BASE}/sil`;

export async function fetchSilMetrics(from?: string, to?: string) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const res = await fetch(`${SIL_BASE}/metrics?${params}`);
  return readJsonResponse(res, "SIL metrics error");
}

export async function fetchSilLiveFeed() {
  const res = await fetch(`${SIL_BASE}/live-feed`);
  return readJsonResponse(res, "SIL live-feed error");
}

export async function fetchSilInTransit() {
  const res = await fetch(`${SIL_BASE}/in-transit`);
  return readJsonResponse(res, "SIL in-transit error");
}

export async function fetchSilExceptions() {
  const res = await fetch(`${SIL_BASE}/exceptions`);
  return readJsonResponse(res, "SIL exceptions error");
}

export async function fetchSilWorkerStatus() {
  const res = await fetch(`${SIL_BASE}/worker-status`);
  return readJsonResponse(res, "SIL worker-status error");
}

const SHIPMENT_INTELLIGENCE_BASE = `${API_BASE}/shipment-intelligence`;

async function fetchShipmentIntelligence(path: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}${path}`);
  return readJsonResponse(res, "Shipment Intelligence API error");
}

export async function fetchTransportationOverview() {
  return fetchShipmentIntelligence("/overview");
}

export async function fetchSilOperationsOverview() {
  return fetchShipmentIntelligence("/operations/overview");
}

export async function fetchSilOperationsPanel(area: string) {
  return fetchShipmentIntelligence(`/operations/${encodeURIComponent(area)}`);
}

export async function fetchSilWorkspace() {
  return fetchShipmentIntelligence("/workspace");
}

export async function fetchSilAgentActivityReadiness() {
  return fetchShipmentIntelligence("/agent-activity/readiness");
}

export async function fetchSilAgentContract() {
  return fetchShipmentIntelligence("/agent/contract");
}

export async function fetchSilLoadExplanation(loadId: string) {
  return fetchShipmentIntelligence(`/loads/${encodeURIComponent(loadId)}/agent/explanation`);
}

export async function sendSilAssistantMessage(loadId: string, message: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads/${encodeURIComponent(loadId)}/agent/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  return readJsonResponse(res, "SIL assistant message error");
}

export async function sendSilWorkspaceAssistantMessage(message: string, loadId?: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/agent/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, loadId: loadId || undefined }),
  });
  return readJsonResponse(res, "SIL workspace assistant message error");
}

export async function proposeSilLoadTransition(loadId: string, nextState: string, rationale: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads/${encodeURIComponent(loadId)}/agent/proposals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nextState, rationale }),
  });
  return readJsonResponse(res, "SIL agent proposal error");
}

export async function fetchSilGovernanceDecisions() {
  return fetchShipmentIntelligence("/agent/governance-decisions");
}

export async function executeApprovedSilLoadTransition(
  loadId: string,
  signalId: string,
  nextState: string,
  evidence: string[] = []
) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads/${encodeURIComponent(loadId)}/agent/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signalId, nextState, evidence }),
  });
  return readJsonResponse(res, "SIL governed execution error");
}

export async function resendSilExecutionReport(signalId: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/agent/proposals/${encodeURIComponent(signalId)}/report-execution`, {
    method: "POST",
  });
  return readJsonResponse(res, "SIL execution report error");
}

export async function updateSilWorkspace(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/workspace`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Workspace update error: ${res.status}`);
  }
  return res.json();
}

export async function fetchTransportationLoads() {
  return fetchShipmentIntelligence("/loads");
}

export async function createTransportationLoad(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Create load error: ${res.status}`);
  }
  return res.json();
}

export async function fetchTransportationLoadDetail(loadId: string) {
  return fetchShipmentIntelligence(`/loads/${encodeURIComponent(loadId)}`);
}

export async function fetchLoadTransitions(loadId: string) {
  return fetchShipmentIntelligence(`/loads/${encodeURIComponent(loadId)}/transitions`);
}

export async function transitionLoad(loadId: string, payload: {
  nextState: string;
  actor?: string;
  evidence?: string[];
}) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads/${encodeURIComponent(loadId)}/transition`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Load transition error: ${res.status}`);
  }
  return res.json();
}

export async function publishLoadToMarengo(loadId: string) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/loads/${encodeURIComponent(loadId)}/marengo-signal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return readJsonResponse(res, "Marengo signal delivery failed");
}

export async function fetchTransportationShipments() {
  return fetchShipmentIntelligence("/shipments");
}

export async function createShipmentFromAward(bidId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/shipments/from-award/${encodeURIComponent(bidId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Create shipment from award error: ${res.status}`);
  }
  return res.json();
}

export async function fetchAppointmentCalendar(filters?: { from?: string; to?: string }) {
  const params = new URLSearchParams();
  if (filters?.from) params.set("from", filters.from);
  if (filters?.to) params.set("to", filters.to);
  const query = params.toString() ? `?${params}` : "";
  return fetchShipmentIntelligence(`/appointments/calendar${query}`);
}

export async function updateShipmentStopAppointment(shipmentId: string, stopId: string, payload: Record<string, unknown>) {
  const res = await fetch(
    `${SHIPMENT_INTELLIGENCE_BASE}/shipments/${encodeURIComponent(shipmentId)}/stops/${encodeURIComponent(stopId)}/appointment`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Appointment update error: ${res.status}`);
  }
  return res.json();
}

export async function fetchShipmentDocuments(shipmentId: string) {
  return fetchShipmentIntelligence(`/shipments/${encodeURIComponent(shipmentId)}/documents`);
}

export async function uploadShipmentDocument(
  shipmentId: string,
  file: File,
  payload: { documentType: string; notes?: string; uploadedBy?: string }
) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("documentType", payload.documentType);
  if (payload.notes) formData.append("notes", payload.notes);
  if (payload.uploadedBy) formData.append("uploadedBy", payload.uploadedBy);
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/shipments/${encodeURIComponent(shipmentId)}/documents`, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Shipment document upload error: ${res.status}`);
  }
  return res.json();
}

export async function updateTransportationShipmentProgress(shipmentId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/shipments/${encodeURIComponent(shipmentId)}/progress`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Shipment progress update error: ${res.status}`);
  }
  return res.json();
}

export async function fetchTransportationCarriers() {
  return fetchShipmentIntelligence("/carriers");
}

export async function createTransportationCarrier(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/carriers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Create carrier error: ${res.status}`);
  }
  return res.json();
}

export async function updateTransportationCarrier(carrierId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/carriers/${encodeURIComponent(carrierId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Update carrier error: ${res.status}`);
  }
  return res.json();
}

export async function fetchTransportationLanes() {
  return fetchShipmentIntelligence("/lanes");
}

export async function fetchLoadBoardPostings() {
  return fetchShipmentIntelligence("/load-board/postings");
}

export async function createLoadBoardPosting(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/postings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Create posting error: ${res.status}`);
  }
  return res.json();
}

export async function updateLoadBoardPostingVisibility(postingId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/postings/${encodeURIComponent(postingId)}/visibility`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Posting visibility update error: ${res.status}`);
  }
  return res.json();
}

export async function sendLoadBoardPostingInvites(postingId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/postings/${encodeURIComponent(postingId)}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Posting invite error: ${res.status}`);
  }
  return res.json();
}

export async function expireLoadBoardTenderWindow(postingId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/postings/${encodeURIComponent(postingId)}/expire`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Tender window expiration error: ${res.status}`);
  }
  return res.json();
}

export async function fetchLoadBoardBids() {
  return fetchShipmentIntelligence("/load-board/bids");
}

export async function createLoadBoardBid(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/bids`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Create bid error: ${res.status}`);
  }
  return res.json();
}

export async function updateLoadBoardBidCommercials(bidId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/bids/${encodeURIComponent(bidId)}/commercials`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Bid commercials update error: ${res.status}`);
  }
  return res.json();
}

export async function recordLoadBoardTenderResponse(bidId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/bids/${encodeURIComponent(bidId)}/tender-response`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Tender response error: ${res.status}`);
  }
  return res.json();
}

export async function fetchBidReview(bidId: string) {
  return fetchShipmentIntelligence(`/load-board/bids/${encodeURIComponent(bidId)}/review`);
}

export async function decideLoadBoardBid(bidId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/load-board/bids/${encodeURIComponent(bidId)}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Bid decision error: ${res.status}`);
  }
  return res.json();
}

export async function fetchMatchingRecommendations() {
  return fetchShipmentIntelligence("/matching/recommendations");
}

export async function fetchCarrierEligibilityRecommendations(loadId: string) {
  return fetchShipmentIntelligence(`/matching/carrier-eligibility/${encodeURIComponent(loadId)}`);
}

export async function createCarrierInvitePacket(loadId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/matching/carrier-eligibility/${encodeURIComponent(loadId)}/invite-packet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Carrier invite packet error: ${res.status}`);
  }
  return res.json();
}

export async function fetchDispatchReadiness(loadId: string, bidId?: string) {
  const params = new URLSearchParams();
  if (bidId) params.set("bidId", bidId);
  const query = params.toString() ? `?${params}` : "";
  return fetchShipmentIntelligence(`/dispatch/readiness/${encodeURIComponent(loadId)}${query}`);
}

export async function createDispatchReadinessReview(loadId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/dispatch/readiness/${encodeURIComponent(loadId)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Dispatch readiness review error: ${res.status}`);
  }
  return res.json();
}

export async function fetchCarrierQuotes(loadId: string, provider = "MOCK") {
  return fetchShipmentIntelligence(`/carrier-quotes/${encodeURIComponent(loadId)}?provider=${encodeURIComponent(provider)}`);
}

export async function fetchTrackingUpdate(shipmentId: string, provider?: string) {
  const query = provider ? `?provider=${encodeURIComponent(provider)}` : "";
  return fetchShipmentIntelligence(`/tracking/${encodeURIComponent(shipmentId)}${query}`);
}

export async function fetchMarketRates() {
  return fetchShipmentIntelligence("/market-rates");
}

export async function fetchMarketRateAnalysis(loadId: string, bidId?: string) {
  const params = new URLSearchParams({ loadId });
  if (bidId) params.set("bidId", bidId);
  return fetchShipmentIntelligence(`/market-rates/analyze?${params}`);
}

export async function fetchSilGovernanceSignals() {
  return fetchShipmentIntelligence("/governance-signals");
}

export async function fetchWorkflowEvents(filters?: { loadId?: string; shipmentId?: string; bidId?: string }) {
  const params = new URLSearchParams();
  if (filters?.loadId) params.set("loadId", filters.loadId);
  if (filters?.shipmentId) params.set("shipmentId", filters.shipmentId);
  if (filters?.bidId) params.set("bidId", filters.bidId);
  const query = params.toString() ? `?${params}` : "";
  return fetchShipmentIntelligence(`/workflow-events${query}`);
}

export async function fetchLeanTemplates() {
  return fetchShipmentIntelligence("/lean/templates");
}

export async function fetchLeanRecords(filters?: { organization?: string; templateId?: string; status?: string }) {
  const params = new URLSearchParams();
  if (filters?.organization) params.set("organization", filters.organization);
  if (filters?.templateId) params.set("templateId", filters.templateId);
  if (filters?.status) params.set("status", filters.status);
  const query = params.toString() ? `?${params}` : "";
  return fetchShipmentIntelligence(`/lean/records${query}`);
}

export async function createLeanRecord(payload: Record<string, unknown>) {
  const res = await fetch(`${SHIPMENT_INTELLIGENCE_BASE}/lean/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Create LEAN record error: ${res.status}`);
  }
  return res.json();
}

// ─────────────────────────────────────────────────────────────────────────────

export async function uploadFile(dataSourceId: number | string, file: File) {
 const formData = new FormData();
 formData.append('dataSourceId', String(dataSourceId));
 formData.append('file', file);
 const res = await fetch(`${API_BASE}/ingest/upload`, {
   method: "POST",
   body: formData,
 });
 if (!res.ok) {
   throw new Error(`Failed to upload file: ${res.status}`);
 }
 return res.json();
}

export async function fetchUploadPreview(uploadId: number) {
  const res = await fetch(`${API_BASE}/ingest/uploads/${encodeURIComponent(String(uploadId))}/preview`);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Upload preview error: ${res.status}`);
  }
  return res.json();
}

export async function proposeUploadMapping(uploadId: number) {
  const res = await fetch(`${API_BASE}/ingest/uploads/${encodeURIComponent(String(uploadId))}/propose-mapping`, {
    method: "POST",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Mapping proposal error: ${res.status}`);
  }
  return res.json();
}

export async function fetchFacilities() {
  const res = await fetch(`${API_BASE}/facilities`);
  return readJsonResponse(res, "Facility list error");
}

export async function fetchLaneRegistry() {
  const res = await fetch(`${API_BASE}/lanes`);
  return readJsonResponse(res, "Failed to load lane registry");
}

export async function createLane(payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/lanes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJsonResponse(res, "Failed to create lane");
}

export async function addLaneEligibility(laneId: string, payload: { externalPartnerId: string; notes?: string }) {
  const res = await fetch(`${API_BASE}/lanes/${encodeURIComponent(laneId)}/eligibility`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJsonResponse(res, "Failed to add carrier eligibility");
}

export async function createLaneAward(laneId: string, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/lanes/${encodeURIComponent(laneId)}/awards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJsonResponse(res, "Failed to create lane award");
}

export async function createFacility(payload: Record<string, string>) {
  const res = await fetch(`${API_BASE}/facilities`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJsonResponse(res, "Facility creation error");
}

export async function importFacilities(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_BASE}/facilities/import`, { method: "POST", body: formData });
  return readJsonResponse(res, "Facility import error");
}

export async function reviewFacilities(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_BASE}/facilities/review`, { method: "POST", body: formData });
  return readJsonResponse(res, "Facility review error");
}

export async function importReviewedFacilities(reviewId: string) {
  const res = await fetch(`${API_BASE}/facilities/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reviewId }),
  });
  return readJsonResponse(res, "Reviewed facility import error");
}

export async function importUploadLoads(uploadId: number, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/ingest/uploads/${encodeURIComponent(String(uploadId))}/import-loads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Upload import error: ${res.status}`);
  }
  return res.json();
}

export async function importUploadCarriers(uploadId: number, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/ingest/uploads/${encodeURIComponent(String(uploadId))}/import-carriers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Carrier import error: ${res.status}`);
  }
  return res.json();
}

export async function importUploadLaneRates(uploadId: number, payload: Record<string, unknown>) {
  const res = await fetch(`${API_BASE}/ingest/uploads/${encodeURIComponent(String(uploadId))}/import-lane-rates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Lane-rate import error: ${res.status}`);
  }
  return res.json();
}

// ── Shipment Intelligence: Carriers ────────────────────────────────────────

export async function fetchCarrierMetrics() {
  const res = await fetch(`${API_BASE}/shipment/carriers/metrics`);
  if (!res.ok) throw new Error(`Carrier metrics error: ${res.status}`);
  return res.json();
}

export async function fetchCarrierPerformance() {
  const res = await fetch(`${API_BASE}/shipment/carriers/performance`);
  if (!res.ok) throw new Error(`Carrier performance error: ${res.status}`);
  return res.json();
}

// ── Inventory: Lot Tracking ────────────────────────────────────────────────

export async function fetchLotTracking(filters?: { priorityOnly?: boolean }) {
  const params = new URLSearchParams();
  if (filters?.priorityOnly) params.set('priority', 'true');
  const res = await fetch(`${API_BASE}/inventory/lot-tracking?${params}`);
  if (!res.ok) throw new Error(`Lot tracking error: ${res.status}`);
  return res.json();
}

export async function fetchLotTrackingDetail(lotNumber: string) {
  const res = await fetch(`${API_BASE}/inventory/lot-tracking/${lotNumber}`);
  if (!res.ok) throw new Error(`Lot tracking detail error: ${res.status}`);
  return res.json();
}

export async function createLotTrackingRecord(payload: {
  item_name: string;
  lot_number: string;
  total_quantity: number;
  location: string;
  expiration_date: string;
}) {
  const res = await fetch(`${API_BASE}/inventory/lot-tracking`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Create lot tracking error: ${res.status}`);
  return res.json();
}

// ── Warehouse: Picking Tickets ────────────────────────────────────────────

export async function fetchPickingTickets(filters?: { 
  status?: string;
  operator?: string;
}) {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.operator) params.set('operator', filters.operator);
  const res = await fetch(`${API_BASE}/picking/tickets?${params}`);
  if (!res.ok) throw new Error(`Picking tickets error: ${res.status}`);
  return res.json();
}

export async function fetchPickingTicketDetail(ticketId: string) {
  const res = await fetch(`${API_BASE}/picking/tickets/${ticketId}`);
  if (!res.ok) throw new Error(`Picking ticket detail error: ${res.status}`);
  return res.json();
}

export async function scanPickingItem(ticketId: string, payload: {
  scannerId: string;
  lotNumber: string;
  quantityScanned: number;
}) {
  const res = await fetch(`${API_BASE}/picking/tickets/${ticketId}/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Scan picking item error: ${res.status}`);
  return res.json();
}

export async function updatePickingTicketStatus(ticketId: string, status: string) {
  const res = await fetch(`${API_BASE}/picking/tickets/${ticketId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error(`Update picking ticket error: ${res.status}`);
  return res.json();
}

// ── Fulfillment Transactions (ERP-aligned) ──────────────────────────────────

export async function fetchFulfillmentOrders(filters?: {
  status?: string; // pending, picked, verified
  customer?: string;
}) {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.customer) params.set('customer', filters.customer);
  const res = await fetch(`${API_BASE}/fulfillment/orders?${params}`);
  if (!res.ok) throw new Error(`Fulfillment orders error: ${res.status}`);
  return res.json();
}

export async function fetchFulfillmentOrderDetail(salesOrderNumber: string) {
  const res = await fetch(`${API_BASE}/fulfillment/orders/${salesOrderNumber}`);
  if (!res.ok) throw new Error(`Fulfillment order detail error: ${res.status}`);
  return res.json();
}

export async function recordPickingTransaction(
  salesOrderNumber: string,
  payload: {
    line_number: number;
    quantity_picked: number;
    lot_number?: string;
    picked_by: string;
    scanner_id?: string;
    notes?: string;
  }
) {
  const res = await fetch(`${API_BASE}/fulfillment/orders/${salesOrderNumber}/pick`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Record picking transaction error: ${res.status}`);
  return res.json();
}

export async function recordVerificationTransaction(
  salesOrderNumber: string,
  payload: {
    line_number: number;
    quantity_verified: number;
    verified_by: string;
    variance_notes?: string;
  }
) {
  const res = await fetch(`${API_BASE}/fulfillment/orders/${salesOrderNumber}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Record verification transaction error: ${res.status}`);
  return res.json();
}

// ── Inventory Management (Warehouse Location Tracking) ──────────────────────

export async function fetchInventoryMovements(filters?: {
  location?: string;
  item?: string;
  lot?: string;
}) {
  const params = new URLSearchParams();
  if (filters?.location) params.set('location', filters.location);
  if (filters?.item) params.set('item', filters.item);
  if (filters?.lot) params.set('lot', filters.lot);
  const res = await fetch(`${API_BASE}/inventory/movements?${params}`);
  if (!res.ok) throw new Error(`Inventory movements error: ${res.status}`);
  return res.json();
}

export async function fetchCurrentInventoryPositions() {
  const res = await fetch(`${API_BASE}/inventory/current-positions`);
  if (!res.ok) throw new Error(`Current inventory positions error: ${res.status}`);
  return res.json();
}

export async function fetchItemTracking(itemNumber: string, lotNumber: string) {
  const res = await fetch(`${API_BASE}/inventory/item-tracking/${itemNumber}/${lotNumber}`);
  if (!res.ok) throw new Error(`Item tracking error: ${res.status}`);
  return res.json();
}

export async function recordInventoryMovement(payload: {
  item_number: string;
  item_description: string;
  lot_number: string;
  quantity_moved: number;
  from_location: string;
  to_location: string;
  from_bin?: string;
  to_bin?: string;
  moved_by: string;
  reason: string;
  unit_of_measure?: string;
  notes?: string;
}) {
  const res = await fetch(`${API_BASE}/inventory/movements`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Record inventory movement error: ${res.status}`);
  return res.json();
}

// ── Cycle Count Transactions (Department-based, Week-filtered) ──────────────

export async function fetchCycleCountDepartments() {
  const res = await fetch(`${API_BASE}/cycle-counts/departments`);
  if (!res.ok) throw new Error(`Cycle count departments error: ${res.status}`);
  return res.json();
}

export async function fetchCycleCountTransactions(department: string, week: number) {
  const res = await fetch(`${API_BASE}/cycle-counts/${department}/${week}`);
  if (!res.ok) throw new Error(`Cycle count transactions error: ${res.status}`);
  return res.json();
}

export async function fetchCycleCountSummary(department: string) {
  const res = await fetch(`${API_BASE}/cycle-counts/summary/${department}`);
  if (!res.ok) throw new Error(`Cycle count summary error: ${res.status}`);
  return res.json();
}
