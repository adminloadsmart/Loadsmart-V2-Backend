/** Broker answers that only come in as a tap on the WhatsApp requirement (LS_N_0105_RATE_OFFER):
 *  Negotiate — the broker was asked for a rate and hasn't sent it yet. Saved in the
 *  broker's history beside the responses Placement logs by hand (BROKER_RESPONSES); not accepted
 *  from Placement's "Log bid" form. */
export const WHATSAPP_ONLY_BROKER_RESPONSES = ['negotiating'] as const;

/** Where a Loadsmart load stands for one partner — what a WhatsApp reply that can't be taken
 *  is told: still bidding (rate with the customer), won and waiting for the driver, the truck and
 *  driver already confirmed (memo accepted or the trip under way), given to another truck, or
 *  cancelled. */
export const PARTNER_LOAD_STATUSES = [
  'bidding',
  'awaiting_driver',
  'driver_confirmed',
  'given_to_other',
  'cancelled',
] as const;

export const MS_PER_HOUR = 60 * 60 * 1000;
/** LS_N_0092 — the "Original POD on its way" reminder goes this long after it was sent, if it is
 *  still not marked received. */
export const ORIGINAL_POD_REMINDER_DELAY_MS = 5 * 24 * MS_PER_HOUR;

/** A broker who still hasn't read the rate request this long after it was sent goes on
 *  Placement's call list (LS_N_0105; user, 27 Nov 2026). */
export const REQUIREMENT_UNREAD_CALL_AFTER_MS = 30 * 60 * 1000;

/** PLC-01: Placement can ask a broker for the truck number again after this long. */
export const TRUCK_ASK_MIN_GAP_MS = 10 * 60 * 1000;
