import type { LoadDocumentType } from '../documents/load-document.types';
import type { DeliveryPointDetails } from './new-trip.interface';

/**
 * Load moments the other side of a load is told about on WhatsApp (modules/messaging): the
 * shipper (load memo), the Loadsmart partner (payments, original POD) and the shipper's own
 * transporter (payments). Stage moves reach messaging through the load-event notifier instead;
 * these are the moments that don't move a stage.
 */
export type LoadPartyNotice =
  /** LS_N_0103 — a transporter's bid (new or revised) on a market load; the shipper gets the
   *  first one and a roll-up at most every 30 minutes. */
  | { kind: 'bid_received'; tenantId: string; loadId: string; bidId: string }
  /** BID-T4 / BID-T5 — a bid was saved (first bid, a reduction, or Loadsmart's quote): its
   *  transporter gets the confirmation when `rateChanged`, and every live transporter bid that is
   *  not the lowest gets their position. */
  | { kind: 'bid_ranked'; tenantId: string; loadId: string; bidId: string; rateChanged: boolean }
  /** LS_N_0067 — Placement sent Loadsmart's bid (new or revised) to the shipper. */
  | { kind: 'loadsmart_bid_sent'; tenantId: string; loadId: string; bidId: string }
  /** LS_N_0138 — 15 minutes before bidding closes on a Loadsmart load with no memo accepted. */
  | { kind: 'no_truck_yet'; tenantId: string; loadId: string; reportingAt: Date; closesAt: Date }
  /** LS_N_0133 — the truck was cancelled after the memo: its driver is told the trip stops. */
  | {
      kind: 'truck_cancelled';
      tenantId: string;
      loadId: string;
      vehicleNumber: string | null;
      driverId: string | null;
      driverName: string | null;
      driverPhone: string | null;
    }
  /** LS_N_0107 again — Placement's Remind broker, or the 15-minute reminder (Placement console v2). */
  | { kind: 'driver_details_reminder'; tenantId: string; loadId: string }
  /** LS_N_0137 — Placement recorded the rate agreed with the shipper on a call (trip total). */
  | {
      kind: 'call_rate_agreed';
      tenantId: string;
      loadId: string;
      price: string;
      vehicleNumber: string | null;
    }
  /** LS_N_0069 — a load memo version was sent; the shipper accepts it. */
  | { kind: 'memo_sent'; tenantId: string; loadId: string; memoId: string }
  /** MEMO-02 — the shipper rejected the load memo: the broker (Loadsmart load) or transporter
   *  whose truck was on it is told the load is no longer available. Sent before the award is
   *  cleared, so the load still names them. */
  | { kind: 'memo_rejected'; tenantId: string; loadId: string; memoId: string }
  /** LS_N_0070 — the memo expired unanswered: every shipper user is asked if they still want
   *  the truck. */
  | { kind: 'memo_expired'; tenantId: string; loadId: string; memoId: string }
  /** MEMO-01 — the shipper still wants the truck: its broker / transporter is asked if it is
   *  still free. */
  | { kind: 'memo_resend_requested'; tenantId: string; loadId: string; memoId: string }
  /** LS_N_0112 — Loadsmart paid its partner (advance or balance), with the UTR and proof. */
  | { kind: 'partner_paid'; tenantId: string; loadId: string; partnerPaymentId: string }
  /** LS_N_0112 — Tracking tapped Forward to broker on a charge Loadsmart paid its partner now; the
   *  head ("Detention at unloading") names it in the message. */
  | {
      kind: 'partner_charge_paid';
      tenantId: string;
      loadId: string;
      chargeId: string;
      head: string;
    }
  /** LS_N_0126 — the shipper recorded the advance or the final payment to its transporter. */
  | { kind: 'transporter_payment_recorded'; tenantId: string; loadId: string; paymentId: string }
  /** LS_N_0090 — Receivables issued the invoice and ticked WhatsApp: every shipper user gets it
   *  as one PDF (the invoice, then the POD front and back). */
  | {
      kind: 'invoice_issued';
      tenantId: string;
      loadId: string;
      invoiceNumber: string;
      /** Rupees, unformatted. */
      amount: string;
      /** YYYY-MM-DD. */
      dueDate: string | null;
      /** The merged PDF in storage. */
      mergedFileKey: string;
    }
  /** LS_N_0091 — Receivables tapped Remind shipper on a due or overdue invoice: every shipper
   *  user gets the payment reminder with the invoice and POD as one PDF. */
  | {
      kind: 'payment_reminder';
      tenantId: string;
      loadId: string;
      invoiceNumber: string;
      /** Rupees still open, unformatted. */
      amount: string;
      /** YYYY-MM-DD. */
      dueDate: string | null;
      /** The merged PDF in storage. */
      mergedFileKey: string;
    }
  /** LS_N_0079 — the carrier advance is paid (or Receivables tapped Remind shipper): every shipper
   *  user is asked to pay Loadsmart's advance. */
  | {
      kind: 'advance_due';
      tenantId: string;
      loadId: string;
      /** Rupees still open on the advance, unformatted. */
      amount: string;
      /** YYYY-MM-DD. */
      dueDate: string;
      /** When Receivables tapped Remind (epoch ms); null on creation. Each tap is its own send. */
      remindedAt: number | null;
    }
  /** LS_N_0108 — a truck or driver failed its check before the memo; the broker (Loadsmart load)
   *  or the transporter (own transporter, indent) is asked for another. One per failed check. */
  | { kind: 'check_failed'; tenantId: string; loadId: string; failures: FailedCheck[] }
  /** LS_N_0092 — Payables sent the original POD on to the shipper who needs the hard copy. */
  | {
      kind: 'original_pod_sent';
      tenantId: string;
      loadId: string;
      courierName: string | null;
      docketNumber: string | null;
    }
  /** LS_N_0117 — Payables marked the partner's original POD received. */
  | { kind: 'original_pod_received'; tenantId: string; loadId: string }
  /** LS_N_0129 — a paper the driver sent, or the POD, was rejected: the driver is asked for it
   *  again (WhatsApp when not on the driver app; the app gets a push). One per rejection. */
  | {
      kind: 'document_rejected';
      tenantId: string;
      loadId: string;
      /** The rejected document — the POD's front for a POD rejection. */
      documentId: string;
      docType: LoadDocumentType;
      reason: string;
    }
  /** LS_N_0133 — the load or its truck was cancelled: the driver who was on it is told (push
   *  when on the driver app, else WhatsApp). Carries the driver and truck as they were, since a
   *  truck cancel clears them from the load. */
  | { kind: 'trip_cancelled'; tenantId: string; loadId: string; trip: CancelledTrip }
  /** LS_N_0131 — the unloading contact or appointment is on the load as it travels to the drop:
   *  its driver is told where to unload (WhatsApp when not on the driver app; the app gets a
   *  push). On entering In-transit for unloading, and on every change after. */
  | { kind: 'delivery_point'; tenantId: string; loadId: string; details: DeliveryPointDetails }
  /** LS_N_0130 — Tracking approved the loading papers on a Loadsmart load: its driver may leave
   *  (WhatsApp when not on the driver app; the app gets a push). Once. */
  | { kind: 'papers_approved'; tenantId: string; loadId: string; details: DeliveryPointDetails }
  /** LS_N_0084 — the e-way bill ends before the truck is projected to reach the destination (or
   *  tracking has no live ETA): every shipper user is told, at each check (12 h and 4 h before). */
  | {
      kind: 'eway_bill_at_risk';
      tenantId: string;
      loadId: string;
      /** ISO. */
      expiresAt: string;
      /** Tracking's live ETA (ISO); null when it has none. */
      etaAt: string | null;
      /** Which check this is ('12h' / '4h' before expiry) — each goes once. */
      step: string;
    }
  /** LS_N_0078 — a charge waits for the shipper to approve (Tracking added it and the shipper
   *  master does not pre-approve it): every shipper user is asked, at once and again after 6 hours
   *  and the next day. */
  | {
      kind: 'charge_to_approve';
      tenantId: string;
      loadId: string;
      chargeId: string;
      /** Which send this is ('first' / '6h' / '1d') — each goes once. */
      step: string;
      /** "Extra labour". */
      chargeHead: string;
      /** Rupees, unformatted. */
      amount: string;
      remark: string | null;
    };

/** LS_N_0078's notice (the 'charge_to_approve' member of LoadPartyNotice). */
export type ChargeToApproveNotice = Extract<LoadPartyNotice, { kind: 'charge_to_approve' }>;

/** LS_N_0084's notice (the 'eway_bill_at_risk' member of LoadPartyNotice). */
export type EwayBillAtRiskNotice = Extract<LoadPartyNotice, { kind: 'eway_bill_at_risk' }>;

/** The driver and truck a cancelled trip had, captured before the cancel cleared them. */
export interface CancelledTrip {
  driverId: string | null;
  driverName: string | null;
  driverPhone: string;
  vehicleNumber: string | null;
}

/** One failed check: "truck HR55AB1234" / "driver Ramesh Kumar", and why in plain words.
 *  `kind` picks the template — LS_N_0108 (truck) or LS_N_0108B (driver). */
export interface FailedCheck {
  kind: 'truck' | 'driver';
  item: string;
  issue: string;
  vehicleNumber: string | null;
  driverName: string | null;
  /** Someone is waiting for it (the shipper asked for another truck, or a WhatsApp reply just
   *  sent this truck / driver): sent every time, not once per issue. */
  requested?: boolean;
}

/** Never throws: a WhatsApp problem must not fail the load step that triggered it. */
export type LoadPartyNotifier = (notice: LoadPartyNotice) => Promise<void>;
