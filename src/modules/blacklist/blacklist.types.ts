export const BLACKLIST_PARTY_TYPES = ['shipper', 'broker', 'driver', 'truck'] as const;
export type BlacklistPartyType = (typeof BLACKLIST_PARTY_TYPES)[number];

export const BLACKLIST_CANDIDATE_TYPES = ['shipper', 'broker', 'driver'] as const;
export type BlacklistCandidateType = (typeof BLACKLIST_CANDIDATE_TYPES)[number];

export const BLACKLIST_ENTRY_STATUSES = ['blacklisted', 'lifted'] as const;
export type BlacklistEntryStatus = (typeof BLACKLIST_ENTRY_STATUSES)[number];

/** In the order a match is reported when several identifiers hit. */
export const BLACKLIST_KINDS = ['gstin', 'pan', 'phone', 'dl', 'vehicle'] as const;
export type BlacklistKind = (typeof BLACKLIST_KINDS)[number];

export const BLACKLIST_KIND_LABELS: Record<BlacklistKind, string> = {
  gstin: 'GST',
  pan: 'PAN',
  phone: 'Phone',
  dl: 'DL',
  vehicle: 'Truck',
};

export type BlacklistStep = 'signup' | 'post_load' | 'bid' | 'truck' | 'driver';

/** What is being checked — raw as typed; the guard normalises. */
export interface BlacklistLookup {
  gstin?: string | null;
  pan?: string | null;
  phones?: (string | null | undefined)[];
  dlNo?: string | null;
  vehicles?: (string | null | undefined)[];
}

/** Where a check was made, kept on the entry's "Stopped by a match" log. */
export interface BlacklistContext {
  step: BlacklistStep;
  note: string;
  loadId?: string | null;
  applicationId?: string | null;
  actorId?: string | null;
}

export interface BlacklistHit {
  entryId: string;
  partyType: BlacklistPartyType;
  reasonCode: string;
  matchedOn: BlacklistKind;
  value: string;
}

export interface BlacklistIdentifiers {
  gstin?: string;
  pan?: string;
  phones: string[];
  dlNo?: string;
  vehicles?: string[];
}

export interface BlacklistOpenLoad {
  ref: string;
  route: string;
  stage: string;
}

export interface BlacklistCandidate {
  id: string;
  partyType: BlacklistPartyType;
  name: string;
  detail: string;
  identifiers: BlacklistIdentifiers;
  openLoads: BlacklistOpenLoad[];
}

export interface BlacklistEntryView {
  id: string;
  partyType: BlacklistPartyType;
  partyId: string | null;
  name: string;
  detail: string;
  identifiers: BlacklistIdentifiers;
  reasonCode: string;
  reason: string;
  status: BlacklistEntryStatus;
  /** A truck whose RC owner has changed since it was blacklisted. */
  newOwner: boolean;
  blacklistedBy: string;
  blacklistedAt: Date;
  liftReason?: string;
  liftedBy?: string;
  liftedAt?: Date;
  catches: {
    at: Date;
    where: BlacklistStep;
    matchedOn: BlacklistKind;
    value: string;
    note: string;
  }[];
}

/** What the other modules' steps call. Implemented by BlacklistGuard. */
export interface BlacklistChecks {
  /** A shipper's identifiers on record: GSTIN and its admins' phones. */
  shipperLookup(tenantId: string): Promise<BlacklistLookup>;
  /** A broker's identifiers on record; `phone` alone for a partner not in the broker master. */
  brokerLookup(brokerId: string | null, phone: string): Promise<BlacklistLookup>;
  /** The match for each of these shippers that has one, without logging it. */
  shipperMatches(tenantIds: string[]): Promise<Map<string, BlacklistHit>>;
  /** The first match, without logging it — for screens that only mark or hide. */
  find(partyType: BlacklistPartyType, lookup: BlacklistLookup): Promise<BlacklistHit | null>;
  /** The first match, logged on each entry it hits. */
  check(
    partyType: BlacklistPartyType,
    lookup: BlacklistLookup,
    context: BlacklistContext,
  ): Promise<BlacklistHit | null>;
  /** check(), refusing with 409 BLACKLISTED. */
  assertClear(
    partyType: BlacklistPartyType,
    lookup: BlacklistLookup,
    context: BlacklistContext,
  ): Promise<void>;
}
