import {
  AwardParty,
  LoadPostingType,
  LoadRoute,
  LoadStatus,
  ShortageOrDamageStatus,
} from '../utils/loads.types';

/**
 * The Load module's state machine as one table, keyed by (route, from, trigger). Pure — no DB/IO,
 * unit-tested in stage-rules.test.ts. Domain services never name a target stage: they report what
 * happened (a trigger) and LoadStageService asks this table where that takes the load, so a stage
 * can't be skipped and a route can't take a step that isn't its own.
 *
 * Who may fire a trigger is checked twice: the route's requirePermission decides which people
 * reach the endpoint (docs/rbac.md), and `actors` here decides which kind of caller may take the
 * step at all (the driver app can't decide a POD; a shipper can't decide one on a Loadsmart load).
 */

export const STAGE_TRIGGERS = [
  'first_bid',
  'transporter_awarded',
  'loadsmart_awarded',
  'indent_accepted',
  'indent_rejected',
  'memo_accepted',
  'memo_rejected',
  'memo_rejected_indent',
  'trip_started',
  'reached_loading',
  'papers_complete',
  'left_loading',
  'reached_unloading',
  'pod_clean',
  'pod_issue',
  'issue_resolved',
  'invoice_issued',
  'transporter_invoice_uploaded',
  'payment_recorded',
  'settled',
  'truck_cancelled_new_truck',
  'truck_cancelled_reopen',
  'load_cancelled',
] as const;
export type StageTrigger = (typeof STAGE_TRIGGERS)[number];

/** The kind of caller taking a step. `ls_team` is Loadsmart staff on the ops console; `system` is
 *  a move nobody made by hand (a tracking event, or closing once the last condition is met). */
export const STAGE_ACTOR_TYPES = ['shipper', 'driver', 'transporter', 'ls_team', 'system'] as const;
export type StageActorType = (typeof STAGE_ACTOR_TYPES)[number];

/** A load's route for the table: its route, or `unrouted` while a market load has no winner. */
export type RouteKey = LoadRoute | 'unrouted';
const ALL_ROUTES: readonly RouteKey[] = ['loadsmart', 'own_transporter', 'indent', 'own_fleet'];
const NOT_LOADSMART: readonly RouteKey[] = ['own_transporter', 'indent', 'own_fleet'];
const EXECUTION_ACTORS: readonly StageActorType[] = ['driver', 'shipper', 'ls_team', 'system'];
const TRUCK_CANCELLABLE: readonly LoadStatus[] = [
  'truck_assigned',
  'in_transit_loading',
  'reached_loading',
];
/** "Cancel should exist up to the point the truck is loaded." */
const LOAD_CANCELLABLE_STAGES: readonly LoadStatus[] = [
  'created',
  'bids_received',
  ...TRUCK_CANCELLABLE,
];

/** The load fields the rules read. Requirements see the load as it will be after the move: the
 *  caller's fields and the rule's own effect applied over the stored row. */
export interface StageRuleLoad {
  status: LoadStatus;
  postingType: LoadPostingType;
  route: LoadRoute | null;
  awardedParty: AwardParty | null;
  transporterId: string | null;
  vehicleNumber: string | null;
  memoAcceptedAt: Date | null;
  invoiceNumber: string | null;
  invoiceFileKey: string | null;
  ewayBillNumber: string | null;
  ewayBillFileKey: string | null;
  elrFileKey: string | null;
  /** The generated e-LR (loads/elr/) — separate from elrFileKey, the signed LR. */
  elrDocumentFileKey: string | null;
  lsPapersApprovedAt: Date | null;
  podFileKey: string | null;
  podStatus: string | null;
  shortageOrDamage: ShortageOrDamageStatus | null;
  deliveryIssueSettledAt: Date | null;
  transporterInvoiceFileKey: string | null;
  /** The agreed advance share; 0 or null means there is no advance to pay. */
  advancePercentage: string | null;
  advancePaidAt: Date | null;
  balancePaidAt: Date | null;
  /** A Loadsmart load: the carrier advance is paid (In transit for unloading waits on it). */
  partnerAdvancePaidAt: Date | null;
  partnerBalancePaidAt: Date | null;
  cancelledAt: Date | null;
}

/** Own transporter / indent: is there an advance to pay before the load can close? None when the
 *  agreed advance is 0% (the shipper is never asked for one then). */
export const advanceDue = (load: Pick<StageRuleLoad, 'advancePercentage'>) =>
  Number(load.advancePercentage ?? 0) > 0;

/** Fields a rule itself writes with the move (the route, whose award it is). */
export type StageEffect = Partial<Pick<StageRuleLoad, 'route' | 'awardedParty' | 'postingType'>>;

export interface StageRule {
  trigger: StageTrigger;
  from: readonly LoadStatus[];
  /** Where the load goes. Equal to `from` for a step that changes who has it, not the stage. */
  to: LoadStatus;
  routes: readonly RouteKey[];
  actors: readonly StageActorType[];
  /** What the load as it stands (before this move's fields and effect) must already be. */
  before?: (load: StageRuleLoad) => string[];
  /** What's missing for the move, as short labels; empty when nothing is. */
  requires?: (load: StageRuleLoad) => string[];
  effect?: (load: StageRuleLoad) => StageEffect;
}

const need = (...checks: [boolean, string][]) =>
  checks.filter(([ok]) => !ok).map(([, label]) => label);

/** "3 papers move it to Loaded": invoice, e-way bill and the signed LR. Weighing slip and truck
 *  photos are optional; the LR number isn't required — only the signed copy. */
export function missingLoadingPapers(load: StageRuleLoad): string[] {
  return need(
    [!!load.invoiceNumber, 'invoice number'],
    [!!load.invoiceFileKey, 'invoice'],
    [!!load.ewayBillNumber, 'e-way bill number'],
    [!!load.ewayBillFileKey, 'e-way bill'],
    [!!load.elrFileKey, 'signed LR'],
  );
}

/** A Loadsmart load's loading papers: the goods invoice and the e-way bill. The signed LR is not
 *  needed to load and release the truck: the driver can upload it on the way, and delivery
 *  waits for it (missingLoadsmartSignedLr). The loading slip is needed only for the advance. */
export function missingLoadsmartLoadingPapers(
  load: Pick<
    StageRuleLoad,
    | 'invoiceNumber'
    | 'invoiceFileKey'
    | 'ewayBillNumber'
    | 'ewayBillFileKey'
    | 'elrFileKey'
    | 'elrDocumentFileKey'
  >,
): string[] {
  return need(
    [!!load.invoiceNumber, 'invoice number'],
    [!!load.invoiceFileKey, 'invoice'],
    [!!load.ewayBillNumber, 'e-way bill number'],
    [!!load.ewayBillFileKey, 'e-way bill'],
  );
}

/** A Loadsmart load is marked delivered only with the signed LR on it (an issued e-LR alone is
 *  not the signed copy). Released without one, the driver uploads it before the POD. */
export const missingLoadsmartSignedLr = (load: Pick<StageRuleLoad, 'elrFileKey'>): string[] =>
  need([!!load.elrFileKey, 'signed LR']);

const podDecided = (load: StageRuleLoad) =>
  need([!!load.podFileKey, 'POD'], [load.podStatus === 'accepted', 'POD accepted']);

/** "Closing needs e-LR/LR and POD", on every route. Loaded checks the signed LR too, but a
 *  Loadsmart truck can be released without one (the shipper's "Release the truck"), and an LR
 *  can be removed or its e-LR cancelled after Loaded — so close checks again. Either the
 *  generated e-LR or the signed LR is enough. */
export function missingClosingPapers(load: StageRuleLoad): string[] {
  return [
    ...need([!!load.elrFileKey || !!load.elrDocumentFileKey, 'e-LR or signed LR']),
    ...podDecided(load),
  ];
}

export const STAGE_RULES: readonly StageRule[] = [
  // --- Sourcing -------------------------------------------------------------------------------
  {
    trigger: 'first_bid',
    from: ['created'],
    to: 'bids_received',
    routes: ['unrouted'],
    actors: ['transporter', 'shipper', 'ls_team', 'system'],
    requires: (load) => need([load.postingType === 'market_fleet', 'a market load']),
  },
  {
    // The shipper accepts a transporter's bid (or assigns one directly) — once per load. The
    // driver and checks follow before the memo.
    trigger: 'transporter_awarded',
    from: ['created', 'bids_received'],
    to: 'bids_received',
    routes: ['unrouted'],
    actors: ['shipper'],
    before: (load) => need([load.awardedParty === null, 'no bid accepted yet']),
    requires: (load) =>
      need(
        [load.postingType === 'market_fleet', 'a market load'],
        [!!load.transporterId, 'transporter'],
      ),
    effect: () => ({ route: 'own_transporter', awardedParty: 'transporter' }),
  },
  {
    // The shipper takes Loadsmart's price. The load becomes a Loadsmart load only when the
    // shipper accepts Loadsmart's memo (memo_accepted); until then it stays unrouted.
    trigger: 'loadsmart_awarded',
    from: ['bids_received'],
    to: 'bids_received',
    routes: ['unrouted'],
    actors: ['shipper'],
    before: (load) => need([load.awardedParty === null, 'no bid accepted yet']),
    requires: (load) => need([load.postingType === 'market_fleet', 'a market load']),
    effect: () => ({ awardedParty: 'loadsmart' }),
  },
  {
    trigger: 'indent_accepted',
    from: ['created'],
    to: 'bids_received',
    routes: ['unrouted'],
    // The transporter itself, or the shipper entering an acceptance given by phone.
    actors: ['transporter', 'shipper'],
    requires: (load) =>
      need([load.postingType === 'indent', 'an indent'], [!!load.transporterId, 'transporter']),
    effect: () => ({ route: 'indent', awardedParty: 'transporter' }),
  },
  {
    // The contracted transporter rejects the indent (or the shipper records a rejection given by
    // phone): the load goes to the open market, Loadsmart included — it stays at Created as a
    // market load. The contract's non-placement penalty is recorded with it.
    trigger: 'indent_rejected',
    from: ['created'],
    to: 'created',
    routes: ['unrouted'],
    actors: ['transporter', 'shipper'],
    before: (load) => need([load.postingType === 'indent', 'an indent']),
    effect: () => ({ postingType: 'market_fleet' }),
  },
  {
    // LS_N_0069 Reject memo on a market load (own transporter or Loadsmart's bid): the award, truck
    // and driver come off; the load waits in Bids received for another pick (user, 30 Nov 2026).
    trigger: 'memo_rejected',
    from: ['bids_received'],
    to: 'bids_received',
    routes: ['own_transporter', 'unrouted', 'loadsmart'],
    actors: ['shipper', 'ls_team'],
    before: (load) => need([load.postingType === 'market_fleet', 'a market load']),
    effect: () => ({ route: null, awardedParty: null }),
  },
  {
    // LS_N_0069 Reject memo on an indent: the contracted transporter is out and the load opens to
    // the market at Created, Loadsmart included — as when a transporter rejects the indent, but
    // with no penalty (user, 30 Nov 2026).
    trigger: 'memo_rejected_indent',
    from: ['bids_received'],
    to: 'created',
    routes: ['indent'],
    actors: ['shipper'],
    before: (load) => need([load.postingType === 'indent', 'an indent']),
    effect: () => ({ route: null, awardedParty: null, postingType: 'market_fleet' }),
  },
  {
    // "Memo acceptance is the trigger into Truck assigned" — on every route but own fleet.
    trigger: 'memo_accepted',
    from: ['bids_received'],
    to: 'truck_assigned',
    // `loadsmart` too: after a truck cancellation the Loadsmart load waits on a new memo version.
    routes: ['own_transporter', 'indent', 'unrouted', 'loadsmart'],
    // Loadsmart staff record an acceptance the shipper gave on a call (Loadsmart loads only).
    actors: ['shipper', 'ls_team'],
    requires: (load) =>
      need(
        [load.route !== null, 'an awarded bid'],
        [!!load.memoAcceptedAt, 'accepted load memo'],
        [!!load.vehicleNumber, 'truck number'],
      ),
    effect: (load) =>
      load.route === null && load.awardedParty === 'loadsmart' ? { route: 'loadsmart' } : {},
  },

  // --- Truck cancelled before loading ------------------------------------------------------------
  // "A load goes back only when its truck is cancelled after Truck assigned and before Loaded."
  // The shipper marks it on their own transporter's and indent loads; on a Loadsmart load,
  // Placement does. Either the same transporter sends another truck — back to Bids received with
  // the award kept, for new details, checks and a new memo version — or the load goes back to
  // Created with no winner.
  {
    trigger: 'truck_cancelled_new_truck',
    from: TRUCK_CANCELLABLE,
    to: 'bids_received',
    routes: ['own_transporter', 'indent'],
    actors: ['shipper'],
  },
  {
    trigger: 'truck_cancelled_new_truck',
    from: TRUCK_CANCELLABLE,
    to: 'bids_received',
    routes: ['loadsmart'],
    actors: ['ls_team'],
  },
  {
    trigger: 'truck_cancelled_reopen',
    from: TRUCK_CANCELLABLE,
    to: 'created',
    routes: ['own_transporter', 'indent'],
    actors: ['shipper'],
    effect: () => ({ route: null, awardedParty: null }),
  },
  {
    trigger: 'truck_cancelled_reopen',
    from: TRUCK_CANCELLABLE,
    to: 'created',
    routes: ['loadsmart'],
    actors: ['ls_team'],
    effect: () => ({ route: null, awardedParty: null }),
  },

  // --- Cancelled (outside the 13) -------------------------------------------------------------
  {
    // The shipper cancels with a reason code, any time before Loaded, on any route — a load
    // Loadsmart has won included: no Loadsmart approval (U107, decided 30 Nov).
    trigger: 'load_cancelled',
    from: LOAD_CANCELLABLE_STAGES,
    to: 'cancelled',
    routes: ['unrouted', ...ALL_ROUTES],
    actors: ['shipper'],
    requires: (load) => need([!!load.cancelledAt, 'the cancellation']),
  },
  {
    // Loadsmart's admin cancels a Loadsmart load from the console.
    trigger: 'load_cancelled',
    from: LOAD_CANCELLABLE_STAGES,
    to: 'cancelled',
    routes: ['loadsmart', 'unrouted'],
    actors: ['ls_team'],
    requires: (load) => need([!!load.cancelledAt, 'the cancellation']),
  },

  // --- Execution ------------------------------------------------------------------------------
  {
    trigger: 'trip_started',
    from: ['truck_assigned'],
    to: 'in_transit_loading',
    routes: ALL_ROUTES,
    actors: EXECUTION_ACTORS,
  },
  {
    trigger: 'reached_loading',
    from: ['in_transit_loading'],
    to: 'reached_loading',
    routes: ALL_ROUTES,
    actors: EXECUTION_ACTORS,
  },
  {
    trigger: 'papers_complete',
    from: ['reached_loading'],
    to: 'loaded',
    routes: NOT_LOADSMART,
    actors: EXECUTION_ACTORS,
    requires: missingLoadingPapers,
  },
  {
    // "Truck waits for approval": on a Loadsmart load Loadsmart's Tracking team approves the
    // invoice and the e-way bill in the documents register; the last of these moves it. The
    // signed LR can follow (delivery needs it).
    trigger: 'papers_complete',
    from: ['reached_loading'],
    to: 'loaded',
    routes: ['loadsmart'],
    actors: ['ls_team'],
    requires: (load) => [
      ...missingLoadsmartLoadingPapers(load),
      ...need([!!load.lsPapersApprovedAt, 'papers approved']),
    ],
  },
  {
    // The shipper may release a Loadsmart load's truck by hand once the invoice and e-way bill
    // they hold are in, without waiting for Loadsmart's Tracking team to approve the papers or
    // make the e-LR. Only reached through the shipper's explicit "Release the truck" — complete
    // papers alone never move a Loadsmart load (LoadService.advanceIfPapersComplete).
    trigger: 'papers_complete',
    from: ['reached_loading'],
    to: 'loaded',
    routes: ['loadsmart'],
    actors: ['shipper'],
    requires: (load) =>
      need(
        [!!load.invoiceNumber, 'invoice number'],
        [!!load.invoiceFileKey, 'invoice'],
        [!!load.ewayBillNumber, 'e-way bill number'],
        [!!load.ewayBillFileKey, 'e-way bill'],
      ),
  },
  {
    trigger: 'left_loading',
    from: ['loaded'],
    to: 'in_transit_unloading',
    routes: NOT_LOADSMART,
    actors: EXECUTION_ACTORS,
  },
  {
    // A Loadsmart truck leaves the loading point only once the carrier
    // advance is paid — by hand or by the geofence exit (which waits, LoadService.markDepartedPickup).
    trigger: 'left_loading',
    from: ['loaded'],
    to: 'in_transit_unloading',
    routes: ['loadsmart'],
    actors: EXECUTION_ACTORS,
    requires: (load) => need([!!load.partnerAdvancePaidAt, 'carrier advance payment']),
  },
  {
    trigger: 'reached_unloading',
    from: ['in_transit_unloading'],
    to: 'reached_unloading',
    routes: ALL_ROUTES,
    actors: EXECUTION_ACTORS,
  },

  // --- Delivery: the shipper decides the POD; on a Loadsmart load, Loadsmart's Tracking team ----
  {
    trigger: 'pod_clean',
    from: ['reached_unloading'],
    to: 'delivered_ok',
    routes: NOT_LOADSMART,
    actors: ['shipper'],
    requires: podDecided,
  },
  {
    trigger: 'pod_clean',
    from: ['reached_unloading'],
    to: 'delivered_ok',
    routes: ['loadsmart'],
    // The shipper only reaches this by recording the POD themselves (LoadService.uploadPod) —
    // deciding a driver's POD on a Loadsmart load stays Loadsmart's call (reviewPod).
    actors: ['ls_team', 'shipper'],
    requires: (load) => [...missingLoadsmartSignedLr(load), ...podDecided(load)],
  },
  {
    trigger: 'pod_issue',
    from: ['reached_unloading'],
    to: 'delivered_with_issues',
    routes: NOT_LOADSMART,
    actors: ['shipper'],
    requires: (load) => [
      ...podDecided(load),
      ...need([!!load.shortageOrDamage && load.shortageOrDamage !== 'none', 'the issue']),
    ],
  },
  {
    trigger: 'pod_issue',
    from: ['reached_unloading'],
    to: 'delivered_with_issues',
    routes: ['loadsmart'],
    actors: ['ls_team', 'shipper'],
    requires: (load) => [
      ...missingLoadsmartSignedLr(load),
      ...podDecided(load),
      ...need([!!load.shortageOrDamage && load.shortageOrDamage !== 'none', 'the issue']),
    ],
  },
  {
    // Own fleet / own transporter / indent: the shipper records how it was handled. Loadsmart:
    // settled through its claim (the shipper settles it today; Phase 8 moves it to CS).
    trigger: 'issue_resolved',
    from: ['delivered_with_issues'],
    to: 'delivered_ok',
    routes: ALL_ROUTES,
    actors: ['shipper', 'ls_team'],
    requires: (load) => need([!!load.deliveryIssueSettledAt, 'how the issue was resolved']),
  },

  // --- Money ----------------------------------------------------------------------------------
  {
    // Loadsmart's invoice, issued by Receivables. "Billing never waits for an issue": it can go
    // out while CS works the claim, which then comes off as a credit note.
    trigger: 'invoice_issued',
    from: ['delivered_ok', 'delivered_with_issues'],
    to: 'invoice_generated',
    routes: ['loadsmart'],
    actors: ['ls_team'],
    requires: podDecided,
  },
  {
    trigger: 'transporter_invoice_uploaded',
    from: ['delivered_ok'],
    to: 'invoice_generated',
    routes: ['own_transporter', 'indent'],
    actors: ['shipper'],
    requires: (load) => need([!!load.transporterInvoiceFileKey, "transporter's invoice"]),
  },
  {
    trigger: 'payment_recorded',
    from: ['invoice_generated'],
    to: 'payment',
    routes: ['own_transporter', 'indent'],
    actors: ['shipper'],
    requires: (load) => need([!!load.balancePaidAt, 'balance payment']),
  },
  {
    // Loadsmart load: "payments are being collected and made" — the shipper reports a payment, or
    // Receivables records a receipt.
    trigger: 'payment_recorded',
    from: ['invoice_generated'],
    to: 'payment',
    routes: ['loadsmart'],
    actors: ['shipper', 'ls_team'],
  },
  {
    // Closes once nothing is owed either way. Own fleet closes from Delivered.
    trigger: 'settled',
    from: ['delivered_ok'],
    to: 'closed',
    routes: ['own_fleet'],
    actors: ['shipper', 'ls_team', 'system'],
    requires: missingClosingPapers,
  },
  {
    trigger: 'settled',
    from: ['payment'],
    to: 'closed',
    routes: ['own_transporter', 'indent'],
    actors: ['shipper', 'ls_team', 'system'],
    requires: (load) => [
      ...missingClosingPapers(load),
      ...need(
        [!!load.advancePaidAt || !advanceDue(load), 'advance payment'],
        [!!load.balancePaidAt, 'balance payment'],
      ),
    ],
  },
  {
    trigger: 'settled',
    from: ['payment'],
    to: 'closed',
    routes: ['loadsmart'],
    actors: ['shipper', 'ls_team', 'system'],
    requires: (load) => [
      ...missingClosingPapers(load),
      ...need(
        [!!load.balancePaidAt, "shipper's payment"],
        [!!load.partnerBalancePaidAt, "carrier's balance"],
        [
          !load.shortageOrDamage ||
            load.shortageOrDamage === 'none' ||
            !!load.deliveryIssueSettledAt,
          'the claim closed',
        ],
      ),
    ],
  },
];

export const STAGE_ERROR_CODES = {
  notAllowed: 'STAGE_TRIGGER_NOT_ALLOWED',
  missing: 'STAGE_REQUIREMENT_MISSING',
} as const;

export type StageDecision =
  | { ok: true; rule: StageRule; to: LoadStatus; effect: StageEffect }
  | {
      ok: false;
      code: (typeof STAGE_ERROR_CODES)[keyof typeof STAGE_ERROR_CODES];
      message: string;
      missing: string[];
    };

export const routeKeyOf = (load: { route: LoadRoute | null }): RouteKey => load.route ?? 'unrouted';

const label = (value: string) => value.replace(/_/g, ' ');

/** Where `trigger` takes this load when `actor` fires it, or why it can't. `fields` are the
 *  columns the caller writes with the move — requirements read them. */
export function decideStage(
  load: StageRuleLoad,
  trigger: StageTrigger,
  actor: StageActorType,
  fields: Partial<StageRuleLoad> = {},
): StageDecision {
  const notAllowed = (message: string): StageDecision => ({
    ok: false,
    code: STAGE_ERROR_CODES.notAllowed,
    message,
    missing: [],
  });
  const route = routeKeyOf(load);
  const forTrigger = STAGE_RULES.filter((rule) => rule.trigger === trigger);
  const forRoute = forTrigger.filter((rule) => rule.routes.includes(route));
  if (!forRoute.length) {
    return notAllowed(
      route === 'unrouted'
        ? `A load with no winner yet can't take "${label(trigger)}"`
        : `A ${label(route)} load never takes "${label(trigger)}"`,
    );
  }
  const forStage = forRoute.filter((rule) => rule.from.includes(load.status));
  if (!forStage.length) {
    const from = [...new Set(forRoute.flatMap((rule) => rule.from))].map(label).join(' or ');
    return notAllowed(`"${label(trigger)}" happens from ${from}, not ${label(load.status)}`);
  }
  const rule = forStage.find((candidate) => candidate.actors.includes(actor));
  if (!rule) {
    const who = [...new Set(forStage.flatMap((candidate) => candidate.actors))]
      .map(label)
      .join(' or ');
    return notAllowed(
      `On this load, "${label(trigger)}" is for the ${who}, not the ${label(actor)}`,
    );
  }

  const withFields = { ...load, ...fields };
  const effect = rule.effect?.(withFields) ?? {};
  const missing = [
    ...(rule.before?.(load) ?? []),
    ...(rule.requires?.({ ...withFields, ...effect }) ?? []),
  ];
  if (missing.length) {
    return {
      ok: false,
      code: STAGE_ERROR_CODES.missing,
      message: `Can't take "${label(trigger)}" yet — missing: ${missing.join(', ')}`,
      missing,
    };
  }
  return { ok: true, rule, to: rule.to, effect };
}
