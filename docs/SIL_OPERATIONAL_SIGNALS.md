# SIL Operational Signals

Rule-based signals for tender response delay, appointment breach risk, load at
risk, lane rate exception, broker margin risk and carrier falloff risk, plus
tender performance. The rules are pure functions in
`backend/src/services/shipmentIntelligence/signalRules.ts`, with every threshold in
`SIGNAL_RULES`. Signals are advisory: they never change a load, tender, bid or
shipment, and sending one to Encompax stays a person's action.

## When Rules Run

There is no scheduler. Rules run for an organization when someone opens SIL's
signal list or overview, at most every 5 minutes, and on the next read after any
successful change in that organization (including a carrier answering a tender).
`POST /api/shipment-intelligence/signals/evaluate` runs them immediately. A
time-based condition is therefore noticed only once someone uses SIL; a scheduled
check would need Cloud Scheduler and is a separate decision.

Each signal is stored once per organization, type, load (or shipment) and
carrier, so re-checking updates it. Only changed signals are written. A status
someone has set is kept. When the condition clears, the signal is marked
`RESOLVED` and drops out of `GET /governance-signals`; it stays in
`/governance-signals/envelopes`. Load at risk is one signal per load: the carrier
is in its metrics, so awarding a carrier updates the same signal.

## Primary and Secondary Carriers

Lane awards are the routing guide. An award's type is `PRIMARY`, `BACKUP` or
`SPOT`. TMS exports often rank carriers instead: rank 1 for the primary carrier
and 999 (or any other rank) for secondary carriers. `POST /api/lanes/:laneId/awards`
accepts an optional `routingRank` (1 to 9999): rank 1 makes the award `PRIMARY`,
any other rank `BACKUP`, and a conflicting `awardType` is refused. Where a rank is
recorded it decides the role; otherwise `PRIMARY` awards are primary and the rest
secondary.

## Tender Response Delay

Three separate cases, each with `metrics.tender_method`:

| Method | Fires when | Severity |
| --- | --- | --- |
| `ROUTING_GUIDE` | A load built and tendered to the lane's awarded carrier is past its response due time (2 h when none was set). | Medium; high at twice the window or pickup within 24 h; critical within 6 h. One level higher for a primary carrier below 80% acceptance over at least 5 tenders in 90 days. |
| `SPOT_QUOTE` | Carriers invited to quote (spot quote / request for bid) haven't quoted or declined after 4 h. | Medium; with no quotes at all, high when pickup is within 24 h and critical within 6 h. |
| `SPOT_AWARD` | An awarded load-board bid hasn't been accepted 2 h after the award. | Medium; high after 4 h or pickup within 24 h; critical within 6 h. |

A routing-guide delay for a primary carrier states its record, for example "It
has not accepted 5 of its last 7 primary tenders (90 days)."

## Tender Performance

`GET /api/shipment-intelligence/tender-performance?days=90` (7 to 365):

- `routingGuide.primary` and `routingGuide.secondary`: per carrier, tenders
  issued, accepted, rejected, expired, overdue (past due with no answer) and
  awaiting, with "not accepted" = rejected + expired + overdue and the acceptance
  rate. A retendered attempt is counted once.
- `spotQuote`: per carrier, invitations, quotes, declines, no response, response
  rate and median hours to quote, and for awarded spot bids how many were
  accepted, declined or not answered.

## Appointment Breach Risk

One signal per shipment, listing each stop at risk:

| Finding | Severity |
| --- | --- |
| Stop or appointment marked missed | Critical |
| No arrival 30 minutes after the appointment time | Critical |
| Appointment still only requested within 12 h of it | High |
| No appointment and the load's window opens within 24 h (6 h) | Medium (high) |
| Appointment outside the load's pickup or delivery window | Medium |

A pickup is treated as done once the shipment is in transit; a delivery once it
is delivered.

## Load at Risk

One signal per load (brokerage loads and planned loads):

- No carrier awarded and pickup within 24 h (high) or 6 h or already open (critical).
- Delivery window, or planned delivery time, passed without delivery (critical).
- A planned load whose tender was rejected or expired and not retendered
  (medium, raised by pickup time), naming the primary or secondary carrier.
- A planned load not yet tendered with pickup within 24 h.
- A high or critical tender delay or appointment risk on the same load.

## Appointments and Load Windows

An appointment and the load's window are two records of the same commitment. If
an appointment falls outside the window, one of them is wrong, so both signals
report it: the appointment signal (`appointment_and_load_window_disagree`, with
`related_signal` naming the load signal) and the load signal (reason
`APPOINTMENT_WINDOW_MISMATCH`). Correcting either record clears both.

## Lane Rate Exception

`LANE_RATE_EXCEPTION`, rule tag `lane-rate-band`, one per bid still in play
(received, shortlisted or awarded) on an open load. It compares the bid's total
cost with the lane's market band.

- The load's lane is the lane with the same origin and destination state, mode
  and equipment.
- The band comes from that lane's market rates observed in the last 30 days: the
  middle of their lows, medians and highs (a rate with no low or high uses its
  median). Fewer than 3 such rates is not enough, and no signal is raised.
- The bid's total cost is its rate plus fuel, accessorials, lumper and detention.
  An accepted counteroffer replaces the bid's rate.
- Outside the band by less than 8% is MEDIUM, 8% or more HIGH, 18% or more
  CRITICAL. Both directions count: a buy far over the market costs margin, and
  one far under it is more likely to fall off.

## Broker Margin Risk

`BROKER_MARGIN_RISK`, rule tag `broker-margin`, for the same bids. Projected
margin is the load's sell rate plus the customer's recoverable charges (fuel,
accessorials, lumper) minus the bid's total cost.

| Projected margin | Severity |
| --- | --- |
| Zero or less | CRITICAL |
| Under half the load's margin target | HIGH |
| Under the target | MEDIUM |
| At or over the target, or no target set and above zero | no signal |

A load with no sell rate raises no margin signal; the market rate check shows
"Margin unknown" for its bids.

Both rules run on the next read after a bid is created or its commercials,
counteroffer or status change, like every rule. A rejected, withdrawn or expired
bid stops counting, so its signals resolve. `GET /market-rates/analyze` uses the
same rules, so its pressure, band and margin status match the signal list; it
doesn't save signals itself.

Before these rules, the bid review and the market rate check raised these two
types per bid with their own thresholds. The bid review now routes a margin or
rate concern as a bid review (`LOAD_BOARD_BID_OPPORTUNITY`), and evaluation
resolves the older per-bid signals of these types (tagged `matching-engine` or
`market-rate`) whenever the rule doesn't raise the same one. The overview's
lane planning signal, which shares the `LANE_RATE_EXCEPTION` type, is not
affected.

## Carrier Falloff Risk

`CARRIER_FALLOFF_RISK`, rule tag `carrier-falloff`, one signal per carrier.

A falloff is a load-board carrier declining a load after it was awarded, or
backing out (declining after it had accepted). A decline before the award is
not a falloff. Routing-guide tender rejections are not counted as falloffs:
they are already measured by primary and secondary acceptance.

| Reason | Severity |
| --- | --- |
| Declined or backed out of a load that is still open and not re-covered | CRITICAL |
| 2 or more falloffs in the last 90 days | HIGH |
| Falloff rate of 20% or more | HIGH |
| Falloff rate of 10% or more | MEDIUM |
| Primary routing-guide acceptance under 80% (at least 5 tenders), when the carrier uses the same ID in both | MEDIUM |

- The falloff rate is falloffs over awards in the last 90 days, once the carrier
  has at least 5 awards there. With fewer, the carrier profile's imported
  `falloffRate` is used (a fraction such as 0.12, or a percent such as 12).
- The signal is raised only while it matters: the carrier has a bid in play
  (received, shortlisted or awarded) on an open load, or has just left a load
  uncovered. Its record stays in the metrics.
- Re-covering the load (awarding another carrier) or closing it ends the
  CRITICAL reason. The falloff still counts toward the 90-day record.

The load itself gets `LOAD_AT_RISK` with reason `CARRIER_FELL_OFF` (HIGH, or
higher as pickup nears), naming the carrier. A load keeps its "carrier
selected" status after the awarded carrier declines, so the load-at-risk check
treats a falloff with no carrier awarded since as uncovered; the "no carrier"
reason then applies as pickup nears, too.

## Calendar Feed

`GET /api/shipment-intelligence/calendar?from&to` returns SIL's scheduled items for the organization. The range can be at most 62 days; the default runs from 7 days back to 30 days ahead. The list is capped at 500 items, with `truncated` set when more exist.

- **What it lists:**
  - pickup and delivery windows (not for canceled loads);
  - stop appointments;
  - routing-guide tender response deadlines;
  - spot quote deadlines, 4 h after the earliest unanswered invite;
  - award acceptance deadlines, 2 h after the award;
  - planned pickups and deliveries.
- **Risk:** each item carries the highest open signal severity on its load.
- **Read-only:** items are built from the records each time. Nothing is stored and no record changes.
- **Where it shows:** Encompax shows the feed in Mail → Calendar to people the organization gives access (see Encompax Core `docs/calendar-sync.md`). Core calls the feed with the person's own sign-in, so SIL's usual organization and module checks apply.
