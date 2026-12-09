import { ReplyValueKind } from '../messaging.types';

/**
 * Session replies after a button or a typed value. The wording of each button's follow-up is the
 * load-flow CTA sheet's ("Accept / Negotiate / Give rate / Reject" rows); the rest follows the
 * catalog's copy rules (plain words, short sentences, one action per message). Each starts with
 * the load code: MSG91 replies don't quote the user's message, and a broker may have several
 * loads open.
 */
export const REPLY_TEXTS = {
  notUnderstood:
    "Sorry, we couldn't read that. Type your rate in ₹ (for example 42000) and the truck number.",
  nothingWaiting:
    "We couldn't match this to an open load. Reply to the load's message to answer it.",
  wrongStage: (loadRef: string) => `${loadRef} can't take this reply now. Our team will check it.`,
  firstAnswerKept: (loadRef: string, firstAction: string) =>
    `${loadRef}: your first answer "${firstAction}" is recorded. Call Loadsmart to change it.`,
  incompleteDispatch: (loadRef: string) =>
    `${loadRef}: send the driver's name, 10-digit mobile, DL number and date of birth in one message.`,
  // After LS_N_0121: the driver details, checked on Sarathi (and the truck on VAHAN).
  dispatchMissing: (loadRef: string, missing: string[]) =>
    `${loadRef}: please also send the ${missing.join(' and the ')}, with the driver's name and mobile in one message.`,
  dispatchMemoSent: (loadRef: string, driverName: string) =>
    `${loadRef}: Driver ${driverName} noted and checked. The load memo has gone to your customer.`,
  // A Loadsmart partner's driver (answer to LS_N_0107): the memo waits for Placement's review.
  dispatchWithPlacement: (loadRef: string, driverName: string) =>
    `${loadRef}: Driver ${driverName} noted. Our team will check the papers and confirm.`,
  dispatchRecorded: (loadRef: string, driverName: string) =>
    `${loadRef}: Driver ${driverName} noted. Thanks. We'll get back to you.`,
  dispatchCheckFailed: (loadRef: string, reason: string) =>
    `${loadRef}: we couldn't use these details. ${reason.replace(/\.$/, '')}. Please send another driver or truck.`,
  pickerExpired: "This list has expired. Reply to the load's message to send it again.",
  pickerAlreadyAnswered: 'This list was already answered.',
  // A tap whose message we still can't find after TAPPED_MESSAGE_WAIT.
  tapNotMatched: "Sorry, we couldn't record that tap. Please tap the button again.",
  // Every message we get is answered: the closing reply when it goes to the team to review.
  teamWillCheck: (loadRef: string | null) =>
    loadRef ? `${loadRef}: Our team will check it.` : 'Our team will check it.',
  // The closing reply when the step is done but its outcome has no wording of its own.
  noted: (loadRef: string) => `${loadRef}: Noted.`,
  // The same button tapped again on the same message.
  alreadyNoted: (loadRef: string, answer: string) => `${loadRef}: Already noted: "${answer}".`,
  // A tap or reply on a message that was sent to someone else (forwarded), or one we can't place.
  notYourLoadMessage: "We couldn't match this to your loads. Our team will check it.",
  // A voice note, location, contact, sticker or video.
  textAndPhotosOnly: 'Sorry, we can only read text and photos here.',
  // A rate or Negotiate on an indent: it has a contract rate.
  indentFixedRate: (loadRef: string) =>
    `${loadRef}: This indent has a fixed contract rate. Our team will check your message.`,
  // CTA sheet: Negotiate / Give rate → "Type your rate in ₹ and the truck number".
  rateRequest: (loadRef: string) => `${loadRef}: Type your rate in ₹ and the truck number.`,
  dispatchRequest: (loadRef: string) =>
    `${loadRef}: Reply with the truck number, driver name, driver mobile, DL number and the driver's date of birth.`,
  slipReceived: (loadRef: string) => `${loadRef}: Got the loading slip. Thank you.`,
  slipRequest: (loadRef: string) => `${loadRef}: Send a photo of the loading slip here.`,
  // LS_N_0129 — the driver's photo replaced the rejected document; it waits for review again.
  driverPhotoSaved: (loadRef: string, documentName: string) =>
    `${loadRef}: Got it. Your ${documentName} will be checked again.`,
  // LS_N_0129 — the reply wasn't a file that document takes.
  driverPhotoUnsupported: (loadRef: string) =>
    `${loadRef}: Please send a photo (JPG or PNG) or a PDF.`,
  // CTA sheet: after the rate → "Thanks. We'll get back to you."
  rateRecorded: (loadRef: string, rate: number) =>
    `${loadRef}: ₹${rate.toLocaleString('en-IN')} noted. Thanks. We'll get back to you.`,
  // A rate with no truck number yet — the bid can't be accepted without one, so ask for it
  // (same ask as Accept: "Send the truck number if you have it.").
  rateRecordedAskTruck: (loadRef: string, rate: number) =>
    `${loadRef}: ₹${rate.toLocaleString('en-IN')} noted. Send the truck number if you have it.`,
  // CTA sheet: Accept (broker / transporter) → "Send the truck number if you have it."
  offerAccepted: (loadRef: string) => `${loadRef}: Done. Send the truck number if you have it.`,
  truckRecorded: (loadRef: string, truckNumber: string) =>
    `${loadRef}: Truck ${truckNumber} noted. Thanks. We'll get back to you.`,
  // CTA sheet: Reject → broker "Okay. We'll send you the next load."; own transporter
  // "Okay, noted."; indent "Noted. The load goes to the open market."
  brokerRejected: (loadRef: string) => `${loadRef}: Okay. We'll send you the next load.`,
  // LS_N_0105 (load-flow spec §13): the Give rate form's confirmation, and Reject on a rate
  // request. No load code: brokers know a load by its route and truck.
  rateIn: 'Thanks. Your rate is in.',
  // BID-T7 for own transporters (load-flow spec §13): the session reply to No, keep my bid.
  transporterBidKept: (bid: string) =>
    `👍 *Noted, your bid stays*\n\n💰 Your bid: ₹${bid}\n\nWe won't ask you to reduce it again on this load.`,
  // BID-T6: the reduce form's refusals (the form's own max_allowed check is checked again here).
  reduceTooHigh: (maxAllowed: string) =>
    `Your new bid must be ₹${maxAllowed} or lower. Please tap Reduce bid and try again.`,
  reduceLocked: 'Your bid is locked, so it cannot be reduced again.',
  reduceNoBid: 'You have no bid on this load to reduce.',
  reduceNotReadable: 'We could not read the new rate. Please tap Reduce bid and try again.',
  /** BID-T4 — a bid or cut saved, with the cuts left (Placement console v2). */
  bidSaved: (rate: number, cutsLeft: number) =>
    cutsLeft > 0
      ? `Thanks. Your bid of ₹${rate.toLocaleString('en-IN')} is in. You can reduce it ${cutsLeft === 1 ? '1 more time' : `${cutsLeft} more times`}.`
      : `Thanks. Your bid of ₹${rate.toLocaleString('en-IN')} is in. That was your last change on WhatsApp — Loadsmart will call you if needed.`,
  /** The 4th change: the bid is locked after 3 cuts. */
  bidLocked:
    "You've used all 3 changes to your bid on WhatsApp, so it's locked. Loadsmart will call you to discuss.",
  /** BID-T7 — No, keep my bid. */
  // PLC-05 (Ask the broker): his answer to Placement's lower rate.
  brokerCounterAgreed: (rate: number) =>
    `Thanks. Your rate for this load is now ₹${Math.round(rate).toLocaleString('en-IN')}. We'll confirm once the shipper accepts.`,
  brokerCounterDeclined: "Okay, we'll keep your bid as it is.",
  bidKept:
    "Okay, we'll keep your bid as it is. We won't send you more position updates for this load.",
  rateRequestRejected: 'Noted. Thanks for letting us know.',
  biddingClosed: 'Bidding on this load has closed, so this rate was not recorded.',
  // The form came without a usable rate or truck number.
  rateFormNotReadable:
    "Sorry, we couldn't read that rate. Tap Give rate again and enter it in ₹, for example 42000.",
  transporterRejected: (loadRef: string) => `${loadRef}: Okay, noted.`,
  // LS_N_0120 Reject (load-flow spec; user, 30 Nov): the artifact's wording, no load code.
  indentRejected: 'Noted. Thanks for letting us know.',
  // LS_N_0081's receiver form saved (artifact wording).
  receiverSaved: "Saved. We'll keep the receiver updated.",
  // The receiver form came without a name or a 10-digit mobile.
  receiverFormNotReadable:
    "Sorry, we couldn't save that. Tap Add contact again and enter the receiver's name and 10-digit mobile.",
  // LS_N_0074 Not reached (ticket wording): the arrival is flagged and Tracking calls.
  arrivalDisputed: 'Thanks. Our team will call you in a few minutes.',
  // LS_N_0074 Not reached on a load that is no longer at the loading point.
  arrivalNotOpen: (loadRef: string) =>
    `${loadRef}: This load has already moved on from the loading point. Our team will check it.`,
  // LS_N_0074 papers form saved (ticket wording).
  papersReceived: "Thanks. We're checking the papers.",
  // LS_N_0074 papers form missing a required paper.
  papersMissing: (missing: string[]) =>
    `Sorry, we couldn't save that. Tap Upload papers again and add the ${missing.join(', ')}.`,
  // LS_N_0074 papers form with a file the paper doesn't take.
  papersUnsupportedFile: (paper: string) =>
    `Sorry, the ${paper} must be a PDF or a photo (JPG or PNG). Tap Upload papers and send it again.`,
  // LS_N_0091's payment form (artifact wording): saved, waiting to be matched.
  paymentSaved: "Thanks, we've recorded your payment. We'll match it and confirm shortly.",
  // LS_N_0079's payment form saved (artifact wording).
  advanceSaved: "Thanks. We'll confirm once it's matched.",
  // The payment form came without an amount or a UTR.
  paymentFormNotReadable:
    "Sorry, we couldn't record that. Tap Record payment again and enter the amount and the UTR or reference.",
  // The truck form (ls_truck_form) on LS_N_0120 came without a truck number we can read.
  truckFormNotReadable:
    "Sorry, we couldn't read that truck number. Tap Accept again and enter it, for example MH12AB1234.",
  // LS_N_0067 (artifact, 8 Dec): Accept → the memo is next; a counter (Negotiate form or typed
  // price) → a representative calls; Reject → no reply to the shipper; a tap on an old card says
  // so. Compare bids (LS_N_0103) texts follow.
  loadsmartBidAccepted: (loadRef: string) =>
    `${loadRef}: Done. We'll send you the load memo with the driver details shortly. Check it and accept it, and we'll send the truck to the loading point.`,
  priceFormNotReadable:
    "Sorry, we couldn't read that price. Tap Negotiate again and enter it in whole rupees.",
  priceRequest: (loadRef: string) => `${loadRef}: Type your price in ₹.`,
  counterRecorded: (loadRef: string, _price: number) =>
    `${loadRef}: Thanks. Our representative will call you shortly.`,
  offerSent: (loadRef: string) =>
    `${loadRef}: Thanks. Your offer has been sent to the transporter.`,
  offerNeedsTruck: (loadRef: string) =>
    `Could not accept, ${loadRef}: Truck details are not available yet.`,
  driverFormReceived: "Thanks. We're checking the driver details.",
  offerAcceptedRate: (loadRef: string, rate: number) =>
    `${loadRef}: Done. Your rate is now ₹${rate.toLocaleString('en-IN')}.`,
  offerDeclinedKept: 'Noted. Your earlier rate stays.',
  noRateOfferWaiting: (loadRef: string) =>
    `${loadRef}: There is no offer waiting for you on this load any more.`,
  partnerTruckChecking: 'Thanks. We are checking the truck.',
  counterAgreed: 'Done. The price is agreed.',
  noOfferWaiting: (loadRef: string) =>
    `${loadRef}: There is no offer waiting for you on this load any more.`,
  loadsmartBidAlreadyAccepted: (loadRef: string) => `${loadRef}: This bid is already accepted.`,
  loadsmartBidUpdated: (loadRef: string) =>
    `${loadRef}: This bid has been updated. Check the latest one.`,
  bidListPrompt: (loadRef: string) => `${loadRef}: Pick a bid to see its details.`,
  noBidsToCompare: (loadRef: string) => `${loadRef}: There are no open bids to compare now.`,
  /** A tap on an older LS_N_0067 after a revised bid went out. */
  bidUpdated: 'This bid has been updated. Check the latest one.',
  bidAlready: (state: 'accepted' | 'rejected' | 'expired') => `This bid is already ${state}.`,
  /** LS_N_0138 answers. */
  placedElsewhere: "Noted. We've stopped looking for a truck.",
  stillNeedIt: (reportingAt: string) => `Done. We're finding a truck for ${reportingAt}.`,
  stillNeedItNotReadable:
    "We couldn't read the new reporting time. Please tap Still need it again and pick a date and time.",
  noTruckClosed: 'This load is no longer open for a truck from Loadsmart.',
  /** LS_N_0137 Not confirmed by me. */
  callRateDisputed: 'Noted. Our team will call you.',
  callRateConfirmedByMemo:
    'You have accepted the load memo, so this rate is confirmed. Our team will call you if needed.',
  loadsmartBidRejected: (loadRef: string) =>
    `${loadRef}: Noted. We'll come back with a better bid.`,
  // CTA sheet: Accept memo (WhatsApp) → "Confirmed. Truck {{vehicle_no}} is on its way."; an
  // expired memo → "This memo has expired. We'll send a new one."
  // LS_N_0078 Approve charge (load-flow spec wording).
  chargeApproved: 'Approved. Thank you.',
  // LS_N_0078 Raise query: the ask, and the reply once the typed question is on the charge.
  chargeQueryPrompt: 'Type your question',
  chargeQueryRecorded: 'Got it. Our team will call you.',
  chargeQueryTooLong: 'Please keep your question under 500 characters. Type it again.',
  memoAccepted: (loadRef: string, vehicleNumber: string) =>
    `${loadRef}: Confirmed. Truck ${vehicleNumber} is on its way.`,
  memoExpired: (loadRef: string) => `${loadRef}: This memo has expired. We'll send a new one.`,
  // LS_N_0069 Reject memo (load-flow spec wording).
  memoRejected: (loadRef: string) => `${loadRef}: Noted. We'll come back to you.`,
  // A tap on an older memo version.
  memoSuperseded: (loadRef: string) =>
    `${loadRef}: A newer memo has been sent. Please answer that one.`,
  // A tap on a memo already accepted or rejected (in the app or on WhatsApp).
  memoAlreadyAnswered: (loadRef: string, status: 'accepted' | 'rejected') =>
    `${loadRef}: This memo is already ${status}.`,
  // LS_N_0070 I still want the truck (load-flow spec wording).
  memoResendRequested: (loadRef: string) =>
    `${loadRef}: Request sent. We'll send a new memo if the truck is still free.`,
  memoResendAlreadyRequested: (loadRef: string) =>
    `${loadRef}: You've already asked. We'll send a new memo if the truck is still free.`,
  memoStillOpen: (loadRef: string) =>
    `${loadRef}: The memo hasn't expired yet. Please accept or reject it.`,
  // MEMO-01 Yes, truck available / Not available (load-flow spec wording).
  truckPlacedAgain: (vehicleNumber: string, shipperName: string) =>
    `Done. We've placed truck ${vehicleNumber} with ${shipperName} again. We'll tell you once they confirm.`,
  truckUnavailableNoted: 'Noted. Thanks for letting us know.',
  // LS_N_0108 Send new truck submitted (load-flow spec wording).
  newTruckChecking: "Thanks. We're checking the new truck.",
  truckCheckClosed: (loadRef: string) => `${loadRef}: This request is no longer open.`,
  loadClosed: (loadRef: string) => `${loadRef} is no longer open, so this reply was not recorded.`,
  // Why a reply couldn't be taken, when we know — instead of the general wrongStage / notRecorded.
  truckInUse: (loadRef: string, truckNumber: string) =>
    `${loadRef}: Truck ${truckNumber} is already on another active trip, so we can't use it for this load. Please send a different truck number with the driver details.`,
  driverInUse: (loadRef: string, driverName: string) =>
    `${loadRef}: ${driverName} is already driving on another active trip, so we can't use them for this load. Please send a different driver's details.`,
  truckMissing: (loadRef: string) =>
    `${loadRef}: Please send the truck number too, with the driver's name, mobile, DL number and date of birth.`,
  driverAlreadyConfirmed: (loadRef: string) =>
    `${loadRef}: The truck and driver for this load are already confirmed. To change them, please call the Loadsmart team.`,
  driverDetailsNeeded: (loadRef: string) =>
    `${loadRef}: Please send the truck number, driver name, driver mobile, DL number and the driver's date of birth in one message.`,
  driverBeforeAward: (loadRef: string) =>
    `${loadRef}: Your rate is with the customer. Send the truck and driver details after we confirm this load to you.`,
  loadGivenToOther: (loadRef: string) =>
    `${loadRef} has been given to another truck, so this reply was not recorded. We'll send you the next load.`,
  loadCancelled: (loadRef: string) =>
    `${loadRef} was cancelled by the customer, so this reply was not recorded.`,
  notRecorded: (loadRef: string) => `${loadRef}: We couldn't record this. Our team will call you.`,
  pickerPrompt: (kind: ReplyValueKind, sourceText: string) =>
    kind === 'slip'
      ? 'Which load is this loading slip for? Pick it from the list or type the load code.'
      : `Which load is "${sourceText}" for? Pick it from the list or type the load code.`,
} as const;
