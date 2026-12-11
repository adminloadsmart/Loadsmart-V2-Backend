import {
  MessageStatus,
  PostAddress,
  PostMode,
  PriceMode,
  TruckPick,
} from './utils/load-posting.types';
import type { LoadChange } from './utils/load-changes';

export interface DispatchRecipient {
  recipientId: string;
  type: 'loadsmart' | 'transporter';
  name: string;
  /** WhatsApp number — null for Loadsmart itself, which is reached via the admin console. */
  phone: string | null;
}

/** The posting as a structured offer — what a WhatsApp template needs (one offer per load, so
 *  every reply names one load). Never carries the shipper's or customer's name. */
export interface DispatchOffer {
  mode: PostMode;
  priceMode: PriceMode | null;
  /** Target rate (market, set_target) or contract rate (indent); null when quotes are asked. */
  rate: string | null;
  pickupLabel: string;
  dropLabel: string;
  truckLabel: string;
  /** Load weight in tonnes, as posted (null when not given). */
  weightTonnes: string | null;
  pickupAt: Date;
  /** When the load must be delivered, as posted (null when not given). */
  deliverByAt: Date | null;
  /** The goods, as posted ("Steel"). */
  goods: string;
  /** How the goods are packed ("cartons"). */
  packaging: string;
  /** Over-dimensional cargo, as the shipper ticked it. */
  isOdc: boolean;
  /** The shipper's note for transporters (≤ 300 chars), when given. */
  note: string | null;
  /** The shipper's own title for the load, when given — LS_N_0120's {{load_label}}. */
  title: string | null;
  pickupAddress: PostAddress;
  dropAddress: PostAddress;
  truckPick: TruckPick | null;
  loads: { loadId: string; loadCode: string }[];
}

export interface DispatchMessage {
  tenantId: string;
  postingId: string;
  text: string;
  recipients: DispatchRecipient[];
  offer?: DispatchOffer;
}

export interface DispatchResult {
  recipientId: string;
  status: MessageStatus;
}

/**
 * How a posted load reaches transporters. Posting depends on this interface only; the WhatsApp
 * sender (messaging/integration/whatsapp-dispatch-notifier.ts) replaces the logging default
 * without touching LoadPostingService. Implementations must not throw for a delivery failure —
 * report it as `failed` for that recipient; the load is already posted.
 */
export interface LoadDispatchNotifier {
  send(message: DispatchMessage): Promise<DispatchResult[]>;
  /** BID-T8 — a reminder that a rate request is still open, for the loads in `message.offer` the
   *  transporter has not answered. True when it was queued for at least one of them. Optional: the
   *  logging default sends nothing. */
  nudge?(message: NudgeMessage): Promise<boolean>;
  /** PLC-04 — the shipper changed the load while bidding is open. */
  loadUpdated(message: LoadUpdatedMessage): Promise<void>;
}

export interface LoadUpdatedMessage {
  tenantId: string;
  postingId: string;
  recipients: DispatchRecipient[];
  /** The load as it reads after the change. */
  offer: DispatchOffer;
  changes: LoadChange[];
  biddingClosesAt: Date;
}

export interface NudgeMessage {
  tenantId: string;
  postingId: string;
  recipient: DispatchRecipient;
  offer: DispatchOffer;
  /** When bidding closes, with any extension — shown as {{close_time}}. */
  biddingClosesAt: Date;
}

/** Placeholder until WhatsApp delivery is built: logs the message and leaves every recipient
 *  `pending` — it never claims a message was sent. */
export class LoggingLoadDispatchNotifier implements LoadDispatchNotifier {
  async loadUpdated(message: LoadUpdatedMessage): Promise<void> {
    console.log(
      `[load-dispatch] posting ${message.postingId} changed; ${message.recipients.length} to tell`,
    );
  }

  async send(message: DispatchMessage): Promise<DispatchResult[]> {
    console.info(
      `[load-posting] posting ${message.postingId} queued for ${message.recipients.length} recipient(s)`,
    );
    return message.recipients.map((recipient) => ({
      recipientId: recipient.recipientId,
      status: 'pending' as const,
    }));
  }
}
