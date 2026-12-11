import { z } from 'zod';
import { ewayValidTillSchema } from '../../shared/validators/eway-bill';
import { isoDateSchema } from '../../shared/utils/date';
import {
  CHARGE_TYPES,
  ON_BEHALF_CHANNELS,
  CLAIM_RECOVERY_MODES,
  INVOICE_SEND_CHANNELS,
  ORIGINAL_POD_STATUSES,
  PARTNER_PAYMENT_STATUSES,
  PAYMENT_MODES_IN,
  POD_TYPES,
  AP_STATUSES,
  APPROVAL_TYPES,
  POD_LOST_BY,
  POD_METHODS,
  RECEIPT_CHANNELS,
  SHORTFALL_REASONS,
  UNCLAIMED_STATUSES,
  PARTNER_STATUSES,
  PARTNER_TYPES,
  CALL_CONTACTS,
  CALL_OUTCOMES,
  ETA_TARGETS,
} from './loadsmart.types';
import { reviewDocumentBody } from '../loads/documents/load-document.validators';
import {
  elrIssueBody,
  reviewPodBody,
  unloadingDetailsBody,
  updateStatusBody,
} from '../loads/core/load.validators';
import { ELR_EDIT_REASONS } from '../loads/elr/load-elr-revision.entity';
import { booleanString } from '../../shared/validators/boolean-string';
import { ACTION_COUNTS, MOVE_LOAD_REASONS, QUEUE_TABS, QUEUE_VIEWS } from './placement-status';
import {
  CALL_BACK_MINUTES,
  CALL_PARTIES,
  CHANGE_TRUCK_REASONS,
  ChangeTruckReason,
  EXTEND_MINUTES,
  EXTEND_REASONS,
  PLACEMENT_CALL_OUTCOMES,
  SHIPPER_CALL_OUTCOMES,
  TRUCK_CANCEL_REASONS,
  TruckCancelReason,
} from './placement-bidding';
import { TIMELINE_FILTERS } from './ls-placement-timeline.service';
import {
  FLOOR_APPROVAL_KINDS,
  FLOOR_APPROVAL_STATUSES,
  NOT_LOWEST_REASONS,
} from './placement-offer';
import {
  CHARGE_PAID_WITH,
  CHARGE_REPLY_TAGS,
  CHARGE_STATUSES,
  PAYMENT_MODES,
  TRANSPORTER_CHARGE_HEADS,
} from '../loads/money/charge.types';
import { ACTIVE_TRUCK_BODY_TYPES } from '../masters/truck-type/truck-type.types';
import {
  CONSOLE_TEAMS,
  LIVE_STATUSES,
  TRACKING_DESK_STAGES,
  TRACKING_DESK_VIEWS,
} from './console-rules';
import { BALANCE_PAYERS, GST_TREATMENTS, RECEIVABLE_STATUSES } from './receivables-rules';
import {
  BROKER_RESPONSE_CHANNELS,
  BROKER_RESPONSES,
  MAX_BID_WINDOW_EXTENSION_HOURS,
  PLACEMENT_TABS,
} from './placement-board-rules';
import { LOAD_STATUSES, MANUAL_ETA_TARGETS } from '../loads/utils/loads.types';
import { MSME_CREDIT_DAYS_CAP } from '../settings/settings.types';
import {
  manualDriverCheckBody,
  manualTruckCheckBody,
} from '../loads/sourcing/load-sourcing.validators';
import {
  addressArea,
  drop as postingDrop,
  loadPostingValidators,
  pickup as postingPickup,
  postLoadBody,
} from '../loads/load-posting/load-posting.validators';

import {
  AR_ATTENTION_VIEWS,
  AR_CANCEL_REASONS,
  AR_CONTACT_MODES,
  AR_FLAGS,
  AR_PAYERS,
  AR_PAYMENT_MODES,
  AR_STAGES,
} from './ar-rules';
import { POD_CALL_CONTACTS } from './entities/ls-original-pod.entity';
const uuid = z.string().uuid();
const loadParams = z.object({ loadId: uuid });
const sourcingParams = z.object({ sourcingId: uuid });
/** One broker bid to send to the shipper as Loadsmart's: its price is a trip total. */
const sendBidBody = z
  .object({
    partnerBidId: uuid,
    shipperPrice: z.number().positive().optional(),
    negotiationNote: z.string().trim().min(3).max(500).optional(),
  })
  .strict();
const mobile = z
  .string()
  .trim()
  .regex(/^\d{10}$/, 'Must be a 10-digit mobile number');
const percent = z.number().min(0).max(100);
const money = z.number().nonnegative();

// --- Receivables helpers ---
const ticketParams = z.object({ ticketId: uuid });
const fileKey = z.string().trim().min(1).max(500);
const istDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const arDeductions = z.array(
  z.object({ amount: z.number().positive(), reason: z.string().trim().min(1).max(300) }).strict(),
);
const billingParty = z
  .object({
    name: z.string().trim().min(1).max(200),
    gstin: z.string().trim().max(20).nullable(),
    address: z.string().trim().max(500).nullable(),
  })
  .strict();
const arPaymentCommon = z.object({
  paidOn: istDate,
  mode: z.enum(AR_PAYMENT_MODES),
  modeNote: z.string().trim().max(200).optional(),
  paidFrom: z.string().trim().max(200).optional(),
  payer: z.enum(AR_PAYERS).optional(),
  utrReference: z.string().trim().max(50).optional(),
  proofFileKey: fileKey.optional(),
  remark: z.string().trim().max(500).optional(),
  cheque: z
    .object({
      number: z.string().trim(),
      bank: z.string().trim().max(100),
      branch: z.string().trim().max(100).optional(),
      date: istDate,
    })
    .strict()
    .optional(),
  confirmDifferentUtr: z.boolean().optional(),
});
const arPaymentBody = arPaymentCommon
  .extend({
    amount: z.number().positive(),
    tdsHeld: z.number().nonnegative().optional(),
    deductions: arDeductions.optional(),
    ifShort: z.enum(['keep_open', 'write_off']).optional(),
    writeOffReason: z.string().trim().max(500).optional(),
    excessRemark: z.string().trim().max(500).optional(),
  })
  .strict();
const arInvoiceBody = z.object({
  invoiceNumber: z.string().trim().min(1).max(30),
  pdfFileKey: fileKey,
  amount: z.number().positive().optional(),
  sheetFileKey: fileKey.optional(),
});
/** Paying a carrier: the UTR, the payment advice, or both — at least one. */
const partnerPay = z
  .object({
    utrReference: z.string().trim().min(1).max(100).optional(),
    proofFileKey: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((body) => body.utrReference || body.proofFileKey, {
    message: 'Give the UTR or upload the payment advice',
    path: ['utrReference'],
  });

/** Tracking records the carrier advance paid: as above, plus what was paid and how. */
const advancePay = z
  .object({
    utrReference: z.string().trim().min(1).max(100).optional(),
    proofFileKey: z.string().trim().min(1).max(500).optional(),
    amount: z.number().positive().max(100_000_000).optional(),
    mode: z.enum(PAYMENT_MODES).optional(),
  })
  .strict()
  .refine((body) => body.utrReference || body.proofFileKey, {
    message: 'Give the UTR or upload the payment advice',
    path: ['utrReference'],
  });

const partnerBody = z
  .object({
    name: z.string().trim().min(1).max(150),
    phone: mobile,
    partnerType: z.enum(PARTNER_TYPES),
    status: z.enum(PARTNER_STATUSES).optional(),
    tdsPercent: percent.optional(),
    tdsDeclarationOnFile: z.boolean().optional(),
    bankAccountNumber: z.string().trim().min(5).max(30).optional(),
    bankIfsc: z.string().trim().length(11).optional(),
    upiId: z.string().trim().min(3).max(100).optional(),
  })
  .strict();

/** Ops console (/v1/loadsmart-ops) and the shipper's Loadsmart routes on /v1/loads. */
const balancePaymentBody = z
  .object({
    amount: z.number().positive().max(100_000_000),
    utrReference: z.string().trim().min(6).max(100),
    mode: z.enum(PAYMENT_MODES),
    paidOn: isoDateSchema,
    proofFileKey: z.string().trim().min(1).max(500),
  })
  .strict();

const podCallBody = z
  .object({
    outcome: z.string().trim().min(1).max(100),
    note: z.string().trim().max(500).optional(),
    contact: z.enum(POD_CALL_CONTACTS).optional(),
    name: z.string().trim().max(150).optional(),
    phone: z.string().trim().max(20).optional(),
    followUpOn: isoDateSchema.optional(),
  })
  .strict();

export const loadsmartValidators = {
  empty: z.object({}),
  load: z.object({ params: loadParams }),
  sourcing: z.object({ params: sourcingParams }),

  createPartner: z.object({ body: partnerBody }),
  updatePartner: z.object({ params: z.object({ partnerId: uuid }), body: partnerBody }),

  getTerms: z.object({ params: z.object({ tenantId: uuid }) }),
  saveTerms: z.object({
    params: z.object({ tenantId: uuid }),
    body: z
      .object({
        marginPercent: percent.optional(),
        truckerAdvancePercent: percent,
        // "Preapproved loading and unloading charges" — approved as Loadsmart raises them.
        preapprovedCharges: z
          .array(
            z
              .object({
                head: z.enum(TRANSPORTER_CHARGE_HEADS),
                maxAmount: money.nullable().optional(),
              })
              .strict(),
          )
          .max(20)
          .optional(),
        // Billing: credit days from invoice receipt, POD type, billing instructions.
        creditDays: z.number().int().min(0).max(MSME_CREDIT_DAYS_CAP).nullable().optional(),
        podType: z.enum(POD_TYPES).optional(),
        billingInstructions: z
          .array(
            z.object({ head: z.enum(TRANSPORTER_CHARGE_HEADS), notBilledUnder: money }).strict(),
          )
          .max(20)
          .optional(),
        billingNote: z.string().trim().max(1000).nullable().optional(),
        // The shipper's advance to Loadsmart (% of freight + approved loading charges); null: the
        // load's own advance %, else Settings' default.
        shipperAdvancePercent: percent.nullable().optional(),
        balancePayer: z.enum(BALANCE_PAYERS).optional(),
        // How this shipper's invoices carry GST; null: Settings' default.
        gstTreatment: z.enum(GST_TREATMENTS).nullable().optional(),
      })
      .strict(),
  }),

  approve: z.object({
    params: sourcingParams,
    body: z
      .object({
        marginPercent: percent.optional(),
        truckerAdvancePercent: percent.optional(),
        acknowledgeMissing: z.boolean().optional(),
      })
      .strict(),
  }),
  reject: z.object({
    params: sourcingParams,
    body: z.object({ reason: z.string().trim().min(3).max(500) }).strict(),
  }),

  partnerBid: z.object({
    params: sourcingParams,
    body: z
      .object({
        partnerId: uuid,
        rate: z.number().positive().optional(),
        // Spaces and hyphens dropped, upper-cased; only letters and digits, 4–20 long. Whether it is
        // a real truck is VAHAN's call (savePartnerBid refuses one VAHAN fails) — no plate pattern
        // here, so BH-series, temporary and older numbers VAHAN knows are never refused by us.
        vehicleNumber: z
          .string()
          .transform((value) => value.replace(/[\s-]+/g, '').toUpperCase())
          .pipe(
            z
              .string()
              .min(4, 'Enter a valid truck number, e.g. MH12AB1234')
              .max(20, 'Enter a valid truck number, e.g. MH12AB1234')
              .regex(/^[A-Z0-9]+$/, 'A truck number has only letters and digits'),
          )
          .optional(),
        // "Record a broker response": what they said, how it came in, a note.
        response: z.enum(BROKER_RESPONSES).optional(),
        channel: z.enum(BROKER_RESPONSE_CHANNELS).optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .refine((body) => (body.response ?? 'bid') !== 'bid' || body.rate !== undefined, {
        message: 'A bid needs a rate',
        path: ['rate'],
      }),
    // A bid's truck number is required — checked in recordPartnerBid, so the error reads like the
    // other truck refusals (its own message and details) rather than a generic "Validation failed".
  }),
  // --- Placement board ---
  placementBoard: z.object({
    query: z
      .object({
        tab: z.enum(PLACEMENT_TABS).optional(),
        q: z.string().trim().min(2).max(50).optional(),
        tenantId: uuid.optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  placementQueue: z.object({
    query: z
      .object({
        view: z.enum(QUEUE_VIEWS).optional(),
        tab: z.enum(QUEUE_TABS).optional(),
        action: z.enum(ACTION_COUNTS).optional(),
        mine: booleanString.optional(),
        unclaimed: booleanString.optional(),
        reportingToday: booleanString.optional(),
        tenantId: uuid.optional(),
        fromCity: z.string().trim().min(1).max(100).optional(),
        toCity: z.string().trim().min(1).max(100).optional(),
        q: z.string().trim().min(2).max(50).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  placementCall: z.object({
    params: sourcingParams,
    body: z
      .object({
        party: z.enum(CALL_PARTIES),
        partnerId: uuid.optional(),
        contactName: z.string().trim().min(1).max(150).optional(),
        phone: z.string().trim().min(6).max(20).optional(),
        outcome: z.enum(PLACEMENT_CALL_OUTCOMES),
        rate: money.positive().optional(),
        truckNumber: z.string().trim().min(6).max(20).optional(),
        notes: z.string().trim().max(1000).optional(),
        callBackMinutes: z
          .number()
          .int()
          .refine((minutes) => (CALL_BACK_MINUTES as readonly number[]).includes(minutes), {
            message: 'Call back in 15, 30 or 60 minutes',
          })
          .optional(),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.party === 'broker' && !body.partnerId) {
          ctx.addIssue({ code: 'custom', path: ['partnerId'], message: 'Pick the broker' });
        }
      }),
  }),
  placementAskBroker: z.object({
    params: sourcingParams,
    body: z.object({ rate: money.positive().max(10_000_000).optional() }).strict(),
  }),
  placementBrokerAnswer: z.object({
    params: sourcingParams,
    body: z.object({ agreed: z.boolean() }).strict(),
  }),
  placementMinCut: z.object({
    params: sourcingParams,
    body: z.object({ amount: money.positive().max(100_000).nullable() }).strict(),
  }),
  placementExtendBidding: z.object({
    params: sourcingParams,
    body: z
      .object({
        minutes: z
          .number()
          .int()
          .refine((minutes) => (EXTEND_MINUTES as readonly number[]).includes(minutes), {
            message: 'Extend by 15, 30, 45 or 60 minutes',
          }),
        newReportingAt: z.coerce.date().optional(),
        reason: z.enum(EXTEND_REASONS),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  placementSendOffer: z.object({
    params: sourcingParams,
    body: z
      .object({
        partnerBidId: uuid,
        price: money.positive(),
        notLowestReason: z.enum(NOT_LOWEST_REASONS).optional(),
        reasonText: z.string().trim().max(500).optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  placementFloorRequest: z.object({
    params: sourcingParams,
    body: z
      .object({
        kind: z.enum(FLOOR_APPROVAL_KINDS),
        partnerBidId: uuid.optional(),
        price: money.positive(),
        note: z.string().trim().min(1).max(1000),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.kind === 'send_bid' && !body.partnerBidId) {
          ctx.addIssue({ code: 'custom', path: ['partnerBidId'], message: 'Pick the broker bid' });
        }
      }),
  }),
  placementFloorList: z.object({
    query: z.object({ status: z.enum(FLOOR_APPROVAL_STATUSES).optional() }).strict(),
  }),
  placementFloorDecision: z.object({
    params: z.object({ approvalId: uuid }),
    body: z.object({ approved: z.boolean(), note: z.string().trim().max(500).optional() }).strict(),
  }),
  placementTruckAvailability: z.object({
    params: sourcingParams,
    query: z.object({ vehicleNumber: z.string().trim().min(6).max(20) }),
  }),
  placementDriverAvailability: z.object({
    params: sourcingParams,
    query: z
      .object({
        mobile: z.string().trim().min(10).max(15).optional(),
        licenceNumber: z.string().trim().toUpperCase().min(10).max(20).optional(),
      })
      .refine((query) => query.mobile || query.licenceNumber, {
        message: 'Give the mobile or the licence number',
      }),
  }),
  placementShipperCall: z.object({
    params: sourcingParams,
    body: z
      .object({
        outcome: z.enum(SHIPPER_CALL_OUTCOMES),
        rate: money.positive().optional(),
        notes: z.string().trim().max(1000).optional(),
        contactName: z.string().trim().min(1).max(150).optional(),
        phone: z.string().trim().min(6).max(20).optional(),
        callBackMinutes: z
          .number()
          .int()
          .refine((minutes) => (CALL_BACK_MINUTES as readonly number[]).includes(minutes), {
            message: 'Call back in 15, 30 or 60 minutes',
          })
          .optional(),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.outcome === 'revised_rate' && body.rate === undefined) {
          ctx.addIssue({ code: 'custom', path: ['rate'], message: 'Give the rate agreed' });
        }
      }),
  }),
  placementTruckCancelled: z.object({
    params: sourcingParams,
    body: z
      .object({
        reason: z.enum(
          TRUCK_CANCEL_REASONS.map((row) => row.code) as [
            TruckCancelReason,
            ...TruckCancelReason[],
          ],
        ),
        note: z.string().trim().max(500).optional(),
        next: z.enum(['new_truck', 'reopen']),
      })
      .strict(),
  }),
  placementReassign: z.object({
    params: sourcingParams,
    body: z
      .object({
        ownerId: uuid.nullable(),
        reason: z.enum(MOVE_LOAD_REASONS),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  placementChangeTruck: z.object({
    params: sourcingParams,
    body: z
      .object({
        reason: z.enum(
          CHANGE_TRUCK_REASONS.map((row) => row.code) as [
            ChangeTruckReason,
            ...ChangeTruckReason[],
          ],
        ),
        note: z.string().trim().max(500).optional(),
        vehicleNumber: z
          .string()
          .trim()
          .min(6)
          .max(15)
          .regex(/^[A-Za-z0-9 ]+$/, 'Truck number is letters and digits only'),
        keepDriver: z.boolean(),
      })
      .strict(),
  }),
  placementTimeline: z.object({
    params: sourcingParams,
    query: z.object({ filter: z.enum(TIMELINE_FILTERS).optional() }).strict(),
  }),
  noTruckAnswer: z.object({
    params: loadParams,
    body: z
      .object({
        answer: z.enum(['placed_elsewhere', 'still_need_it']),
        reportingAt: z.coerce.date().optional(),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.answer === 'still_need_it' && !body.reportingAt) {
          ctx.addIssue({
            code: 'custom',
            path: ['reportingAt'],
            message: 'Pick the new reporting time',
          });
        }
      }),
  }),
  placementBrokerSearch: z.object({
    params: sourcingParams,
    query: z.object({ q: z.string().trim().min(2).max(60) }).strict(),
  }),
  sourcingBroker: z.object({ params: z.object({ sourcingId: uuid, partnerId: uuid }) }),
  placementVerifyBidTruck: z.object({
    params: z.object({ sourcingId: uuid, partnerId: uuid }),
    body: z.object({ note: z.string().trim().min(1, 'Note what you checked').max(500) }).strict(),
  }),
  addBrokers: z.object({
    params: sourcingParams,
    // Brokers from the broker master (brokers.brokers), picked together in the Add broker drawer.
    body: z.object({ brokerIds: z.array(uuid).min(1).max(100) }).strict(),
  }),
  addBroker: z.object({
    params: sourcingParams,
    // A partner already in the directory, or a broker from the broker master (brokers.brokers).
    body: z
      .object({ partnerId: uuid.optional(), brokerId: uuid.optional() })
      .strict()
      .refine((body) => Boolean(body.partnerId) !== Boolean(body.brokerId), {
        message: 'Send either partnerId or brokerId',
      }),
  }),
  brokerCall: z.object({
    params: sourcingParams,
    body: z
      .object({
        partnerId: uuid,
        outcome: z.enum(CALL_OUTCOMES),
        quotedRate: z.number().positive().optional(),
        remarks: z.string().trim().max(1000).optional(),
      })
      .strict(),
  }),
  extendBidWindow: z.object({
    params: sourcingParams,
    body: z
      .object({
        hours: z.number().int().min(1).max(MAX_BID_WINDOW_EXTENSION_HOURS),
        reason: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  askBrokerForTruck: z.object({
    params: z.object({ sourcingId: uuid, bidId: uuid }),
  }),
  sendRequirement: z.object({
    params: sourcingParams,
    body: z
      .object({ partnerIds: z.array(uuid).min(1).max(100).optional() })
      .strict()
      .optional()
      .default({}),
  }),
  counterBroker: z.object({
    params: sourcingParams,
    body: z
      .object({
        // Loadsmart's bid the shipper countered.
        bidId: uuid,
        // Trip total; defaults to the shipper's counter less Loadsmart's margin.
        rate: z.number().int().positive().optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  sendBid: z.object({
    params: sourcingParams,
    body: sendBidBody,
  }),
  sendBids: z.object({
    params: sourcingParams,
    body: z
      .object({
        bids: z
          .array(sendBidBody)
          .min(1)
          .max(20)
          .refine(
            (bids) => new Set(bids.map((bid) => bid.partnerBidId)).size === bids.length,
            'A broker bid is listed twice',
          ),
      })
      .strict(),
  }),

  lookupDriver: z.object({
    params: loadParams,
    query: z
      .object({
        licenceNumber: z.string().trim().min(5).max(30).optional(),
        mobile: mobile.optional(),
      })
      .refine((q) => q.licenceNumber || q.mobile, 'Give a licence number or a mobile'),
  }),
  nameDriver: z.object({
    params: loadParams,
    body: z
      .object({
        driverName: z.string().trim().min(1).max(150),
        driverMobile: mobile,
        licenceNumber: z.string().trim().min(5).max(30),
        dateOfBirth: isoDateSchema,
        // The truck, when the load has none yet or the transporter changes it — checked on VAHAN.
        vehicleNumber: z.string().trim().min(1).max(20).optional(),
        // DL front and back: required unless already on file (Edit driver keeps them); the RC
        // copy is optional — Vahan reads the RC (handover prototype, Enter driver).
        licenceFrontFileKey: z.string().trim().min(1).optional(),
        licenceBackFileKey: z.string().trim().min(1).optional(),
        rcCopyFileKey: z.string().trim().min(1).optional(),
      })
      .strict(),
  }),

  updateDriverDocuments: z.object({
    params: loadParams,
    body: z
      .object({
        licenceFrontFileKey: z.string().trim().min(1).optional(),
        licenceBackFileKey: z.string().trim().min(1).optional(),
        rcCopyFileKey: z.string().trim().min(1).optional(),
      })
      .strict()
      .refine((body) => Object.keys(body).length > 0, { message: 'Send at least one file key' }),
  }),

  addCharge: z.object({
    params: loadParams,
    body: z
      .object({
        chargeType: z.enum(CHARGE_TYPES),
        amount: z.number().positive(),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  partnerAdvancePayment: z.object({ params: loadParams, body: advancePay }),

  // --- Tracking: charges, e-LR, the carrier advance ---
  raiseCharge: z.object({
    params: loadParams,
    body: z
      .object({
        head: z.enum(TRANSPORTER_CHARGE_HEADS),
        amount: z.number().positive().max(100_000_000),
        remark: z.string().trim().min(1).max(500).optional(),
        proofFileKey: z.string().trim().min(1).optional(),
        paidWith: z.enum(CHARGE_PAID_WITH),
        approveOnBehalf: z.boolean().optional(),
      })
      .strict(),
  }),
  approveChargeOnBehalf: z.object({
    params: z.object({ loadId: uuid, chargeId: uuid }),
    body: z
      .object({ note: z.string().trim().min(1).max(500).optional() })
      .strict()
      .default({}),
  }),
  chargePayment: z.object({
    params: z.object({ loadId: uuid, chargeId: uuid }),
    body: z
      .object({
        amount: z.number().positive().max(100_000_000),
        mode: z.enum(PAYMENT_MODES),
        utrReference: z.string().trim().min(1).max(60).optional(),
        proofFileKey: z.string().trim().min(1).max(500).optional(),
      })
      .strict()
      .refine((body) => body.utrReference || body.proofFileKey, {
        message: 'Give the UTR or upload the payment advice',
        path: ['utrReference'],
      }),
  }),
  forwardChargeToBroker: z.object({ params: z.object({ loadId: uuid, chargeId: uuid }) }),
  chargeAdminDecision: z.object({
    params: z.object({ loadId: uuid, chargeId: uuid }),
    body: z
      .object({
        decision: z.enum(['approved', 'rejected']),
        reason: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),
  raiseAdvance: z.object({
    params: loadParams,
    body: z
      .object({
        // An empty list sends the advance with no charges; leaving it out sends them all.
        chargeIds: z.array(uuid).max(20).optional(),
        amount: z.number().positive().max(100_000_000).optional(),
        note: z.string().trim().max(1000).optional(),
      })
      .strict()
      .default({}),
  }),
  replyToChargeQuery: z.object({
    params: z.object({ loadId: uuid, chargeId: uuid }),
    body: z
      .object({
        reply: z.string().trim().min(1).max(1000),
        tag: z.enum(CHARGE_REPLY_TAGS).optional(),
        attachmentFileKey: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),
  issueElr: z.object({ params: loadParams, body: elrIssueBody }),
  editElr: z.object({
    params: loadParams,
    body: z
      .object({
        reason: z.enum(ELR_EDIT_REASONS),
        note: z.string().trim().max(500).optional(),
        packages: z.number().int().positive().optional(),
        sealNumber: z.string().trim().min(1).max(50).optional(),
        showFreight: z.boolean().optional(),
        driverName: z.string().trim().min(1).max(150).optional(),
        driverMobile: mobile.optional(),
      })
      .strict(),
  }),
  cancelElr: z.object({
    params: loadParams,
    body: z.object({ note: z.string().trim().min(3).max(500) }).strict(),
  }),
  approvals: z.object({
    // One inbox for every type; `type` narrows it (repeat it, or comma separate, for several).
    query: z
      .object({
        type: z
          .union([z.enum(APPROVAL_TYPES), z.array(z.enum(APPROVAL_TYPES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
      })
      .strict(),
  }),
  chargeApprovals: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(CHARGE_STATUSES), z.array(z.enum(CHARGE_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        loadId: uuid.optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  partnerPayments: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(PARTNER_PAYMENT_STATUSES), z.array(z.enum(PARTNER_PAYMENT_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
      })
      .strict(),
  }),
  decidePartnerPayment: z.object({
    params: z.object({ paymentId: uuid }),
    body: z
      .object({
        decision: z.enum(['approved', 'on_hold', 'rejected']),
        reason: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),

  rate: z.object({
    params: loadParams,
    body: z
      .object({
        shipperScore: z.number().int().min(1).max(5),
        partnerScore: z.number().int().min(1).max(5),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  rerunChecks: z.object({ params: loadParams }),
  // Placement console v2: "Verified by hand, which needs a note" (the govt system down or no record).
  verifyTruckManually: z.object({
    params: loadParams,
    body: manualTruckCheckBody.refine((body) => Boolean(body.note?.trim()), {
      path: ['note'],
      message: 'Add a note — what you checked by hand',
    }),
  }),
  verifyDriverManually: z.object({
    params: loadParams,
    body: manualDriverCheckBody.refine((body) => Boolean(body.note?.trim()), {
      path: ['note'],
      message: 'Add a note — what you checked by hand',
    }),
  }),

  // --- Placement ---
  partnerClaims: z.object({
    params: z.object({ partnerId: uuid }),
    body: z
      .object({
        lanes: z
          .array(
            z
              .object({
                fromCity: z.string().trim().min(1).max(100),
                toCity: z.string().trim().min(1).max(100),
              })
              .strict(),
          )
          .max(100),
        truckTypes: z
          .array(
            z
              .object({
                bodyType: z.enum(ACTIVE_TRUCK_BODY_TYPES),
                capacityTons: z.number().positive().max(100).optional(),
              })
              .strict(),
          )
          .max(50),
      })
      .strict(),
  }),
  partnerProfile: z.object({
    params: z.object({ partnerId: uuid }),
    body: z
      .object({
        advancePercent: z.number().min(50).max(100).nullable().optional(),
        noteForPlacement: z.string().trim().max(1000).nullable().optional(),
        truckerSalesName: z.string().trim().max(150).nullable().optional(),
        truckerSalesPhone: mobile.nullable().optional(),
      })
      .strict(),
  }),
  matchBrokers: z.object({ params: sourcingParams }),
  placementInbox: z.object({
    query: z.object({ mine: booleanString.optional(), tenantId: uuid.optional() }),
  }),
  moveOwnerParams: z.object({ params: sourcingParams }),
  setTrackingEta: z.object({
    params: loadParams,
    body: z.object({ etaAt: z.coerce.date(), target: z.enum(MANUAL_ETA_TARGETS) }).strict(),
  }),
  updateTrackingLocation: z.object({
    params: loadParams,
    body: z
      .object({
        placeId: z.string().trim().min(1).max(300),
        sessionToken: z.string().trim().min(1).max(200).optional(),
      })
      .strict(),
  }),
  reassignPayables: z.object({
    params: loadParams,
    body: z.object({ ownerId: uuid }).strict(),
  }),
  reassignTracking: z.object({
    params: loadParams,
    body: z.object({ ownerId: uuid }).strict(),
  }),
  moveOwner: z.object({
    params: sourcingParams,
    // `team` says whose owner moves: Placement's (the default), Tracking's or Payables'. Placement's Move load
    // needs a reason (Other with a note) and may send the load back to unclaimed (ownerId null).
    body: z
      .object({
        ownerId: uuid.nullable(),
        team: z.enum(['placement', 'tracking', 'payables']).default('placement'),
        reason: z.enum(MOVE_LOAD_REASONS).optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.team === 'tracking' && body.ownerId === null) {
          ctx.addIssue({ code: 'custom', path: ['ownerId'], message: 'Pick the new owner' });
        }
        if (body.team === 'placement' && !body.reason) {
          ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Pick a reason' });
        }
      }),
  }),
  markLost: z.object({
    params: sourcingParams,
    body: z
      .object({
        reasonCode: z.string().trim().min(2).max(50),
        note: z.string().trim().min(1).max(500).optional(),
        shipperRate: money.optional(),
        brokerRate: money.optional(),
        winningRate: money.optional(),
      })
      .strict(),
  }),
  cancelTruck: z.object({
    params: loadParams,
    body: z
      .object({
        reasonCode: z.string().trim().min(1).max(60),
        note: z.string().trim().max(500).optional(),
        next: z.enum(['new_truck', 'reopen']),
      })
      .strict(),
  }),
  withdrawMemo: z.object({
    params: loadParams,
    body: z.object({ reason: z.string().trim().min(3).max(500) }).strict(),
  }),

  // --- Approval: post a load for a shipper ---
  listShippers: z.object({
    query: z
      .object({
        search: z.string().trim().min(1).max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      })
      .strict(),
  }),
  shipperAccounts: z.object({
    query: z
      .object({
        search: z.string().trim().min(1).max(100).optional(),
        status: z.string().trim().min(1).max(30).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      })
      .strict(),
  }),
  shipperAccount: z.object({ params: z.object({ tenantId: uuid }) }),
  // The Edit terms form on a shipper's account: the shipper-facing terms only — margin and the
  // trucker advance are Loadsmart's and are not touched here.
  shipperAccountTerms: z.object({
    params: z.object({ tenantId: uuid }),
    body: z
      .object({
        shipperAdvancePercent: percent.nullable(),
        shipperAdvanceDays: z.number().int().min(0).max(30).nullable(),
        balancePayer: z.enum(['shipper', 'consignee']),
        creditDays: z.number().int().min(0).max(MSME_CREDIT_DAYS_CAP).nullable(),
        podType: z.enum(POD_TYPES),
        physicalLr: z.boolean(),
        physicalLrNote: z.string().trim().max(300).nullable(),
        preapprovedCharges: z
          .array(
            z
              .object({
                head: z.enum(TRANSPORTER_CHARGE_HEADS),
                maxAmount: money.nullable().optional(),
              })
              .strict(),
          )
          .max(20),
        billingInstructions: z
          .array(
            z.object({ head: z.enum(TRANSPORTER_CHARGE_HEADS), notBilledUnder: money }).strict(),
          )
          .max(20),
        billingNote: z.string().trim().max(1000).nullable(),
        gstTreatment: z.enum(GST_TREATMENTS).nullable().optional(),
      })
      .strict(),
  }),
  shipperAccountActivity: z.object({
    params: z.object({ tenantId: uuid }),
    query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).strict(),
  }),
  shipperRecentCustomers: z.object({
    params: z.object({ tenantId: uuid }),
    query: z.object({ limit: z.coerce.number().int().min(1).max(10).default(4) }).strict(),
  }),
  shipperCustomers: z.object({
    params: z.object({ tenantId: uuid }),
    query: z
      .object({
        search: z.string().trim().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(25).default(10),
      })
      .strict(),
  }),
  shipperUnloadingPoints: z.object({
    params: z.object({ tenantId: uuid, customerId: uuid }),
    query: z.object({ search: z.string().trim().min(1).optional() }).strict(),
  }),
  shipperSearch: z.object({
    params: z.object({ tenantId: uuid }),
    query: z.object({ search: z.string().trim().min(1).optional() }).strict(),
  }),
  shipperTruckOptions: z.object({
    params: z.object({ tenantId: uuid }),
    query: loadPostingValidators.truckOptions.shape.query,
  }),
  postForShipper: z.object({
    params: z.object({ tenantId: uuid }),
    body: z
      .object({
        posting: postLoadBody,
        request: z
          .object({
            channel: z.enum(ON_BEHALF_CHANNELS),
            requestedBy: z.string().trim().min(1).max(150),
            proofFileKey: z.string().trim().min(1).optional(),
          })
          .strict(),
      })
      .strict(),
  }),
  confirmMemo: z.object({
    params: loadParams,
    body: z
      .object({
        loadingContactName: z.string().trim().min(1).max(150).optional(),
        loadingContactPhone: mobile.optional(),
        loadingPointNote: z.string().trim().min(1).max(300).optional(),
      })
      .strict(),
  }),
  listDocuments: z.object({
    params: loadParams,
    query: z.object({ history: booleanString.optional() }),
  }),
  reviewDocument: z.object({
    params: loadParams.extend({ documentId: uuid }),
    body: reviewDocumentBody,
  }),
  /** Tracking's Edit load (Scope of Work change 23): the loading point and its contact, the
   *  unloading point and its contact — never the rate, route, dates or truck requirement. */
  editLoadDetails: z.object({
    params: loadParams,
    body: z
      .object({
        pickup: postingPickup.optional(),
        pickupArea: addressArea.optional(),
        drop: postingDrop.optional(),
        dropArea: addressArea.optional(),
        loadingContact: z
          .object({ name: z.string().trim().min(1).max(150), phone: mobile })
          .strict()
          .optional(),
        unloadingContact: z
          .object({ name: z.string().trim().min(1).max(150), phone: mobile })
          .strict()
          .optional(),
      })
      .strict()
      .refine((body) => Object.values(body).some((value) => value !== undefined), {
        message: 'Send the loading or unloading point, or a contact',
      })
      .refine((body) => !(body.pickupArea && body.pickup), {
        message: 'Change the pickup area or pick another pickup, not both',
        path: ['pickup'],
      })
      .refine((body) => !(body.dropArea && body.drop), {
        message: 'Change the drop area or pick another unloading point, not both',
        path: ['drop'],
      }),
  }),
  /** Change truck: the number as typed; spaces and hyphens dropped, upper-cased. */
  changeTruck: z.object({
    params: loadParams,
    body: z
      .object({
        vehicleNumber: z
          .string()
          .transform((value) => value.replace(/[\s-]+/g, '').toUpperCase())
          .pipe(
            z
              .string()
              .min(4, 'Enter a valid truck number, e.g. MH12AB1234')
              .max(20, 'Enter a valid truck number, e.g. MH12AB1234')
              .regex(/^[A-Z0-9]+$/, 'A truck number has only letters and digits'),
          ),
      })
      .strict(),
  }),
  /** Change driver's number (and the name, when it is another driver). */
  changeDriver: z.object({
    params: loadParams,
    body: z.object({ phone: mobile, name: z.string().trim().min(1).max(150).optional() }).strict(),
  }),
  /** LS_N_0074 — Tracking confirms or reverts a disputed arrival (Not reached). */
  decideArrival: z.object({
    params: loadParams,
    body: z.object({ decision: z.enum(['confirm', 'revert']) }).strict(),
  }),
  /** Tracking decides the POD on a Loadsmart load — same body as the shipper's review. */
  decidePod: z.object({ params: loadParams, body: reviewPodBody }),
  // --- Customer support: claims ---
  claimsInbox: z.object({ query: z.object({ mine: booleanString.optional() }).strict() }),
  assignClaim: z.object({ params: loadParams, body: z.object({ agentId: uuid }).strict() }),
  updateClaim: z.object({
    params: loadParams,
    body: z
      .object({
        csAssessment: money.optional(),
        agreedAmount: money.optional(),
        recoveryMode: z.enum(CLAIM_RECOVERY_MODES).optional(),
        carrierAmount: money.optional(),
        shipperDebitNoteRef: z.string().trim().min(1).max(100).optional(),
        evidenceFileKeys: z.array(z.string().trim().min(1)).max(20).optional(),
        note: z.string().trim().max(1000).optional(),
      })
      .strict(),
  }),
  resolveClaim: z.object({
    params: loadParams,
    body: z.object({ note: z.string().trim().min(3).max(1000) }).strict(),
  }),

  // --- Receivables ---
  invoice: z.object({ params: z.object({ invoiceId: uuid }) }),
  invoiceDelivery: z.object({
    params: z.object({ invoiceId: uuid }),
    body: z
      .object({
        via: z.enum(INVOICE_SEND_CHANNELS).optional(),
        receivedOn: isoDateSchema.optional(),
      })
      .strict(),
  }),
  recordReceipt: z.object({
    params: z.object({ invoiceId: uuid }),
    body: z
      .object({
        amount: z.number().positive().max(1_000_000_000),
        receivedOn: isoDateSchema,
        paidThrough: z.enum(RECEIPT_CHANNELS),
        utrReference: z.string().trim().min(1).max(100).optional(),
        tdsCut: money.optional(),
        shortfallReason: z.enum(SHORTFALL_REASONS).optional(),
        shortfallNote: z.string().trim().max(500).optional(),
        loadPaymentId: uuid.optional(),
        // The payment advice, uploaded by the caller for purpose loads/payment-proof.
        proofFileKey: z.string().trim().min(1).optional(),
      })
      .strict(),
  }),

  // --- Receivables board (R01) ---
  receivablesBoard: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(RECEIVABLE_STATUSES), z.array(z.enum(RECEIVABLE_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        tenantId: uuid.optional(),
        /** Load code, LR, shipper, consignee, invoice number or POD docket. */
        q: z.string().trim().min(2).max(50).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  invoicePreview: z.object({
    params: loadParams,
    query: z.object({ gstTreatment: z.enum(GST_TREATMENTS).optional() }).strict(),
  }),
  issueInvoice: z.object({
    params: loadParams,
    body: z
      .object({
        gstTreatment: z.enum(GST_TREATMENTS).optional(),
        // Also send the invoice and POD to the shipper's users on WhatsApp (LS_N_0090).
        sendWhatsapp: z.boolean().optional(),
      })
      .strict()
      .optional()
      .default({}),
  }),
  // "Record receipt" on a load: the shipper's advance before the invoice, or money against it.
  recordLoadReceipt: z.object({
    params: loadParams,
    body: z
      .object({
        paymentType: z.enum(['advance', 'balance']),
        amount: z.number().positive().max(1_000_000_000),
        receivedOn: isoDateSchema,
        // Left out when confirming a payment the shipper reported: its UTR is used.
        utrReference: z.string().trim().min(1).max(100).optional(),
        paidThrough: z.enum(RECEIPT_CHANNELS).optional(),
        proofFileKey: z.string().trim().min(1).optional(),
        tdsCut: money.optional(),
        shortfallReason: z.enum(SHORTFALL_REASONS).optional(),
        shortfallNote: z.string().trim().max(500).optional(),
        loadPaymentId: uuid.optional(),
      })
      .strict()
      .refine((body) => body.utrReference || body.loadPaymentId, {
        message: 'Add the UTR / transaction ID',
        path: ['utrReference'],
      }),
  }),
  // The original POD sent on from Loadsmart to whoever pays the balance.
  payerPod: z.object({
    params: z.object({ invoiceId: uuid }),
    body: z
      .object({
        status: z.enum(['in_transit', 'received']),
        courierName: z.string().trim().min(1).max(100).optional(),
        docketNumber: z.string().trim().min(1).max(100).optional(),
        on: isoDateSchema.optional(),
      })
      .strict(),
  }),
  listUnclaimed: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(UNCLAIMED_STATUSES), z.array(z.enum(UNCLAIMED_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
      })
      .strict(),
  }),
  addUnclaimed: z.object({
    body: z
      .object({
        amount: z.number().positive().max(1_000_000_000),
        payerName: z.string().trim().min(1).max(150),
        mode: z.enum(PAYMENT_MODES_IN),
        utrReference: z.string().trim().min(1).max(100).optional(),
        remitterBank: z.string().trim().min(1).max(150).optional(),
        receivedOn: isoDateSchema,
        remark: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),
  updateUnclaimed: z.object({
    params: z.object({ paymentId: uuid }),
    body: z
      .object({
        status: z.enum(['under_review', 'refunded']).optional(),
        remark: z.string().trim().min(1).max(500),
      })
      .strict(),
  }),
  matchUnclaimed: z.object({
    params: z.object({ paymentId: uuid }),
    body: z
      .object({
        invoiceId: uuid,
        paidThrough: z.enum(RECEIPT_CHANNELS),
        tdsCut: money.optional(),
        remark: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),

  // --- Payables: original POD tracker ---
  originalPods: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(ORIGINAL_POD_STATUSES), z.array(z.enum(ORIGINAL_POD_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        pastDue: booleanString.optional(),
        shipperNeedsOriginal: booleanString.optional(),
      })
      .strict(),
  }),
  updateOriginalPod: z.object({
    params: loadParams,
    body: z
      .object({
        status: z.enum(ORIGINAL_POD_STATUSES).optional(),
        courierName: z.string().trim().min(1).max(100).optional(),
        docketNumber: z.string().trim().min(1).max(100).optional(),
        holder: z.string().trim().min(1).max(150).optional(),
      })
      .strict(),
  }),
  apQueue: z.object({
    query: z
      .object({
        view: z.enum(['new', 'mine', 'all']).default('new'),
        status: z
          .union([z.enum(AP_STATUSES), z.array(z.enum(AP_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        search: z.string().trim().max(100).optional(),
        ownerId: uuid.optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .strict(),
  }),
  // How the original POD is coming: the driver, or a courier (name and AWB).
  setPodMethod: z.object({
    params: loadParams,
    body: z
      .object({
        method: z.enum(POD_METHODS),
        courierName: z.string().trim().min(1).max(100).optional(),
        awb: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9]{5,20}$/, 'AWB should be 5 to 20 letters or digits')
          .optional(),
        expectedOn: isoDateSchema,
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .superRefine((body, ctx) => {
        if (body.method !== 'courier') return;
        if (!body.courierName) {
          ctx.addIssue({ code: 'custom', path: ['courierName'], message: 'Add the courier name' });
        }
        if (!body.awb) {
          ctx.addIssue({
            code: 'custom',
            path: ['awb'],
            message: 'AWB should be 5 to 20 letters or digits',
          });
        }
      }),
  }),
  markPodReceived: z.object({
    params: loadParams,
    body: z.object({ receivedOn: isoDateSchema }).strict(),
  }),
  markPodLost: z.object({
    params: loadParams,
    body: z
      .object({
        lostBy: z.enum(POD_LOST_BY),
        lostOn: isoDateSchema,
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  addDeduction: z.object({
    params: loadParams,
    body: z
      .object({
        amount: z.number().int('Use whole rupees').positive('Use whole rupees, above zero'),
        reason: z.string().trim().min(1, 'Add a reason').max(500),
      })
      .strict(),
  }),
  updateDeduction: z.object({
    params: z.object({ loadId: uuid, deductionId: uuid }),
    body: z
      .object({
        amount: z
          .number()
          .int('Use whole rupees')
          .positive('Use whole rupees, above zero')
          .optional(),
        reason: z.string().trim().min(1, 'Add a reason').max(500).optional(),
      })
      .strict()
      .refine((body) => body.amount !== undefined || body.reason !== undefined, {
        message: 'Change the amount or the reason',
      }),
  }),
  removeDeduction: z.object({ params: z.object({ loadId: uuid, deductionId: uuid }) }),
  raiseBalanceRequest: z.object({
    params: loadParams,
    body: z
      .object({
        amount: z.number().positive().optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  balanceRequest: z.object({ params: z.object({ requestId: uuid }) }),
  decideBalanceRequest: z.object({
    params: z.object({ requestId: uuid }),
    body: z
      .object({
        decision: z.enum(['approved', 'rejected']),
        reason: z.string().trim().min(1).max(500).optional(),
      })
      .strict()
      .refine((body) => body.decision === 'approved' || !!body.reason, {
        message: 'Give a reason to reject the request',
        path: ['reason'],
      }),
  }),
  recordBalancePayment: z.object({
    params: z.object({ requestId: uuid }),
    body: balancePaymentBody,
  }),
  originalPodCall: z.object({ params: loadParams, body: podCallBody }),
  updateOriginalPodCall: z.object({
    params: z.object({ loadId: uuid, callId: z.string().min(1).max(60) }),
    body: podCallBody,
  }),
  updateBalancePayment: z.object({
    params: z.object({ requestId: uuid, paymentId: uuid }),
    body: balancePaymentBody,
  }),

  // Super Admin cancels a Loadsmart load from the console: a reason code from Settings.
  cancelLoad: z.object({
    params: loadParams,
    body: z
      .object({
        reasonCode: z.string().trim().min(2).max(50),
        note: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),

  // Super Admin on a shipper's cancellation of a Loadsmart load (a reason to reject).
  decideCancellation: z.object({
    params: z.object({ cancellationId: uuid }),
    body: z
      .object({
        decision: z.enum(['approved', 'rejected']),
        note: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),

  answerShipperCounter: z.object({
    params: z.object({ loadId: uuid, bidId: uuid }),
    body: z
      .object({
        accepted: z.boolean(),
        // Required when the counter leaves less than the minimum margin.
        negotiationNote: z.string().trim().min(1).max(1000).optional(),
        // The broker agreed to come down to this trip rate (usually the counter Placement sent
        // them) — their bid moves to it before the margin is checked. Accepting only.
        brokerRate: z.number().int().positive().optional(),
      })
      .strict(),
  }),

  // --- The member's own inbox ---
  notifications: z.object({
    query: z
      .object({
        unreadOnly: booleanString.optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  notification: z.object({ params: z.object({ notificationId: uuid }) }),

  // --- Cross-team views ---
  allLoads: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(LOAD_STATUSES), z.array(z.enum(LOAD_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        tenantId: uuid.optional(),
        team: z.enum(CONSOLE_TEAMS).optional(),
        q: z.string().trim().min(2).max(50).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  /** Tracking's Add document: one file of one type, with that type's fields. */
  addDocument: z.object({
    params: loadParams,
    body: z.discriminatedUnion('docType', [
      z
        .object({
          docType: z.literal('signed_lr'),
          fileKey: z.string().trim().min(1),
          lrNumber: z.string().trim().min(1).max(50).optional(),
        })
        .strict(),
      z
        .object({
          docType: z.literal('invoice'),
          fileKey: z.string().trim().min(1),
          invoiceNumber: z.string().trim().min(1).max(50),
        })
        .strict(),
      z
        .object({
          docType: z.literal('eway_bill'),
          fileKey: z.string().trim().min(1),
          ewayBillNumber: z.string().trim().min(1).max(50),
          expiresAt: ewayValidTillSchema,
        })
        .strict(),
      z.object({ docType: z.literal('loading_slip'), fileKey: z.string().trim().min(1) }).strict(),
      z
        .object({
          docType: z.literal('weighing_slip'),
          fileKey: z.string().trim().min(1),
          weighingSlipNumber: z.string().trim().min(1).max(50),
        })
        .strict(),
      z.object({ docType: z.literal('loading_photo'), fileKey: z.string().trim().min(1) }).strict(),
      z
        .object({
          docType: z.literal('other'),
          fileKey: z.string().trim().min(1),
          documentName: z.string().trim().min(1).max(120),
        })
        .strict(),
    ]),
  }),
  uploadPapers: z.object({
    params: loadParams,
    body: z
      .object({
        invoiceNumber: z.string().trim().min(1).max(50).optional(),
        invoiceFileKey: z.string().trim().min(1).optional(),
        ewayBillNumber: z.string().trim().min(1).max(50).optional(),
        ewayBillFileKey: z.string().trim().min(1).optional(),
        ewayBillExpiresAt: ewayValidTillSchema.optional(),
        elrNumber: z.string().trim().min(1).max(50).optional(),
        elrFileKey: z.string().trim().min(1).optional(),
      })
      .strict()
      .refine((b) => (b.invoiceNumber === undefined) === (b.invoiceFileKey === undefined), {
        message: 'invoiceNumber and invoiceFileKey must be submitted together',
        path: ['invoiceNumber'],
      })
      .refine((b) => (b.ewayBillNumber === undefined) === (b.ewayBillFileKey === undefined), {
        message: 'ewayBillNumber and ewayBillFileKey must be submitted together',
        path: ['ewayBillNumber'],
      })
      .refine((b) => b.ewayBillExpiresAt === undefined || b.ewayBillFileKey !== undefined, {
        message: 'ewayBillExpiresAt needs the e-way bill',
        path: ['ewayBillExpiresAt'],
      })
      .refine((b) => b.elrNumber === undefined || b.elrFileKey !== undefined, {
        message: 'elrNumber needs elrFileKey',
        path: ['elrNumber'],
      })
      .refine((b) => b.invoiceFileKey || b.ewayBillFileKey || b.elrFileKey, {
        message: 'Attach at least one paper',
      }),
  }),
  uploadPod: z.object({
    params: loadParams,
    body: z
      .object({
        podFileKey: z.string().trim().min(1),
        podBackFileKey: z.string().trim().min(1).optional(),
        outcome: z.enum(['delivered_ok', 'delivered_with_issues']),
        issueType: z.enum(['damage', 'shortage', 'pilferage']).optional(),
        remark: z.string().trim().min(1).max(1000).optional(),
        receiverName: z.string().trim().min(1).max(150).optional(),
        quantityReceived: z.number().positive().max(1000).optional(),
        numberOfTonnesShort: z.number().min(0).max(1000).optional(),
        issuePhotoKeys: z.array(z.string().trim().min(1)).min(1).max(20).optional(),
      })
      .strict()
      .refine((b) => b.outcome === 'delivered_with_issues' || !b.issuePhotoKeys, {
        message: 'Issue photos go with "delivered with issues"',
        path: ['issuePhotoKeys'],
      })
      .refine((b) => b.outcome !== 'delivered_with_issues' || (b.issueType && b.remark), {
        message: 'Give the issue type and a remark when delivered with issues',
        path: ['issueType'],
      })
      .refine((b) => b.outcome === 'delivered_with_issues' || !b.issueType, {
        message: 'An issue type goes with "delivered with issues"',
        path: ['issueType'],
      }),
  }),
  documentsPage: z.object({
    query: z
      .object({
        q: z.string().trim().min(2).max(50).optional(),
        series: z.string().trim().min(1).max(20).optional(),
        docType: z.string().trim().min(1).max(30).optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        includeHistory: booleanString.optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  logCall: z.object({
    params: loadParams,
    body: z
      .object({
        contact: z.enum(CALL_CONTACTS),
        phone: z.string().trim().min(5).max(20).optional(),
        outcome: z.enum(CALL_OUTCOMES),
        note: z.string().trim().min(1).max(1000).optional(),
        locationLabel: z.string().trim().min(1).max(200).optional(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        etaAt: z.coerce.date().optional(),
        etaTarget: z.enum(ETA_TARGETS).optional(),
      })
      .strict()
      .refine((body) => (body.latitude === undefined) === (body.longitude === undefined), {
        message: 'Give both latitude and longitude',
        path: ['longitude'],
      })
      .refine((body) => !body.etaTarget || body.etaAt, {
        message: 'etaTarget needs etaAt',
        path: ['etaAt'],
      }),
  }),
  listCalls: z.object({
    params: loadParams,
    query: z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }).strict(),
  }),
  loadActivity: z.object({
    params: loadParams,
    query: z
      .object({
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  trackingAlerts: z.object({
    query: z
      .object({
        status: z
          .string()
          .transform((value) => value.split(',').map((item) => item.trim()))
          .pipe(z.array(z.enum(['open', 'acknowledged', 'closed'])).min(1))
          .optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .strict(),
  }),
  loadTrackingAlerts: z.object({
    params: loadParams,
    query: z
      .object({
        status: z
          .string()
          .transform((value) => value.split(',').map((item) => item.trim()))
          .pipe(z.array(z.enum(['open', 'acknowledged', 'closed'])).min(1))
          .optional(),
      })
      .strict(),
  }),
  closeTrackingAlert: z.object({
    params: z.object({ alertId: uuid }),
    body: z.object({ remark: z.string().trim().min(3).max(500) }).strict(),
  }),
  trackingInbox: z.object({
    query: z
      .object({
        status: z
          .union([z.enum(LOAD_STATUSES), z.array(z.enum(LOAD_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        view: z.enum(TRACKING_DESK_VIEWS).optional(),
        stage: z.enum(TRACKING_DESK_STAGES).optional(),
        /** Super Admin: one member's loads in `mine` and its stage counts. */
        ownerId: uuid.optional(),
        mine: booleanString.optional(),
        unclaimed: booleanString.optional(),
        q: z.string().trim().min(2).max(50).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .strict(),
  }),
  analytics: z.object({
    query: z
      .object({ from: z.coerce.date(), to: z.coerce.date() })
      .strict()
      .refine((query) => query.from < query.to, { message: 'from must be before to', path: ['to'] })
      .refine((query) => query.to.getTime() - query.from.getTime() <= 366 * 24 * 60 * 60 * 1000, {
        message: 'At most a year at a time',
        path: ['to'],
      }),
  }),
  liveMap: z.object({
    query: z
      .object({
        q: z.string().trim().min(2).max(50).optional(),
        status: z
          .union([z.enum(LIVE_STATUSES), z.array(z.enum(LIVE_STATUSES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
      })
      .strict(),
  }),

  // --- Shipper side, on /v1/loads ---
  decideCharge: z.object({
    params: z.object({ loadId: uuid, chargeId: uuid }),
    body: z
      .object({
        decision: z.enum(['approved', 'rejected', 'queried']),
        reason: z.string().trim().min(1).max(500).optional(),
        attachmentFileKey: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),
  decideCharges: z.object({
    params: loadParams,
    body: z
      .object({
        decisions: z
          .array(
            z
              .object({
                chargeId: uuid,
                decision: z.enum(['approved', 'rejected', 'queried']),
                reason: z.string().trim().min(1).max(500).optional(),
                attachmentFileKey: z.string().trim().min(1).max(500).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(50),
      })
      .strict(),
  }),
  unloadingDetails: z.object({ params: loadParams, body: unloadingDetailsBody }),
  // Tracking marks a stage after a call with the driver; the note says what the call confirmed.
  updateLoadStatus: z.object({
    params: loadParams,
    body: updateStatusBody.extend({ note: z.string().trim().min(1).max(500).optional() }),
  }),
  claimValue: z.object({
    params: loadParams,
    body: z
      .object({
        claimValue: money,
        note: z.string().trim().max(500).optional(),
        debitNoteFileKey: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  }),

  // --- Receivables (AR) tickets, payments, invoices ---
  ticket: z.object({ params: z.object({ ticketId: uuid }) }),
  combined: z.object({ params: z.object({ combinedId: uuid }) }),
  arShipper: z.object({ params: z.object({ tenantId: uuid }) }),
  arSearch: z.object({ query: z.object({ q: z.string().trim().min(2).max(100) }).strict() }),
  arQueue: z.object({
    query: z
      .object({
        scope: z.enum(['mine', 'unclaimed', 'everyone']).default('mine'),
        stage: z
          .union([z.enum(AR_STAGES), z.array(z.enum(AR_STAGES))])
          .transform((value) => (Array.isArray(value) ? value : [value]))
          .optional(),
        attention: z.enum(AR_ATTENTION_VIEWS).optional(),
        tenantId: uuid.optional(),
        ownerId: uuid.optional(),
        flag: z.enum(AR_FLAGS).optional(),
        podTerms: z.enum(['original', 'image']).optional(),
        search: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .strict(),
  }),
  arOwner: z.object({ params: ticketParams, body: z.object({ ownerId: uuid }).strict() }),
  arMove: z.object({ params: ticketParams, body: z.object({ ownerId: uuid.nullable() }).strict() }),
  arFollowUp: z.object({
    params: ticketParams,
    body: z
      .object({
        mode: z.enum(AR_CONTACT_MODES),
        withWhom: z.string().trim().min(1).max(200),
        note: z.string().trim().min(1).max(2000),
        attachmentFileKey: fileKey.optional(),
        happenedAt: z.coerce.date().optional(),
      })
      .strict(),
  }),
  arAdvanceRequest: z.object({
    params: ticketParams,
    body: z
      .object({
        withWhom: z.string().trim().min(1).max(200),
        note: z.string().trim().max(2000).optional(),
        attachmentFileKey: fileKey.optional(),
      })
      .strict(),
  }),
  arReminder: z.object({
    params: ticketParams,
    body: z
      .object({
        remindOn: istDate,
        remindTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm'),
        mode: z.enum(AR_CONTACT_MODES),
        toWhom: z.string().trim().min(1).max(200),
        note: z.string().trim().max(1000).optional(),
      })
      .strict(),
  }),
  arReminderPatch: z.object({
    params: ticketParams.extend({ reminderId: uuid }),
    body: z
      .object({
        remindOn: istDate.optional(),
        remindTime: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm')
          .optional(),
        mode: z.enum(AR_CONTACT_MODES).optional(),
        toWhom: z.string().trim().min(1).max(200).optional(),
        note: z.string().trim().max(1000).optional(),
        done: z.boolean().optional(),
      })
      .strict(),
  }),
  arConsignee: z.object({
    params: ticketParams,
    body: z
      .object({
        name: z.string().trim().min(1).max(150),
        phone: z.string().trim().min(5).max(20),
        email: z.string().trim().email().max(200).optional(),
      })
      .strict(),
  }),
  arPayment: z.object({ params: ticketParams, body: arPaymentBody }),
  arCombinedPayment: z.object({
    params: z.object({ combinedId: uuid }),
    body: arPaymentCommon
      .extend({
        amount: z.number().positive(),
        tdsHeld: z.number().nonnegative().optional(),
        deduction: z.number().nonnegative().optional(),
        deductionReason: z.string().trim().max(500).optional(),
        settles: z
          .array(
            z
              .object({
                ticketId: uuid,
                amount: z.number().positive(),
                shortRemark: z.string().trim().max(500).optional(),
              })
              .strict(),
          )
          .min(2),
      })
      .strict(),
  }),
  arClose: z.object({
    params: ticketParams,
    body: z
      .object({
        how: z.enum(['paid', 'short', 'excess']),
        remark: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  arReason: z.object({
    params: ticketParams,
    body: z.object({ reason: z.string().trim().min(1).max(500) }).strict(),
  }),
  arPaymentEdit: z.object({
    params: z.object({ paymentId: uuid }),
    body: z
      .object({
        reason: z.string().trim().min(1).max(500),
        paidOn: istDate.optional(),
        mode: z.enum(AR_PAYMENT_MODES).optional(),
        modeNote: z.string().trim().max(200).optional(),
        paidFrom: z.string().trim().max(200).optional(),
        utrReference: z.string().trim().max(50).optional(),
        proofFileKey: fileKey.optional(),
        remark: z.string().trim().max(500).optional(),
        amount: z.number().positive().optional(),
        tdsHeld: z.number().nonnegative().optional(),
        deductions: arDeductions.optional(),
        confirmDifferentUtr: z.boolean().optional(),
      })
      .strict(),
  }),
  arChequeCleared: z.object({
    params: z.object({ paymentId: uuid }),
    body: z.object({ clearedOn: istDate }).strict(),
  }),
  arChequeBounced: z.object({
    params: z.object({ paymentId: uuid }),
    body: z.object({ bouncedOn: istDate, reason: z.string().trim().min(1).max(300) }).strict(),
  }),
  arInvoice: z.object({ params: ticketParams, body: arInvoiceBody }),
  arReissue: z.object({
    params: ticketParams,
    body: arInvoiceBody
      .extend({
        reason: z.enum(AR_CANCEL_REASONS),
        remark: z.string().trim().max(500).optional(),
      })
      .strict(),
  }),
  arAddresses: z.object({
    params: ticketParams,
    body: z.object({ billTo: billingParty.optional(), shipTo: billingParty.optional() }).strict(),
  }),
  arCombined: z.object({
    body: z
      .object({
        invoices: z.array(arInvoiceBody.extend({ ticketId: uuid }).strict()).min(2),
      })
      .strict(),
  }),
  arPodSend: z.object({
    body: z
      .object({
        ticketIds: z.array(uuid).min(1),
        sentVia: z.enum(['courier', 'hand']),
        courierName: z.string().trim().min(1).max(100).optional(),
        awb: z.string().trim().max(20).optional(),
        sentOn: istDate,
        expectedOn: istDate.optional(),
      })
      .strict(),
  }),
  arPodDispatch: z.object({
    params: ticketParams,
    body: z
      .object({
        courierName: z.string().trim().max(100).optional(),
        awb: z.string().trim().max(20).optional(),
        expectedOn: istDate.optional(),
      })
      .strict(),
  }),
  arPodReceived: z.object({
    params: ticketParams,
    body: z.object({ receivedOn: istDate }).strict(),
  }),
  arReminderDelete: z.object({ params: ticketParams.extend({ reminderId: uuid }) }),
  arShipperBilling: z.object({
    params: z.object({ tenantId: uuid }),
    body: z
      .object({
        creditDays: z.number().int().min(0).max(180).optional(),
        shipperAdvancePercent: z.number().min(0).max(100).optional(),
        billingInstructions: z
          .array(
            z
              .object({ head: z.string().trim().min(1).max(50), notBilledUnder: z.number().min(0) })
              .strict(),
          )
          .optional(),
        billingNote: z.string().trim().max(2000).nullable().optional(),
        billTo: billingParty.nullable().optional(),
        shipTo: billingParty.nullable().optional(),
        weeklyCombinedBilling: z.boolean().optional(),
      })
      .strict(),
  }),
  arSheets: z.object({ body: z.object({ ticketIds: z.array(uuid).min(1).max(50) }).strict() }),
  arCombinedRemove: z.object({ params: z.object({ combinedId: uuid, ticketId: uuid }) }),
  arCombinedSummary: z.object({
    params: z.object({ combinedId: uuid }),
    body: z.object({ fileKey }).strict(),
  }),
  arInvoiceReceipt: z.object({
    params: ticketParams,
    body: z.object({ receiptDate: istDate }).strict(),
  }),
};
