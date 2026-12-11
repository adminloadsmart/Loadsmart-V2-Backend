import {
  hasPermission,
  isPlatformAdministrator,
} from '../../shared/middleware/require-permission.middleware';
import { KYC_OVERSEE } from '../../shared/constants/permissions';

import { DataSource, In, IsNull } from 'typeorm';
import { OrganizationService } from '../organization/organization.service';
import { OrganizationDocumentService } from '../organization/organization-document.service';
import { OrganizationDocumentVerificationService } from '../organization/organization-document-verification.service';
import { OrganizationJourneyStageService } from '../organization/organization-journey-stage.service';
import {
  OrganizationEntity,
  salesUserIdOf,
  OrganizationJourneyStage,
} from '../organization/entities/organization.entity';
import { OrganizationDocumentEntity } from '../organization/entities/organization-document.entity';
import {
  govResultOf,
  OrganizationGovResult,
  registryCheckOf,
  verifiedByOf,
} from '../organization/organization-document-registry-check';
import { AuthService } from '../auth/auth.service';
import { UserEntity } from '../auth/entities/user.entity';
import {
  BUSINESS_DOCUMENT_ORDER,
  isTenantAccessible,
  organizationDisplayName,
  ORGANIZATION_DOCUMENT_TYPE_LABELS,
} from '../organization/organization.constants';
import {
  ReferralCodeService,
  resolveReferralCodeStatus,
} from '../organization/referral-code.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/audit.types';
import { StorageService } from '../storage/storage.service';
import { AuthenticatedUser } from '../../shared/middleware/request.types';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  rethrow,
  ValidationError,
  BlacklistedError,
} from '../../shared/errors';
import {
  ORG_ADMIN_ROLE,
  SALES_ROLE,
  KYC_REVIEWER_TEAMS,
  PHYSICAL_KYC_AGENT_TEAMS,
} from '../../shared/constants/roles';
import { paginate } from './utils/admin.types';
import {
  AssignReviewerInput,
  CreateReferralCodeInput,
  ListOrganizationsInput,
  ListReferralCodesInput,
  ListStaffInput,
  OrganizationBusinessDocument,
  OrganizationDecisionReasonInput,
  OrganizationsSummaryInput,
  SetReferralCodeStatusInput,
  UpdateOrganizationInput,
  UpdateReferralCodeInput,
  UploadOrganizationDocumentInput,
  VerifyOrganizationDocumentInput,
} from './utils/admin.interface';
import { CreateStaffInput, UpdateStaffInput } from '../auth/auth.types';
import { NotificationTriggers } from '../notifications/notifications.interface';
import type { BlacklistChecks, BlacklistHit } from '../blacklist/blacklist.types';

/** Whole-queue KYC authority: the platform admin, or an Admin-team member (KYC_OVERSEE) — sees
 *  every organization and may act on any of them in any capacity. Everyone else is scoped to
 *  their own assignments (reviewerScopeFilter / assertOrgAccessible). */
function overseesKyc(user: AuthenticatedUser): boolean {
  return isPlatformAdministrator(user) || hasPermission(user, KYC_OVERSEE);
}

/** A shipper who signed up with a referral code doesn't go through physical KYC. */
export function skipsPhysicalKyc(
  organization: Pick<OrganizationEntity, 'referralCodeId'>,
): boolean {
  return organization.referralCodeId !== null;
}

const blacklistMatchOf = (hit: BlacklistHit | undefined) =>
  hit ? { reasonCode: hit.reasonCode, matchedOn: hit.matchedOn } : null;

export class AdminService {
  constructor(
    private readonly organizationService: OrganizationService,
    private readonly organizationDocumentService: OrganizationDocumentService,
    private readonly documentVerificationService: OrganizationDocumentVerificationService,
    private readonly organizationJourneyStageService: OrganizationJourneyStageService,
    private readonly authService: AuthService,
    private readonly referralCodeService: ReferralCodeService,
    private readonly auditService: AuditService,
    private readonly storageService: StorageService,
    private readonly dataSource: DataSource,
    private readonly notificationTriggers: NotificationTriggers,
  ) {}

  /** Super Admin → Blacklist. */
  private blacklist?: BlacklistChecks;

  setBlacklist(blacklist: BlacklistChecks): void {
    this.blacklist = blacklist;
  }

  /** A matching application can only be denied. */
  private async assertNotBlacklisted(organizationId: string, actorId: string): Promise<void> {
    await this.blacklist?.assertClear(
      'shipper',
      await this.blacklist.shipperLookup(organizationId),
      { step: 'signup', note: 'Approval was stopped', applicationId: organizationId, actorId },
    );
  }

  /** A blacklisted organization's status changes only by lifting the blacklist. */
  private assertStatusNotBlacklisted(status: string): void {
    if (status === 'blacklisted') {
      throw new BlacklistedError('Blacklisted: lift the blacklist before changing this account');
    }
  }

  /** platform_admin gets every org, unfiltered. A KYC reviewer (Approval/Admin team) only ever sees
   *  orgs assigned to them — as online verifier, or as physical agent once handed over (see
   *  assertOrgAccessible's doc comment for the single-org equivalent of this same rule). */
  async listOrganizations(actingUser: AuthenticatedUser, input: ListOrganizationsInput) {
    try {
      const scoped = { ...input, ...this.reviewerScopeFilter(actingUser) };
      const { items, total } = await this.organizationService.listOrganizations(scoped);
      const organizationIds = items.map((organization) => organization.id);
      const [matches, trails, orgAdminNames, documents] = await Promise.all([
        this.blacklist?.shipperMatches(organizationIds),
        this.organizationJourneyStageService.getTrails(organizationIds),
        this.getOrgAdminNames(organizationIds),
        this.organizationDocumentService.listByOrganizations(organizationIds),
      ]);
      return paginate(
        items.map((organization) => ({
          ...this.toPublicOrganization(organization),
          orgAdminName: orgAdminNames.get(organization.id) ?? organization.orgAdminName,
          ...this.listDocumentFields(
            organization,
            documents.filter((document) => document.organizationId === organization.id),
          ),
          journeyStageHistory: trails.get(organization.id) ?? [],
          blacklistMatch: blacklistMatchOf(matches?.get(organization.id)),
        })),
        total,
        input,
      );
    } catch (error) {
      rethrow(error, 'Failed to list organizations');
    }
  }

  /** Tab and summary-card counts for the verification queue — same reviewer scoping as the list,
   *  never-submitted (draft) sign-ups left out. */
  async getOrganizationsSummary(actingUser: AuthenticatedUser, input: OrganizationsSummaryInput) {
    try {
      return await this.organizationService.summarizeOrganizations({
        ...input,
        ...this.reviewerScopeFilter(actingUser),
      });
    } catch (error) {
      rethrow(error, 'Failed to summarize organizations');
    }
  }

  async getOrganization(actingUser: AuthenticatedUser, organizationId: string) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization);

      const matches = await this.blacklist?.shipperMatches([organizationId]);
      const [documents, journeyStageHistory, orgAdmin] = await Promise.all([
        this.organizationDocumentService.listByOrganization(organizationId),
        this.organizationJourneyStageService.getTrail(organizationId),
        // The shipper's contact details live on its org_admin user, not the organization row.
        this.dataSource.getRepository(UserEntity).findOne({
          where: {
            tenantId: organizationId,
            role: { name: ORG_ADMIN_ROLE },
            deletedAt: IsNull(),
          },
          order: { createdAt: 'ASC' },
        }),
      ]);
      return {
        ...this.toPublicOrganization(organization),
        orgAdminName: orgAdmin?.fullName || organization.orgAdminName,
        orgAdminPhone: orgAdmin?.phoneNumber ?? null,
        orgAdminEmail: orgAdmin?.email ?? null,
        blacklistMatch: blacklistMatchOf(matches?.get(organizationId)),
        govResult: govResultOf(documents, this.legalNameOf(organization)),
        documents: documents.map((document) =>
          this.toAdminDocument(document, this.legalNameOf(organization)),
        ),
        journeyStageHistory,
      };
    } catch (error) {
      rethrow(error, 'Failed to get organization');
    }
  }

  /** First org_admin's full name per org. Onboarding saves the contact name on that user, not on
   *  organizations.org_admin_name (only older orgs have that column filled), so read it from there. */
  private async getOrgAdminNames(organizationIds: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (organizationIds.length === 0) return names;
    const orgAdmins = await this.dataSource.getRepository(UserEntity).find({
      select: { tenantId: true, fullName: true },
      where: {
        tenantId: In(organizationIds),
        role: { name: ORG_ADMIN_ROLE },
        deletedAt: IsNull(),
      },
      order: { createdAt: 'ASC' },
    });
    for (const orgAdmin of orgAdmins) {
      if (orgAdmin.tenantId && orgAdmin.fullName && !names.has(orgAdmin.tenantId)) {
        names.set(orgAdmin.tenantId, orgAdmin.fullName);
      }
    }
    return names;
  }

  // Per-row document data the queue list shows: the Gov Result and the business-registration
  // number under the company name (GST, else CIN/Udyam/shop licence).
  private listDocumentFields(
    organization: OrganizationEntity,
    documents: OrganizationDocumentEntity[],
  ): {
    govResult: OrganizationGovResult | null;
    businessDocument: OrganizationBusinessDocument | null;
  } {
    const businessDocument = BUSINESS_DOCUMENT_ORDER.map((documentType) =>
      documents.find(
        (document) => document.documentType === documentType && document.documentNumber,
      ),
    ).find((document) => document !== undefined);
    return {
      govResult: govResultOf(documents, this.legalNameOf(organization)),
      businessDocument: businessDocument
        ? {
            documentType: businessDocument.documentType,
            documentNumber: businessDocument.documentNumber,
          }
        : null,
    };
  }

  private legalNameOf(organization: OrganizationEntity): string | null {
    return (
      organization.companyLegalName ?? organization.registeredBusinessName ?? organization.name
    );
  }

  /** Adds the government-registry (IDfy) outcome and who verified the document; the raw vendor
   *  response stays server-side. */
  private toAdminDocument(
    document: OrganizationDocumentEntity,
    organizationLegalName: string | null,
  ) {
    const { rawResponse: _rawResponse, ...rest } = document;
    const registryCheck = registryCheckOf(document, organizationLegalName);
    return { ...rest, registryCheck, verifiedBy: verifiedByOf(document, registryCheck) };
  }

  private toPublicOrganization(
    organization: OrganizationEntity,
  ): Omit<OrganizationEntity, 'shopboardPremisesPhotoKey'> {
    const { shopboardPremisesPhotoKey: _shopboardPremisesPhotoKey, ...publicOrganization } =
      organization;
    return publicOrganization;
  }

  private reviewerScopeFilter(actingUser: AuthenticatedUser): { reviewerUserId?: string } {
    if (overseesKyc(actingUser)) return {};
    // Everyone else who reached a reviewer route is scoped to "assigned to me": the online
    // verifier, or the physical agent once online KYC is complete. Someone who isn't a reviewer
    // team member can't be assigned (see assignReviewer), so for them this matches nothing —
    // never an unscoped list.
    return { reviewerUserId: actingUser.id };
  }

  /** The per-organization counterpart to reviewerScopeFilter above — used everywhere a single
   *  already-fetched org needs an ownership/visibility check. Platform administrators
   *  and the Admin team (overseesKyc) are exempt. Throws NotFoundError (not AuthorizationError) so an org outside a reviewer's scope reads as "doesn't
   *  exist" rather than "exists but you can't touch it" — deliberate for the physical agent, whose
   *  orgs must be genuinely hidden until onlineKycCompletedAt is set, not just un-actionable.
   *
   *  `capacity` says which assignment the action belongs to. The old online/offline KYC desks were
   *  kept apart by holding different permission keys; the Approval team now holds both sets, so an
   *  online-only action (verify a document, approve/deny the org, hand over to a physical agent)
   *  must come from the org's online verifier, and the physical approval from its physical agent —
   *  checked here, since the route gate alone no longer separates them. */
  private assertOrgAccessible(
    actingUser: AuthenticatedUser,
    organization: Pick<
      OrganizationEntity,
      'id' | 'onlineKycVerifierId' | 'physicalKycAgentId' | 'onlineKycCompletedAt'
    >,
    capacity: 'any' | 'online' | 'physical' = 'any',
  ) {
    if (overseesKyc(actingUser)) return;
    const isOnlineVerifier = organization.onlineKycVerifierId === actingUser.id;
    const isPhysicalAgent =
      organization.physicalKycAgentId === actingUser.id &&
      organization.onlineKycCompletedAt !== null;
    if (capacity === 'online' && isOnlineVerifier) return;
    if (capacity === 'physical' && isPhysicalAgent) return;
    if (capacity === 'any' && (isOnlineVerifier || isPhysicalAgent)) return;
    if (isOnlineVerifier || isPhysicalAgent) {
      // Visible to them, just not this action — a real authorization error, not a 404.
      throw new AuthorizationError(
        capacity === 'online'
          ? 'Only the online verifier assigned to this organization can do this'
          : 'Only the physical agent assigned to this organization can do this',
      );
    }
    throw new NotFoundError(`Organization ${organization.id} not found`);
  }

  /** Referred organizations skip physical KYC entirely — no field agent, no field visit. */
  private assertPhysicalKycRequired(organization: Pick<OrganizationEntity, 'referralCodeId'>) {
    if (skipsPhysicalKyc(organization)) {
      throw new ValidationError(
        'This organization signed up with a referral code, so it skips physical KYC',
      );
    }
  }

  /** Fetches this org's documents and splits out which ones aren't yet verified — shared by
   *  assertDocumentsVerified below (throws) and verifyOrganizationDocument's auto-complete side
   *  effect (just needs the boolean). */
  private async getDocumentVerificationState(organizationId: string) {
    const documents = await this.organizationDocumentService.listByOrganization(organizationId);
    const unverified = documents.filter((document) => document.verificationStatus !== 'verified');
    return { unverified, allVerified: documents.length > 0 && unverified.length === 0 };
  }

  /** Unlocks only once every submitted document is verified — mirrors the review screen's "docs ✓"
   *  gate. Used by approveOrganization as a belt-and-suspenders check, since online KYC completion
   *  (verifyOrganizationDocument's auto-complete side effect, below) should already have enforced
   *  this by then. */
  private async assertDocumentsVerified(organizationId: string) {
    const { unverified, allVerified } = await this.getDocumentVerificationState(organizationId);
    if (!allVerified) {
      throw new ValidationError('Cannot proceed: every submitted document must be verified first', {
        unverifiedDocumentIds: unverified.map((document) => document.id),
      });
    }
  }

  async updateOrganizationSeatLimit(
    actingUser: AuthenticatedUser,
    organizationId: string,
    seatLimit: number | null,
  ) {
    try {
      const before = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, before);
      const organization = await this.organizationService.updateOrganization(organizationId, {
        seatLimit,
      });
      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: 'ORGANIZATION_SEAT_LIMIT_UPDATED',
        resourceType: 'organization',
        oldData: { seatLimit: before.seatLimit },
        newData: { seatLimit: organization.seatLimit },
      });
      return organization;
    } catch (error) {
      rethrow(error, 'Failed to update organization seat limit');
    }
  }

  async updateOrganization(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: UpdateOrganizationInput,
  ) {
    try {
      const before = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, before);
      this.assertStatusNotBlacklisted(before.status);

      const organization = await this.organizationService.updateOrganization(organizationId, {
        status: input.status,
        decisionReason: input.reason,
      });

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: 'ORGANIZATION_STATUS_UPDATED',
        resourceType: 'organization',
        oldData: { status: before.status, decisionReason: before.decisionReason },
        newData: { status: organization.status, decisionReason: organization.decisionReason },
      });

      // This blunt PATCH can set status to anything, including 'suspended' — cut off the org's
      // members' sessions the moment they lose access, same as the dedicated reject/deny path
      // below, instead of leaving already-issued refresh tokens usable until they expire.
      if (!isTenantAccessible(organization.status)) {
        await this.authService.revokeAllSessionsForTenant(organizationId);
      }

      return organization;
    } catch (error) {
      rethrow(error, 'Failed to update organization');
    }
  }

  /** Verifies or rejects one submitted document. If this call is the one that makes every
   *  submitted document 'verified', it also completes online KYC as a side effect — see the block
   *  near the end of this method — so there's no separate "complete online KYC" step for the
   *  reviewer to remember once the last document is in. */
  async verifyOrganizationDocument(
    actingUser: AuthenticatedUser,
    organizationId: string,
    documentId: string,
    input: VerifyOrganizationDocumentInput,
  ) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization, 'online');

      // LS_N_0003 fires only when a document BECOMES invalid — re-marking an already-invalid
      // document (e.g. a double-clicked reject) isn't a new event, whatever the timing. Read only
      // for invalid requests, so every other verify call does exactly the same work as before.
      const wasInvalid =
        input.verificationStatus === 'invalid' &&
        (await this.organizationDocumentService.listByOrganization(organizationId)).some(
          (existing) => existing.id === documentId && existing.verificationStatus === 'invalid',
        );

      const document = await this.organizationDocumentService.updateVerificationStatus(
        organizationId,
        documentId,
        actingUser.id,
        input,
      );

      // Keep the organization in the pending review lifecycle, but move its onboarding marker
      // back to business details so the org admin can correct and resubmit rejected documents.
      if (input.verificationStatus === 'invalid') {
        await this.organizationService.updateOrganization(organizationId, {
          onboardingStep: 'business_details',
        });
        await this.auditService.log({
          tenantId: organizationId,
          userId: actingUser.id,
          action: 'ORGANIZATION_ONBOARDING_REOPENED',
          resourceType: 'organization',
          newData: {
            organizationId,
            onboardingStep: 'business_details',
            invalidDocumentId: document.id,
            invalidDocumentType: document.documentType,
            rejectionReason: document.rejectionReason,
          },
        });
      }

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action:
          document.verificationStatus === 'invalid'
            ? 'ORGANIZATION_DOCUMENT_REJECTED'
            : 'ORGANIZATION_DOCUMENT_VERIFIED',
        resourceType: 'organization_document',
        newData: {
          documentId,
          documentType: document.documentType,
          verificationStatus: document.verificationStatus,
          rejectionReason: document.rejectionReason,
        },
      });

      // LS_N_0003 — only while the org is still under review (its account isn't live yet).
      if (
        input.verificationStatus === 'invalid' &&
        !wasInvalid &&
        organization.status !== 'active'
      ) {
        await this.notifyDocumentMoreInfoNeeded(organization, document);
      }

      // Auto-complete online KYC the moment this update makes every submitted document verified —
      // folds the old separate POST .../online-kyc/complete step into this one, since there's
      // nothing left for the reviewer to decide once every document is verified. Only worth
      // checking when this call just set a document to 'verified' (the gate can't pass on
      // 'invalid'/'pending') and only once (onlineKycCompletedAt already set means a previous
      // document-verify call already completed it).
      if (input.verificationStatus === 'verified') {
        await this.documentVerificationService.completeOnlineKycIfAllVerified(
          organizationId,
          actingUser.id,
        );
      }

      return document;
    } catch (error) {
      rethrow(error, 'Failed to verify organization document');
    }
  }

  /** Attaches a new document, or replaces an existing one's file, on the org's behalf — e.g. the
   *  org struggles to upload themselves, or a submitted file needs correcting mid-review. Unlike
   *  the self-service flow (AuthService.saveBusinessDetails), this never handles raw file bytes:
   *  the caller uploads through the generic storage endpoints first (POST /files + POST
   *  /files/:fileId/confirm) and passes the resulting key(s) here — verified below via
   *  storageService.getByKey so a bogus or still-pending key can't be attached to a document. */
  async uploadOrganizationDocument(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: UploadOrganizationDocumentInput,
  ) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization, 'online');

      await this.assertUploadedFile(actingUser, input.fileKey);
      if (input.backFileKey) {
        await this.assertUploadedFile(actingUser, input.backFileKey);
      }

      const uploaded = await this.dataSource.transaction(async (manager) => {
        // shopboard_premises_photo is also mirrored onto the organization's own column (stripped
        // from public responses by toPublicOrganization) — see AuthService.saveBusinessDetails,
        // which keeps both in sync the same way. Everything else lives only in the document row.
        if (input.documentType === 'shopboard_premises_photo') {
          await this.organizationService.updateOrganization(
            organizationId,
            { shopboardPremisesPhotoKey: input.fileKey },
            manager,
          );
        }

        const [document] = await this.organizationDocumentService.upsertDocuments(
          organizationId,
          actingUser.id,
          [
            {
              documentType: input.documentType,
              documentNumber: input.documentNumber,
              documentUrl: input.fileKey,
              ...(input.backFileKey ? { backFileKey: input.backFileKey } : {}),
            },
          ],
          manager,
        );

        await this.auditService.log(
          {
            tenantId: organizationId,
            userId: actingUser.id,
            action: 'ORGANIZATION_DOCUMENT_UPLOADED_BY_ADMIN',
            resourceType: 'organization_document',
            newData: {
              documentId: document.id,
              documentType: document.documentType,
              fileKey: document.fileKey,
              backFileKey: document.backFileKey,
            },
          },
          manager,
        );

        return document;
      });
      await this.documentVerificationService.enqueueVerification([uploaded]);
      return uploaded;
    } catch (error) {
      rethrow(error, 'Failed to upload organization document');
    }
  }

  /** Admin/reviewer actors are tenant-less — same FileAccessActor shape the platform-scope
   *  callers of storage.routes.ts already use. Confirms the key is a real upload before it's
   *  ever written onto a document row; getByKey itself throws NotFoundError for a key that
   *  doesn't exist at all, this adds the 'was it actually confirmed' check on top. */
  private async assertUploadedFile(actingUser: AuthenticatedUser, fileKey: string): Promise<void> {
    const { file } = await this.storageService.getByKey(
      {
        tenantId: null,
        role: actingUser.role,
        userId: actingUser.id,
        permissions: actingUser.permissions,
      },
      fileKey,
    );
    if (file.status !== 'confirmed') {
      throw new ValidationError(`File ${fileKey} has not been confirmed yet`);
    }
  }

  /** Assignment itself stays platform_admin-only (see admin.routes.ts) — dispatch/routing is an
   *  admin function — but the field it sets IS the assignee's access scope from then on: see
   *  assertOrgAccessible. Shared logic between the two roles, factored out below as
   *  assignReviewer. */
  async assignOnlineVerifier(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: AssignReviewerInput,
  ) {
    try {
      return await this.assignReviewer(actingUser, organizationId, input.userId, {
        field: 'onlineKycVerifierId',
        action: 'ONLINE_KYC_VERIFIER_ASSIGNED',
        journeyStage: 'online_kyc_handover',
        eligibleTeams: KYC_REVIEWER_TEAMS,
      });
    } catch (error) {
      rethrow(error, 'Failed to assign online verifier');
    }
  }

  async assignPhysicalAgent(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: AssignReviewerInput,
  ) {
    try {
      return await this.assignReviewer(actingUser, organizationId, input.userId, {
        field: 'physicalKycAgentId',
        action: 'PHYSICAL_KYC_AGENT_ASSIGNED',
        journeyStage: 'physical_kyc_handover',
        eligibleTeams: PHYSICAL_KYC_AGENT_TEAMS,
      });
    } catch (error) {
      rethrow(error, 'Failed to assign physical agent');
    }
  }

  /** The shipper's salesperson — a Sales team member (salesperson or ASM). Admin assigns it any
   *  time (also after approval, from the Shippers master); it overrides the referral code's owner.
   *  Approval needs one (approveOrganization). */
  async assignSalesperson(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: AssignReviewerInput,
  ) {
    try {
      const existing = await this.organizationService.getOrganizationStatus(organizationId);
      const target = await this.authService.getUserById(input.userId);
      if (target.tenantId !== null || target.role.name !== SALES_ROLE) {
        throw new ValidationError(
          `User ${input.userId} must be on the Sales team (salesperson or ASM)`,
        );
      }
      await this.organizationService.updateOrganization(organizationId, {
        salesUserId: input.userId,
      });
      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: 'ORGANIZATION_SALESPERSON_ASSIGNED',
        resourceType: 'organization',
        oldData: { salesUserId: existing.salesUserId },
        newData: { salesUserId: input.userId },
      });
      return await this.organizationService.getOrganizationStatus(organizationId);
    } catch (error) {
      rethrow(error, 'Failed to assign the salesperson');
    }
  }

  private async assignReviewer(
    actingUser: AuthenticatedUser,
    organizationId: string,
    userId: string,
    opts: {
      field: 'onlineKycVerifierId' | 'physicalKycAgentId';
      action: AuditAction;
      journeyStage: OrganizationJourneyStage;
      /** The online verifier comes from Approval/Admin (notes §5); the physical KYC field agent
       *  from Sales (salesperson or ASM). */
      eligibleTeams: readonly string[];
    },
  ) {
    try {
      const existing = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, existing, 'online');
      if (opts.field === 'physicalKycAgentId') this.assertPhysicalKycRequired(existing);

      // getUserById already 404s a deleted user.
      const target = await this.authService.getUserById(userId);
      if (target.tenantId !== null || !opts.eligibleTeams.includes(target.role.name)) {
        throw new ValidationError(
          opts.field === 'physicalKycAgentId'
            ? `User ${userId} must be a salesperson or ASM to be the physical KYC field agent`
            : `User ${userId} must be on one of these teams to review KYC: ${opts.eligibleTeams.join(', ')}`,
        );
      }

      await this.organizationService.updateOrganization(organizationId, {
        [opts.field]: userId,
      });

      const organization = await this.organizationJourneyStageService.recordTransition(
        organizationId,
        opts.journeyStage,
        actingUser.id,
      );

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: opts.action,
        resourceType: 'organization',
        newData: { [opts.field]: userId, journeyStage: organization.journeyStage },
      });

      return organization;
    } catch (error) {
      rethrow(error, 'Failed to assign reviewer');
    }
  }

  /** The offline/physical agent's approval — unconditionally requires online KYC to already be
   *  complete (checked here regardless of role, unlike assertOrgAccessible's ownership check,
   *  since this is a workflow-order rule that binds platform_admin too, not an access-control
   *  one). Online KYC completes automatically as a side effect of verifyOrganizationDocument once
   *  every submitted document is verified — see that method. Once onlineKycCompletedAt is set,
   *  this is what approveOrganization below is waiting on to grant platform access. Also the
   *  journey-stage transition to 'physical_kyc_completed' — "the ball is back with the source
   *  verifier" for their final decision. */
  async approvePhysicalKyc(actingUser: AuthenticatedUser, organizationId: string) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization, 'physical');
      this.assertPhysicalKycRequired(organization);
      await this.assertNotBlacklisted(organizationId, actingUser.id);
      if (!organization.onlineKycCompletedAt) {
        throw new ValidationError('Cannot approve physical KYC before online KYC is completed');
      }

      await this.organizationService.updateOrganization(organizationId, {
        physicalKycApprovedAt: new Date(),
      });

      const updated = await this.organizationJourneyStageService.recordTransition(
        organizationId,
        'physical_kyc_completed',
        actingUser.id,
      );

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: 'ORGANIZATION_PHYSICAL_KYC_APPROVED',
        resourceType: 'organization',
        newData: {
          physicalKycApprovedAt: updated.physicalKycApprovedAt,
          journeyStage: updated.journeyStage,
        },
      });

      return updated;
    } catch (error) {
      rethrow(error, 'Failed to approve physical KYC');
    }
  }

  /** Unlocks only once every submitted document is verified AND physicalKycApprovedAt is set
   *  (unless the org signed up with a referral code — those skip physical KYC) —
   *  the online-review and physical-review halves of the gate, both unconditional (bind
   *  platform_admin too — see approvePhysicalKyc's doc comment on why these aren't folded into
   *  assertOrgAccessible). Called by the "source verifier" (the assigned online verifier) or
   *  platform_admin. */
  async approveOrganization(actingUser: AuthenticatedUser, organizationId: string) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization, 'online');
      // Nobody gets platform access without a KYC verifier who owns the review and a salesperson
      // who owns the account.
      const missing = [
        organization.onlineKycVerifierId ? null : 'a KYC verifier',
        salesUserIdOf(organization) ? null : 'a salesperson',
      ].filter(Boolean);
      if (missing.length) {
        throw new ValidationError(`Cannot approve: assign ${missing.join(' and ')} first`);
      }
      this.assertStatusNotBlacklisted(organization.status);
      await this.assertNotBlacklisted(organizationId, actingUser.id);
      await this.assertDocumentsVerified(organizationId);
      // A shipper who signed up with a referral code skips physical KYC (no field agent, no visit).
      if (!skipsPhysicalKyc(organization) && !organization.physicalKycApprovedAt) {
        throw new ValidationError('Cannot approve: physical KYC has not been approved yet');
      }

      await this.organizationService.updateOrganization(organizationId, {
        status: 'active',
        approvedAt: new Date(),
        decisionReason: null,
      });

      const updated = await this.organizationJourneyStageService.recordTransition(
        organizationId,
        'approved',
        actingUser.id,
      );

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action: 'ORGANIZATION_APPROVED',
        resourceType: 'organization',
        newData: { status: 'active', journeyStage: updated.journeyStage },
      });

      await this.notifyAccountApproved(updated);

      return updated;
    } catch (error) {
      rethrow(error, 'Failed to approve organization');
    }
  }

  /** Best-effort LS_N_0001 "account approved" to the org admin — only the enqueue happens here
   *  (see notification-triggers.ts; the trigger worker retries the rest), and even that failing
   *  must never fail the approval, so it's logged, not rethrown. The catalog entry's
   *  once_per_tenant frequency makes a repeat approval a no-op. */
  private async notifyAccountApproved(organization: OrganizationEntity): Promise<void> {
    try {
      await this.notificationTriggers.enqueue('organization.account_approved', organization.id, {
        orgName: organizationDisplayName(organization),
      });
    } catch (error) {
      console.warn(
        `Failed to queue account-approved notification for org ${organization.id}`,
        error,
      );
    }
  }

  /** Best-effort LS_N_0003 "more information needed" to the signup contact, naming the exact
   *  document — only the enqueue happens here (see notification-triggers.ts; the trigger worker
   *  retries the rest and schedules the one 48-hour reminder), and even that failing must never
   *  fail the document review, so it's logged, not rethrown. */
  private async notifyDocumentMoreInfoNeeded(
    organization: OrganizationEntity,
    document: OrganizationDocumentEntity,
  ): Promise<void> {
    try {
      await this.notificationTriggers.enqueue(
        'organization.document_more_info_needed',
        organization.id,
        {
          orgName: organizationDisplayName(organization),
          docType: ORGANIZATION_DOCUMENT_TYPE_LABELS[document.documentType],
          documentId: document.id,
        },
      );
    } catch (error) {
      console.warn(
        `Failed to queue more-info-needed notification for org ${organization.id} document ${document.id}`,
        error,
      );
    }
  }

  /** LS_N_0003's relevance check (wired into the notification trigger worker by
   *  composition-root.ts), run before the first send and before the 48-hour reminder: true only
   *  while this exact document is still active and 'invalid' — a re-upload resets it to 'pending'
   *  (OrganizationDocumentRepository.upsert) — and the org is still under review. */
  async isDocumentReuploadPending(organizationId: string, documentId: string): Promise<boolean> {
    try {
      const [organization, documents] = await Promise.all([
        this.organizationService.getOrganizationStatus(organizationId),
        this.organizationDocumentService.listByOrganization(organizationId),
      ]);
      if (organization.status === 'active' || !isTenantAccessible(organization.status)) {
        return false;
      }
      return documents.some(
        (document) => document.id === documentId && document.verificationStatus === 'invalid',
      );
    } catch (error) {
      if (error instanceof NotFoundError) return false; // org gone — nothing to remind about
      rethrow(error, 'Failed to check document re-upload status');
    }
  }

  async rejectOrganization(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: OrganizationDecisionReasonInput,
  ) {
    try {
      return await this.decideOrganization(
        actingUser,
        organizationId,
        input.reason,
        'ORGANIZATION_REJECTED',
        'any',
      );
    } catch (error) {
      rethrow(error, 'Failed to reject organization');
    }
  }

  async denyOrganization(
    actingUser: AuthenticatedUser,
    organizationId: string,
    input: OrganizationDecisionReasonInput,
  ) {
    try {
      const organization = await this.decideOrganization(
        actingUser,
        organizationId,
        input.reason,
        'ORGANIZATION_DENIED',
        'online',
      );
      await this.notifyAccountNotApproved(organization, input.reason);
      return organization;
    } catch (error) {
      rethrow(error, 'Failed to deny organization');
    }
  }

  /** Best-effort LS_N_0004 "account not approved" email to the signup contact, quoting the
   *  reviewer's deny reason as typed — only the enqueue happens here (see
   *  notification-triggers.ts; the trigger worker retries the rest), and even that failing must
   *  never fail the deny, so it's logged, not rethrown. Deny only, not reject (product decision).
   *  The catalog entry's once_per_tenant frequency makes a repeat deny a no-op. */
  private async notifyAccountNotApproved(
    organization: OrganizationEntity,
    reason: string,
  ): Promise<void> {
    try {
      await this.notificationTriggers.enqueue(
        'organization.account_not_approved',
        organization.id,
        {
          orgName: organizationDisplayName(organization),
          reason,
        },
      );
    } catch (error) {
      console.warn(
        `Failed to queue account-not-approved notification for org ${organization.id}`,
        error,
      );
    }
  }

  /** Reject and Deny both land on status: 'rejected' — the existing OrganizationStatus enum has no
   *  separate value for each — distinguished by which audit action fired and by decisionReason's
   *  text, not by a different status. Deny is the online verifier/platform_admin only; Reject is
   *  reachable by either the online verifier or the physical agent. */
  private async decideOrganization(
    actingUser: AuthenticatedUser,
    organizationId: string,
    reason: string,
    action: AuditAction,
    capacity: 'any' | 'online',
  ) {
    try {
      const existing = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, existing, capacity);
      this.assertStatusNotBlacklisted(existing.status);

      await this.organizationService.updateOrganization(organizationId, {
        status: 'rejected',
        decisionReason: reason,
      });

      const organization = await this.organizationJourneyStageService.recordTransition(
        organizationId,
        'rejected',
        actingUser.id,
      );

      await this.auditService.log({
        tenantId: organizationId,
        userId: actingUser.id,
        action,
        resourceType: 'organization',
        newData: { status: 'rejected', reason, journeyStage: organization.journeyStage },
      });

      // Cut off the org's members' sessions the moment they lose access — see updateOrganization
      // for the equivalent on the blunt admin PATCH path.
      await this.authService.revokeAllSessionsForTenant(organizationId);

      return organization;
    } catch (error) {
      rethrow(error, 'Failed to decide organization');
    }
  }

  async getOrganizationAuditTrail(
    actingUser: AuthenticatedUser,
    organizationId: string,
    pagination: { page: number; limit: number },
  ) {
    try {
      const organization = await this.organizationService.getOrganizationStatus(organizationId);
      this.assertOrgAccessible(actingUser, organization);

      const { items, total } = await this.auditService.findByOrganization(
        organizationId,
        pagination,
      );
      return paginate(items, total, pagination);
    } catch (error) {
      rethrow(error, 'Failed to fetch organization audit trail');
    }
  }

  async createStaff(actingUser: AuthenticatedUser, input: CreateStaffInput) {
    try {
      return await this.authService.createStaffUser(actingUser, input);
    } catch (error) {
      rethrow(error, 'Failed to create staff');
    }
  }

  listStaffTeams() {
    return this.authService.listStaffTeams();
  }

  getStaffSummary() {
    return this.authService.getStaffSummary();
  }

  async getStaff(staffId: string) {
    try {
      return await this.authService.getStaffUser(staffId);
    } catch (error) {
      rethrow(error, 'Failed to fetch staff');
    }
  }

  /** Platform administrators get the full Team members list. A KYC reviewer reaches this route
   *  only to pick an assignee (e.g. the online verifier handing over to a physical agent), so it
   *  gets names, team, job title, region and workload — not phone numbers, emails, employee IDs
   *  or referral data. `team` wins over the legacy `role` filter when both are sent. */
  async listStaff(actingUser: AuthenticatedUser, input: ListStaffInput) {
    try {
      const { role, team, ...rest } = input;
      const page = await this.authService.listStaffUsers({ ...rest, team: team ?? role });
      if (isPlatformAdministrator(actingUser)) return page;
      return {
        ...page,
        items: page.items.map(
          ({ id, fullName, team: memberTeam, role: memberRole, teamRole, region, workload }) => ({
            id,
            fullName,
            team: memberTeam,
            role: memberRole,
            teamRole,
            region,
            workload,
          }),
        ),
      };
    } catch (error) {
      rethrow(error, 'Failed to list staff');
    }
  }

  async updateStaff(actingUser: AuthenticatedUser, staffId: string, input: UpdateStaffInput) {
    try {
      return await this.authService.updateStaff(actingUser, staffId, input);
    } catch (error) {
      rethrow(error, 'Failed to update staff');
    }
  }

  async resetStaffPassword(actingUser: AuthenticatedUser, staffId: string, password?: string) {
    try {
      return await this.authService.resetStaffPassword(actingUser, staffId, password);
    } catch (error) {
      rethrow(error, 'Failed to reset the password');
    }
  }

  async deleteStaff(actingUser: AuthenticatedUser, staffId: string) {
    try {
      await this.authService.deleteStaff(actingUser, staffId);
    } catch (error) {
      rethrow(error, 'Failed to delete staff');
    }
  }

  /** Mirrors assignReviewer's role-check pattern above: when an owner is provided, they must
   *  actually hold the 'sales' role, checked here (not at the schema level, same reasoning as
   *  assignReviewer). ownerUserId is optional — a code can be created unassigned and given an
   *  owner later via updateReferralCode. */
  async createReferralCode(actingUser: AuthenticatedUser, input: CreateReferralCodeInput) {
    try {
      if (input.ownerUserId) {
        const owner = await this.authService.getUserById(input.ownerUserId);
        if (owner.role.name !== SALES_ROLE) {
          throw new ValidationError(
            `User ${input.ownerUserId} does not have the "${SALES_ROLE}" role`,
          );
        }
      }

      const referralCode = await this.referralCodeService.createCode({
        code: input.code,
        ownerUserId: input.ownerUserId ?? null,
        validUntil: input.validUntil ?? null,
        createdBy: actingUser.id,
      });

      await this.auditService.log({
        tenantId: null,
        userId: actingUser.id,
        action: 'REFERRAL_CODE_CREATED',
        resourceType: 'referral_code',
        newData: {
          id: referralCode.id,
          code: referralCode.code,
          ownerUserId: referralCode.ownerUserId,
          validUntil: referralCode.validUntil,
        },
      });

      return referralCode;
    } catch (error) {
      rethrow(error, 'Failed to create referral code');
    }
  }

  async listReferralCodes(input: ListReferralCodesInput) {
    try {
      const { items, total } = await this.referralCodeService.list(input);
      return paginate(items, total, input);
    } catch (error) {
      rethrow(error, 'Failed to list referral codes');
    }
  }

  getReferralCodesSummary() {
    return this.referralCodeService.summarize();
  }

  async getReferralCode(referralCodeId: string) {
    try {
      const referralCode = await this.referralCodeService.getById(referralCodeId);
      return { ...referralCode, status: resolveReferralCodeStatus(referralCode) };
    } catch (error) {
      rethrow(error, 'Failed to fetch referral code');
    }
  }

  /** Owner reassignment (if any) is re-checked against the 'sales' role the same way
   *  createReferralCode checks it — a partial body that only touches validUntil skips this check
   *  entirely. Owner/validity only — for revoking/reactivating the code, see
   *  setReferralCodeStatus below instead. */
  async updateReferralCode(
    actingUser: AuthenticatedUser,
    referralCodeId: string,
    input: UpdateReferralCodeInput,
  ) {
    try {
      const before = await this.referralCodeService.getById(referralCodeId);

      if (input.ownerUserId) {
        const owner = await this.authService.getUserById(input.ownerUserId);
        if (owner.role.name !== SALES_ROLE) {
          throw new ValidationError(
            `User ${input.ownerUserId} does not have the "${SALES_ROLE}" role`,
          );
        }
      }

      const updated = await this.referralCodeService.update(referralCodeId, input);

      await this.auditService.log({
        tenantId: null,
        userId: actingUser.id,
        action: 'REFERRAL_CODE_UPDATED',
        resourceType: 'referral_code',
        oldData: {
          ownerUserId: before.ownerUserId,
          validUntil: before.validUntil,
        },
        newData: {
          ownerUserId: updated.ownerUserId,
          validUntil: updated.validUntil,
        },
      });

      return updated;
    } catch (error) {
      rethrow(error, 'Failed to update referral code');
    }
  }

  /** Sets a referral code active or revoked directly — idempotent (setting it to its current
   *  state is not an error), and separate from updateReferralCode above (owner/validity only). */
  async setReferralCodeStatus(
    actingUser: AuthenticatedUser,
    referralCodeId: string,
    input: SetReferralCodeStatusInput,
  ) {
    try {
      const before = await this.referralCodeService.getById(referralCodeId);
      const updated = await this.referralCodeService.setStatus(referralCodeId, input.status);

      await this.auditService.log({
        tenantId: null,
        userId: actingUser.id,
        action: input.status === 'revoked' ? 'REFERRAL_CODE_REVOKED' : 'REFERRAL_CODE_REACTIVATED',
        resourceType: 'referral_code',
        oldData: { revokedAt: before.revokedAt },
        newData: { revokedAt: updated.revokedAt },
      });

      return updated;
    } catch (error) {
      rethrow(error, 'Failed to update referral code status');
    }
  }

  /** Hard delete — only allowed while the code has never been redeemed by an organization (see
   *  OrganizationService.countByReferralCodeId). Once it has, the row has to stay for
   *  attribution/audit history — PATCH .../status is the only option at that point. */
  async deleteReferralCode(actingUser: AuthenticatedUser, referralCodeId: string) {
    try {
      const before = await this.referralCodeService.getById(referralCodeId);

      const usageCount = await this.organizationService.countByReferralCodeId(referralCodeId);
      if (usageCount > 0) {
        throw new ConflictError(
          `Referral code has been used by ${usageCount} organization(s) and cannot be deleted — revoke it instead`,
        );
      }

      await this.referralCodeService.delete(referralCodeId);

      await this.auditService.log({
        tenantId: null,
        userId: actingUser.id,
        action: 'REFERRAL_CODE_DELETED',
        resourceType: 'referral_code',
        oldData: { id: before.id, code: before.code, ownerUserId: before.ownerUserId },
      });
    } catch (error) {
      rethrow(error, 'Failed to delete referral code');
    }
  }
}
