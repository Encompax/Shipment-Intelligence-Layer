// Market rate check for one load (and optionally one bid). It uses the same lane
// band and margin rules as the signal evaluation (signalRules.ts), so the check
// and the signals list always agree. It doesn't save signals: evaluation does.
import {
  bidCommercials,
  commercialSignalsForBid,
  laneMarketBand,
  SIGNAL_RULES,
} from "./signalRules";
import {
  SilBid,
  SilLaneProfile,
  SilLoad,
  SilMarketRateAnalysis,
  SilMarketRateObservation,
  SilSeverity,
} from "./types";
import { recordWorkflowEvent } from "./workflowEventService";

const round = (value: number) => Math.round(value * 100) / 100;
const ORDER: SilSeverity[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

export function analyzeMarketRate(input: {
  load: SilLoad;
  lane?: SilLaneProfile;
  bid?: SilBid;
  observations?: SilMarketRateObservation[];
  carrierNames?: Record<string, string>;
  now?: Date;
}): SilMarketRateAnalysis {
  const now = input.now ?? new Date();
  const band = input.lane ? laneMarketBand(input.lane.laneId, input.observations, now) : null;
  const view = input.bid ? bidCommercials(input.load, input.bid, band) : null;
  const signals = input.bid && view
    ? commercialSignalsForBid(
        { workspaceId: input.load.workspaceId ?? "", carrierNames: input.carrierNames },
        input.load,
        input.bid,
        input.lane,
        band,
        view
      )
    : [];

  const marketMedianRate = band?.median ?? input.lane?.marketRateMedian ?? undefined;
  const bidRate = input.bid?.bidRate;
  const rateBasis = view?.totalCost ?? input.load.targetBuyRate;
  const rateVariancePercent =
    rateBasis !== undefined && marketMedianRate ? round(((rateBasis - marketMedianRate) / marketMedianRate) * 100) : undefined;
  const projectedMargin = view?.projectedMargin ?? undefined;
  const marginVariance =
    projectedMargin !== undefined && view?.marginTarget != null ? round(projectedMargin - view.marginTarget) : undefined;
  const pressureLevel = signals.reduce<SilSeverity>(
    (worst, signal) => (ORDER.indexOf(signal.severity) > ORDER.indexOf(worst) ? signal.severity : worst),
    "LOW"
  );

  const evidence = [
    band?.enough
      ? `Market band: ${band.low} to ${band.high} (median ${band.median}), ${band.points} rates in the last ${SIGNAL_RULES.marketWindowDays} days`
      : band
        ? `Market band unavailable: needs at least ${SIGNAL_RULES.marketMinPoints} rates on this lane from the last ${SIGNAL_RULES.marketWindowDays} days (has ${band.points})`
        : "Market band unavailable: no lane matches this load",
    bidRate !== undefined ? `Bid rate: ${bidRate}` : "Bid rate unavailable",
    view ? `Bid total cost with accessorials: ${view.totalCost}` : "Bid total cost unavailable",
    view?.outsideBandPercent != null
      ? `${view.outsideBandPercent}% ${view.laneRateStatus === "ABOVE_BAND" ? "above" : "below"} the market band`
      : view?.laneRateStatus === "WITHIN_BAND"
        ? "Within the market band"
        : "Not compared with the market band",
    !view
      ? "Margin needs a bid"
      : view.sellTotal === null
        ? "Margin unknown: the load has no sell rate"
        : `Projected margin: ${view.projectedMargin} on a sell total of ${view.sellTotal}${view.marginTarget !== null ? ` (target ${view.marginTarget})` : ""}`,
  ];

  const analysis: SilMarketRateAnalysis = {
    laneId: input.lane?.laneId ?? "unmatched-lane",
    loadId: input.load.loadId,
    bidId: input.bid?.bidId,
    marketMedianRate,
    marketBand: band ? { low: band.low, median: band.median, high: band.high, points: band.points, enough: band.enough } : undefined,
    bidRate,
    bidTotalCost: view?.totalCost,
    targetBuyRate: input.load.targetBuyRate,
    targetSellRate: input.load.targetSellRate,
    projectedMargin,
    marginTarget: view?.marginTarget ?? undefined,
    marginStatus: view?.marginStatus,
    laneRateStatus: view?.laneRateStatus,
    outsideBandPercent: view?.outsideBandPercent ?? undefined,
    rateVariancePercent,
    marginVariance,
    pressureLevel,
    evidence,
    signals,
    governanceSignal: signals.find((signal) => signal.severity === pressureLevel),
  };

  recordWorkflowEvent({
    eventType: "BID_REVIEWED",
    loadId: input.load.loadId,
    bidId: input.bid?.bidId,
    carrierId: input.bid?.carrierId,
    summary: `Market rate analysis completed with ${analysis.pressureLevel} pressure.`,
    evidence,
  });

  return analysis;
}
