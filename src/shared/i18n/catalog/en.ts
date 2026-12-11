// Source of truth for every translatable key. Nested by namespace; `{name}` is a param
// placeholder. A key with `_one` / `_other` siblings is a plural: callers pass `count` and
// translate.ts picks the form via Intl.PluralRules. Reference such a key by its base name.
export const en = {
  errors: {
    internal: 'Something went wrong',
    otp: {
      sent: 'OTP sent to {phoneNumber}',
      sentWhatsapp: 'OTP sent on WhatsApp to {phoneNumber}',
      cooldown: 'Please wait before requesting another OTP',
      invalid: 'Invalid OTP',
      tooManyAttemptsLogin: 'Too many incorrect attempts, please request a new login OTP',
      tooManyAttempts: 'Too many incorrect attempts, please request a new OTP',
    },
    session: {
      invalidRefreshToken: 'Invalid or expired refresh token',
      noActiveSession: 'No active session found',
    },
    driver: {
      notRegistered: 'Driver is not registered',
      notFound: 'Driver not found',
      notFoundById: 'Driver {id} not found',
      invalidTenant: 'Invalid tenant selection',
      tenantRelationNotFound: 'Driver tenant relation not found',
      orgAccessUnavailable: 'Organization access is not available',
      invalidPhone: 'phoneNumber is invalid',
      phoneAlreadyRegistered: 'A driver with this phone number is already registered',
      licenseExists: 'A driver with this license number already exists',
      licenceImagesRequired: 'Driving licence front and back photos are both required',
      relationExists: 'A relation with this fleet owner already exists',
      joinBlocked: 'This fleet owner is not accepting a request from you',
      inviteNotFound: 'Invite not found',
      inviteExpired: 'This invite has expired. Ask the fleet owner to invite you again',
      phoneMismatch: 'The mobile number does not match your registered number',
      deleteBlockedActiveLoad:
        'You have a trip in progress. Complete it before deleting your account',
    },
  },
  loads: {
    status: {
      created: 'Created',
      bids_received: 'Bids received',
      truck_assigned: 'Truck assigned',
      in_transit_loading: 'In-transit for loading',
      reached_loading: 'Reached loading point',
      loaded: 'Loaded',
      in_transit_unloading: 'In-transit for unloading',
      reached_unloading: 'Reached unloading point',
      delivered_ok: 'Delivered without issues',
      delivered_with_issues: 'Delivered with issues',
      invoice_generated: 'Invoice generated',
      payment: 'Payment',
      closed: 'Closed',
      cancelled: 'Cancelled',
    },
    source: {
      ownFleet: 'Own fleet',
      market: 'Market',
      marketWithTransporter: 'Market · {transporter}',
      loadsmart: 'Loadsmart',
    },
  },
  notifications: {
    vehicleComplianceExpiringSoon: {
      title: 'Vehicle compliance expiring soon',
      body: '{complianceType} for vehicle {vehicleNo} expires in 15 days on {expiryDate}. Please renew it before the expiry date.',
    },
    vehicleComplianceExpired: {
      title: 'Vehicle compliance expired',
      body: '{complianceType} for vehicle {vehicleNo} expired on {expiryDate}. The vehicle may be blocked from dispatch until valid documents are updated.',
    },
    driverLinkRequested: {
      title: 'Driver join request',
      body: '{driverName} ({phoneNumber}) has requested to join your fleet. Review it under Settings → Approvals.',
    },
    driverLinkAccepted: {
      title: 'Driver invite accepted',
      body: '{driverName} ({phoneNumber}) has accepted your invitation and is now linked to your fleet.',
    },
    driverAccountDeleted: {
      title: 'Driver account deleted',
      body: '{driverName} ({phoneNumber}) has deleted their account and is no longer linked to your fleet.',
    },
  },
  // Push + in-app notifications to the driver app — rendered by
  // notifications/driver-notification-content.ts, per device for push and per request in-app.
  driverNotifications: {
    invited: {
      title: "You've been invited",
      body: '{tenantName} has invited you to join their fleet. Open the app to accept or decline.',
    },
    joinApproved: {
      title: 'Request approved',
      body: 'Your request to join {tenantName} has been approved.',
    },
    joinRejected: {
      title: 'Request declined',
      body: 'Your request to join {tenantName} was declined.',
    },
    // LS_N_0130 — Tracking approved the loading papers.
    papersApproved: {
      title: 'Papers approved',
      body: 'You can leave for {destination}.',
    },
    // LS_N_0131 — the unloading point, receiver and slot.
    deliveryPoint: {
      title: 'Deliver at {unloadingPoint}',
      receiver: 'Receiver {receiver}.',
      slot: 'Slot {slot}.',
      theUnloadingPoint: 'the unloading point',
    },
    // LS_N_0133 — the load or its truck was cancelled.
    tripCancelled: {
      title: 'Trip cancelled',
      body: "Don't go to {loadingPoint}. Truck {vehicleNumber} is no longer needed.",
      theLoadingPoint: 'the loading point',
    },
    documentRejected: {
      title: 'Send the {docType} again',
      body: "The photo wasn't accepted: {rejectReason}.",
    },
    // LS_N_0129's {{doc_type}}: the load documents a driver sends.
    documentNames: {
      invoice: 'goods invoice',
      eway_bill: 'e-way bill',
      signed_lr: 'signed LR',
      loading_photo: 'loading photo',
      weighing_slip: 'weighing slip',
      pod_front: 'POD',
      pod_back: 'POD back',
      stamped_invoice: 'stamped invoice',
      damage_photo: 'damage photo',
    },
    // LS_N_0132 "Send the POD" (artifact copy).
    podReminder: {
      title: 'Send the POD',
      body: 'After unloading, take photos of the POD, front and back.',
    },
    loadAssigned: {
      title: 'New load assigned',
      bodyMany_one: '{count} load has been assigned to you',
      bodyMany_other: '{count} loads have been assigned to you',
      // LS_N_0128 "New trip" — one load.
      newTripTitle: 'New trip: {from} to {to}',
      newTripTitleNoRoute: 'New trip',
      newTripBody: 'Load {loadCode} has been assigned to you.',
      reportAtBy: 'Report at {loadingPoint} by {reportingTime}.',
      reportAt: 'Report at {loadingPoint}.',
      reportBy: 'Report by {reportingTime}.',
      contact: 'Contact {loadingContact}.',
      fleetOwner: 'Fleet owner: {name} ({phoneNumber})',
      fleetOwnerFallbackName: 'Fleet owner',
      withFleetOwner: '{message}. {fleetOwner}',
    },
    loadingContactChanged: {
      title: 'Loading contact changed',
      body: 'New loading contact for {loadCode}: {name}, {phoneNumber}',
    },
    loadingPointChanged: {
      title: 'Loading point changed',
      body: 'Loading point for {loadCode} changed to {pointTitle}, {city}',
    },
  },
  validation: {
    failed: 'Validation failed',
    required: 'This field is required',
    invalid: 'Invalid value',
    invalidType: 'Invalid type: expected {expected}',
    invalidFormat: 'Invalid format',
    email: 'Enter a valid email address',
    indianMobile: 'Enter a 10-digit Indian mobile number',
    uuid: 'Enter a valid ID',
    url: 'Enter a valid URL',
    regex: 'Invalid format',
    invalidEnum: 'Invalid option. Allowed options: {options}',
    unrecognizedKeys: 'Unrecognized fields: {keys}',
    notMultipleOf: 'Must be a multiple of {divisor}',
    stringMin_one: 'Must be at least {min} character',
    stringMin_other: 'Must be at least {min} characters',
    stringMax_one: 'Must be at most {max} character',
    stringMax_other: 'Must be at most {max} characters',
    numberMin: 'Must be at least {min}',
    numberMinExclusive: 'Must be greater than {min}',
    numberMax: 'Must be at most {max}',
    numberMaxExclusive: 'Must be less than {max}',
    arrayMin_one: 'Must contain at least {min} item',
    arrayMin_other: 'Must contain at least {min} items',
    arrayMax_one: 'Must contain at most {max} item',
    arrayMax_other: 'Must contain at most {max} items',
    types: {
      string: 'text',
      number: 'a number',
      boolean: 'true or false',
      array: 'a list',
      object: 'an object',
      date: 'a date',
    },
  },
} as const;

export type CatalogShape = typeof en;
