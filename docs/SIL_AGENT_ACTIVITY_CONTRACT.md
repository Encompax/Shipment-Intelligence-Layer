# SIL Agent Activity Contract

SIL can prepare evidence for agent review, but it does not own final governance authority. Encompax Core remains the system of record for seat routing, council decisions, human overrides, and audit permanence.

## Provider Readiness

The SIL backend exposes a read-only readiness endpoint:

```text
GET /api/shipment-intelligence/agent-activity/readiness
```

The endpoint reports whether provider credentials appear configured on the backend and whether the current workspace has enabled the provider. It never returns API keys or secrets.

Supported staged providers:

- `MANUAL`
- `OPENAI`
- `ANTHROPIC`
- `HUGGINGFACE`
- `GEMINI`

## Execution Boundary

Default execution mode is `DRY_RUN`. Live provider calls should remain disabled until:

- provider keys are stored in backend environment variables or Secret Manager
- per-review token and cost ceilings are configured
- the workspace has explicitly enabled the provider
- Encompax seat contracts are active
- audit capture includes provider, model reference, confidence, evidence, usage, and override reason

## Evidence Packets

SIL prepares operational packets for:

- load-board bid review
- dispatch readiness
- shipment exceptions
- document packets
- inbound receiving
- market-rate review

Those packets can be routed to Encompax Core for governed review before execution.

## Support Agent Transport

The current support agent is a deterministic `MANUAL` advisory implementation. It proves the interaction contract without calling an external model:

```text
GET  /api/shipment-intelligence/agent/contract
GET  /api/shipment-intelligence/loads/:loadId/agent/explanation
POST /api/shipment-intelligence/loads/:loadId/agent/messages
POST /api/shipment-intelligence/loads/:loadId/agent/proposals
GET  /api/shipment-intelligence/agent/governance-decisions
POST /api/shipment-intelligence/loads/:loadId/agent/execute
```

All production requests require a verified Firebase bearer token. The backend reloads the Encompax profile, requires active SIL access, and derives the workspace from `orgScope`; browser-supplied workspace identifiers cannot change tenant scope.

A proposal validates the load state transition, stores its evidence envelope, and publishes it to Platform Overview with `X-Encompax-Module: sil`. Execution requires a matching load, proposed state, and central `EXECUTE_ALLOWED` disposition. The local proposal is then marked `EXECUTED` to prevent replay. Conditional, missing, rejected, or unavailable decisions remain held.

### Reporting execution back to Encompax

Customer requests are approved in Encompax by the organization's own admins or the SIL module owners (Approval Queue, "Module requests"). After SIL acts on an approval it tells Encompax, so the approval can't be used again and Encompax can check that SIL did what was approved. Encompax contract: `docs/module-agent-governance-contract.md` in Encompax Core, "Reporting execution back".

- **Success.** SIL applies the change, marks the proposal `EXECUTED_REPORT_PENDING`, then calls `POST {ENCOMPAX_API_BASE_URL}/platform-overview/events/:eventId/execution` with the user's token, `X-Encompax-Module: sil` and `{ outcome: "EXECUTED", executionRef: "sil:<workspace>:<signalId>", executedAction: { affectedEntities: { loads: [loadId] }, metrics: { proposedState } } }`. When Encompax confirms it (200, or 409 `EXECUTION_ALREADY_REPORTED`), the proposal becomes `EXECUTED`.
- **Claim first, restart-safe.** SIL claims the proposal before it changes the load, and gives the claim back if the change can't be saved. Proposal status falls back to the Firestore record when the container's local database doesn't have it (after a Cloud Run restart or on a second instance), so a restart between approval and execution can't apply a change without recording it.
- **Report didn't get through.** The change stays applied and the proposal stays `EXECUTED_REPORT_PENDING`, which still blocks a second execution. `POST /api/shipment-intelligence/agent/proposals/:signalId/report-execution` resends it. The reference is the same, so Encompax recognizes the resend and raises no alert.
- **Failure.** If SIL refuses the transition or can't save it, nothing changes and SIL reports `{ outcome: "FAILED", failureReason }`. Encompax keeps the approval for a retry, up to 3 failed attempts, then holds it; a new proposal is needed.
- **Plain states.** `GET /agent/governance-decisions` adds a `view` to each decision: Waiting for approval, Approved, Approved with conditions, Not approved (with the approver's note), Carried out, Held after repeated failed attempts, Held (send again: older charter), or Held. Only Approved lets the assistant's "Execute approved" (or "Try again") button run.
- **Production.** `ENCOMPAX_API_BASE_URL` must point at Encompax Core's API (see `docs/sil-api-production-deploy.md`). Without it SIL falls back to `http://localhost:4000/api` and every proposal fails to send.

### Delivery outcomes (phase 5)

When a load reaches `DELIVERED` (a load transition, or its shipment's progress update), SIL reports the result of every request it carried out on that load to `POST /platform-overview/events/:eventId/outcome`.

- **What counts as on time.** The commitment is the delivery stop's appointment end, else the shipment's estimated delivery, else the load's `deliveryWindowEnd`. Delivered at or before it is `ON_TIME`; any later, even by a minute, is `LATE`; a load with no commitment is `NO_COMMITMENT`. Encompax checks the outcome against the two times and refuses one that doesn't match.
- **Only requests SIL carried out.** A request counts when its local status is `EXECUTED` and Encompax's feed shows it as carried out. A delivered load with no such request makes no call to Encompax.
- **Best effort, safe to resend.** A failed report never blocks the delivery; the response's `deliveryOutcomes` shows what was confirmed. `POST /loads/:loadId/report-delivery-outcome` sends the results again. Each request's reference (`sil:<workspace>:<signalId>:outcome`) is stable, so Encompax recognizes a resend as the same report.
- **What Encompax does with it.** Encompax keeps a track record per organization and request type. Once there are 10 results, a poor on-time rate lowers the confidence used to score new requests of that type (never raises it), and approvers see the track record on each request.

Rules are in `backend/src/services/shipmentIntelligence/governedExecution.ts` (`buildOutcomeReport`, `committedDeliveryTime`), reporting in `deliveryOutcomeReporter.ts`.

## Operator Surfaces

The web workspace exposes this contract through a compact operator conversation and action workspace attached to the selected load. It accepts questions and improvement ideas, responds with load-context evidence, and can prepare a transition draft. Drafting never submits a proposal. The operator reviews and submits separately, sees the latest governance disposition, and can execute only after approval. The UI does not receive provider credentials or decide whether execution is permitted.

A future mobile client should reuse the same authenticated endpoints and evidence envelope rather than introducing a separate agent or governance path. Device-specific capabilities may change presentation and notifications, but identity, organization scope, proposals, decisions, and execution authorization remain server-owned.
