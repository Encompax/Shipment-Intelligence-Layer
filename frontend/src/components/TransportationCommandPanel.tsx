import React, { useEffect, useMemo, useState } from "react";
import {
  createLoadBoardBid,
  createLoadBoardPosting,
  createCarrierInvitePacket,
  createDispatchReadinessReview,
  createShipmentFromAward,
  createTransportationCarrier,
  createTransportationLoad,
  decideLoadBoardBid,
  expireLoadBoardTenderWindow,
  fetchAppointmentCalendar,
  fetchCarrierEligibilityRecommendations,
  fetchCarrierQuotes,
  fetchDispatchReadiness,
  fetchLoadBoardBids,
  fetchLoadBoardPostings,
  fetchLoadTransitions,
  fetchMarketRates,
  fetchMarketRateAnalysis,
  fetchShipmentDocuments,
  fetchSilGovernanceSignals,
  fetchTransportationCarriers,
  fetchTransportationLanes,
  fetchTransportationLoads,
  fetchTransportationOverview,
  fetchTransportationShipments,
  fetchWorkflowEvents,
  recordLoadBoardTenderResponse,
  sendLoadBoardPostingInvites,
  transitionLoad,
  publishLoadToMarengo,
  updateLoadBoardBidCommercials,
  updateLoadBoardPostingVisibility,
  updateShipmentStopAppointment,
  updateTransportationCarrier,
  updateTransportationShipmentProgress,
  uploadShipmentDocument,
} from "../api/client";
import EncompaxMark from "./EncompaxMark";
import SilLoadAssistant from "./SilLoadAssistant";

type Load = {
  loadId: string;
  customerId: string;
  customerName?: string;
  origin: { city: string; state: string };
  destination: { city: string; state: string };
  mode: string;
  equipmentType: string;
  status: string;
  weight?: number;
  weightUnit?: string;
  unitCount?: number;
  unitType?: string;
  handlingUnitCount?: number;
  handlingUnitType?: string;
  commodity?: string;
  skuRefs?: string[];
  poNumber?: string;
  bolNumber?: string;
  customerReference?: string;
  specialInstructions?: string;
  targetSellRate?: number;
  targetBuyRate?: number;
  marginTarget?: number;
  fuelSurcharge?: number;
  accessorialEstimate?: number;
  lumperEstimate?: number;
  detentionRatePerHour?: number;
};

type Bid = {
  bidId: string;
  loadId: string;
  carrierId: string;
  bidRate: number;
  fuelSurcharge?: number;
  accessorialTotal?: number;
  lumperFee?: number;
  detentionEstimate?: number;
  totalCost?: number;
  status: string;
  expiresAt?: string;
  counterOfferRate?: number;
  counterOfferStatus?: string;
  score?: {
    score: number;
    scoreBand: string;
    factors?: {
      carrierTrust?: number;
      carrierReliability?: number;
      rateFit?: number;
      marginFit?: number;
      timingFit?: number;
    };
    governanceReasons?: string[];
    carrierDecisionSummary?: string;
    riskFlags?: string[];
    recommendedAction: string;
    evidence: string[];
    governanceSignalRequired: boolean;
  };
  tenderResponses?: {
    responseId: string;
    responseType: string;
    status: string;
    rate?: number;
    message?: string;
    respondedAt: string;
  }[];
};

type Posting = {
  postingId: string;
  loadId: string;
  board: string;
  postedRate?: number;
  status: string;
  visibility?: string;
  invitedCarrierIds?: string[];
  invitedAt?: string;
  expiresAt?: string;
  bidCount: number;
  bestBidRate?: number;
  inviteCommunications?: {
    communicationId: string;
    carrierId: string;
    channel: string;
    status: string;
    sentAt: string;
    message: string;
  }[];
};

type Lane = {
  laneId: string;
  originRegion: string;
  destinationRegion: string;
  mode: string;
  equipmentType: string;
  marketRateMedian?: number;
  onTimeRate?: number;
};

type CarrierQuote = {
  quoteId: string;
  carrierName: string;
  provider: string;
  rate: number;
  serviceLevel: string;
  confidenceScore: number;
  evidence: string[];
};

type CarrierEligibility = {
  carrierId: string;
  carrierName: string;
  eligibilityScore: number;
  inviteRecommendation: string;
  governanceReviewRequired: boolean;
  blocked: boolean;
  preferred: boolean;
  evidence: string[];
};

type Carrier = {
  carrierId: string;
  carrierName: string;
  creditStatus?: string;
  safetyStatus?: string;
  serviceScore?: number;
  onTimeRate?: number;
  preferred?: boolean;
  blocked?: boolean;
};

type ShipmentStop = {
  stopId: string;
  sequence: number;
  type: string;
  location: { city: string; state: string; facilityName?: string };
  dockDoor?: string;
  appointmentStart?: string;
  appointmentEnd?: string;
  appointmentStatus?: string;
  arrivedAt?: string;
  loadedUnloadedAt?: string;
  departedAt?: string;
  status: string;
};

type Shipment = {
  shipmentId: string;
  loadId?: string;
  carrierId?: string;
  carrierName?: string;
  trackingNumber?: string;
  state: string;
  stops: ShipmentStop[];
  exception?: string;
  estimatedDelivery?: string;
  actualDelivery?: string;
};

type MarketAnalysis = {
  pressureLevel: string;
  marketMedianRate?: number;
  bidRate?: number;
  projectedMargin?: number;
  marginTarget?: number;
  marginStatus?: "UNKNOWN" | "NO_TARGET" | "ON_TARGET" | "BELOW_TARGET" | "WELL_BELOW_TARGET" | "NO_MARGIN";
  marketBand?: { low: number | null; high: number | null; points: number; enough: boolean };
  laneRateStatus?: string;
  outsideBandPercent?: number;
  rateVariancePercent?: number;
  marginVariance?: number;
  evidence: string[];
};

const MARGIN_STATUS_TEXT: Record<string, string> = {
  NO_TARGET: "no target set",
  ON_TARGET: "on target",
  BELOW_TARGET: "below target",
  WELL_BELOW_TARGET: "under half the target",
  NO_MARGIN: "no margin",
};

// "Margin unknown" when the load has no sell rate, rather than a blank.
const marginText = (analysis: MarketAnalysis | null) => {
  if (!analysis?.marginStatus) return `Margin ${money(analysis?.projectedMargin)}`;
  if (analysis.marginStatus === "UNKNOWN") return "Margin unknown (no sell rate)";
  return `Margin ${money(analysis.projectedMargin)}, ${MARGIN_STATUS_TEXT[analysis.marginStatus] ?? analysis.marginStatus}`;
};

const bandText = (analysis: MarketAnalysis | null) => {
  const band = analysis?.marketBand;
  if (!band) return null;
  if (!band.enough || band.low === null || band.high === null) return `Market band: not enough recent rates (${band.points})`;
  const outside = analysis?.outsideBandPercent;
  const where = analysis?.laneRateStatus === "ABOVE_BAND" ? `${outside}% above` : analysis?.laneRateStatus === "BELOW_BAND" ? `${outside}% below` : "within";
  return `Band ${money(band.low)}–${money(band.high)}, bid ${where}`;
};

type DispatchReadiness = {
  loadId: string;
  bidId?: string;
  carrierId?: string;
  postingId?: string;
  shipmentId?: string;
  status: "READY" | "READY_WITH_REVIEW" | "HOLD";
  score: number;
  blockingReasons: string[];
  reviewReasons: string[];
  evidence: string[];
  governanceSignal?: Signal;
};

type WorkflowEvent = {
  eventId: string;
  eventType: string;
  occurredAt: string;
  summary: string;
  evidence: string[];
};

type AppointmentCalendarItem = {
  shipmentId: string;
  loadId?: string;
  carrierName?: string;
  shipmentState: string;
  stopId: string;
  sequence: number;
  type: string;
  facilityName?: string;
  city: string;
  state: string;
  dockDoor?: string;
  appointmentStart?: string;
  appointmentEnd?: string;
  appointmentStatus: string;
  stopStatus: string;
};

type ShipmentDocument = {
  documentId: string;
  shipmentId: string;
  loadId?: string;
  documentType: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string;
  status: string;
  notes?: string;
};

type ShipmentDocumentRequirement = {
  documentType: string;
  label: string;
  required: boolean;
  satisfied: boolean;
  status: "NOT_YET_REQUIRED" | "MISSING" | "UPLOADED" | "VERIFIED";
  evidence: string;
};

type Signal = {
  signalType: string;
  severity: string;
  confidenceScore: number;
  description: string;
  recommendedActions: Array<{ description: string; priority: string }>;
};

type Overview = {
  activeLoads: number;
  activePostings: number;
  openBids: number;
  governanceSignalCount: number;
  loadsAtRisk: number;
};

const money = (value?: number) =>
  typeof value === "number"
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value)
    : "--";

const shortDateTime = (value?: string) => (value ? new Date(value).toLocaleString() : "--");
const shortLoadId = (loadId: string) => loadId.replace("load-", "");
const toDateTimeInput = (value?: string) => (value ? value.slice(0, 16) : "");
const fromDateTimeInput = (value?: string) => (value ? new Date(value).toISOString() : undefined);
const escapeHtml = (value?: string | number | null) =>
  String(value ?? "--")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const printableLocation = (location?: { city?: string; state?: string; facilityName?: string }) =>
  [location?.facilityName, location?.city, location?.state].filter(Boolean).join(", ") || "--";

function openPrintPacket(title: string, bodyHtml: string) {
  const printWindow = window.open("", "_blank", "noopener,noreferrer,width=980,height=760");
  if (!printWindow) return;

  printWindow.document.write(`<!doctype html>
<html>
  <head>
    <title>${escapeHtml(title)}</title>
    <style>
      body { font-family: Arial, sans-serif; color: #111827; margin: 32px; }
      header { border-bottom: 2px solid #0f766e; margin-bottom: 24px; padding-bottom: 12px; }
      h1 { margin: 0; font-size: 28px; }
      h2 { font-size: 18px; margin: 24px 0 10px; }
      .meta { color: #475569; font-size: 12px; letter-spacing: .08em; text-transform: uppercase; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; min-height: 74px; }
      .label { color: #64748b; display: block; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
      table { width: 100%; border-collapse: collapse; margin-top: 10px; }
      th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; vertical-align: top; }
      th { color: #475569; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
      .signature { margin-top: 42px; display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
      .signature div { border-top: 1px solid #94a3b8; padding-top: 8px; }
      @media print { button { display: none; } body { margin: 18mm; } }
    </style>
  </head>
  <body>
    <button onclick="window.print()">Print</button>
    ${bodyHtml}
  </body>
</html>`);
  printWindow.document.close();
  printWindow.focus();
}

async function loadTransportationData() {
  const [
    overviewResult,
    loadsResult,
    shipmentsResult,
    carriersResult,
    lanesResult,
    postingsResult,
    bidsResult,
    marketRatesResult,
    signalsResult,
  ] = await Promise.all([
    fetchTransportationOverview(),
    fetchTransportationLoads(),
    fetchTransportationShipments(),
    fetchTransportationCarriers(),
    fetchTransportationLanes(),
    fetchLoadBoardPostings(),
    fetchLoadBoardBids(),
    fetchMarketRates(),
    fetchSilGovernanceSignals(),
  ]);

  void marketRatesResult;

  return {
    overview: overviewResult,
    loads: loadsResult.loads ?? [],
    shipments: shipmentsResult.shipments ?? [],
    postings: postingsResult.postings ?? [],
    bids: bidsResult.bids ?? [],
    carriers: carriersResult.carriers ?? [],
    lanes: lanesResult.lanes ?? [],
    signals: signalsResult.governanceSignals ?? [],
  };
}

const TransportationCommandPanel: React.FC = () => {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loads, setLoads] = useState<Load[]>([]);
  const [postings, setPostings] = useState<Posting[]>([]);
  const [bids, setBids] = useState<Bid[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [lanes, setLanes] = useState<Lane[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [carrierQuotes, setCarrierQuotes] = useState<CarrierQuote[]>([]);
  const [carrierEligibility, setCarrierEligibility] = useState<CarrierEligibility[]>([]);
  const [invitePacketSummary, setInvitePacketSummary] = useState<string | null>(null);
  const [allowedTransitions, setAllowedTransitions] = useState<string[]>([]);
  const [marketAnalysis, setMarketAnalysis] = useState<MarketAnalysis | null>(null);
  const [dispatchReadiness, setDispatchReadiness] = useState<DispatchReadiness | null>(null);
  const [workflowEvents, setWorkflowEvents] = useState<WorkflowEvent[]>([]);
  const [appointmentCalendar, setAppointmentCalendar] = useState<AppointmentCalendarItem[]>([]);
  const [appointmentDrafts, setAppointmentDrafts] = useState<Record<string, { start: string; end: string; dockDoor: string }>>({});
  const [shipmentDocuments, setShipmentDocuments] = useState<ShipmentDocument[]>([]);
  const [podReady, setPodReady] = useState(false);
  const [documentPacketReady, setDocumentPacketReady] = useState(false);
  const [documentRequirements, setDocumentRequirements] = useState<ShipmentDocumentRequirement[]>([]);
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [documentType, setDocumentType] = useState("POD");
  const [documentNotes, setDocumentNotes] = useState("");
  const [selectedLoadId, setSelectedLoadId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [marengoStatus, setMarengoStatus] = useState<string | null>(null);
  const [marengoPublishing, setMarengoPublishing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [readinessOverrideReason, setReadinessOverrideReason] = useState("");
  const [readinessOverrideRole, setReadinessOverrideRole] = useState("OPERATIONS_MANAGER");
  const [loadForm, setLoadForm] = useState({
    customerId: "gopuff",
    customerName: "Gopuff",
    originCity: "Philadelphia",
    originState: "PA",
    destinationCity: "Atlanta",
    destinationState: "GA",
    targetSellRate: "2950",
    targetBuyRate: "2450",
    marginTarget: "500",
    fuelSurcharge: "0",
    accessorialEstimate: "0",
    lumperEstimate: "0",
    detentionRatePerHour: "75",
  });
  const [postingRate, setPostingRate] = useState("2450");
  const [postingVisibility, setPostingVisibility] = useState("INVITED_CARRIERS");
  const [bidForm, setBidForm] = useState({
    carrierId: "carrier-riverbend",
    bidRate: "2650",
    counterOfferRate: "2450",
    fuelSurcharge: "0",
    accessorialTotal: "0",
    lumperFee: "0",
    detentionEstimate: "0",
  });
  const [carrierForm, setCarrierForm] = useState({
    carrierName: "New Carrier",
    creditStatus: "REVIEW",
    safetyStatus: "REVIEW",
    serviceScore: "0.72",
    onTimeRate: "0.9",
  });

  const refreshTransportationData = async (preferredLoadId?: string) => {
    const results = await loadTransportationData();
    const nextSelectedLoadId =
      preferredLoadId ??
      (selectedLoadId && results.loads.some((load: Load) => load.loadId === selectedLoadId) ? selectedLoadId : null) ??
      ((results.loads[0]?.loadId as string | undefined) ?? null);

    setOverview(results.overview);
    setLoads(results.loads);
    setShipments(results.shipments);
    setPostings(results.postings);
    setBids(results.bids);
    setCarriers(results.carriers);
    setLanes(results.lanes);
    setSignals(results.signals);
    setSelectedLoadId(nextSelectedLoadId);
    const calendarResult = await fetchAppointmentCalendar();
    setAppointmentCalendar(calendarResult.appointments ?? []);
  };

  useEffect(() => {
    let alive = true;

    async function loadData() {
      try {
        setLoading(true);
        const results = await loadTransportationData();

        if (!alive) return;

        setOverview(results.overview);
        setLoads(results.loads);
        setShipments(results.shipments);
        setPostings(results.postings);
        setBids(results.bids);
        setCarriers(results.carriers);
        setLanes(results.lanes);
        setSignals(results.signals);
        setSelectedLoadId((results.loads[0]?.loadId as string | undefined) ?? null);
        const calendarResult = await fetchAppointmentCalendar();
        setAppointmentCalendar(calendarResult.appointments ?? []);
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : "Failed to load transportation command data");
      } finally {
        if (alive) setLoading(false);
      }
    }

    loadData();
    return () => {
      alive = false;
    };
  }, []);

  const selectedLoad = useMemo(
    () => loads.find((load) => load.loadId === selectedLoadId) ?? loads[0] ?? null,
    [loads, selectedLoadId]
  );

  const selectedPosting = useMemo(
    () => postings.find((posting) => posting.loadId === selectedLoad?.loadId) ?? null,
    [postings, selectedLoad]
  );

  const selectedBids = useMemo(
    () => bids.filter((bid) => bid.loadId === selectedLoad?.loadId),
    [bids, selectedLoad]
  );

  const selectedBid = selectedBids[0] ?? null;
  const tenderResponseCount = selectedBids.reduce((count, bid) => count + (bid.tenderResponses?.length ?? 0), 0);
  const latestInvite = selectedPosting?.inviteCommunications?.at(-1);
  const latestTenderResponse = selectedBids
    .flatMap((bid) => (bid.tenderResponses ?? []).map((response) => ({ ...response, bidId: bid.bidId, carrierId: bid.carrierId })))
    .sort((left, right) => new Date(right.respondedAt).getTime() - new Date(left.respondedAt).getTime())[0];
  const postingExpired = Boolean(selectedPosting?.expiresAt && new Date(selectedPosting.expiresAt).getTime() < Date.now());
  const carrierTenderRows = useMemo(() => {
    const carrierIds = new Set<string>();
    carrierEligibility.forEach((carrier) => carrierIds.add(carrier.carrierId));
    selectedPosting?.invitedCarrierIds?.forEach((carrierId) => carrierIds.add(carrierId));
    selectedPosting?.inviteCommunications?.forEach((communication) => carrierIds.add(communication.carrierId));
    selectedBids.forEach((bid) => carrierIds.add(bid.carrierId));

    return Array.from(carrierIds).map((carrierId) => {
      const carrier = carriers.find((item) => item.carrierId === carrierId);
      const eligibility = carrierEligibility.find((item) => item.carrierId === carrierId);
      const invite = [...(selectedPosting?.inviteCommunications ?? [])]
        .filter((communication) => communication.carrierId === carrierId)
        .sort((left, right) => new Date(right.sentAt).getTime() - new Date(left.sentAt).getTime())[0];
      const bid = selectedBids.find((item) => item.carrierId === carrierId);
      const response = [...(bid?.tenderResponses ?? [])].sort(
        (left, right) => new Date(right.respondedAt).getTime() - new Date(left.respondedAt).getTime()
      )[0];
      const dueAt = invite?.expiresAt ?? bid?.expiresAt ?? selectedPosting?.expiresAt;
      const dueExpired = Boolean(dueAt && new Date(dueAt).getTime() < Date.now());
      const responseState = response
        ? response.responseType.replaceAll("_", " ")
        : invite
          ? dueExpired
            ? "RESPONSE OVERDUE"
            : invite.status
          : selectedPosting?.invitedCarrierIds?.includes(carrierId)
            ? "INVITED"
            : "NOT INVITED";

      return {
        carrierId,
        carrierName: carrier?.carrierName ?? eligibility?.carrierName ?? carrierId.replace("carrier-", ""),
        invite,
        bid,
        response,
        dueAt,
        responseState,
        dueExpired,
        eligibility,
      };
    });
  }, [carrierEligibility, carriers, selectedBids, selectedPosting]);
  const selectedBidReadinessIsHold =
    Boolean(dispatchReadiness && selectedBid?.bidId === dispatchReadiness.bidId && dispatchReadiness.status === "HOLD");

  const selectedShipment = useMemo(
    () => shipments.find((shipment) => shipment.loadId === selectedLoad?.loadId) ?? null,
    [shipments, selectedLoad?.loadId]
  );

  const selectedAppointments = useMemo(
    () => appointmentCalendar.filter((appointment) => appointment.loadId === selectedLoad?.loadId),
    [appointmentCalendar, selectedLoad?.loadId]
  );

  function handlePrintBol() {
    if (!selectedLoad) return;

    const pickup = selectedShipment?.stops.find((stop) => stop.type === "PICKUP") ?? selectedShipment?.stops[0];
    const delivery =
      selectedShipment?.stops.find((stop) => stop.type === "DELIVERY") ?? selectedShipment?.stops[selectedShipment.stops.length - 1];
    const bolNumber = selectedLoad.bolNumber ?? `BOL-${shortLoadId(selectedLoad.loadId).toUpperCase()}`;

    openPrintPacket(
      `BOL ${bolNumber}`,
      `<header>
        <span class="meta">Encompax Shipment Intelligence Layer</span>
        <h1>Bill of Lading</h1>
      </header>
      <section class="grid">
        <div class="box"><span class="label">BOL Number</span><strong>${escapeHtml(bolNumber)}</strong></div>
        <div class="box"><span class="label">Load ID</span><strong>${escapeHtml(selectedLoad.loadId)}</strong></div>
        <div class="box"><span class="label">Shipper</span>${escapeHtml(printableLocation(pickup?.location ?? selectedLoad.origin))}</div>
        <div class="box"><span class="label">Consignee</span>${escapeHtml(printableLocation(delivery?.location ?? selectedLoad.destination))}</div>
        <div class="box"><span class="label">Carrier</span>${escapeHtml(selectedShipment?.carrierName ?? selectedBid?.carrierId ?? "Pending")}</div>
        <div class="box"><span class="label">Mode / Equipment</span>${escapeHtml(`${selectedLoad.mode} / ${selectedLoad.equipmentType}`)}</div>
      </section>
      <h2>Shipment Contents</h2>
      <table>
        <thead>
          <tr>
            <th>Commodity</th>
            <th>SKU / Reference</th>
            <th>Units</th>
            <th>Handling Units</th>
            <th>Weight</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>${escapeHtml(selectedLoad.commodity ?? "General freight")}</td>
            <td>${escapeHtml((selectedLoad.skuRefs ?? []).join(", ") || selectedLoad.customerReference || selectedLoad.poNumber)}</td>
            <td>${escapeHtml([selectedLoad.unitCount, selectedLoad.unitType].filter(Boolean).join(" "))}</td>
            <td>${escapeHtml([selectedLoad.handlingUnitCount, selectedLoad.handlingUnitType].filter(Boolean).join(" "))}</td>
            <td>${escapeHtml([selectedLoad.weight, selectedLoad.weightUnit].filter(Boolean).join(" "))}</td>
          </tr>
        </tbody>
      </table>
      <h2>Instructions</h2>
      <p>${escapeHtml(selectedLoad.specialInstructions ?? "No special instructions recorded.")}</p>
      <section class="signature">
        <div>Shipper signature / date</div>
        <div>Carrier signature / date</div>
      </section>`
    );
  }

  function handlePrintManifest() {
    if (!selectedLoad) return;

    openPrintPacket(
      `Shipment Manifest ${selectedLoad.loadId}`,
      `<header>
        <span class="meta">Encompax Shipment Intelligence Layer</span>
        <h1>Shipment Manifest</h1>
      </header>
      <section class="grid">
        <div class="box"><span class="label">Customer</span><strong>${escapeHtml(selectedLoad.customerName ?? selectedLoad.customerId)}</strong></div>
        <div class="box"><span class="label">Load Status</span><strong>${escapeHtml(selectedLoad.status)}</strong></div>
        <div class="box"><span class="label">Origin</span>${escapeHtml(printableLocation(selectedLoad.origin))}</div>
        <div class="box"><span class="label">Destination</span>${escapeHtml(printableLocation(selectedLoad.destination))}</div>
      </section>
      <h2>Operational Details</h2>
      <table>
        <tbody>
          <tr><th>Mode</th><td>${escapeHtml(selectedLoad.mode)}</td><th>Equipment</th><td>${escapeHtml(selectedLoad.equipmentType)}</td></tr>
          <tr><th>PO</th><td>${escapeHtml(selectedLoad.poNumber)}</td><th>Customer Ref</th><td>${escapeHtml(selectedLoad.customerReference)}</td></tr>
          <tr><th>Units</th><td>${escapeHtml([selectedLoad.unitCount, selectedLoad.unitType].filter(Boolean).join(" "))}</td><th>Weight</th><td>${escapeHtml([selectedLoad.weight, selectedLoad.weightUnit].filter(Boolean).join(" "))}</td></tr>
          <tr><th>Sell Rate</th><td>${escapeHtml(money(selectedLoad.targetSellRate))}</td><th>Target Buy</th><td>${escapeHtml(money(selectedLoad.targetBuyRate))}</td></tr>
        </tbody>
      </table>
      <h2>Appointments</h2>
      <table>
        <thead><tr><th>Stop</th><th>Facility</th><th>Appointment</th><th>Status</th></tr></thead>
        <tbody>
          ${
            selectedAppointments.length
              ? selectedAppointments
                  .map(
                    (appointment) =>
                      `<tr><td>${escapeHtml(`${appointment.sequence}. ${appointment.type}`)}</td><td>${escapeHtml(
                        printableLocation(appointment)
                      )}</td><td>${escapeHtml(shortDateTime(appointment.appointmentStart))}</td><td>${escapeHtml(
                        appointment.appointmentStatus
                      )}</td></tr>`
                  )
                  .join("")
              : `<tr><td colspan="4">No appointments scheduled.</td></tr>`
          }
        </tbody>
      </table>`
    );
  }

  function handlePrintDispatchPacket() {
    if (!selectedLoad) return;

    openPrintPacket(
      `Dispatch Packet ${selectedLoad.loadId}`,
      `<header>
        <span class="meta">Encompax Shipment Intelligence Layer</span>
        <h1>Dispatch Packet</h1>
      </header>
      <section class="grid">
        <div class="box"><span class="label">Carrier</span><strong>${escapeHtml(selectedShipment?.carrierName ?? selectedBid?.carrierId ?? "Pending")}</strong></div>
        <div class="box"><span class="label">Tracking</span><strong>${escapeHtml(selectedShipment?.trackingNumber ?? "Pending")}</strong></div>
        <div class="box"><span class="label">Readiness</span><strong>${escapeHtml(dispatchReadiness?.status ?? "Not reviewed")}</strong></div>
        <div class="box"><span class="label">Score</span><strong>${escapeHtml(dispatchReadiness?.score)}</strong></div>
      </section>
      <h2>Route</h2>
      <table>
        <thead><tr><th>Sequence</th><th>Type</th><th>Location</th><th>Appointment</th><th>Dock</th></tr></thead>
        <tbody>
          ${
            selectedShipment?.stops.length
              ? selectedShipment.stops
                  .map(
                    (stop) =>
                      `<tr><td>${escapeHtml(stop.sequence)}</td><td>${escapeHtml(stop.type)}</td><td>${escapeHtml(
                        printableLocation(stop.location)
                      )}</td><td>${escapeHtml(shortDateTime(stop.appointmentStart))}</td><td>${escapeHtml(stop.dockDoor)}</td></tr>`
                  )
                  .join("")
              : `<tr><td colspan="5">${escapeHtml(printableLocation(selectedLoad.origin))} to ${escapeHtml(
                  printableLocation(selectedLoad.destination)
                )}</td></tr>`
          }
        </tbody>
      </table>
      <h2>Governed Readiness Evidence</h2>
      <ul>
        ${(dispatchReadiness?.evidence ?? ["No readiness review has been stored yet."]).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
      </ul>`
    );
  }

  useEffect(() => {
    let alive = true;

    async function loadOperationalContext() {
      if (!selectedLoad?.loadId) return;

      try {
        const [quotesResult, transitionsResult, marketResult, eventsResult, eligibilityResult, readinessResult] = await Promise.all([
          fetchCarrierQuotes(selectedLoad.loadId),
          fetchLoadTransitions(selectedLoad.loadId),
          fetchMarketRateAnalysis(selectedLoad.loadId, selectedBid?.bidId),
          fetchWorkflowEvents({ loadId: selectedLoad.loadId }),
          fetchCarrierEligibilityRecommendations(selectedLoad.loadId),
          fetchDispatchReadiness(selectedLoad.loadId, selectedBid?.bidId),
        ]);

        if (!alive) return;

        setCarrierQuotes(quotesResult.quotes ?? []);
        setAllowedTransitions(transitionsResult.allowedTransitions ?? []);
        setMarketAnalysis(marketResult.analysis ?? null);
        setWorkflowEvents(eventsResult.events ?? []);
        setCarrierEligibility(eligibilityResult.recommendations ?? []);
        setDispatchReadiness(readinessResult.readiness ?? null);
      } catch (err) {
        if (!alive) return;
        setActionStatus(err instanceof Error ? err.message : "Failed to load operational context");
      }
    }

    loadOperationalContext();
    return () => {
      alive = false;
    };
  }, [selectedLoad?.loadId, selectedBid?.bidId]);

  useEffect(() => {
    let alive = true;

    async function loadDocuments() {
      if (!selectedShipment?.shipmentId) {
        setShipmentDocuments([]);
        setPodReady(false);
        setDocumentPacketReady(false);
        setDocumentRequirements([]);
        return;
      }
      try {
        const result = await fetchShipmentDocuments(selectedShipment.shipmentId);
        if (!alive) return;
        setShipmentDocuments(result.documents ?? []);
        setPodReady(Boolean(result.podReady));
        setDocumentPacketReady(Boolean(result.documentPacketReady));
        setDocumentRequirements(result.requirements ?? []);
      } catch {
        if (!alive) return;
        setShipmentDocuments([]);
        setPodReady(false);
        setDocumentPacketReady(false);
        setDocumentRequirements([]);
      }
    }

    loadDocuments();
    return () => {
      alive = false;
    };
  }, [selectedShipment?.shipmentId]);

  async function handleTransition(nextState: string) {
    if (!selectedLoad) return;

    try {
      setActionStatus(`Moving load to ${nextState}...`);
      const result = await transitionLoad(selectedLoad.loadId, {
        nextState,
        actor: "operator",
        evidence: ["operator action from Transportation Command"],
      });

      setLoads((current) =>
        current.map((load) =>
          load.loadId === selectedLoad.loadId ? { ...load, status: result.load.status } : load
        )
      );
      setAllowedTransitions([]);
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus(result.warnings?.length ? result.warnings.join(" ") : `Load moved to ${nextState}.`);
      if (result.marengoDelivery) {
        setMarengoStatus(
          result.marengoDelivery.bridge?.sent
            ? `Marengo received ${result.marengoDelivery.signal?.eventId ?? "the lifecycle signal"}.`
            : result.marengoDelivery.bridge?.response?.error ?? "The lifecycle change completed, but Marengo delivery failed."
        );
      }
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Load transition failed");
    }
  }

  async function handleMarengoPublish() {
    if (!selectedLoad) return;
    try {
      setMarengoPublishing(true);
      setMarengoStatus("Publishing the selected load to Marengo...");
      const result = await publishLoadToMarengo(selectedLoad.loadId);
      setMarengoStatus(
        result.bridge?.response?.created === false
          ? "Marengo already has this load state; no duplicate was created."
          : `Marengo received ${result.signal?.eventId ?? "the operational signal"}.`
      );
    } catch (err) {
      setMarengoStatus(err instanceof Error ? err.message : "Marengo publication failed.");
    } finally {
      setMarengoPublishing(false);
    }
  }

  async function handleCreateLoad(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    try {
      setActionStatus("Creating planned load...");
      const payload = {
        customerId: loadForm.customerId,
        customerName: loadForm.customerName,
        origin: { city: loadForm.originCity, state: loadForm.originState },
        destination: { city: loadForm.destinationCity, state: loadForm.destinationState },
        mode: "FTL",
        equipmentType: "DRY_VAN",
        targetSellRate: Number(loadForm.targetSellRate),
        targetBuyRate: Number(loadForm.targetBuyRate),
        marginTarget: Number(loadForm.marginTarget),
        fuelSurcharge: Number(loadForm.fuelSurcharge),
        accessorialEstimate: Number(loadForm.accessorialEstimate),
        lumperEstimate: Number(loadForm.lumperEstimate),
        detentionRatePerHour: Number(loadForm.detentionRatePerHour),
      };
      const result = await createTransportationLoad(payload);
      await refreshTransportationData(result.load.loadId);
      setActionStatus("Load created and ready for posting.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Load creation failed");
    }
  }

  async function handleCreatePosting(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedLoad) return;

    try {
      setActionStatus("Posting selected load to board...");
      await createLoadBoardPosting({
        loadId: selectedLoad.loadId,
        board: "SIL_LOAD_BOARD",
        postedRate: Number(postingRate),
        visibility: postingVisibility,
        invitedCarrierIds:
          postingVisibility === "INVITED_CARRIERS" ? carriers.filter((carrier) => carrier.preferred).map((carrier) => carrier.carrierId) : [],
      });
      await refreshTransportationData(selectedLoad.loadId);
      setActionStatus("Load posted to the SIL load board.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Load posting failed");
    }
  }

  async function handleCreateBid(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedLoad) return;

    try {
      setActionStatus("Recording carrier bid...");
      await createLoadBoardBid({
        loadId: selectedLoad.loadId,
        carrierId: bidForm.carrierId,
        bidRate: Number(bidForm.bidRate),
        fuelSurcharge: Number(bidForm.fuelSurcharge),
        accessorialTotal: Number(bidForm.accessorialTotal),
        lumperFee: Number(bidForm.lumperFee),
        detentionEstimate: Number(bidForm.detentionEstimate),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      });
      await refreshTransportationData(selectedLoad.loadId);
      setActionStatus("Carrier bid scored and stored.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Bid creation failed");
    }
  }

  async function handleCreateCarrier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    try {
      setActionStatus("Saving carrier profile...");
      const result = await createTransportationCarrier({
        carrierName: carrierForm.carrierName,
        creditStatus: carrierForm.creditStatus,
        safetyStatus: carrierForm.safetyStatus,
        serviceScore: Number(carrierForm.serviceScore),
        onTimeRate: Number(carrierForm.onTimeRate),
      });
      setCarriers((current) => [result.carrier, ...current.filter((carrier) => carrier.carrierId !== result.carrier.carrierId)]);
      setBidForm((current) => ({ ...current, carrierId: result.carrier.carrierId }));
      setActionStatus("Carrier profile saved and selected for bidding.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Carrier creation failed");
    }
  }

  async function handleCarrierFlag(carrier: Carrier, patch: Partial<Carrier>) {
    try {
      setActionStatus("Updating carrier profile...");
      const result = await updateTransportationCarrier(carrier.carrierId, patch);
      setCarriers((current) =>
        current.map((item) => (item.carrierId === carrier.carrierId ? result.carrier : item))
      );
      setActionStatus("Carrier profile updated.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Carrier update failed");
    }
  }

  async function handleBidDecision(
    bidId: string,
    decision: "SHORTLISTED" | "AWARDED" | "REJECTED",
    options?: { overrideReadiness?: boolean }
  ) {
    try {
      if (decision === "AWARDED" && selectedLoad) {
        const readinessResult = await fetchDispatchReadiness(selectedLoad.loadId, bidId);
        const readiness = readinessResult.readiness as DispatchReadiness | undefined;
        if (readiness) setDispatchReadiness(readiness);
        if (readiness?.status === "HOLD" && !options?.overrideReadiness) {
          setActionStatus("Award held by dispatch readiness. Route readiness review before carrier commitment.");
          return;
        }
        if (readiness?.status === "HOLD" && readinessOverrideReason.trim().length < 12) {
          setActionStatus("Override requires a reason of at least 12 characters.");
          return;
        }
        if (readiness?.status === "READY_WITH_REVIEW") {
          setActionStatus("Award has readiness review conditions; Encompax routing will be attached to the decision.");
        }
      }

      setActionStatus(`${decision.replaceAll("_", " ")} carrier bid...`);
      const result = await decideLoadBoardBid(bidId, {
        decision,
        actor: "operator",
        actorRole: options?.overrideReadiness ? readinessOverrideRole : undefined,
        overrideReadiness: options?.overrideReadiness,
        overrideReason: options?.overrideReadiness ? readinessOverrideReason.trim() : undefined,
        evidence: [
          "operator decision from Transportation Command",
          ...(options?.overrideReadiness ? [`Override reason: ${readinessOverrideReason.trim()}`] : []),
        ],
      });
      if (result.marengoDelivery) {
        setMarengoStatus(
          result.marengoDelivery.bridge?.sent
            ? `Marengo received ${result.marengoDelivery.signal?.eventId ?? "the carrier-selection signal"}.`
            : result.marengoDelivery.bridge?.response?.error ?? "The carrier was selected, but Marengo delivery failed."
        );
      }
      await refreshTransportationData(selectedLoad?.loadId);
      if (options?.overrideReadiness) setReadinessOverrideReason("");
      setActionStatus(
        options?.overrideReadiness
          ? `Bid marked ${decision.toLowerCase().replaceAll("_", " ")} with governed override.`
          : `Bid marked ${decision.toLowerCase().replaceAll("_", " ")}.`
      );
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Bid decision failed");
    }
  }

  async function handleBidCommercialUpdate(
    bid: Bid,
    patch: {
      counterOfferRate?: number;
      counterOfferStatus?: string;
      status?: string;
      expiresAt?: string;
      fuelSurcharge?: number;
      accessorialTotal?: number;
      lumperFee?: number;
      detentionEstimate?: number;
    }
  ) {
    try {
      setActionStatus("Updating bid controls...");
      const result = await updateLoadBoardBidCommercials(bid.bidId, {
        ...patch,
        actor: "operator",
        evidence: ["operator brokerage control from Transportation Command"],
      });
      setBids((current) => current.map((item) => (item.bidId === bid.bidId ? result.bid : item)));
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus("Bid controls updated.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Bid controls update failed");
    }
  }

  async function handlePostingInviteUpdate(mode: "preferred" | "all" | "private") {
    if (!selectedPosting) return;

    try {
      setActionStatus("Updating posting visibility...");
      const invitedCarrierIds =
        mode === "preferred"
          ? carrierEligibility
              .filter((carrier) => ["INVITE", "INVITE_WITH_REVIEW"].includes(carrier.inviteRecommendation))
              .map((carrier) => carrier.carrierId)
          : mode === "all"
            ? carriers.map((carrier) => carrier.carrierId)
            : [];
      const visibility = mode === "private" ? "PRIVATE" : mode === "all" ? "PUBLIC" : "INVITED_CARRIERS";
      const result = await updateLoadBoardPostingVisibility(selectedPosting.postingId, {
        visibility,
        invitedCarrierIds,
        actor: "operator",
        evidence: [`Posting visibility set to ${visibility}`, `Carrier invite count: ${invitedCarrierIds.length}`],
      });
      setPostings((current) =>
        current.map((posting) => (posting.postingId === selectedPosting.postingId ? result.posting : posting))
      );
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus("Posting visibility updated.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Posting visibility update failed");
    }
  }

  async function handleCreateInvitePacket() {
    if (!selectedLoad) return;

    try {
      setActionStatus("Creating governed invite packet...");
      const result = await createCarrierInvitePacket(selectedLoad.loadId, { actor: "operator" });
      if (result.governanceSignal) {
        setSignals((current) => [result.governanceSignal, ...current]);
      }
      setWorkflowEvents((current) => [result.event, ...current]);
      setInvitePacketSummary(
        `${result.packet.invitedCarrierIds.length} carrier(s), review ${result.packet.governanceReviewRequired ? "required" : "not required"}`
      );
      setActionStatus(
        result.governanceSignal
          ? "Invite packet created and routed to Encompax."
          : "Invite packet created."
      );
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Invite packet creation failed");
    }
  }

  async function handleSendCarrierInvites() {
    if (!selectedPosting) return;

    try {
      setActionStatus("Sending carrier invite communications...");
      const carrierIds = selectedPosting.invitedCarrierIds?.length
        ? selectedPosting.invitedCarrierIds
        : carrierEligibility
            .filter((carrier) => ["INVITE", "INVITE_WITH_REVIEW"].includes(carrier.inviteRecommendation))
            .map((carrier) => carrier.carrierId);
      const result = await sendLoadBoardPostingInvites(selectedPosting.postingId, {
        carrierIds,
        channel: "PORTAL",
        actor: "operator",
        message: `Please review load ${selectedPosting.loadId} and respond with quote or tender status.`,
      });
      setPostings((current) =>
        current.map((posting) => (posting.postingId === selectedPosting.postingId ? result.posting : posting))
      );
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus(`${result.communications.length} invite communication(s) sent.`);
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Carrier invite send failed");
    }
  }

  async function handleExpireTenderWindow() {
    if (!selectedPosting) return;

    try {
      setActionStatus("Expiring tender window...");
      const result = await expireLoadBoardTenderWindow(selectedPosting.postingId, {
        actor: "operator",
        reason: "Operator closed tender response window from Transportation Command.",
      });
      setPostings((current) =>
        current.map((posting) => (posting.postingId === selectedPosting.postingId ? result.posting : posting))
      );
      setBids((current) =>
        current.map((bid) => result.expiredBids.find((expired: Bid) => expired.bidId === bid.bidId) ?? bid)
      );
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus(`Tender window expired. ${result.expiredBids.length} outstanding bid(s) closed.`);
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Tender window expiration failed");
    }
  }

  async function handleTenderResponse(bid: Bid, responseType: string) {
    try {
      setActionStatus(`Recording ${responseType.replaceAll("_", " ").toLowerCase()}...`);
      const rate =
        responseType === "COUNTER" || responseType === "COUNTER_ACCEPTED"
          ? Number(bidForm.counterOfferRate || bid.counterOfferRate || bid.totalCost || bid.bidRate)
          : undefined;
      const result = await recordLoadBoardTenderResponse(bid.bidId, {
        responseType,
        rate,
        actor: "operator",
        message:
          responseType === "REQUEST_MORE_INFO"
            ? "Carrier requested more context before commitment."
            : responseType === "INFO_PROVIDED"
              ? "Requested tender information was provided by the operator."
              : responseType === "COUNTER_ACCEPTED"
                ? "Operator accepted carrier counter for governed award review."
                : responseType === "COUNTER_REJECTED"
                  ? "Operator rejected carrier counter."
            : `Carrier tender response recorded as ${responseType}.`,
      });
      setBids((current) => current.map((item) => (item.bidId === bid.bidId ? result.bid : item)));
      setWorkflowEvents((current) => [result.event, ...current]);
      setActionStatus("Tender response recorded.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Tender response failed");
    }
  }

  async function handleCreateShipmentFromAward() {
    if (!selectedBid) return;

    try {
      setActionStatus("Creating shipment execution record from award...");
      const result = await createShipmentFromAward(selectedBid.bidId, { actor: "operator" });
      setShipments((current) => [
        result.shipment,
        ...current.filter((shipment) => shipment.shipmentId !== result.shipment.shipmentId),
      ]);
      setWorkflowEvents((current) => [result.event, ...current]);
      const calendarResult = await fetchAppointmentCalendar();
      setAppointmentCalendar(calendarResult.appointments ?? []);
      setActionStatus("Shipment execution record created.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Shipment creation failed");
    }
  }

  async function handleDispatchReadinessReview() {
    if (!selectedLoad) return;

    try {
      setActionStatus("Routing dispatch readiness review...");
      const result = await createDispatchReadinessReview(selectedLoad.loadId, {
        bidId: selectedBid?.bidId,
        actor: "operator",
        evidence: ["operator requested dispatch readiness review from Transportation Command"],
      });
      setDispatchReadiness(result.readiness ?? null);
      if (result.governanceSignal) {
        setSignals((current) => [result.governanceSignal, ...current]);
      }
      if (result.event) {
        setWorkflowEvents((current) => [result.event, ...current]);
      }
      setActionStatus(
        result.governanceSignal
          ? "Dispatch readiness routed to Encompax."
          : "Dispatch readiness checked without governed exception."
      );
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Dispatch readiness review failed");
    }
  }

  async function handleShipmentProgress(
    state: string,
    stop?: ShipmentStop,
    timestampField?: "arrivedAt" | "loadedUnloadedAt" | "departedAt",
    options?: { overrideReadiness?: boolean }
  ) {
    if (!selectedShipment) return;

    try {
      if (state === "DISPATCHED" && selectedLoad) {
        const readinessResult = await fetchDispatchReadiness(selectedLoad.loadId, selectedBid?.bidId);
        const readiness = readinessResult.readiness as DispatchReadiness | undefined;
        if (readiness) setDispatchReadiness(readiness);
        if (readiness?.status === "HOLD" && !options?.overrideReadiness) {
          setActionStatus("Dispatch held by readiness controls. Route readiness review before tender movement.");
          return;
        }
        if (readiness?.status === "HOLD" && readinessOverrideReason.trim().length < 12) {
          setActionStatus("Override requires a reason of at least 12 characters.");
          return;
        }
      }

      setActionStatus(`Updating shipment to ${state}...`);
      const stopStatus = timestampField === "departedAt" || state === "DELIVERED" ? "COMPLETED" : "ARRIVED";
      const result = await updateTransportationShipmentProgress(selectedShipment.shipmentId, {
        state,
        stopId: stop?.stopId,
        stopStatus,
        timestampField,
        actor: "operator",
        actorRole: options?.overrideReadiness ? readinessOverrideRole : undefined,
        overrideReadiness: options?.overrideReadiness,
        overrideReason: options?.overrideReadiness ? readinessOverrideReason.trim() : undefined,
        evidence: [
          `Operator updated shipment state to ${state}`,
          stop ? `Stop ${stop.sequence} ${stop.type} ${stopStatus}` : "Shipment header update",
          ...(options?.overrideReadiness ? [`Override reason: ${readinessOverrideReason.trim()}`] : []),
        ],
      });

      setShipments((current) =>
        current.map((shipment) => (shipment.shipmentId === selectedShipment.shipmentId ? result.shipment : shipment))
      );
      setWorkflowEvents((current) => [result.event, ...current]);
      if (result.governanceSignal) {
        setSignals((current) => [result.governanceSignal, ...current]);
      }
      if (result.documentGovernanceSignal) {
        setSignals((current) => [result.documentGovernanceSignal, ...current]);
      }
      if (Array.isArray(result.documentRequirements)) {
        setDocumentRequirements(result.documentRequirements);
        setDocumentPacketReady(Boolean(result.documentPacketReady));
      }
      if (result.overrideEvent) {
        setWorkflowEvents((current) => [result.overrideEvent, ...current]);
        setReadinessOverrideReason("");
      }
      if (result.marengoDelivery) {
        setMarengoStatus(
          result.marengoDelivery.bridge?.sent
            ? `Marengo received ${result.marengoDelivery.signal?.eventId ?? "the shipment signal"}.`
            : result.marengoDelivery.bridge?.response?.error ?? "Shipment progress completed, but Marengo delivery failed."
        );
      }
      setActionStatus(
        result.documentGovernanceSignal
          ? `Shipment progress recorded. Missing evidence packet requirements routed to Encompax.`
          : result.governanceSignal
          ? `Shipment progress recorded. ${result.governanceSignal.signalType} routed to Encompax.`
          : "Shipment progress recorded."
      );
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Shipment progress update failed");
    }
  }

  async function handleAppointmentSave(stop: ShipmentStop) {
    if (!selectedShipment) return;
    const draft = appointmentDrafts[stop.stopId] ?? {};
    const appointmentStart = fromDateTimeInput(draft.start || toDateTimeInput(stop.appointmentStart));
    const appointmentEnd = fromDateTimeInput(draft.end || toDateTimeInput(stop.appointmentEnd));
    if (!appointmentStart || !appointmentEnd) {
      setActionStatus("Appointment start and end are required.");
      return;
    }

    try {
      setActionStatus("Saving appointment...");
      const result = await updateShipmentStopAppointment(selectedShipment.shipmentId, stop.stopId, {
        appointmentStart,
        appointmentEnd,
        dockDoor: draft.dockDoor || stop.dockDoor,
        appointmentStatus: stop.appointmentStart ? "RESCHEDULED" : "CONFIRMED",
        actor: "operator",
        evidence: [
          "appointment scheduled from Transportation Command",
          `Stop: ${stop.sequence} ${stop.type}`,
          `Window: ${appointmentStart} to ${appointmentEnd}`,
        ],
      });
      setShipments((current) =>
        current.map((shipment) => (shipment.shipmentId === selectedShipment.shipmentId ? result.shipment : shipment))
      );
      setWorkflowEvents((current) => [result.event, ...current]);
      const calendarResult = await fetchAppointmentCalendar();
      setAppointmentCalendar(calendarResult.appointments ?? []);
      setActionStatus("Appointment saved and workflow event recorded.");
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Appointment update failed");
    }
  }

  async function handleDocumentUpload() {
    if (!selectedShipment || !documentFile) return;

    try {
      setActionStatus("Uploading shipment document...");
      const result = await uploadShipmentDocument(selectedShipment.shipmentId, documentFile, {
        documentType,
        notes: documentNotes,
        uploadedBy: "operator",
      });
      const documentsResult = await fetchShipmentDocuments(selectedShipment.shipmentId);
      setShipmentDocuments(documentsResult.documents ?? []);
      setPodReady(Boolean(documentsResult.podReady));
      setDocumentPacketReady(Boolean(documentsResult.documentPacketReady));
      setDocumentRequirements(documentsResult.requirements ?? []);
      if (result.event) setWorkflowEvents((current) => [result.event, ...current]);
      setDocumentFile(null);
      setDocumentNotes("");
      setActionStatus(`${documentType} uploaded and attached to shipment evidence packet.`);
    } catch (err) {
      setActionStatus(err instanceof Error ? err.message : "Shipment document upload failed");
    }
  }

  if (loading) {
    return <div className="empty-state">Loading transportation command...</div>;
  }

  if (error) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">Transportation API unavailable</p>
        <p className="empty-state-body">{error}</p>
      </div>
    );
  }

  return (
    <div className="transport-command">
      <section className="transport-hero">
        <div>
          <p className="transport-eyebrow">Shipment Intelligence Layer</p>
          <h2>Transportation Command</h2>
          <p>
            Follow loads from planning into posting, bid review, carrier selection,
            and governed exception routing.
          </p>
        </div>
        <div className="transport-parent-brand">
          <EncompaxMark size={34} />
          <div>
            <span>Governed by Encompax</span>
            <strong>Signals route into platform review</strong>
          </div>
        </div>
        <div className="transport-flow">
          <span>Plan</span>
          <span>Post</span>
          <span>Bid</span>
          <span>Award</span>
          <span>Move</span>
          <span>Govern</span>
        </div>
        <div className="transport-assistant-launcher">
          <div>
            <span>SIL Assistant</span>
            <strong>{selectedLoad ? `Ready for ${selectedLoad.loadId}` : "Select a load to begin"}</strong>
          </div>
          <button
            type="button"
            disabled={!selectedLoad}
            onClick={() => document.getElementById("sil-load-assistant")?.scrollIntoView({ behavior: "smooth", block: "center" })}
          >
            Open assistant workspace
          </button>
        </div>
      </section>

      <section className="transport-metrics">
        <div className="metric-card">
          <span>Active Loads</span>
          <strong>{overview?.activeLoads ?? 0}</strong>
        </div>
        <div className="metric-card">
          <span>Posted Loads</span>
          <strong>{overview?.activePostings ?? 0}</strong>
        </div>
        <div className="metric-card">
          <span>Open Bids</span>
          <strong>{overview?.openBids ?? 0}</strong>
        </div>
        <div className="metric-card">
          <span>Governance Signals</span>
          <strong>{overview?.governanceSignalCount ?? 0}</strong>
        </div>
        <div className="metric-card attention">
          <span>Loads at Risk</span>
          <strong>{overview?.loadsAtRisk ?? 0}</strong>
        </div>
      </section>

      <section className="transport-layout">
        <div className="transport-panel">
          <div className="transport-panel-header">
            <div>
              <p className="transport-eyebrow">Execution</p>
              <h3>Active Loads</h3>
            </div>
            <span>{loads.length} loads</span>
          </div>
          <form className="transport-action-form" onSubmit={handleCreateLoad}>
            <div className="transport-panel-header compact">
              <div>
                <p className="transport-eyebrow">Plan Load</p>
                <h4>Quick Intake</h4>
              </div>
              <button className="btn btn-primary btn-sm" type="submit">Create</button>
            </div>
            <div className="transport-form-grid">
              <label>
                Customer
                <input
                  value={loadForm.customerName}
                  onChange={(event) => setLoadForm((current) => ({ ...current, customerName: event.target.value }))}
                />
              </label>
              <label>
                Origin
                <input
                  value={loadForm.originState}
                  onChange={(event) => setLoadForm((current) => ({ ...current, originState: event.target.value.toUpperCase() }))}
                />
              </label>
              <label>
                Destination
                <input
                  value={loadForm.destinationState}
                  onChange={(event) =>
                    setLoadForm((current) => ({ ...current, destinationState: event.target.value.toUpperCase() }))
                  }
                />
              </label>
              <label>
                Sell
                <input
                  value={loadForm.targetSellRate}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, targetSellRate: event.target.value }))}
                />
              </label>
              <label>
                Buy
                <input
                  value={loadForm.targetBuyRate}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, targetBuyRate: event.target.value }))}
                />
              </label>
              <label>
                Margin
                <input
                  value={loadForm.marginTarget}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, marginTarget: event.target.value }))}
                />
              </label>
              <label>
                Fuel
                <input
                  value={loadForm.fuelSurcharge}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, fuelSurcharge: event.target.value }))}
                />
              </label>
              <label>
                Accessorial
                <input
                  value={loadForm.accessorialEstimate}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, accessorialEstimate: event.target.value }))}
                />
              </label>
              <label>
                Lumper
                <input
                  value={loadForm.lumperEstimate}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, lumperEstimate: event.target.value }))}
                />
              </label>
              <label>
                Detention / hr
                <input
                  value={loadForm.detentionRatePerHour}
                  inputMode="numeric"
                  onChange={(event) => setLoadForm((current) => ({ ...current, detentionRatePerHour: event.target.value }))}
                />
              </label>
            </div>
          </form>
          <div className="transport-load-list">
            {loads.map((load) => (
              <button
                key={load.loadId}
                className={`transport-load-card${selectedLoad?.loadId === load.loadId ? " active" : ""}`}
                onClick={() => setSelectedLoadId(load.loadId)}
              >
                <div>
                  <strong>{load.customerName ?? load.customerId}</strong>
                  <span>{shortLoadId(load.loadId)}</span>
                </div>
                <p>
                  {load.origin.city}, {load.origin.state} to {load.destination.city}, {load.destination.state}
                </p>
                <div className="transport-card-meta">
                  <span>{load.mode}</span>
                  <span>{load.equipmentType}</span>
                  <span>{load.status}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="transport-panel primary">
          {selectedLoad && (
            <>
              <div className="transport-panel-header">
                <div>
                  <p className="transport-eyebrow">Load Board Review</p>
                  <h3>{selectedLoad.customerName ?? "Selected Load"}</h3>
                </div>
                <span>{selectedLoad.status}</span>
              </div>

              <div className="load-detail-grid">
                <div>
                  <span>Lane</span>
                  <strong>
                    {selectedLoad.origin.state} to {selectedLoad.destination.state}
                  </strong>
                </div>
                <div>
                  <span>Sell Rate</span>
                  <strong>{money(selectedLoad.targetSellRate)}</strong>
                </div>
                <div>
                  <span>Target Buy</span>
                  <strong>{money(selectedLoad.targetBuyRate)}</strong>
                </div>
                <div>
                  <span>Margin Target</span>
                  <strong>{money(selectedLoad.marginTarget)}</strong>
                </div>
                <div>
                  <span>Recoverables</span>
                  <strong>
                    {money((selectedLoad.fuelSurcharge ?? 0) + (selectedLoad.accessorialEstimate ?? 0) + (selectedLoad.lumperEstimate ?? 0))}
                  </strong>
                </div>
                <div>
                  <span>Posting</span>
                  <strong>{selectedPosting ? `${selectedPosting.status} / ${selectedPosting.visibility ?? "INVITED"}` : "Not posted"}</strong>
                </div>
              </div>

              <SilLoadAssistant
                loadId={selectedLoad.loadId}
                currentState={selectedLoad.status}
                allowedTransitions={allowedTransitions}
                onExecuted={() => refreshTransportationData(selectedLoad.loadId)}
              />

              <div className="transport-inline-actions">
                <form className="transport-inline-form" onSubmit={handleCreatePosting}>
                  <label>
                    Board rate
                    <input
                      value={postingRate}
                      inputMode="numeric"
                      onChange={(event) => setPostingRate(event.target.value)}
                    />
                  </label>
                  <label>
                    Visibility
                    <select value={postingVisibility} onChange={(event) => setPostingVisibility(event.target.value)}>
                      <option value="INVITED_CARRIERS">Invited</option>
                      <option value="PRIVATE">Private</option>
                      <option value="PUBLIC">Public</option>
                    </select>
                  </label>
                  <button className="btn btn-primary btn-sm" type="submit">
                    Post Load
                  </button>
                </form>
                <form className="transport-inline-form" onSubmit={handleCreateBid}>
                  <label>
                    Carrier
                    <select
                      value={bidForm.carrierId}
                      onChange={(event) => setBidForm((current) => ({ ...current, carrierId: event.target.value }))}
                    >
                      {carriers.map((carrier) => (
                        <option key={carrier.carrierId} value={carrier.carrierId}>
                          {carrier.carrierName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Bid
                    <input
                      value={bidForm.bidRate}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, bidRate: event.target.value }))}
                    />
                  </label>
                  <label>
                    Fuel
                    <input
                      value={bidForm.fuelSurcharge}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, fuelSurcharge: event.target.value }))}
                    />
                  </label>
                  <label>
                    Accessorial
                    <input
                      value={bidForm.accessorialTotal}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, accessorialTotal: event.target.value }))}
                    />
                  </label>
                  <label>
                    Lumper
                    <input
                      value={bidForm.lumperFee}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, lumperFee: event.target.value }))}
                    />
                  </label>
                  <label>
                    Detention
                    <input
                      value={bidForm.detentionEstimate}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, detentionEstimate: event.target.value }))}
                    />
                  </label>
                  <label>
                    Counter
                    <input
                      value={bidForm.counterOfferRate}
                      inputMode="numeric"
                      onChange={(event) => setBidForm((current) => ({ ...current, counterOfferRate: event.target.value }))}
                    />
                  </label>
                  <button className="btn btn-secondary btn-sm" type="submit">
                    Score Bid
                  </button>
                </form>
              </div>

              {selectedPosting && (
                <div className="posting-visibility-panel">
                  <div>
                    <p className="transport-eyebrow">Posting Visibility</p>
                    <h4>{selectedPosting.visibility ?? "INVITED_CARRIERS"}</h4>
                    <span>{selectedPosting.invitedCarrierIds?.length ?? 0} invited carrier(s)</span>
                  </div>
                  <div className="transport-row-actions">
                    <button className="btn btn-secondary btn-xs" type="button" onClick={() => handlePostingInviteUpdate("preferred")}>
                      Invite Preferred
                    </button>
                    <button className="btn btn-secondary btn-xs" type="button" onClick={() => handlePostingInviteUpdate("all")}>
                      Open Public
                    </button>
                    <button className="btn btn-secondary btn-xs" type="button" onClick={() => handlePostingInviteUpdate("private")}>
                      Make Private
                    </button>
                    <button className="btn btn-primary btn-xs" type="button" onClick={handleSendCarrierInvites}>
                      Send Invites
                    </button>
                    <button className="btn btn-danger btn-xs" type="button" onClick={handleExpireTenderWindow}>
                      Expire Window
                    </button>
                  </div>
                </div>
              )}

              <div className="carrier-eligibility-panel">
                <div className="transport-panel-header compact">
                  <div>
                    <p className="transport-eyebrow">Carrier Eligibility</p>
                    <h4>Recommended Invite List</h4>
                  </div>
                  <div className="transport-row-actions">
                    <span>{carrierEligibility.filter((carrier) => carrier.inviteRecommendation === "INVITE").length} ready</span>
                    <button className="btn btn-primary btn-xs" type="button" onClick={handleCreateInvitePacket}>
                      Review Packet
                    </button>
                  </div>
                </div>
                {invitePacketSummary && <p className="ops-note">Latest packet: {invitePacketSummary}</p>}
                {selectedPosting?.inviteCommunications?.length ? (
                  <p className="ops-note">
                    Latest invite: {selectedPosting.inviteCommunications.at(-1)?.status} via{" "}
                    {selectedPosting.inviteCommunications.at(-1)?.channel} to{" "}
                    {selectedPosting.inviteCommunications.at(-1)?.carrierId.replace("carrier-", "")}
                  </p>
                ) : null}
                <div className="carrier-eligibility-list">
                  {carrierEligibility.slice(0, 4).map((carrier) => (
                    <article key={carrier.carrierId} className="carrier-eligibility-card">
                      <div>
                        <strong>{carrier.carrierName}</strong>
                        <span>{carrier.inviteRecommendation.replaceAll("_", " ")}</span>
                      </div>
                      <div className="transport-card-meta">
                        <span>Score {carrier.eligibilityScore}</span>
                        {carrier.preferred && <span>Preferred</span>}
                        {carrier.governanceReviewRequired && <span>Review</span>}
                        {carrier.blocked && <span>Blocked</span>}
                      </div>
                      <small>{carrier.evidence[0]}</small>
                    </article>
                  ))}
                  {carrierEligibility.length === 0 && <p className="ops-note">No carrier eligibility recommendations available.</p>}
                </div>
              </div>

              <div className="tender-packet-panel">
                <div className="transport-panel-header compact">
                  <div>
                    <p className="transport-eyebrow">Tender Packet</p>
                    <h4>Invite and response trail</h4>
                  </div>
                  <span>{postingExpired ? "Expired" : `${tenderResponseCount} response(s)`}</span>
                </div>
                <div className="tender-packet-grid">
                  <div>
                    <span>Invite Count</span>
                    <strong>{selectedPosting?.inviteCommunications?.length ?? 0}</strong>
                    <small>{latestInvite ? `${latestInvite.status} via ${latestInvite.channel}` : "No invite communications sent"}</small>
                  </div>
                  <div>
                    <span>Latest Invite</span>
                    <strong>{latestInvite?.carrierId.replace("carrier-", "") ?? "--"}</strong>
                    <small>{shortDateTime(latestInvite?.sentAt ?? selectedPosting?.invitedAt)}</small>
                  </div>
                  <div>
                    <span>Response Count</span>
                    <strong>{tenderResponseCount}</strong>
                    <small>
                      {latestTenderResponse
                        ? `${latestTenderResponse.responseType.replaceAll("_", " ")} from ${latestTenderResponse.carrierId.replace("carrier-", "")}`
                        : "Awaiting carrier response"}
                    </small>
                  </div>
                  <div>
                    <span>Posting Window</span>
                    <strong>{postingExpired ? "Expired" : selectedPosting?.expiresAt ? "Open" : "No expiry"}</strong>
                    <small>{selectedPosting?.expiresAt ? `Until ${shortDateTime(selectedPosting.expiresAt)}` : "Set an expiration before open bidding"}</small>
                  </div>
                </div>
                <div className="tender-response-list">
                  {selectedBids.flatMap((bid) =>
                    (bid.tenderResponses ?? []).slice(-2).map((response) => (
                      <article key={response.responseId}>
                        <div>
                          <strong>{bid.carrierId.replace("carrier-", "")}</strong>
                          <span>{response.responseType.replaceAll("_", " ")}</span>
                        </div>
                        <p>{response.message ?? "Carrier response recorded."}</p>
                        <small>
                          {response.status} / {shortDateTime(response.respondedAt)}
                          {response.rate ? ` / ${money(response.rate)}` : ""}
                        </small>
                      </article>
                    ))
                  )}
                  {tenderResponseCount === 0 && <p className="ops-note">Tender responses will appear here as carriers accept, decline, counter, or request more information.</p>}
                </div>
              </div>

              <div className="carrier-tender-board">
                <div className="transport-panel-header compact">
                  <div>
                    <p className="transport-eyebrow">Carrier Tender Board</p>
                    <h4>Invite status by carrier</h4>
                  </div>
                  <span>{carrierTenderRows.filter((row) => row.dueExpired && !row.response).length} overdue</span>
                </div>
                <div className="carrier-tender-list">
                  {carrierTenderRows.map((row) => (
                    <article key={row.carrierId} className={row.dueExpired && !row.response ? "attention" : ""}>
                      <div>
                        <strong>{row.carrierName}</strong>
                        <span>{row.responseState}</span>
                      </div>
                      <div className="transport-card-meta">
                        <span>{row.eligibility?.inviteRecommendation?.replaceAll("_", " ") ?? "Eligibility not scored"}</span>
                        {row.bid && <span>{money(row.bid.totalCost ?? row.bid.bidRate)}</span>}
                        {row.eligibility?.governanceReviewRequired && <span>Review</span>}
                      </div>
                      <small>
                        Invite: {shortDateTime(row.invite?.sentAt)} / Due: {shortDateTime(row.dueAt)}
                      </small>
                      {row.response && (
                        <small>
                          Response: {shortDateTime(row.response.respondedAt)}
                          {row.response.rate ? ` / ${money(row.response.rate)}` : ""}
                        </small>
                      )}
                    </article>
                  ))}
                  {carrierTenderRows.length === 0 && <p className="ops-note">Select invite carriers or record bids to build the tender board.</p>}
                </div>
              </div>

              <div className="transport-table-wrap">
                <table className="transport-table">
                  <thead>
                    <tr>
                      <th>Carrier</th>
                      <th>Bid</th>
                      <th>Total</th>
                      <th>Counter</th>
                      <th>Score</th>
                      <th>Trust</th>
                      <th>Recommendation</th>
                      <th>Governed</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedBids.map((bid) => (
                      <tr key={bid.bidId}>
                        <td>{bid.carrierId.replace("carrier-", "")}</td>
                        <td>{money(bid.bidRate)}</td>
                        <td>{money(bid.totalCost ?? bid.bidRate + (bid.fuelSurcharge ?? 0) + (bid.accessorialTotal ?? 0) + (bid.lumperFee ?? 0) + (bid.detentionEstimate ?? 0))}</td>
                        <td>
                          {bid.counterOfferRate ? money(bid.counterOfferRate) : bid.counterOfferStatus ?? "--"}
                        </td>
                        <td>{bid.score?.score ?? "--"}</td>
                        <td>{bid.score?.factors?.carrierTrust ? Math.round(bid.score.factors.carrierTrust) : "--"}</td>
                        <td>{bid.score?.recommendedAction ?? bid.status}</td>
                        <td>{bid.score?.governanceSignalRequired ? "Required" : "No"}</td>
                        <td>
                          <div className="transport-row-actions">
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() =>
                                handleBidCommercialUpdate(bid, {
                                  counterOfferRate: Number(bidForm.counterOfferRate),
                                  counterOfferStatus: "PENDING",
                                  fuelSurcharge: Number(bidForm.fuelSurcharge),
                                  accessorialTotal: Number(bidForm.accessorialTotal),
                                  lumperFee: Number(bidForm.lumperFee),
                                  detentionEstimate: Number(bidForm.detentionEstimate),
                                })
                              }
                            >
                              Counter
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() =>
                                handleBidCommercialUpdate(bid, {
                                  status: "EXPIRED",
                                  expiresAt: new Date().toISOString(),
                                })
                              }
                            >
                              Expire
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() => handleBidDecision(bid.bidId, "SHORTLISTED")}
                            >
                              Shortlist
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() => handleTenderResponse(bid, "ACCEPT_TENDER")}
                            >
                              Accept
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() => handleTenderResponse(bid, "DECLINE_TENDER")}
                            >
                              Decline
                            </button>
                            <button
                              className="btn btn-secondary btn-xs"
                              type="button"
                              onClick={() => handleTenderResponse(bid, "REQUEST_MORE_INFO")}
                            >
                              Info
                            </button>
                            {bid.tenderResponses?.at(-1)?.responseType === "REQUEST_MORE_INFO" && (
                              <button
                                className="btn btn-secondary btn-xs"
                                type="button"
                                onClick={() => handleTenderResponse(bid, "INFO_PROVIDED")}
                              >
                                Resolve Info
                              </button>
                            )}
                            {bid.tenderResponses?.at(-1)?.responseType === "COUNTER" && (
                              <>
                                <button
                                  className="btn btn-secondary btn-xs"
                                  type="button"
                                  onClick={() => handleTenderResponse(bid, "COUNTER_ACCEPTED")}
                                >
                                  Accept Counter
                                </button>
                                <button
                                  className="btn btn-danger btn-xs"
                                  type="button"
                                  onClick={() => handleTenderResponse(bid, "COUNTER_REJECTED")}
                                >
                                  Reject Counter
                                </button>
                              </>
                            )}
                            <button
                              className="btn btn-primary btn-xs"
                              type="button"
                              onClick={() => handleBidDecision(bid.bidId, "AWARDED")}
                              disabled={dispatchReadiness?.bidId === bid.bidId && dispatchReadiness.status === "HOLD"}
                              title={
                                dispatchReadiness?.bidId === bid.bidId && dispatchReadiness.status === "HOLD"
                                  ? "Dispatch readiness is HOLD. Route readiness review first."
                                  : undefined
                              }
                            >
                              Award
                            </button>
                            <button
                              className="btn btn-danger btn-xs"
                              type="button"
                              onClick={() => handleBidDecision(bid.bidId, "REJECTED")}
                            >
                              Reject
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {selectedBids.length === 0 && (
                      <tr>
                        <td colSpan={9}>No bids recorded for this load.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {selectedBid?.score && (
                <div className="carrier-decision-panel">
                  <div>
                    <p className="transport-eyebrow">Carrier Decision Evidence</p>
                    <h4>{selectedBid.score.carrierDecisionSummary ?? "Carrier bid scored for governed routing."}</h4>
                  </div>
                  <div className="score-factor-grid">
                    <div>
                      <span>Trust</span>
                      <strong>{Math.round(selectedBid.score.factors?.carrierTrust ?? 0)}</strong>
                    </div>
                    <div>
                      <span>Reliability</span>
                      <strong>{Math.round(selectedBid.score.factors?.carrierReliability ?? 0)}</strong>
                    </div>
                    <div>
                      <span>Rate Fit</span>
                      <strong>{Math.round(selectedBid.score.factors?.rateFit ?? 0)}</strong>
                    </div>
                    <div>
                      <span>Margin Fit</span>
                      <strong>{Math.round(selectedBid.score.factors?.marginFit ?? 0)}</strong>
                    </div>
                  </div>
                  <div className="governance-reason-list">
                    {(selectedBid.score.governanceReasons?.length
                      ? selectedBid.score.governanceReasons
                      : selectedBid.score.riskFlags ?? []
                    ).slice(0, 5).map((reason) => (
                      <span key={reason}>{reason}</span>
                    ))}
                  </div>
                  {selectedBid.tenderResponses?.length ? (
                    <div className="governance-reason-list">
                      {selectedBid.tenderResponses.slice(-3).map((response) => (
                        <span key={response.responseId}>
                          {response.responseType.replaceAll("_", " ")} / {response.status}
                          {response.rate ? ` / ${money(response.rate)}` : ""}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              <div className="transport-ops-grid">
                <div className={`ops-card dispatch-readiness-card readiness-${(dispatchReadiness?.status ?? "unknown").toLowerCase()}`}>
                  <div className="ops-card-header">
                    <span>Dispatch Readiness</span>
                    <strong>{dispatchReadiness?.status?.replaceAll("_", " ") ?? "--"}</strong>
                  </div>
                  <div className="readiness-score-row">
                    <div>
                      <span>Go/No-Go Score</span>
                      <strong>{dispatchReadiness?.score ?? "--"}</strong>
                    </div>
                    <div>
                      <span>Carrier</span>
                      <strong>{dispatchReadiness?.carrierId?.replace("carrier-", "") ?? selectedBid?.carrierId.replace("carrier-", "") ?? "--"}</strong>
                    </div>
                  </div>
                  <div className="governance-reason-list">
                    {(dispatchReadiness?.blockingReasons.length
                      ? dispatchReadiness.blockingReasons
                      : dispatchReadiness?.reviewReasons ?? []
                    ).slice(0, 4).map((reason) => (
                      <span key={reason}>{reason}</span>
                    ))}
                    {dispatchReadiness && dispatchReadiness.blockingReasons.length === 0 && dispatchReadiness.reviewReasons.length === 0 && (
                      <span>Carrier, posting, bid, and shipment evidence are clean.</span>
                    )}
                  </div>
                  <div className="ops-action-row">
                    <button
                      className="btn btn-primary btn-sm"
                      type="button"
                      onClick={handleDispatchReadinessReview}
                    >
                      Route Readiness Review
                    </button>
                  </div>
                  {dispatchReadiness?.status === "HOLD" && (
                    <div className="readiness-override-box">
                      <div className="transport-panel-header compact">
                        <div>
                          <p className="transport-eyebrow">Authorized Exception</p>
                          <h4>Override With Reason</h4>
                        </div>
                      </div>
                      <div className="transport-form-grid">
                        <label>
                          Role
                          <select
                            value={readinessOverrideRole}
                            onChange={(event) => setReadinessOverrideRole(event.target.value)}
                          >
                            <option value="OPERATIONS_MANAGER">Operations Manager</option>
                            <option value="ENTERPRISE_OPERATOR">Enterprise Operator</option>
                            <option value="ADMIN">Admin</option>
                          </select>
                        </label>
                        <label className="override-reason-field">
                          Reason
                          <textarea
                            rows={3}
                            value={readinessOverrideReason}
                            placeholder="Explain why this hold can be overridden."
                            onChange={(event) => setReadinessOverrideReason(event.target.value)}
                          />
                        </label>
                      </div>
                      <div className="ops-action-row">
                        {selectedBid && (
                          <button
                            className="btn btn-warning btn-sm"
                            type="button"
                            onClick={() => handleBidDecision(selectedBid.bidId, "AWARDED", { overrideReadiness: true })}
                            disabled={readinessOverrideReason.trim().length < 12}
                          >
                            Override Award
                          </button>
                        )}
                        {selectedShipment && (
                          <button
                            className="btn btn-warning btn-sm"
                            type="button"
                            onClick={() => handleShipmentProgress("DISPATCHED", undefined, undefined, { overrideReadiness: true })}
                            disabled={readinessOverrideReason.trim().length < 12}
                          >
                            Override Dispatch
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {dispatchReadiness?.evidence?.[0] && <p className="ops-note">{dispatchReadiness.evidence[0]}</p>}
                </div>

                <div className="ops-card">
                  <div className="ops-card-header">
                    <span>Lifecycle</span>
                    <strong>{selectedLoad.status}</strong>
                  </div>
                  <div className="ops-action-row">
                    {allowedTransitions.map((state) => (
                      <button key={state} className="btn btn-secondary btn-sm" onClick={() => handleTransition(state)}>
                        {state.replaceAll("_", " ")}
                      </button>
                    ))}
                    {allowedTransitions.length === 0 && <small>No transitions available.</small>}
                  </div>
                  {actionStatus && <p className="ops-note">{actionStatus}</p>}
                </div>

                <div className="ops-card">
                  <div className="ops-card-header">
                    <span>Marengo Planning Signal</span>
                    <strong>Cross-module</strong>
                  </div>
                  <p className="ops-note">Publish the selected load state into the organization-scoped Marengo planning stream.</p>
                  <div className="ops-action-row">
                    <button
                      className="btn btn-primary btn-sm"
                      type="button"
                      onClick={handleMarengoPublish}
                      disabled={marengoPublishing}
                    >
                      {marengoPublishing ? "Publishing..." : "Send to Marengo"}
                    </button>
                  </div>
                  {marengoStatus && <p className="ops-note" role="status">{marengoStatus}</p>}
                </div>

                <div className="ops-card">
                  <div className="ops-card-header">
                    <span>Market Pressure</span>
                    <strong>{marketAnalysis?.pressureLevel ?? "--"}</strong>
                  </div>
                  <div className="ops-metrics">
                    <span>Median {money(marketAnalysis?.marketMedianRate)}</span>
                    <span>Bid {money(marketAnalysis?.bidRate)}</span>
                    <span>{marginText(marketAnalysis)}</span>
                    <span>Variance {marketAnalysis?.rateVariancePercent ?? "--"}%</span>
                    {bandText(marketAnalysis) && <span>{bandText(marketAnalysis)}</span>}
                  </div>
                </div>

                <div className="ops-card shipment-execution-card">
                  <div className="ops-card-header">
                    <span>Shipment Execution</span>
                    <strong>{selectedShipment?.state ?? "Not booked"}</strong>
                  </div>
                  {selectedShipment ? (
                    <>
                      <div className="shipment-stop-list">
                        {selectedShipment.stops.map((stop) => (
                          <div key={stop.stopId} className="shipment-stop-row">
                            <div>
                              <strong>
                                {stop.sequence}. {stop.type}
                              </strong>
                              <span>
                                {stop.location.facilityName ? `${stop.location.facilityName}, ` : ""}
                                {stop.location.city}, {stop.location.state}
                              </span>
                              <small>
                                {stop.status} / {stop.appointmentStatus ?? "APPOINTMENT_OPEN"}
                              </small>
                              <small>
                                {stop.appointmentStart ? new Date(stop.appointmentStart).toLocaleString() : "No appointment"}{" "}
                                {stop.dockDoor ? `/ Dock ${stop.dockDoor}` : ""}
                              </small>
                              <div className="appointment-grid">
                                <input
                                  type="datetime-local"
                                  aria-label={`${stop.type} appointment start`}
                                  value={appointmentDrafts[stop.stopId]?.start ?? toDateTimeInput(stop.appointmentStart)}
                                  onChange={(event) =>
                                    setAppointmentDrafts((current) => ({
                                      ...current,
                                      [stop.stopId]: {
                                        start: event.target.value,
                                        end: current[stop.stopId]?.end ?? toDateTimeInput(stop.appointmentEnd),
                                        dockDoor: current[stop.stopId]?.dockDoor ?? stop.dockDoor ?? "",
                                      },
                                    }))
                                  }
                                />
                                <input
                                  type="datetime-local"
                                  aria-label={`${stop.type} appointment end`}
                                  value={appointmentDrafts[stop.stopId]?.end ?? toDateTimeInput(stop.appointmentEnd)}
                                  onChange={(event) =>
                                    setAppointmentDrafts((current) => ({
                                      ...current,
                                      [stop.stopId]: {
                                        start: current[stop.stopId]?.start ?? toDateTimeInput(stop.appointmentStart),
                                        end: event.target.value,
                                        dockDoor: current[stop.stopId]?.dockDoor ?? stop.dockDoor ?? "",
                                      },
                                    }))
                                  }
                                />
                                <input
                                  aria-label={`${stop.type} dock door`}
                                  placeholder="Dock"
                                  value={appointmentDrafts[stop.stopId]?.dockDoor ?? stop.dockDoor ?? ""}
                                  onChange={(event) =>
                                    setAppointmentDrafts((current) => ({
                                      ...current,
                                      [stop.stopId]: {
                                        start: current[stop.stopId]?.start ?? toDateTimeInput(stop.appointmentStart),
                                        end: current[stop.stopId]?.end ?? toDateTimeInput(stop.appointmentEnd),
                                        dockDoor: event.target.value,
                                      },
                                    }))
                                  }
                                />
                              </div>
                            </div>
                            <div className="transport-row-actions">
                              <button className="btn btn-secondary btn-xs" type="button" onClick={() => handleAppointmentSave(stop)}>
                                Schedule
                              </button>
                              <button
                                className="btn btn-secondary btn-xs"
                                type="button"
                                onClick={() =>
                                  handleShipmentProgress(stop.type === "PICKUP" ? "AT_PICKUP" : "AT_DELIVERY", stop, "arrivedAt")
                                }
                              >
                                Arrive
                              </button>
                              <button
                                className="btn btn-primary btn-xs"
                                type="button"
                                onClick={() =>
                                  handleShipmentProgress(stop.type === "PICKUP" ? "IN_TRANSIT" : "DELIVERED", stop, "departedAt")
                                }
                              >
                                Complete
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="ops-action-row">
                        <button
                          className="btn btn-secondary btn-sm"
                          type="button"
                          onClick={() => handleShipmentProgress("DISPATCHED")}
                          disabled={selectedBidReadinessIsHold}
                          title={selectedBidReadinessIsHold ? "Dispatch readiness is HOLD. Route readiness review first." : undefined}
                        >
                          Dispatch
                        </button>
                        <button className="btn btn-danger btn-sm" type="button" onClick={() => handleShipmentProgress("EXCEPTION")}>
                          Exception
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="ops-note">Award a carrier or create a shipment to begin execution tracking.</p>
                      {selectedBid?.status === "AWARDED" && (
                        <div className="ops-action-row">
                          <button className="btn btn-primary btn-sm" type="button" onClick={handleCreateShipmentFromAward}>
                            Create Shipment
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="ops-card appointment-calendar-card">
                  <div className="ops-card-header">
                    <span>Dock Calendar</span>
                    <strong>{selectedAppointments.length}</strong>
                  </div>
                  <div className="appointment-calendar-list">
                    {selectedAppointments.map((appointment) => (
                      <div key={`${appointment.shipmentId}-${appointment.stopId}`} className="appointment-calendar-row">
                        <div>
                          <strong>
                            {appointment.sequence}. {appointment.type}
                          </strong>
                          <span>
                            {appointment.facilityName ? `${appointment.facilityName}, ` : ""}
                            {appointment.city}, {appointment.state}
                          </span>
                        </div>
                        <div>
                          <strong>{appointment.appointmentStatus}</strong>
                          <span>
                            {appointment.appointmentStart
                              ? new Date(appointment.appointmentStart).toLocaleString()
                              : "Unscheduled"}
                          </span>
                          <small>{appointment.dockDoor ? `Dock ${appointment.dockDoor}` : "Dock pending"}</small>
                        </div>
                      </div>
                    ))}
                    {selectedAppointments.length === 0 && <p className="ops-note">No dock appointments found for this load.</p>}
                  </div>
                </div>

                <div className="ops-card document-packet-card">
                  <div className="ops-card-header">
                    <span>Evidence Packet</span>
                    <strong>{documentPacketReady ? "Ready" : podReady ? "POD Ready" : "Open"}</strong>
                  </div>
                  {selectedShipment ? (
                    <>
                      <div className="document-print-actions">
                        <button className="btn btn-secondary btn-sm" type="button" onClick={handlePrintBol}>
                          Print BOL
                        </button>
                        <button className="btn btn-secondary btn-sm" type="button" onClick={handlePrintManifest}>
                          Print Manifest
                        </button>
                        <button className="btn btn-secondary btn-sm" type="button" onClick={handlePrintDispatchPacket}>
                          Dispatch Packet
                        </button>
                      </div>
                      <div className="document-requirement-list">
                        {documentRequirements.map((requirement) => (
                          <div
                            key={requirement.documentType}
                            className={`document-requirement ${requirement.status.toLowerCase().replace(/_/g, "-")}`}
                          >
                            <div>
                              <strong>{requirement.label}</strong>
                              <span>{requirement.evidence}</span>
                            </div>
                            <em>{requirement.status.replace(/_/g, " ")}</em>
                          </div>
                        ))}
                        {documentRequirements.length === 0 && (
                          <p className="ops-note">Document requirements load with the shipment evidence packet.</p>
                        )}
                      </div>
                      <div className="document-upload-grid">
                        <select value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
                          <option value="POD">POD</option>
                          <option value="BOL">BOL</option>
                          <option value="RATE_CONFIRMATION">Rate Confirmation</option>
                          <option value="LUMPER_RECEIPT">Lumper Receipt</option>
                          <option value="DETENTION_EVIDENCE">Detention Evidence</option>
                          <option value="CUSTOMER_APPROVAL">Customer Approval</option>
                          <option value="OTHER">Other</option>
                        </select>
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx,.xls,.doc,.docx"
                          onChange={(event) => setDocumentFile(event.target.files?.[0] ?? null)}
                        />
                        <input
                          placeholder="Notes"
                          value={documentNotes}
                          onChange={(event) => setDocumentNotes(event.target.value)}
                        />
                        <button className="btn btn-primary btn-sm" type="button" disabled={!documentFile} onClick={handleDocumentUpload}>
                          Attach
                        </button>
                      </div>
                      <div className="document-list">
                        {shipmentDocuments.map((document) => (
                          <div key={document.documentId} className="document-row">
                            <div>
                              <strong>{document.documentType}</strong>
                              <span>{document.originalName}</span>
                            </div>
                            <div>
                              <strong>{document.status}</strong>
                              <span>{new Date(document.uploadedAt).toLocaleString()}</span>
                            </div>
                          </div>
                        ))}
                        {shipmentDocuments.length === 0 && <p className="ops-note">No shipment documents attached yet.</p>}
                      </div>
                    </>
                  ) : (
                    <p className="ops-note">Shipment documents become available after shipment creation.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      <section className="transport-layout lower">
        <div className="transport-panel">
          <div className="transport-panel-header">
            <div>
              <p className="transport-eyebrow">Carrier Provider</p>
              <h3>Quote Options</h3>
            </div>
          </div>
          <div className="lane-list">
            {carrierQuotes.map((quote) => (
              <div key={quote.quoteId} className="lane-row">
                <div>
                  <strong>{quote.carrierName}</strong>
                  <span>{quote.provider} / {quote.serviceLevel}</span>
                </div>
                <div>
                  <strong>{money(quote.rate)}</strong>
                  <span>{Math.round(quote.confidenceScore * 100)}% confidence</span>
                </div>
              </div>
            ))}
            {carrierQuotes.length === 0 &&
              lanes.map((lane) => (
                <div key={lane.laneId} className="lane-row">
                  <div>
                    <strong>
                      {lane.originRegion} to {lane.destinationRegion}
                    </strong>
                    <span>
                      {lane.mode} / {lane.equipmentType}
                    </span>
                  </div>
                  <div>
                    <strong>{money(lane.marketRateMedian)}</strong>
                    <span>{Math.round((lane.onTimeRate ?? 0) * 100)}% on time</span>
                  </div>
                </div>
              ))}
          </div>
        </div>

        <div className="transport-panel">
          <div className="transport-panel-header">
            <div>
              <p className="transport-eyebrow">Encompax Routing</p>
              <h3>Governance Signals</h3>
            </div>
          </div>
          <div className="signal-list">
            {signals.map((signal) => (
              <article key={`${signal.signalType}-${signal.description}`} className="signal-card">
                <div>
                  <strong>{signal.signalType}</strong>
                  <span>{signal.severity}</span>
                </div>
                <p>{signal.description}</p>
                <small>{signal.recommendedActions[0]?.description}</small>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="transport-panel">
        <div className="transport-panel-header">
          <div>
            <p className="transport-eyebrow">Brokerage Network</p>
            <h3>Carrier Profiles</h3>
          </div>
          <span>{carriers.length} carriers</span>
        </div>
        <form className="transport-inline-actions carrier-management" onSubmit={handleCreateCarrier}>
          <label>
            Carrier Name
            <input
              value={carrierForm.carrierName}
              onChange={(event) => setCarrierForm((current) => ({ ...current, carrierName: event.target.value }))}
            />
          </label>
          <label>
            Credit
            <select
              value={carrierForm.creditStatus}
              onChange={(event) => setCarrierForm((current) => ({ ...current, creditStatus: event.target.value }))}
            >
              <option value="APPROVED">Approved</option>
              <option value="REVIEW">Review</option>
              <option value="BLOCKED">Blocked</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </label>
          <label>
            Safety
            <select
              value={carrierForm.safetyStatus}
              onChange={(event) => setCarrierForm((current) => ({ ...current, safetyStatus: event.target.value }))}
            >
              <option value="CLEAR">Clear</option>
              <option value="REVIEW">Review</option>
              <option value="BLOCKED">Blocked</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </label>
          <label>
            Service
            <input
              value={carrierForm.serviceScore}
              inputMode="decimal"
              onChange={(event) => setCarrierForm((current) => ({ ...current, serviceScore: event.target.value }))}
            />
          </label>
          <button className="btn btn-primary btn-sm" type="submit">
            Add Carrier
          </button>
        </form>
        <div className="carrier-profile-grid">
          {carriers.slice(0, 8).map((carrier) => (
            <article key={carrier.carrierId} className="carrier-profile-card">
              <div>
                <strong>{carrier.carrierName}</strong>
                <span>{carrier.carrierId}</span>
              </div>
              <div className="transport-card-meta">
                <span>{carrier.creditStatus ?? "UNKNOWN"}</span>
                <span>{carrier.safetyStatus ?? "UNKNOWN"}</span>
                <span>{Math.round((carrier.onTimeRate ?? 0) * 100)}% on time</span>
              </div>
              <div className="transport-row-actions">
                <button
                  className="btn btn-secondary btn-xs"
                  type="button"
                  onClick={() => handleCarrierFlag(carrier, { preferred: !carrier.preferred })}
                >
                  {carrier.preferred ? "Preferred" : "Prefer"}
                </button>
                <button
                  className="btn btn-danger btn-xs"
                  type="button"
                  onClick={() => handleCarrierFlag(carrier, { blocked: !carrier.blocked })}
                >
                  {carrier.blocked ? "Unblock" : "Block"}
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="transport-panel">
        <div className="transport-panel-header">
          <div>
            <p className="transport-eyebrow">Workflow Evidence</p>
            <h3>Operational Event Trail</h3>
          </div>
          <span>{workflowEvents.length} events</span>
        </div>
        <div className="workflow-event-list">
          {workflowEvents.slice(0, 6).map((event) => (
            <article key={event.eventId} className="workflow-event">
              <div>
                <strong>{event.eventType.replaceAll("_", " ")}</strong>
                <span>{new Date(event.occurredAt).toLocaleString()}</span>
              </div>
              <p>{event.summary}</p>
              {event.evidence?.[0] && <small>{event.evidence[0]}</small>}
            </article>
          ))}
          {workflowEvents.length === 0 && <p className="ops-note">No workflow events recorded for this load.</p>}
        </div>
      </section>
    </div>
  );
};

export default TransportationCommandPanel;
