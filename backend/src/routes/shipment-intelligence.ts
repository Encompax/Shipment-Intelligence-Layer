import { Express, Request, Response, Router } from "express";
import * as fileUpload from "express-fileupload";
import fs from "fs";
import path from "path";
import { config } from "../lib/config";
import {
  buildDispatchReadiness,
  buildCarrierEligibilityRecommendations,
  buildGovernanceSignalFromMatch,
  buildLoadRecommendations,
  scoreBidMatch,
} from "../services/shipmentIntelligence/matchingEngine";
import {
  getAllowedLoadTransitions,
  transitionLoadState,
} from "../services/shipmentIntelligence/loadLifecycleService";
import {
  requestCarrierQuotes,
  requestTrackingUpdate,
} from "../services/shipmentIntelligence/carrierProviderAdapter";
import { analyzeMarketRate } from "../services/shipmentIntelligence/marketRateService";
import { laneForLoad } from "../services/shipmentIntelligence/signalRules";
import {
  buildSilOperationsOverview,
  SilOperationArea,
} from "../services/shipmentIntelligence/operationsOverviewService";
import {
  buildEncompaxPlatformOverviewPayload,
  listEncompaxModuleDecisions,
  reportEncompaxExecution,
  sendSignalToEncompaxPlatformOverview,
} from "../services/shipmentIntelligence/encompaxPlatformBridge";
import {
  LOCAL_EXECUTED,
  LOCAL_EXECUTED_REPORT_PENDING,
  alreadyExecutedLocally,
  buildExecutionReport,
  decisionView,
  reportAccepted,
} from "../services/shipmentIntelligence/governedExecution";
import { buildSilAgentActivityReadiness } from "../services/shipmentIntelligence/agentActivityService";
import { assistLoad, assistWorkspace, explainLoad, proposeLoadTransition, SIL_SUPPORT_AGENT_CONTRACT } from "../services/shipmentIntelligence/silSupportAgent";
import { createHash } from "crypto";
import { runOpenAiSilAssistant } from "../services/shipmentIntelligence/openaiSilAgent";
import { AuthenticatedSilRequest } from "../middleware/requireSilAuth";
import { buildSilPersistenceReadiness } from "../services/shipmentIntelligence/persistenceReadinessService";
import {
  buildMarengoForecastInput,
  sendForecastInputToMarengo,
} from "../services/shipmentIntelligence/marengoBridge";
import { sendShipmentExceptionToKardia } from "../services/shipmentIntelligence/kardiaBridge";
import { reportDeliveryOutcomes } from "../services/shipmentIntelligence/deliveryOutcomeReporter";
import { committedDeliveryTime } from "../services/shipmentIntelligence/governedExecution";
import { publishFreightMarginExposureToIris } from "../services/shipmentIntelligence/irisBridge";
import { evaluateOperationalSignals, getCalendarFeed, getTenderPerformance } from "../services/shipmentIntelligence/signalEvaluationService";
import { calendarRange } from "../services/shipmentIntelligence/calendarFeed";
import {
  listWorkflowEvents,
  seedWorkflowEvents,
} from "../services/shipmentIntelligence/workflowEventService";
import {
  BidState,
  BrokerageLoadState,
  SilCarrierProvider,
  SilDocumentType,
  SilGovernanceSignalDraft,
  SilSeverity,
  SilWorkflowEvent,
} from "../services/shipmentIntelligence/types";
import {
  createSilBid,
  createSilLeanRecord,
  createSilLoad,
  createSilShipmentFromAward,
  createSilPosting,
  expireSilTenderWindow,
  buildSilShipmentDocumentRequirements,
  getSilWorkspace,
  listSilAppointmentCalendar,
  listSilShipmentDocuments,
  listSilLeanRecords,
  listPersistedWorkflowEvents,
  listSilBids,
  listSilCarriers,
  listSilGovernanceSignalEnvelopes,
  listSilLanes,
  listSilLeanTemplates,
  listSilLoads,
  listSilMarketRates,
  listSilPostings,
  listSilShipments,
  persistSilGovernanceSignal,
  persistSilShipmentDocument,
  persistSilWorkflowEvent,
  recordSilTenderResponse,
  seedSilPersistence,
  sendSilCarrierInvites,
  updateSilGovernanceSignalStatus,
  updateSilBidCommercials,
  updateSilBidStatus,
  SilBidConflictError,
  updateSilLoadStatus,
  updateSilPostingVisibility,
  updateSilShipmentProgress,
  updateSilStopAppointment,
  upsertSilCarrier,
  upsertSilWorkspace,
} from "../services/shipmentIntelligence/silPersistenceService";

export function registerShipmentIntelligenceRoutes(app: Express) {
  const router = Router();
  const MARENGO_AUTO_TRANSITIONS = new Set(["CARRIER_SELECTED", "DISPATCHED", "IN_TRANSIT", "DELIVERED"]);
  const MARENGO_AUTO_SHIPMENT_STATES = new Set(["DISPATCHED", "IN_TRANSIT", "DELIVERED", "EXCEPTION"]);
  seedWorkflowEvents();
  seedSilPersistence().catch((error) => {
    console.error("SIL persistence seed failed", error);
  });

  const requestWorkspaceId = (req: Request) => {
    const authenticatedScope = (req as AuthenticatedSilRequest).silAuth?.orgScope;
    if (authenticatedScope) return authenticatedScope;
    if (process.env.NODE_ENV === "production") throw new Error("Authenticated organization scope is required.");
    return (req.query.workspaceId as string | undefined) ?? (req.body?.workspaceId as string | undefined);
  };

  const bidConflictText: Record<string, string> = {
    BID_ALREADY_AWARDED: "Another bid on this load is already awarded.",
    BID_CLOSED: "This bid is closed (expired, withdrawn or rejected) and can't be awarded.",
  };

  const readinessOverrideError = (body: Record<string, unknown> | undefined) => {
    if (!body?.overrideReadiness) return null;
    const actorRole = String(body.actorRole ?? "").toUpperCase();
    const reason = String(body.overrideReason ?? "").trim();
    const evidence = Array.isArray(body.evidence) ? body.evidence.filter(Boolean) : [];
    if (!["ADMIN", "OPERATIONS_MANAGER", "ENTERPRISE_OPERATOR"].includes(actorRole)) {
      return "Dispatch readiness override requires ADMIN, OPERATIONS_MANAGER, or ENTERPRISE_OPERATOR actorRole.";
    }
    if (reason.length < 12) {
      return "Dispatch readiness override requires a reason of at least 12 characters.";
    }
    if (evidence.length === 0) {
      return "Dispatch readiness override requires at least one evidence entry.";
    }
    return null;
  };

  const findLaneForLoad = async (load: Awaited<ReturnType<typeof listSilLoads>>[number]) => {
    const lanes = await listSilLanes({ workspaceId: load.workspaceId });
    return lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
  };

  const publishLoadToMarengo = async (load: Awaited<ReturnType<typeof listSilLoads>>[number], authorization: string) => {
    const [shipments, carriers, lanes, bids] = await Promise.all([
      listSilShipments({ workspaceId: load.workspaceId }),
      listSilCarriers({ workspaceId: load.workspaceId }),
      listSilLanes({ workspaceId: load.workspaceId }),
      listSilBids({ workspaceId: load.workspaceId }),
    ]);
    const shipment = shipments.find((item) => item.loadId === load.loadId);
    const bid = bids.find((item) => item.loadId === load.loadId && item.status === "AWARDED")
      ?? bids.find((item) => item.loadId === load.loadId);
    const carrier = carriers.find((item) => item.carrierId === (shipment?.carrierId ?? bid?.carrierId));
    const lane = lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
    const signal = buildMarengoForecastInput({ load, shipment, bid, carrier, lane });
    const bridge = await sendForecastInputToMarengo(signal, authorization);
    return { signal, bridge };
  };

  const buildGeneratedGovernanceSignals = async (workspaceId?: string) => {
    try {
      await evaluateOperationalSignals(workspaceId);
    } catch (error) {
      // A rule failure must not stop the signal list or overview from loading.
      console.error("SIL signal rules failed", error instanceof Error ? error.message : error);
    }
    const [bids, loads, carriers, postings] = await Promise.all([
      listSilBids({ workspaceId }),
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilPostings({ workspaceId }),
    ]);

    const generatedSignals = await Promise.all(
      bids.map(async (bid) => {
        const load = loads.find((item) => item.loadId === bid.loadId);
        if (!load) return null;
        const carrier = carriers.find((item) => item.carrierId === bid.carrierId);
        const posting = postings.find((item) => item.postingId === bid.postingId);
        const lane = await findLaneForLoad(load);
        const score = scoreBidMatch({ load, bid, carrier, lane, posting });
        if (!score.governanceSignalRequired) return null;

        const signal = buildGovernanceSignalFromMatch({ load, bid, carrier, lane, posting }, score);
        await persistSilGovernanceSignal(signal);
        return signal;
      })
    );

    return generatedSignals.filter((signal): signal is SilGovernanceSignalDraft => Boolean(signal));
  };

  router.get("/overview", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, postings, bids] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilBids({ workspaceId }),
    ]);
    const activeLoads = loads.filter((load) => !["CLOSED", "CANCELED"].includes(load.status)).length;
    const activePostings = postings.filter((posting) => posting.status === "POSTED").length;
    const openBids = bids.filter((bid) => ["RECEIVED", "SHORTLISTED"].includes(bid.status)).length;
    const governanceSignals = await buildGeneratedGovernanceSignals(workspaceId);

    res.json({
      activeLoads,
      activePostings,
      openBids,
      governanceSignalCount: governanceSignals.length,
      loadsAtRisk: governanceSignals.filter((signal) => ["HIGH", "CRITICAL"].includes(signal.severity)).length,
      timestamp: new Date().toISOString(),
    });
  });

  router.get("/operations/overview", async (req: Request, res: Response) => {
    const overview = await buildSilOperationsOverview(requestWorkspaceId(req));
    res.json(overview);
  });

  router.get("/operations/:area", async (req: Request, res: Response) => {
    const overview = await buildSilOperationsOverview(requestWorkspaceId(req));
    const area = req.params.area as SilOperationArea;
    const panel = overview.panels[area];
    if (!panel) {
      return res.status(404).json({ error: "Unknown SIL operations area" });
    }
    res.json({
      workspaceId: overview.workspaceId,
      generatedAt: overview.generatedAt,
      panel,
    });
  });

  router.get("/workspace", async (req: Request, res: Response) => {
    const workspace = await getSilWorkspace(requestWorkspaceId(req));
    res.json({ workspace });
  });

  router.get("/agent-activity/readiness", async (req: Request, res: Response) => {
    const workspace = await getSilWorkspace(requestWorkspaceId(req));
    res.json(buildSilAgentActivityReadiness(workspace));
  });

  router.get("/persistence/readiness", async (req: Request, res: Response) => {
    const readiness = await buildSilPersistenceReadiness(requestWorkspaceId(req));
    res.json(readiness);
  });

  router.put("/workspace", async (req: Request, res: Response) => {
    const required = ["organization", "workspaceName", "selectedProductIds", "modules"];
    const missing = required.filter((field) => req.body?.[field] === undefined);
    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing required workspace fields: ${missing.join(", ")}` });
    }

    const result = await upsertSilWorkspace({ ...req.body, workspaceId: requestWorkspaceId(req) });
    res.json(result);
  });

  router.get("/loads", async (req: Request, res: Response) => {
    const loads = await listSilLoads({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: loads.length, loads });
  });

  router.post("/loads", async (req: Request, res: Response) => {
    const required = ["customerId", "origin", "destination", "mode", "equipmentType"];
    const missing = required.filter((field) => req.body?.[field] === undefined);
    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing required load fields: ${missing.join(", ")}` });
    }

    const result = await createSilLoad({ ...req.body, workspaceId: requestWorkspaceId(req) });
    res.status(201).json(result);
  });

  router.get("/loads/:loadId", async (req: Request, res: Response) => {
    const [loads, postings, bids, carriers, lanes] = await Promise.all([
      listSilLoads({ workspaceId: requestWorkspaceId(req) }),
      listSilPostings({ workspaceId: requestWorkspaceId(req) }),
      listSilBids({ workspaceId: requestWorkspaceId(req) }),
      listSilCarriers({ workspaceId: requestWorkspaceId(req) }),
      listSilLanes({ workspaceId: requestWorkspaceId(req) }),
    ]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const posting = postings.find((item) => item.loadId === load.loadId);
    const recommendations = buildLoadRecommendations({
      load,
      posting,
      bids,
      carriers,
      lanes,
    });

    res.json({
      load,
      posting: posting ?? null,
      bids: recommendations,
      allowedTransitions: getAllowedLoadTransitions(load.status),
      lane: lanes.find(
        (item) =>
          item.originRegion === load.origin.state &&
          item.destinationRegion === load.destination.state &&
          item.mode === load.mode &&
          item.equipmentType === load.equipmentType
      ) ?? null,
    });
  });

  router.post("/loads/:loadId/marengo-signal", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const loads = await listSilLoads({ workspaceId });
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    const result = await publishLoadToMarengo(load, req.headers.authorization ?? "");
    res.status(result.bridge.sent ? 200 : 502).json(result);
  });

  router.get("/loads/:loadId/transitions", async (req: Request, res: Response) => {
    const loads = await listSilLoads({ workspaceId: requestWorkspaceId(req) });
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    res.json({
      loadId: load.loadId,
      currentState: load.status,
      allowedTransitions: getAllowedLoadTransitions(load.status),
    });
  });

  router.get("/agent/contract", (_req: Request, res: Response) => {
    res.json({ agent: SIL_SUPPORT_AGENT_CONTRACT });
  });

  router.post("/agent/messages", async (req: Request, res: Response) => {
    const authenticatedRequest = req as AuthenticatedSilRequest;
    const workspaceId = requestWorkspaceId(req);
    const message = String(req.body?.message || "");
    const requestedLoadId = String(req.body?.loadId || "").trim();

    try {
      const load = requestedLoadId
        ? (await listSilLoads({ workspaceId })).find((item) => item.loadId === requestedLoadId)
        : undefined;
      if (requestedLoadId && !load) return res.status(404).json({ error: "Load not found" });

      const fallback = load ? assistLoad(load, message) : assistWorkspace(message);
      const profile = authenticatedRequest.silAuth?.profile ?? {};
      const role = String(profile.role ?? profile.accountRole ?? "OPERATOR").toUpperCase();
      const uid = authenticatedRequest.silAuth?.uid;
      const safetyIdentifier = uid
        ? createHash("sha256").update(uid).digest("hex").slice(0, 64)
        : undefined;
      const provider = await runOpenAiSilAssistant({
        operatorMessage: message,
        safetyIdentifier,
        context: {
          orgScope: workspaceId || "",
          workspaceId: load?.workspaceId || workspaceId || "",
          operatorRole: role,
          loadId: load?.loadId,
          loadState: load?.status,
          availableTransitions: load ? getAllowedLoadTransitions(load.status) : [],
          governanceStatus: null,
          loadSummary: load ? {
            customerId: load.customerId,
            customerName: load.customerName,
            origin: load.origin,
            destination: load.destination,
            mode: load.mode,
            equipmentType: load.equipmentType,
            pickupWindowStart: load.pickupWindowStart,
            deliveryWindowEnd: load.deliveryWindowEnd,
            weightLbs: load.weightLbs,
            commodity: load.commodity,
            status: load.status,
            targetSellRate: load.targetSellRate,
            targetBuyRate: load.targetBuyRate,
            marginTarget: load.marginTarget,
          } : undefined,
        },
      });

      if (!provider.ok) return res.json({ ...fallback, providerFallback: provider.errorCode });

      const actionDraft = provider.result.actionDraft
        ? {
            actionType: "LOAD_STATUS_TRANSITION",
            targetId: load?.loadId || "",
            rationale: provider.result.actionDraft.rationale,
            parameters: { nextState: provider.result.actionDraft.transition },
            status: "draft",
            requiredDisposition: "EXECUTE_ALLOWED",
          }
        : null;
      return res.json({
        ...fallback,
        agent: { ...SIL_SUPPORT_AGENT_CONTRACT, provider: "OPENAI", modelRef: provider.model },
        contractVersion: "encompax.module-agent.response.v1",
        response: provider.result.response,
        evidence: provider.result.evidence,
        suggestedPrompts: provider.result.suggestedPrompts,
        actionDraft,
        provider: "OPENAI",
        model: provider.model,
        agentId: SIL_SUPPORT_AGENT_CONTRACT.agentId,
        governanceStatus: actionDraft ? "DRAFT" : "ADVISORY",
        requiresApproval: Boolean(actionDraft),
        providerMetadata: { responseId: provider.responseId, promptVersion: provider.promptVersion },
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Invalid operator message" });
    }
  });

  router.get("/loads/:loadId/agent/explanation", async (req: Request, res: Response) => {
    const load = (await listSilLoads({ workspaceId: requestWorkspaceId(req) }))
      .find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    res.json(explainLoad(load));
  });

  router.post("/loads/:loadId/agent/messages", async (req: Request, res: Response) => {
    const authenticatedRequest = req as AuthenticatedSilRequest;
    const workspaceId = requestWorkspaceId(req);
    const load = (await listSilLoads({ workspaceId }))
      .find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    try {
      const message = String(req.body?.message || "");
      const fallback = assistLoad(load, message);
      const profile = authenticatedRequest.silAuth?.profile ?? {};
      const role = String(profile.role ?? profile.accountRole ?? "OPERATOR").toUpperCase();
      const uid = authenticatedRequest.silAuth?.uid;
      const safetyIdentifier = uid
        ? createHash("sha256").update(uid).digest("hex").slice(0, 64)
        : undefined;
      const provider = await runOpenAiSilAssistant({
        operatorMessage: message,
        safetyIdentifier,
        context: {
          orgScope: workspaceId || "",
          workspaceId: load.workspaceId || workspaceId || "",
          operatorRole: role,
          loadId: load.loadId,
          loadState: load.status,
          availableTransitions: getAllowedLoadTransitions(load.status),
          governanceStatus: null,
          loadSummary: {
            customerId: load.customerId,
            customerName: load.customerName,
            origin: load.origin,
            destination: load.destination,
            mode: load.mode,
            equipmentType: load.equipmentType,
            pickupWindowStart: load.pickupWindowStart,
            pickupWindowEnd: load.pickupWindowEnd,
            deliveryWindowStart: load.deliveryWindowStart,
            deliveryWindowEnd: load.deliveryWindowEnd,
            weightLbs: load.weightLbs,
            commodity: load.commodity,
            status: load.status,
            targetSellRate: load.targetSellRate,
            targetBuyRate: load.targetBuyRate,
            marginTarget: load.marginTarget,
          },
        },
      });

      if (!provider.ok) {
        return res.json({ ...fallback, providerFallback: provider.errorCode });
      }

      return res.json({
        ...fallback,
        agent: {
          ...SIL_SUPPORT_AGENT_CONTRACT,
          provider: "OPENAI",
          modelRef: provider.model,
        },
        contractVersion: "encompax.module-agent.response.v1",
        response: provider.result.response,
        evidence: provider.result.evidence,
        suggestedPrompts: provider.result.suggestedPrompts,
        actionDraft: provider.result.actionDraft
          ? {
              actionType: "LOAD_STATUS_TRANSITION",
              targetId: load.loadId,
              rationale: provider.result.actionDraft.rationale,
              parameters: { nextState: provider.result.actionDraft.transition },
              status: "draft",
              requiredDisposition: "EXECUTE_ALLOWED",
            }
          : null,
        provider: "OPENAI",
        model: provider.model,
        agentId: SIL_SUPPORT_AGENT_CONTRACT.agentId,
        governanceStatus: provider.result.actionDraft ? "DRAFT" : "ADVISORY",
        requiresApproval: Boolean(provider.result.actionDraft),
        providerMetadata: {
          responseId: provider.responseId,
          promptVersion: provider.promptVersion,
        },
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Invalid operator message" });
    }
  });

  router.post("/loads/:loadId/agent/proposals", async (req: Request, res: Response) => {
    const load = (await listSilLoads({ workspaceId: requestWorkspaceId(req) }))
      .find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    try {
      const proposal = proposeLoadTransition(load, req.body?.nextState as BrokerageLoadState, String(req.body?.rationale || ""));
      const persisted = await persistSilGovernanceSignal(proposal.signal, "READY_FOR_ENCOMPAX");
      const bridge = await sendSignalToEncompaxPlatformOverview(
        persisted.signalId,
        persisted.signal,
        req.headers.authorization ?? ""
      );
      await updateSilGovernanceSignalStatus(
        persisted.signalId,
        bridge.sent ? "SENT_TO_ENCOMPAX" : "ENCOMPAX_SEND_FAILED",
        requestWorkspaceId(req)
      );
      res.status(bridge.sent ? 202 : 502).json({ ...proposal, signalId: persisted.signalId, bridge });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Invalid agent proposal" });
    }
  });

  router.get("/agent/governance-decisions", async (req: Request, res: Response) => {
    try {
      const decisions = await listEncompaxModuleDecisions(req.headers.authorization ?? "");
      // view: the plain-language state SIL's screens show for each proposal.
      res.json({ count: decisions.length, decisions: decisions.map((item) => ({ ...item, view: decisionView(item) })) });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Decision feed unavailable" });
    }
  });

  router.post("/loads/:loadId/agent/execute", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const load = (await listSilLoads({ workspaceId })).find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    const signalId = String(req.body?.signalId || "").trim();
    const nextState = req.body?.nextState as BrokerageLoadState | undefined;
    if (!signalId || !nextState) return res.status(400).json({ error: "signalId and nextState are required" });
    const authorizationHeader = req.headers.authorization ?? "";

    try {
      const localEnvelope = (await listSilGovernanceSignalEnvelopes({ workspaceId }))
        .find((item) => item.signalId === signalId);
      if (!localEnvelope) return res.status(404).json({ error: "SIL_AGENT_PROPOSAL_NOT_FOUND" });
      if (alreadyExecutedLocally(localEnvelope.status)) {
        return res.status(409).json({ error: "SIL_AGENT_PROPOSAL_ALREADY_EXECUTED", reportPending: localEnvelope.status === LOCAL_EXECUTED_REPORT_PENDING });
      }
      const decisions = await listEncompaxModuleDecisions(authorizationHeader);
      const authorization = decisions.find((item) => item.event.signalId === signalId);
      const view = decisionView(authorization);
      const payload = authorization?.event.payload || {};
      const proposedLoadId = payload?.affectedEntities?.loads?.[0];
      const proposedState = payload?.metrics?.proposedState;
      if (!authorization?.mayExecute || authorization.disposition !== "EXECUTE_ALLOWED") {
        return res.status(409).json({ error: "ENCOMPAX_APPROVAL_REQUIRED", signalId, disposition: authorization?.disposition || "HOLD", view });
      }
      if (proposedLoadId !== load.loadId || proposedState !== nextState) {
        return res.status(403).json({ error: "APPROVAL_DOES_NOT_MATCH_PROPOSED_ACTION" });
      }
      const eventId = authorization.event.id;
      const reportFailure = async (reason: string) => reportEncompaxExecution(
        eventId,
        buildExecutionReport({ workspaceId: String(workspaceId || "default"), signalId, loadId: load.loadId, nextState, outcome: "FAILED", failureReason: reason }),
        authorizationHeader,
      );

      const result = transitionLoadState({
        load,
        nextState,
        actor: `sil-agent:${(req as AuthenticatedSilRequest).silAuth?.uid || "local"}`,
        evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : [],
      });
      if (!result.accepted) {
        // Nothing changed in SIL; tell Encompax the attempt failed. The approval
        // stays for a retry until Encompax's attempt limit.
        const refusal = [...((result as { warnings?: string[] }).warnings || []), ...(((result as { missingEvidence?: string[] }).missingEvidence || []).map((item) => `missing evidence: ${item}`))].join("; ");
        const report = await reportFailure(`SIL refused the transition${refusal ? `: ${refusal}` : ""}`);
        return res.status(409).json({ ...result, executionReport: report });
      }
      // Claim the proposal before changing anything, so a retry can't apply it
      // twice even if the report to Encompax doesn't get through (it can be
      // resent). If the claim can't be saved, nothing has changed yet.
      await updateSilGovernanceSignalStatus(signalId, LOCAL_EXECUTED_REPORT_PENDING, workspaceId);
      try {
        await updateSilLoadStatus(load.loadId, result.nextState, load.workspaceId);
        await persistSilWorkflowEvent({
          ...result.event,
          workspaceId,
          source: "ENCOMPAX",
          evidence: [...result.event.evidence, `Encompax approval: ${signalId}`],
        });
      } catch (error) {
        // Give the claim back so the approval can be retried.
        await updateSilGovernanceSignalStatus(signalId, localEnvelope.status, workspaceId).catch(() => undefined);
        const report = await reportFailure(`SIL could not save the change: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
        return res.status(502).json({ error: "GOVERNED_EXECUTION_FAILED", executionReport: report });
      }

      const report = await reportEncompaxExecution(
        eventId,
        buildExecutionReport({ workspaceId: String(workspaceId || "default"), signalId, loadId: load.loadId, nextState, outcome: "EXECUTED" }),
        authorizationHeader,
      );
      const confirmed = reportAccepted(report.responseStatus, report.error);
      if (confirmed) await updateSilGovernanceSignalStatus(signalId, LOCAL_EXECUTED, workspaceId);
      res.json({ ...result, governanceDecision: authorization, executionReport: { ...report, confirmed } });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Governed execution failed" });
    }
  });

  // Resends an execution report Encompax didn't confirm (the change was applied
  // in SIL, but the report didn't get through).
  router.post("/agent/proposals/:signalId/report-execution", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const signalId = String(req.params.signalId || "").trim();
    const authorizationHeader = req.headers.authorization ?? "";
    try {
      const envelope = (await listSilGovernanceSignalEnvelopes({ workspaceId })).find((item) => item.signalId === signalId);
      if (!envelope) return res.status(404).json({ error: "SIL_AGENT_PROPOSAL_NOT_FOUND" });
      if (envelope.status !== LOCAL_EXECUTED_REPORT_PENDING) return res.status(409).json({ error: "NO_EXECUTION_REPORT_PENDING" });
      const decisions = await listEncompaxModuleDecisions(authorizationHeader);
      const decision = decisions.find((item) => item.event.signalId === signalId);
      if (!decision) return res.status(404).json({ error: "ENCOMPAX_DECISION_NOT_FOUND" });
      const loadId = envelope.signal?.affectedEntities?.loads?.[0] || decision.event.payload?.affectedEntities?.loads?.[0] || "";
      const nextState = envelope.signal?.metrics?.proposedState || decision.event.payload?.metrics?.proposedState || "";
      const report = await reportEncompaxExecution(
        decision.event.id,
        buildExecutionReport({ workspaceId: String(workspaceId || "default"), signalId, loadId: String(loadId), nextState: String(nextState), outcome: "EXECUTED" }),
        authorizationHeader,
      );
      const confirmed = reportAccepted(report.responseStatus, report.error);
      if (confirmed) await updateSilGovernanceSignalStatus(signalId, LOCAL_EXECUTED, workspaceId);
      res.status(confirmed ? 200 : 502).json({ executionReport: { ...report, confirmed } });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Execution report failed" });
    }
  });

  router.post("/loads/:loadId/transition", async (req: Request, res: Response) => {
    const loads = await listSilLoads({ workspaceId: requestWorkspaceId(req) });
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const nextState = req.body?.nextState as BrokerageLoadState | undefined;
    if (!nextState) return res.status(400).json({ error: "nextState is required" });

    const result = transitionLoadState({
      load,
      nextState,
      actor: req.body?.actor ?? "operator",
      evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : undefined,
    });

    if (result.accepted) {
      load.status = result.nextState;
      await updateSilLoadStatus(load.loadId, result.nextState, load.workspaceId);
    }
    await persistSilWorkflowEvent({ ...result.event, workspaceId: load.workspaceId });

    let marengoDelivery: Awaited<ReturnType<typeof publishLoadToMarengo>> | null = null;
    if (result.accepted && MARENGO_AUTO_TRANSITIONS.has(result.nextState)) {
      try {
        marengoDelivery = await publishLoadToMarengo(load, req.headers.authorization ?? "");
      } catch (error) {
        marengoDelivery = {
          signal: buildMarengoForecastInput({ load }),
          bridge: {
            sent: false,
            status: 502,
            response: { error: error instanceof Error ? error.message : "Marengo publication failed" },
          },
        };
      }
    }

    // Delivery outcome for requests SIL carried out on this load (phase 5).
    let deliveryOutcomes: Awaited<ReturnType<typeof reportDeliveryOutcomes>> = [];
    if (result.accepted && result.nextState === "DELIVERED") {
      try {
        const shipment = (await listSilShipments({ workspaceId: load.workspaceId })).find((item) => item.loadId === load.loadId);
        deliveryOutcomes = await reportDeliveryOutcomes({
          workspaceId: String(load.workspaceId || "default"),
          loadId: load.loadId,
          deliveredAt: shipment?.actualDelivery || result.event.occurredAt || new Date().toISOString(),
          committedBy: committedDeliveryTime({ shipment, load }),
          authorization: req.headers.authorization ?? "",
        });
      } catch (error) {
        console.error("SIL delivery outcome report failed", error instanceof Error ? error.message : "UnknownError");
      }
    }

    res.status(result.accepted ? 200 : 409).json({ ...result, marengoDelivery, deliveryOutcomes });
  });

  // Send delivery outcomes again, e.g. after Encompax was unreachable at delivery.
  router.post("/loads/:loadId/report-delivery-outcome", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const load = (await listSilLoads({ workspaceId })).find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });
    const shipment = (await listSilShipments({ workspaceId })).find((item) => item.loadId === load.loadId);
    const delivered = load.status === "DELIVERED" || shipment?.state === "DELIVERED";
    if (!delivered) return res.status(409).json({ error: "LOAD_NOT_DELIVERED" });
    // The shipment's delivery time, else when the load was recorded as delivered.
    const deliveredEvent = shipment?.actualDelivery ? null : (await listPersistedWorkflowEvents({ loadId: load.loadId, workspaceId }))
      .filter((event) => event.nextState === "DELIVERED" && event.previousState !== "DELIVERED")
      .sort((x, y) => String(y.occurredAt).localeCompare(String(x.occurredAt)))[0];
    const deliveredAt = shipment?.actualDelivery || deliveredEvent?.occurredAt;
    if (!deliveredAt) return res.status(409).json({ error: "DELIVERY_TIME_UNKNOWN" });
    try {
      const deliveryOutcomes = await reportDeliveryOutcomes({
        workspaceId: String(load.workspaceId || workspaceId || "default"),
        loadId: load.loadId,
        deliveredAt,
        committedBy: committedDeliveryTime({ shipment, load }),
        authorization: req.headers.authorization ?? "",
      });
      const allConfirmed = deliveryOutcomes.every((item) => item.confirmed);
      res.status(allConfirmed ? 200 : 502).json({ deliveryOutcomes });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Delivery outcome report failed" });
    }
  });

  router.get("/shipments", async (req: Request, res: Response) => {
    const shipments = await listSilShipments({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: shipments.length, shipments });
  });

  router.post("/shipments/from-award/:bidId", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [bids, loads, carriers] = await Promise.all([
      listSilBids({ workspaceId }),
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
    ]);
    const bid = bids.find((item) => item.bidId === req.params.bidId);
    if (!bid) return res.status(404).json({ error: "Bid not found" });
    if (bid.status !== "AWARDED") return res.status(409).json({ error: "Shipment can only be created from an awarded bid." });
    const load = loads.find((item) => item.loadId === bid.loadId);
    if (!load) return res.status(404).json({ error: "Load not found for bid" });
    const carrier = carriers.find((item) => item.carrierId === bid.carrierId);

    const result = await createSilShipmentFromAward({
      load,
      bid,
      carrier,
      actor: req.body?.actor,
    });
    res.status(201).json(result);
  });

  router.get("/appointments/calendar", async (req: Request, res: Response) => {
    const appointments = await listSilAppointmentCalendar({
      workspaceId: requestWorkspaceId(req),
      from: req.query.from as string | undefined,
      to: req.query.to as string | undefined,
    });
    res.json({ count: appointments.length, appointments });
  });

  router.patch("/shipments/:shipmentId/stops/:stopId/appointment", async (req: Request, res: Response) => {
    const result = await updateSilStopAppointment({
      shipmentId: req.params.shipmentId,
      stopId: req.params.stopId,
      workspaceId: requestWorkspaceId(req),
      appointmentStart: req.body?.appointmentStart,
      appointmentEnd: req.body?.appointmentEnd,
      dockDoor: req.body?.dockDoor,
      appointmentStatus: req.body?.appointmentStatus,
      actor: req.body?.actor,
      evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : undefined,
    });
    if (!result) return res.status(404).json({ error: "Shipment stop not found" });
    res.json(result);
  });

  router.get("/shipments/:shipmentId/documents", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const shipments = await listSilShipments({ workspaceId });
    const shipment = shipments.find((item) => item.shipmentId === req.params.shipmentId);
    if (!shipment) return res.status(404).json({ error: "Shipment not found" });
    const documents = await listSilShipmentDocuments({
      workspaceId,
      shipmentId: req.params.shipmentId,
    });
    const podPacket = documents.filter((document) =>
      ["POD", "BOL", "LUMPER_RECEIPT", "DETENTION_EVIDENCE"].includes(document.documentType)
    );
    const requirements = buildSilShipmentDocumentRequirements(shipment, documents);
    const documentPacketReady = requirements.every((requirement) => !requirement.required || requirement.satisfied);
    res.json({
      count: documents.length,
      podPacketCount: podPacket.length,
      podReady: documents.some((document) => document.documentType === "POD" && document.status !== "REJECTED"),
      documentPacketReady,
      requirements,
      documents,
    });
  });

  router.post("/shipments/:shipmentId/documents", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const shipments = await listSilShipments({ workspaceId });
    const shipment = shipments.find((item) => item.shipmentId === req.params.shipmentId);
    if (!shipment) return res.status(404).json({ error: "Shipment not found" });
    if (!req.files || !("file" in req.files)) return res.status(400).json({ error: "file is required" });

    const file = req.files.file as fileUpload.UploadedFile;
    const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 200);
    const documentType = String(req.body?.documentType ?? "POD").toUpperCase() as SilDocumentType;
    const uploadDir = path.join(process.cwd(), config.uploadDir, "shipment-documents", shipment.shipmentId);
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    const storedPath = path.join(uploadDir, `${Date.now()}_${safeName}`);
    await file.mv(storedPath);

    const result = await persistSilShipmentDocument({
      workspaceId: shipment.workspaceId,
      shipmentId: shipment.shipmentId,
      loadId: shipment.loadId,
      carrierId: shipment.carrierId,
      documentType,
      originalName: file.name,
      storedPath,
      contentType: file.mimetype,
      sizeBytes: file.size,
      uploadedBy: req.body?.uploadedBy ?? "operator",
      notes: req.body?.notes,
    });

    res.status(201).json(result);
  });

  router.patch("/shipments/:shipmentId/progress", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    let dispatchReadiness = null as ReturnType<typeof buildDispatchReadiness> | null;
    let dispatchOverrideGovernanceSignal = null as SilGovernanceSignalDraft | null;
    let documentRequirements: ReturnType<typeof buildSilShipmentDocumentRequirements> | null = null;
    let documentPacketReady: boolean | null = null;
    let documentGovernanceSignal: SilGovernanceSignalDraft | null = null;
    if (req.body?.state === "DISPATCHED") {
      const [shipments, loads, postings, bids, carriers, lanes] = await Promise.all([
        listSilShipments({ workspaceId }),
        listSilLoads({ workspaceId }),
        listSilPostings({ workspaceId }),
        listSilBids({ workspaceId }),
        listSilCarriers({ workspaceId }),
        listSilLanes({ workspaceId }),
      ]);
      const shipment = shipments.find((item) => item.shipmentId === req.params.shipmentId);
      if (!shipment) return res.status(404).json({ error: "Shipment not found" });
      const load = shipment.loadId ? loads.find((item) => item.loadId === shipment.loadId) : undefined;
      if (load) {
        const posting = postings.find((item) => item.loadId === load.loadId);
        const candidateBids = buildLoadRecommendations({ load, posting, bids, carriers, lanes }).filter((bid) =>
          ["AWARDED", "SHORTLISTED", "RECEIVED"].includes(bid.status)
        );
        const bid = candidateBids.find((item) => item.status === "AWARDED") ?? candidateBids[0];
        const carrier = bid ? carriers.find((item) => item.carrierId === bid.carrierId) : undefined;
        const lane = lanes.find(
          (item) =>
            item.originRegion === load.origin.state &&
            item.destinationRegion === load.destination.state &&
            item.mode === load.mode &&
            item.equipmentType === load.equipmentType
        );
        dispatchReadiness = buildDispatchReadiness({ load, bid, carrier, lane, posting, shipment });
        if (dispatchReadiness.status === "HOLD" && !req.body?.overrideReadiness) {
          return res.status(409).json({
            error: "Dispatch readiness is HOLD. Route readiness review before dispatch.",
            readiness: dispatchReadiness,
          });
        }
        if (dispatchReadiness.status === "HOLD" && req.body?.overrideReadiness) {
          const overrideError = readinessOverrideError(req.body);
          if (overrideError) return res.status(403).json({ error: overrideError, readiness: dispatchReadiness });
        }
        if (dispatchReadiness.governanceSignal) {
          await persistSilGovernanceSignal(dispatchReadiness.governanceSignal, "READY_FOR_ENCOMPAX");
          dispatchOverrideGovernanceSignal = dispatchReadiness.governanceSignal;
        }
      }
    }

    if (["DISPATCHED", "DELIVERED", "EXCEPTION"].includes(req.body?.state)) {
      const shipments = await listSilShipments({ workspaceId });
      const shipment = shipments.find((item) => item.shipmentId === req.params.shipmentId);
      if (!shipment) return res.status(404).json({ error: "Shipment not found" });
      const documents = await listSilShipmentDocuments({ workspaceId, shipmentId: shipment.shipmentId });
      documentRequirements = buildSilShipmentDocumentRequirements(
        {
          ...shipment,
          state: req.body.state,
          exception: req.body?.exception ?? shipment.exception,
        },
        documents
      );
      const missingRequirements = documentRequirements.filter((requirement) => requirement.required && !requirement.satisfied);
      documentPacketReady = missingRequirements.length === 0;

      if (missingRequirements.length > 0) {
        documentGovernanceSignal = {
          workspaceId,
          signalType: req.body.state === "EXCEPTION" ? "SHIPMENT_EXECUTION_EXCEPTION" : "CUSTOMER_DELIVERY_COMMITMENT_RISK",
          sourceModule: "SHIPMENT_INTELLIGENCE_LAYER",
          severity: req.body.state === "DELIVERED" || req.body.state === "EXCEPTION" ? "HIGH" : "MEDIUM",
          confidenceScore: 0.78,
          description: `Shipment ${shipment.shipmentId} moved toward ${req.body.state} with missing evidence packet requirements.`,
          businessDomains: ["TRANSPORTATION", "FREIGHT_BROKERAGE", "SHIPMENT_VISIBILITY"],
          affectedEntities: {
            shipments: [shipment.shipmentId],
            loads: shipment.loadId ? [shipment.loadId] : undefined,
            carriers: shipment.carrierId ? [shipment.carrierId] : undefined,
          },
          metrics: {
            missing_document_count: missingRequirements.length,
            required_document_count: documentRequirements.filter((requirement) => requirement.required).length,
            packet_ready: false,
          },
          tags: ["sil", "shipment-execution", "document-evidence", "governance-review"],
          recommendedActions: [
            {
              actionType: "ROUTE_SHIPMENT_DOCUMENT_PACKET_FOR_REVIEW",
              targetModule: "PLATFORM_OVERVIEW",
              priority: req.body.state === "DISPATCHED" ? "MEDIUM" : "HIGH",
              description: `Review missing shipment evidence: ${missingRequirements
                .map((requirement) => requirement.label)
                .join(", ")}.`,
            },
          ],
          rawPayloadRef: shipment.shipmentId,
        };
        await persistSilGovernanceSignal(documentGovernanceSignal, "READY_FOR_ENCOMPAX");
      }
    }

    const result = await updateSilShipmentProgress({
      ...req.body,
      shipmentId: req.params.shipmentId,
      workspaceId,
    });
    if (!result) return res.status(404).json({ error: "Shipment not found" });

    let overrideEvent: SilWorkflowEvent | null = null;
    if (req.body?.state === "DISPATCHED" && req.body?.overrideReadiness && dispatchReadiness) {
      overrideEvent = await persistSilWorkflowEvent({
        eventId: `sil_evt_dispatch_override_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        eventType: "DISPATCH_READINESS_CHECKED",
        occurredAt: new Date().toISOString(),
        actor: req.body?.actor ?? "operator",
        source: "USER",
        workspaceId,
        loadId: dispatchReadiness.loadId,
        shipmentId: req.params.shipmentId,
        bidId: dispatchReadiness.bidId,
        carrierId: dispatchReadiness.carrierId,
        summary: `Authorized dispatch readiness override recorded for ${dispatchReadiness.loadId}.`,
        evidence: [
          `Override actor role: ${req.body.actorRole}`,
          `Override reason: ${req.body.overrideReason}`,
          `Readiness status: ${dispatchReadiness.status}`,
          `Readiness score: ${dispatchReadiness.score}`,
          ...dispatchReadiness.blockingReasons.map((reason) => `Blocking: ${reason}`),
          ...dispatchReadiness.reviewReasons.map((reason) => `Review: ${reason}`),
          ...(Array.isArray(req.body?.evidence) ? req.body.evidence : []),
        ],
        governanceSignal: dispatchOverrideGovernanceSignal ?? undefined,
      });
    }

    let marengoDelivery: Awaited<ReturnType<typeof publishLoadToMarengo>> | null = null;
    let kardiaDelivery: Awaited<ReturnType<typeof sendShipmentExceptionToKardia>> | null = null;
    let irisDelivery: Awaited<ReturnType<typeof publishFreightMarginExposureToIris>> | null = null;
    const lifecycleLoad = result.shipment.loadId
      ? (await listSilLoads({ workspaceId })).find((item) => item.loadId === result.shipment.loadId)
      : undefined;
    if (MARENGO_AUTO_SHIPMENT_STATES.has(result.shipment.state) && result.shipment.loadId) {
      const load = lifecycleLoad;
      if (load) {
        try {
          marengoDelivery = await publishLoadToMarengo(load, req.headers.authorization ?? "");
        } catch (error) {
          marengoDelivery = {
            signal: buildMarengoForecastInput({ load, shipment: result.shipment }),
            bridge: {
              sent: false,
              status: 502,
              response: { error: error instanceof Error ? error.message : "Marengo publication failed" },
            },
          };
        }
      }
    }
    if (result.shipment.state === "EXCEPTION" && lifecycleLoad) {
      try {
        kardiaDelivery = await sendShipmentExceptionToKardia({ load: lifecycleLoad, shipment: result.shipment, authorization: req.headers.authorization ?? "" });
      } catch (error) {
        kardiaDelivery = { sent: false, status: 502, response: { error: error instanceof Error ? error.message : "Kardia publication failed" } };
      }
    }
    if (MARENGO_AUTO_SHIPMENT_STATES.has(result.shipment.state) && lifecycleLoad) {
      try { irisDelivery = await publishFreightMarginExposureToIris({ load: lifecycleLoad, shipment: result.shipment, authorization: req.headers.authorization ?? "" }); }
      catch (error) { irisDelivery = { sent: false, status: 502, response: { error: error instanceof Error ? error.message : "Iris publication failed" } }; }
    }

    let deliveryOutcomes: Awaited<ReturnType<typeof reportDeliveryOutcomes>> = [];
    if (result.shipment.state === "DELIVERED" && result.event.previousState !== "DELIVERED" && result.shipment.loadId) {
      try {
        deliveryOutcomes = await reportDeliveryOutcomes({
          workspaceId: String(result.shipment.workspaceId || workspaceId || "default"),
          loadId: result.shipment.loadId,
          deliveredAt: result.shipment.actualDelivery || result.event.occurredAt,
          committedBy: committedDeliveryTime({ shipment: result.shipment, load: lifecycleLoad }),
          authorization: req.headers.authorization ?? "",
        });
      } catch (error) {
        console.error("SIL delivery outcome report failed", error instanceof Error ? error.message : "UnknownError");
      }
    }

    res.json({
      ...result,
      deliveryOutcomes,
      readiness: dispatchReadiness,
      overrideEvent,
      documentRequirements,
      documentPacketReady,
      documentGovernanceSignal,
      marengoDelivery,
      kardiaDelivery,
      irisDelivery,
    });
  });

  router.get("/carriers", async (req: Request, res: Response) => {
    const carriers = await listSilCarriers({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: carriers.length, carriers });
  });

  router.post("/carriers", async (req: Request, res: Response) => {
    if (!req.body?.carrierName) return res.status(400).json({ error: "carrierName is required" });
    const result = await upsertSilCarrier({ ...req.body, workspaceId: requestWorkspaceId(req) });
    res.status(201).json(result);
  });

  router.patch("/carriers/:carrierId", async (req: Request, res: Response) => {
    const carrier = (await listSilCarriers({ workspaceId: requestWorkspaceId(req) })).find(
      (item) => item.carrierId === req.params.carrierId
    );
    if (!carrier) return res.status(404).json({ error: "Carrier not found" });

    const result = await upsertSilCarrier({
      ...carrier,
      ...req.body,
      carrierId: carrier.carrierId,
      carrierName: req.body?.carrierName ?? carrier.carrierName,
      workspaceId: carrier.workspaceId,
    });
    res.json(result);
  });

  router.get("/lanes", async (req: Request, res: Response) => {
    const lanes = await listSilLanes({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: lanes.length, lanes });
  });

  router.get("/load-board/postings", async (req: Request, res: Response) => {
    const postings = await listSilPostings({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: postings.length, postings });
  });

  router.post("/load-board/postings", async (req: Request, res: Response) => {
    if (!req.body?.loadId) return res.status(400).json({ error: "loadId is required" });
    const load = (await listSilLoads({ workspaceId: requestWorkspaceId(req) })).find((item) => item.loadId === req.body.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const result = await createSilPosting({ ...req.body, workspaceId: requestWorkspaceId(req) });
    res.status(201).json(result);
  });

  router.patch("/load-board/postings/:postingId/visibility", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const posting = (await listSilPostings({ workspaceId })).find((item) => item.postingId === req.params.postingId);
    if (!posting) return res.status(404).json({ error: "Posting not found" });

    const result = await updateSilPostingVisibility(req.params.postingId, {
      visibility: req.body?.visibility,
      invitedCarrierIds: req.body?.invitedCarrierIds,
      status: req.body?.status,
      expiresAt: req.body?.expiresAt,
      actor: req.body?.actor,
      evidence: req.body?.evidence,
    }, workspaceId);
    if (!result) return res.status(404).json({ error: "Posting not found" });
    res.json(result);
  });

  router.post("/load-board/postings/:postingId/invites", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const posting = (await listSilPostings({ workspaceId })).find((item) => item.postingId === req.params.postingId);
    if (!posting) return res.status(404).json({ error: "Posting not found" });

    const result = await sendSilCarrierInvites(req.params.postingId, {
      carrierIds: Array.isArray(req.body?.carrierIds) ? req.body.carrierIds : undefined,
      channel: req.body?.channel,
      message: req.body?.message,
      expiresAt: req.body?.expiresAt,
      actor: req.body?.actor,
    }, workspaceId);
    if (!result) return res.status(404).json({ error: "Posting not found" });
    res.json(result);
  });

  router.post("/load-board/postings/:postingId/expire", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const posting = (await listSilPostings({ workspaceId })).find((item) => item.postingId === req.params.postingId);
    if (!posting) return res.status(404).json({ error: "Posting not found" });

    const result = await expireSilTenderWindow(req.params.postingId, {
      actor: req.body?.actor,
      reason: req.body?.reason,
    }, workspaceId);
    if (!result) return res.status(404).json({ error: "Posting not found" });
    res.json(result);
  });

  router.get("/load-board/bids", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [bids, loads, carriers, postings, lanes, shipments] = await Promise.all([
      listSilBids({ workspaceId }),
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilShipments({ workspaceId }),
    ]);
    const scoredBids = bids.map((bid) => {
      const load = loads.find((item) => item.loadId === bid.loadId);
      const carrier = carriers.find((item) => item.carrierId === bid.carrierId);
      const posting = postings.find((item) => item.postingId === bid.postingId);
      const lane = load
        ? lanes.find(
            (item) =>
              item.originRegion === load.origin.state &&
              item.destinationRegion === load.destination.state &&
              item.mode === load.mode &&
              item.equipmentType === load.equipmentType
          )
        : undefined;

      if (!load) return bid;
      return { ...bid, score: scoreBidMatch({ load, bid, carrier, lane, posting }) };
    });

    res.json({ count: scoredBids.length, bids: scoredBids });
  });

  router.post("/load-board/bids", async (req: Request, res: Response) => {
    const required = ["loadId", "carrierId", "bidRate"];
    const missing = required.filter((field) => req.body?.[field] === undefined);
    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing required bid fields: ${missing.join(", ")}` });
    }

    const workspaceId = requestWorkspaceId(req);
    const [loads, postings, carriers] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilCarriers({ workspaceId }),
    ]);
    if (!loads.some((load) => load.loadId === req.body.loadId)) return res.status(404).json({ error: "Load not found" });
    if (req.body.postingId && !postings.some((posting) => posting.postingId === req.body.postingId)) {
      return res.status(404).json({ error: "Posting not found" });
    }
    if (!carriers.some((carrier) => carrier.carrierId === req.body.carrierId)) {
      return res.status(404).json({ error: "Carrier not found" });
    }

    try {
      const result = await createSilBid({ ...req.body, workspaceId });
      res.status(201).json(result);
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "Bid rejected by posting controls" });
    }
  });

  router.get("/load-board/bids/:bidId/review", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [bids, loads, carriers, postings, lanes, shipments] = await Promise.all([
      listSilBids({ workspaceId }),
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilShipments({ workspaceId }),
    ]);
    const bid = bids.find((item) => item.bidId === req.params.bidId);
    if (!bid) return res.status(404).json({ error: "Bid not found" });

    const load = loads.find((item) => item.loadId === bid.loadId);
    if (!load) return res.status(404).json({ error: "Load not found for bid" });

    const carrier = carriers.find((item) => item.carrierId === bid.carrierId);
    const posting = postings.find((item) => item.postingId === bid.postingId);
    const lane = lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
    const score = scoreBidMatch({ load, bid, carrier, lane, posting });
    const governanceSignal = score.governanceSignalRequired
      ? buildGovernanceSignalFromMatch({ load, bid, carrier, lane, posting }, score)
      : null;
    if (governanceSignal) await persistSilGovernanceSignal(governanceSignal);

    res.json({
      load,
      bid: { ...bid, score },
      carrier: carrier ?? null,
      lane: lane ?? null,
      posting: posting ?? null,
      governanceSignal,
    });
  });

  router.patch("/load-board/bids/:bidId/commercials", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const bid = (await listSilBids({ workspaceId })).find((item) => item.bidId === req.params.bidId);
    if (!bid) return res.status(404).json({ error: "Bid not found" });

    let result;
    try {
    result = await updateSilBidCommercials(req.params.bidId, {
      counterOfferRate:
        req.body?.counterOfferRate === undefined ? undefined : Number(req.body.counterOfferRate),
      counterOfferStatus: req.body?.counterOfferStatus,
      fuelSurcharge: req.body?.fuelSurcharge === undefined ? undefined : Number(req.body.fuelSurcharge),
      accessorialTotal: req.body?.accessorialTotal === undefined ? undefined : Number(req.body.accessorialTotal),
      lumperFee: req.body?.lumperFee === undefined ? undefined : Number(req.body.lumperFee),
      detentionEstimate: req.body?.detentionEstimate === undefined ? undefined : Number(req.body.detentionEstimate),
      expiresAt: req.body?.expiresAt,
      message: req.body?.message,
      status: req.body?.status,
      actor: req.body?.actor,
      evidence: req.body?.evidence,
    }, workspaceId);
    } catch (error) {
      if (error instanceof SilBidConflictError) return res.status(409).json({ error: bidConflictText[error.message] || error.message, code: error.message });
      throw error;
    }
    if (!result) return res.status(404).json({ error: "Bid not found" });
    res.json(result);
  });

  router.post("/load-board/bids/:bidId/tender-response", async (req: Request, res: Response) => {
    const responseType = req.body?.responseType;
    if (!["QUOTE", "ACCEPT_TENDER", "DECLINE_TENDER", "COUNTER", "REQUEST_MORE_INFO", "INFO_PROVIDED", "COUNTER_ACCEPTED", "COUNTER_REJECTED"].includes(responseType)) {
      return res.status(400).json({ error: "responseType must be QUOTE, ACCEPT_TENDER, DECLINE_TENDER, COUNTER, REQUEST_MORE_INFO, INFO_PROVIDED, COUNTER_ACCEPTED, or COUNTER_REJECTED" });
    }

    const workspaceId = requestWorkspaceId(req);
    const bid = (await listSilBids({ workspaceId })).find((item) => item.bidId === req.params.bidId);
    if (!bid) return res.status(404).json({ error: "Bid not found" });

    let result;
    try {
    result = await recordSilTenderResponse(req.params.bidId, {
      responseType,
      status: req.body?.status,
      rate: req.body?.rate === undefined ? undefined : Number(req.body.rate),
      message: req.body?.message,
      evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : undefined,
      actor: req.body?.actor,
    }, workspaceId);
    } catch (error) {
      if (error instanceof SilBidConflictError) return res.status(409).json({ error: bidConflictText[error.message] || error.message, code: error.message });
      throw error;
    }
    if (!result) return res.status(404).json({ error: "Bid not found" });
    res.json(result);
  });

  router.post("/load-board/bids/:bidId/decision", async (req: Request, res: Response) => {
    const decision = req.body?.decision as BidState | undefined;
    if (!decision || !["SHORTLISTED", "REJECTED", "AWARDED", "WITHDRAWN"].includes(decision)) {
      return res.status(400).json({ error: "decision must be SHORTLISTED, REJECTED, AWARDED, or WITHDRAWN" });
    }

    const workspaceId = requestWorkspaceId(req);
    const [bids, loads, carriers, postings, lanes, shipments] = await Promise.all([
      listSilBids({ workspaceId }),
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilShipments({ workspaceId }),
    ]);
    const bid = bids.find((item) => item.bidId === req.params.bidId);
    if (!bid) return res.status(404).json({ error: "Bid not found" });

    const load = loads.find((item) => item.loadId === bid.loadId);
    if (!load) return res.status(404).json({ error: "Load not found for bid" });

    const carrier = carriers.find((item) => item.carrierId === bid.carrierId);
    const posting = postings.find((item) => item.postingId === bid.postingId);
    const lane = lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
    const score = scoreBidMatch({ load, bid, carrier, lane, posting });
    const shipment = shipments.find((item) => item.loadId === load.loadId);
    const readiness =
      decision === "AWARDED" ? buildDispatchReadiness({ load, bid, carrier, lane, posting, shipment }) : null;
    if (readiness?.status === "HOLD" && !req.body?.overrideReadiness) {
      return res.status(409).json({
        error: "Dispatch readiness is HOLD. Route readiness review before award.",
        readiness,
      });
    }
    if (readiness?.status === "HOLD" && req.body?.overrideReadiness) {
      const overrideError = readinessOverrideError(req.body);
      if (overrideError) return res.status(403).json({ error: overrideError, readiness });
    }
    let updatedBid;
    try {
      updatedBid = await updateSilBidStatus(bid.bidId, decision, workspaceId);
    } catch (error) {
      if (error instanceof SilBidConflictError) return res.status(409).json({ error: bidConflictText[error.message] || error.message, code: error.message });
      throw error;
    }
    const governanceSignal =
      decision === "AWARDED" && (readiness?.governanceSignal || score.governanceSignalRequired)
        ? readiness?.governanceSignal ?? buildGovernanceSignalFromMatch({ load, bid, carrier, lane, posting }, score)
        : null;
    if (governanceSignal) await persistSilGovernanceSignal(governanceSignal, "READY_FOR_ENCOMPAX");

    const event = await persistSilWorkflowEvent({
      eventId: `sil_evt_bid_decision_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      eventType: decision === "AWARDED" ? "CARRIER_AWARDED" : "BID_REVIEWED",
      occurredAt: new Date().toISOString(),
      actor: req.body?.actor ?? "operator",
      source: "USER",
      workspaceId: bid.workspaceId,
      loadId: bid.loadId,
      bidId: bid.bidId,
      carrierId: bid.carrierId,
      previousState: bid.status,
      nextState: decision,
      summary: `Bid ${bid.bidId} moved from ${bid.status} to ${decision}.`,
      evidence: [
        `Decision: ${decision}`,
        `Score: ${score.score}`,
        ...(readiness ? [`Dispatch readiness: ${readiness.status}`, `Readiness score: ${readiness.score}`] : []),
        ...(Array.isArray(req.body?.evidence) ? req.body.evidence : score.evidence),
      ],
      governanceSignal: governanceSignal ?? undefined,
    });

    let shipmentResult: Awaited<ReturnType<typeof createSilShipmentFromAward>> | null = null;
    let marengoDelivery: Awaited<ReturnType<typeof publishLoadToMarengo>> | null = null;
    if (decision === "AWARDED" && updatedBid) {
      await updateSilLoadStatus(load.loadId, "CARRIER_SELECTED", load.workspaceId);
      load.status = "CARRIER_SELECTED";
      shipmentResult = await createSilShipmentFromAward({
        load,
        bid: updatedBid,
        carrier,
        actor: req.body?.actor,
      });
      try {
        marengoDelivery = await publishLoadToMarengo(load, req.headers.authorization ?? "");
      } catch (error) {
        marengoDelivery = {
          signal: buildMarengoForecastInput({ load, shipment: shipmentResult.shipment }),
          bridge: {
            sent: false,
            status: 502,
            response: { error: error instanceof Error ? error.message : "Marengo publication failed" },
          },
        };
      }
    }

    const overrideEvent =
      decision === "AWARDED" && req.body?.overrideReadiness && readiness
        ? await persistSilWorkflowEvent({
            eventId: `sil_evt_award_override_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            eventType: "DISPATCH_READINESS_CHECKED",
            occurredAt: new Date().toISOString(),
            actor: req.body?.actor ?? "operator",
            source: "USER",
            workspaceId: bid.workspaceId,
            loadId: bid.loadId,
            bidId: bid.bidId,
            carrierId: bid.carrierId,
            previousState: bid.status,
            nextState: decision,
            summary: `Authorized award override recorded for ${bid.loadId}.`,
            evidence: [
              `Override actor role: ${req.body.actorRole}`,
              `Override reason: ${req.body.overrideReason}`,
              `Readiness status: ${readiness.status}`,
              `Readiness score: ${readiness.score}`,
              ...readiness.blockingReasons.map((reason) => `Blocking: ${reason}`),
              ...readiness.reviewReasons.map((reason) => `Review: ${reason}`),
              ...(Array.isArray(req.body?.evidence) ? req.body.evidence : []),
            ],
            governanceSignal: governanceSignal ?? undefined,
          })
        : null;

    res.json({ bid: updatedBid, score, readiness, governanceSignal, event, overrideEvent, shipmentResult, marengoDelivery });
  });

  router.get("/matching/recommendations", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, postings, bids, carriers, lanes] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilBids({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilLanes({ workspaceId }),
    ]);
    const recommendations = loads.map((load) => {
      const posting = postings.find((item) => item.loadId === load.loadId);
      return {
        load,
        posting: posting ?? null,
        bids: buildLoadRecommendations({ load, posting, bids, carriers, lanes }),
      };
    });

    res.json({ count: recommendations.length, recommendations });
  });

  router.get("/matching/carrier-eligibility/:loadId", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, carriers, lanes] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilLanes({ workspaceId }),
    ]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const recommendations = buildCarrierEligibilityRecommendations({ load, carriers, lanes });
    res.json({ count: recommendations.length, recommendations });
  });

  router.post("/matching/carrier-eligibility/:loadId/invite-packet", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, carriers, lanes, postings] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilPostings({ workspaceId }),
    ]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const recommendations = buildCarrierEligibilityRecommendations({ load, carriers, lanes });
    const selectedRecommendations = recommendations.filter((carrier) =>
      ["INVITE", "INVITE_WITH_REVIEW"].includes(carrier.inviteRecommendation)
    );
    const invitedCarrierIds = selectedRecommendations.map((carrier) => carrier.carrierId);
    const governanceReasons = [
      ...selectedRecommendations
        .filter((carrier) => carrier.governanceReviewRequired)
        .map((carrier) => `${carrier.carrierName} requires governance review before invite.`),
      ...(selectedRecommendations.length < 2 ? ["Invite packet has fewer than two eligible carrier options."] : []),
      ...recommendations
        .filter((carrier) => carrier.blocked)
        .map((carrier) => `${carrier.carrierName} excluded because carrier is blocked.`),
    ];
    const primaryPosting = postings.find((posting) => posting.loadId === load.loadId) ?? null;
    const severity: SilSeverity = governanceReasons.length > 1 ? "HIGH" : governanceReasons.length === 1 ? "MEDIUM" : "LOW";
    const packet = {
      loadId: load.loadId,
      postingId: primaryPosting?.postingId ?? null,
      invitedCarrierIds,
      selectedRecommendations,
      excludedCarrierIds: recommendations
        .filter((carrier) => !invitedCarrierIds.includes(carrier.carrierId))
        .map((carrier) => carrier.carrierId),
      governanceReviewRequired: governanceReasons.length > 0,
      governanceReasons,
      createdAt: new Date().toISOString(),
    };
    const governanceSignal: SilGovernanceSignalDraft | null =
      governanceReasons.length > 0
        ? {
            workspaceId,
            signalType: "CARRIER_INVITE_REVIEW" as const,
            sourceModule: "SHIPMENT_INTELLIGENCE_LAYER" as const,
            severity,
            confidenceScore: severity === "HIGH" ? 0.86 : 0.74,
            description: `Carrier invite packet for ${load.customerName ?? load.customerId} requires governed review.`,
            businessDomains: ["TRANSPORTATION", "FREIGHT_BROKERAGE", "RISK"],
            affectedEntities: {
              loads: [load.loadId],
              carriers: invitedCarrierIds,
              customers: [load.customerId],
            },
            metrics: {
              invited_carrier_count: invitedCarrierIds.length,
              excluded_carrier_count: packet.excludedCarrierIds.length,
              governance_reason_count: governanceReasons.length,
            },
            tags: ["sil", "carrier-invite", "brokerage", severity.toLowerCase()],
            recommendedActions: [
              {
                actionType: "REVIEW_CARRIER_INVITE_PACKET",
                targetModule: "PLATFORM_OVERVIEW" as const,
                priority: severity === "HIGH" ? "HIGH" : "MEDIUM",
                description: "Review carrier invite list before posting outreach is committed.",
              },
            ],
            rawPayloadRef: `sil:invite-packet:${load.loadId}`,
          }
        : null;
    if (governanceSignal) await persistSilGovernanceSignal(governanceSignal, "READY_FOR_ENCOMPAX");

    const event = await persistSilWorkflowEvent({
      eventId: `sil_evt_invite_packet_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      eventType: governanceSignal ? "GOVERNANCE_SIGNAL_CREATED" : "LOAD_POSTED",
      occurredAt: packet.createdAt,
      actor: req.body?.actor ?? "operator",
      source: "USER",
      workspaceId,
      loadId: load.loadId,
      summary: `Carrier invite packet created for ${load.loadId}.`,
      evidence: [
        `Invited carriers: ${invitedCarrierIds.join(", ") || "none"}`,
        `Governance review required: ${packet.governanceReviewRequired}`,
        ...governanceReasons,
      ],
      governanceSignal: governanceSignal ?? undefined,
    });

    res.status(201).json({ packet, governanceSignal, event });
  });

  router.get("/dispatch/readiness/:loadId", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, postings, bids, carriers, lanes, shipments] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilBids({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilShipments({ workspaceId }),
    ]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const posting = postings.find((item) => item.loadId === load.loadId);
    const candidateBids = buildLoadRecommendations({ load, posting, bids, carriers, lanes }).filter((bid) =>
      ["RECEIVED", "SHORTLISTED", "AWARDED"].includes(bid.status)
    );
    const bid =
      (req.query.bidId ? candidateBids.find((item) => item.bidId === req.query.bidId) : undefined) ??
      candidateBids[0] ??
      bids.find((item) => item.loadId === load.loadId);
    const carrier = bid ? carriers.find((item) => item.carrierId === bid.carrierId) : undefined;
    const lane = lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
    const shipment = shipments.find((item) => item.loadId === load.loadId);
    const readiness = buildDispatchReadiness({ load, bid, carrier, lane, posting, shipment });

    res.json({ readiness });
  });

  router.post("/dispatch/readiness/:loadId/review", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, postings, bids, carriers, lanes, shipments] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilPostings({ workspaceId }),
      listSilBids({ workspaceId }),
      listSilCarriers({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilShipments({ workspaceId }),
    ]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const posting = postings.find((item) => item.loadId === load.loadId);
    const candidateBids = buildLoadRecommendations({ load, posting, bids, carriers, lanes }).filter((bid) =>
      ["RECEIVED", "SHORTLISTED", "AWARDED"].includes(bid.status)
    );
    const bid =
      (req.body?.bidId ? candidateBids.find((item) => item.bidId === req.body.bidId) : undefined) ??
      candidateBids[0] ??
      bids.find((item) => item.loadId === load.loadId);
    const carrier = bid ? carriers.find((item) => item.carrierId === bid.carrierId) : undefined;
    const lane = lanes.find(
      (item) =>
        item.originRegion === load.origin.state &&
        item.destinationRegion === load.destination.state &&
        item.mode === load.mode &&
        item.equipmentType === load.equipmentType
    );
    const shipment = shipments.find((item) => item.loadId === load.loadId);
    const readiness = buildDispatchReadiness({ load, bid, carrier, lane, posting, shipment });
    const governanceSignal = readiness.governanceSignal ?? null;
    if (governanceSignal) await persistSilGovernanceSignal(governanceSignal, "READY_FOR_ENCOMPAX");

    const event = await persistSilWorkflowEvent({
      eventId: `sil_evt_dispatch_readiness_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      eventType: "DISPATCH_READINESS_CHECKED",
      occurredAt: new Date().toISOString(),
      actor: req.body?.actor ?? "operator",
      source: "USER",
      workspaceId: load.workspaceId,
      loadId: load.loadId,
      shipmentId: shipment?.shipmentId,
      bidId: bid?.bidId,
      carrierId: bid?.carrierId,
      summary: `Dispatch readiness for ${load.loadId} returned ${readiness.status}.`,
      evidence: [
        `Readiness score: ${readiness.score}`,
        ...readiness.blockingReasons.map((reason) => `Blocking: ${reason}`),
        ...readiness.reviewReasons.map((reason) => `Review: ${reason}`),
        ...(Array.isArray(req.body?.evidence) ? req.body.evidence : readiness.evidence),
      ],
      governanceSignal: governanceSignal ?? undefined,
    });

    res.status(governanceSignal ? 201 : 200).json({ readiness, governanceSignal, event });
  });

  router.get("/carrier-quotes/:loadId", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, carriers] = await Promise.all([listSilLoads({ workspaceId }), listSilCarriers({ workspaceId })]);
    const load = loads.find((item) => item.loadId === req.params.loadId);
    if (!load) return res.status(404).json({ error: "Load not found" });

    const provider = (req.query.provider as SilCarrierProvider | undefined) ?? "MOCK";
    const quotes = requestCarrierQuotes({ provider, load, carriers });
    res.json({ count: quotes.length, quotes });
  });

  router.get("/tracking/:shipmentId", async (req: Request, res: Response) => {
    const shipments = await listSilShipments({ workspaceId: requestWorkspaceId(req) });
    const shipment = shipments.find((item) => item.shipmentId === req.params.shipmentId);
    if (!shipment) return res.status(404).json({ error: "Shipment not found" });

    const provider = req.query.provider as SilCarrierProvider | undefined;
    const trackingUpdate = requestTrackingUpdate({ provider, shipment });
    res.json({ trackingUpdate });
  });

  router.get("/market-rates", async (req: Request, res: Response) => {
    const marketRates = await listSilMarketRates({ workspaceId: requestWorkspaceId(req) });
    res.json({ count: marketRates.length, marketRates });
  });

  router.get("/market-rates/analyze", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    const [loads, bids, lanes, marketRates, carriers] = await Promise.all([
      listSilLoads({ workspaceId }),
      listSilBids({ workspaceId }),
      listSilLanes({ workspaceId }),
      listSilMarketRates({ workspaceId }),
      listSilCarriers({ workspaceId }),
    ]);
    const load = loads.find((item) => item.loadId === req.query.loadId);
    if (!load) return res.status(404).json({ error: "Valid loadId query parameter is required" });

    const bid = req.query.bidId ? bids.find((item) => item.bidId === req.query.bidId && item.loadId === load.loadId) : undefined;
    const lane = laneForLoad(load, lanes);
    // The lane rate and margin signals are saved by signal evaluation, which
    // runs after any bid change; this check only shows them.
    const analysis = analyzeMarketRate({
      load,
      bid,
      lane,
      observations: marketRates,
      carrierNames: Object.fromEntries(carriers.map((carrier) => [carrier.carrierId, carrier.carrierName])),
    });

    res.json({ analysis });
  });

  router.get("/governance-signals", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    await buildGeneratedGovernanceSignals(workspaceId);
    // Durable list, without signals whose condition has cleared.
    const governanceSignals = (await listSilGovernanceSignalEnvelopes({ workspaceId }))
      .filter((envelope) => envelope.status !== "RESOLVED")
      .map((envelope) => ({ ...envelope.signal, signalId: envelope.signalId, status: envelope.status }));
    res.json({ count: governanceSignals.length, governanceSignals });
  });

  router.post("/signals/evaluate", async (req: Request, res: Response) => {
    const result = await evaluateOperationalSignals(requestWorkspaceId(req), { force: true });
    if (!result) return res.status(400).json({ error: "An organization is required." });
    const { signals, performance: _performance, ...summary } = result;
    res.json({ ...summary, signals });
  });

  // SIL's calendar (read-only), shown in Encompax under Mail > Calendar to
  // people the organization gives access.
  router.get("/calendar", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    if (!workspaceId) return res.status(400).json({ error: "An organization is required." });
    const range = calendarRange(req.query.from, req.query.to);
    if ("error" in range) return res.status(400).json({ error: range.error });
    res.setHeader("Cache-Control", "private, no-store");
    const feed = await getCalendarFeed(workspaceId, range);
    res.json({ module: "sil", from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString(), ...feed });
  });

  router.get("/tender-performance", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    if (!workspaceId) return res.status(400).json({ error: "An organization is required." });
    const days = Math.round(Number(req.query.days ?? 90));
    if (!Number.isFinite(days) || days < 7 || days > 365) return res.status(400).json({ error: "days must be between 7 and 365." });
    res.json(await getTenderPerformance(workspaceId, days));
  });

  router.get("/governance-signals/envelopes", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    await buildGeneratedGovernanceSignals(workspaceId);
    const records = await listSilGovernanceSignalEnvelopes({
      workspaceId,
      status: req.query.status as string | undefined,
    });

    res.json({ count: records.length, records });
  });

  router.get("/governance-signals/:signalId/platform-payload", async (req: Request, res: Response) => {
    const signalId = decodeURIComponent(req.params.signalId);
    const records = await listSilGovernanceSignalEnvelopes({
      workspaceId: requestWorkspaceId(req),
    });
    const record = records.find((item) => item.signalId === signalId);
    if (!record) return res.status(404).json({ error: "SIL governance signal not found" });

    res.json({
      signalId,
      status: record.status,
      payload: buildEncompaxPlatformOverviewPayload(signalId, record.signal),
    });
  });

  router.post("/governance-signals/:signalId/send-to-encompax", async (req: Request, res: Response) => {
    const signalId = decodeURIComponent(req.params.signalId);
    const records = await listSilGovernanceSignalEnvelopes({
      workspaceId: requestWorkspaceId(req),
    });
    const record = records.find((item) => item.signalId === signalId);
    if (!record) return res.status(404).json({ error: "SIL governance signal not found" });

    const result = await sendSignalToEncompaxPlatformOverview(signalId, record.signal, req.headers.authorization ?? "");
    const status = result.sent ? "SENT_TO_ENCOMPAX" : "ENCOMPAX_SEND_FAILED";
    const updated = await updateSilGovernanceSignalStatus(signalId, status, requestWorkspaceId(req));

    res.status(result.sent ? 200 : 502).json({
      success: result.sent,
      updated,
      bridge: result,
    });
  });

  router.post("/governance-signals/send-ready-to-encompax", async (req: Request, res: Response) => {
    const workspaceId = requestWorkspaceId(req);
    await buildGeneratedGovernanceSignals(workspaceId);
    const readySignals = await listSilGovernanceSignalEnvelopes({
      workspaceId,
      status: (req.body?.status as string | undefined) ?? "READY_FOR_ENCOMPAX",
    });

    const results: Array<{
      signalId: string;
      success: boolean;
      updated: Awaited<ReturnType<typeof updateSilGovernanceSignalStatus>>;
      bridge: Awaited<ReturnType<typeof sendSignalToEncompaxPlatformOverview>>;
    }> = [];
    for (const record of readySignals) {
      const bridge = await sendSignalToEncompaxPlatformOverview(
        record.signalId,
        record.signal,
        req.headers.authorization ?? ""
      );
      const status = bridge.sent ? "SENT_TO_ENCOMPAX" : "ENCOMPAX_SEND_FAILED";
      const updated = await updateSilGovernanceSignalStatus(record.signalId, status, requestWorkspaceId(req));
      results.push({ signalId: record.signalId, success: bridge.sent, updated, bridge });
    }

    res.status(results.every((result) => result.success) ? 200 : 207).json({
      count: results.length,
      sentCount: results.filter((result) => result.success).length,
      failedCount: results.filter((result) => !result.success).length,
      results,
    });
  });

  router.get("/workflow-events", async (req: Request, res: Response) => {
    const memoryEvents = listWorkflowEvents({
      loadId: req.query.loadId as string | undefined,
      shipmentId: req.query.shipmentId as string | undefined,
      bidId: req.query.bidId as string | undefined,
      workspaceId: requestWorkspaceId(req),
    });
    await Promise.all(memoryEvents.map((event) => persistSilWorkflowEvent(event)));
    const events = await listPersistedWorkflowEvents({
      loadId: req.query.loadId as string | undefined,
      shipmentId: req.query.shipmentId as string | undefined,
      bidId: req.query.bidId as string | undefined,
      workspaceId: requestWorkspaceId(req),
    });
    res.json({ count: events.length, events });
  });

  router.get("/lean/templates", async (_req: Request, res: Response) => {
    const templates = await listSilLeanTemplates();
    res.json({ count: templates.length, templates });
  });

  router.get("/lean/records", async (req: Request, res: Response) => {
    const records = await listSilLeanRecords({
      organization: req.query.organization as string | undefined,
      templateId: req.query.templateId as string | undefined,
      status: req.query.status as string | undefined,
      workspaceId: requestWorkspaceId(req),
    });
    res.json({ count: records.length, records });
  });

  router.post("/lean/records", async (req: Request, res: Response) => {
    const required = ["templateId", "organization", "program"];
    const missing = required.filter((field) => req.body?.[field] === undefined);
    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing required LEAN record fields: ${missing.join(", ")}` });
    }

    const result = await createSilLeanRecord({ ...req.body, workspaceId: requestWorkspaceId(req) });
    res.status(201).json(result);
  });

  app.use("/api/shipment-intelligence", router);
}
