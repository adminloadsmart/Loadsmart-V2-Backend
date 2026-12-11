import {
  OrganizationEntity,
  OrganizationJourneyStage,
  OrganizationStatus,
} from './entities/organization.entity';
import { OrganizationDocumentType } from './entities/organization-document.entity';

/** Human-readable name of each KYC document type — for user-facing copy that must name the exact
 *  document (e.g. {{doc_type}} in the "more information needed" notification). */
export const ORGANIZATION_DOCUMENT_TYPE_LABELS: Record<OrganizationDocumentType, string> = {
  gst_certificate: 'GST certificate',
  udyam: 'Udyam registration certificate',
  cin: 'Certificate of Incorporation (CIN)',
  shop_establishment: 'Shop and Establishment certificate',
  shopboard_premises_photo: 'shop-board premises photo',
};

/** The org's name as shown to its own users (e.g. {{org_name}} in notifications) — first
 *  non-empty of name / registered business name / legal name. */
export function organizationDisplayName(
  organization: Pick<OrganizationEntity, 'name' | 'registeredBusinessName' | 'companyLegalName'>,
): string {
  return (
    organization.name ||
    organization.registeredBusinessName ||
    organization.companyLegalName ||
    'your organisation'
  );
}

// Allow-list, not deny-list: onboarding states (pending/partial_pending/draft) must stay
// accessible — the org still needs to hit POST /auth/organization to finish its profile. Only
// rejected/suspended actually block API access. Any future status defaults to blocked (fails
// closed) simply by not being added here.
export const TENANT_ACCESSIBLE_STATUSES: readonly OrganizationStatus[] = [
  'active',
  'pending',
  'partial_pending',
  'draft',
  // Can still read their history; writes stay blocked (see TENANT_WRITE_ACCESSIBLE_STATUSES).
  'blacklisted',
];

export function isTenantAccessible(status: OrganizationStatus): boolean {
  return TENANT_ACCESSIBLE_STATUSES.includes(status);
}

// A second, stricter allow-list layered on top of TENANT_ACCESSIBLE_STATUSES: an org must be
// fully approved before its users can change anything. Draft/pending/partial_pending orgs pass
// isTenantAccessible (so they can log in and read) but not this one, so TenancyGatewayLocal
// blocks their write requests until admin approval flips status to 'active'. Any future status
// defaults to read-only-at-best (fails closed) simply by not being added here.
export const TENANT_WRITE_ACCESSIBLE_STATUSES: readonly OrganizationStatus[] = ['active'];

export function isTenantWriteAccessible(status: OrganizationStatus): boolean {
  return TENANT_WRITE_ACCESSIBLE_STATUSES.includes(status);
}

// Ordering for OrganizationJourneyStageService.recordTransition's forward-only guard.
// approved/rejected are terminal decisions, ranked equal-highest so either always wins regardless
// of current stage (mirrors how `status` is already set unconditionally by approve/reject today).
const JOURNEY_STAGE_ORDER: Record<OrganizationJourneyStage, number> = {
  application_submitted: 0,
  online_kyc_handover: 1,
  online_kyc_completed: 2,
  physical_kyc_handover: 3,
  physical_kyc_completed: 4,
  approved: 5,
  rejected: 5,
};

// onlineKycVerifierId/physicalKycAgentId are two independent assignment fields that can be set in
// either order, so assigning the online verifier *after* the physical agent must not regress the
// stage from 'physical_kyc_handover' back to 'online_kyc_handover' — the assignment itself still
// succeeds either way, only the stage advance is guarded here.
export function nextJourneyStage(
  current: OrganizationJourneyStage | null,
  target: OrganizationJourneyStage,
): OrganizationJourneyStage {
  if (target === 'approved' || target === 'rejected') return target;
  if (!current) return target;
  return JOURNEY_STAGE_ORDER[target] > JOURNEY_STAGE_ORDER[current] ? target : current;
}

// Per-type format check for a submitted organization document's `documentNumber` — see
// auth.validators.ts's createOrganization. `shop_establishment` has no standardized national
// number format (state-specific), so it's validated as a non-empty string only (null here means
// "no regex check").
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const CIN_REGEX = /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/;
export const UDYAM_REGEX = /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/;

export const DOCUMENT_NUMBER_REGEX: Record<
  import('./entities/organization-document.entity').OrganizationDocumentType,
  RegExp | null
> = {
  gst_certificate: GSTIN_REGEX,
  udyam: UDYAM_REGEX,
  cin: CIN_REGEX,
  shop_establishment: null,
  shopboard_premises_photo: null,
};

// A referral code as admin-typed/generated: uppercase letters/digits plus - and _, 4-40 chars.
// Enforced both at the API boundary (admin.validators.ts's createReferralCode) and again in
// referral-code.service.ts (defense in depth for any other caller of createCode).
export const REFERRAL_CODE_REGEX = /^[A-Z0-9_-]{4,40}$/;

/** A salesperson's code made at hire (ReferralCodeService.createForSalesperson): FIRSTNAME, cut
 *  to this length, with these stand-ins when the name or territory has no letters. */
export const REFERRAL_CODE_PREFIX_MAX_LENGTH = 20;
export const REFERRAL_CODE_FALLBACK_PREFIX = 'REF';
export const REFERRAL_CODE_FALLBACK_TERRITORY = 'X';
/** Random suffixes tried before giving up on a free code. */
export const REFERRAL_CODE_GENERATION_ATTEMPTS = 5;

/** Which business-registration document stands for an org (the queue's Gov Result and the number
 *  under its name), most authoritative first. */
export const BUSINESS_DOCUMENT_ORDER: readonly OrganizationDocumentType[] = [
  'gst_certificate',
  'cin',
  'udyam',
  'shop_establishment',
];

/** LS_N_0030 "delivery will be late" — the company's limit when its org admin never set one:
 *  late by more than a day. Mirrored by the tracking service (delay.monitor.ts), which decides. */
export const DEFAULT_LATE_DELIVERY_THRESHOLD_MINUTES = 24 * 60;
/** Bounds an org admin may set: 30 minutes to 7 days. */
export const MIN_LATE_DELIVERY_THRESHOLD_MINUTES = 30;
export const MAX_LATE_DELIVERY_THRESHOLD_MINUTES = 7 * 24 * 60;
