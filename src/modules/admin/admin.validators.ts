import { z } from 'zod';
import {
  ORGANIZATION_JOURNEY_STAGES,
  ORGANIZATION_STATUSES,
} from '../organization/entities/organization.entity';
import { ORGANIZATION_DOCUMENT_TYPES } from '../organization/entities/organization-document.entity';
import { ALL_TEAM_ROLES, SALES_TYPES, STAFF_TEAMS } from '../../shared/constants/roles';
import { REFERRAL_CODE_REGEX } from '../organization/organization.constants';
import { REFERRAL_CODE_SETTABLE_STATUSES } from '../organization/referral-code.service';
import { DATE_FILTERS } from '../../shared/utils/date-filter';
import { EMPLOYEE_ID_FORMAT_MESSAGE, EMPLOYEE_ID_REGEX } from '../auth/auth.constants';
import { paginationQuery as pagination } from '../../shared/validators/pagination';
import { booleanString } from '../../shared/validators/boolean-string';

const uuid = z.string().uuid();
const organizationParams = z.object({ organizationId: uuid });
const staffParams = z.object({ staffId: uuid });
const organizationDocumentParams = organizationParams.extend({ documentId: uuid });
const decisionReasonBody = z.object({ reason: z.string().min(1) });
const referralCodeParams = z.object({ referralCodeId: uuid });
const trimmed = z.string().trim().min(1);
// LS5678 — uppercased first so "ls5678" is accepted and stored as LS5678.
const employeeId = z
  .string()
  .trim()
  .toUpperCase()
  .regex(EMPLOYEE_ID_REGEX, EMPLOYEE_ID_FORMAT_MESSAGE);
// A password the admin types for a team member (hire, or Super Admin's reset) — they sign in with
// it, or an OTP.
const staffPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .max(72, 'Password must be at most 72 characters long');
// An empty field means "generate one", same as leaving it out.
const optionalStaffPassword = z
  .union([z.literal('').transform(() => undefined), staffPassword])
  .optional();
const staffSalesBody = z
  .object({
    salesType: z.enum(SALES_TYPES),
    state: trimmed,
    asmUserId: uuid.nullable().optional(),
  })
  .strict();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be in YYYY-MM-DD format');
// One status or a comma-separated list — `?status=rejected,suspended`.
const statusList = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value),
  z.array(z.enum(ORGANIZATION_STATUSES)).min(1),
);
const dateRangeQuery = z.object({
  filter: z.enum(DATE_FILTERS).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
const refineDateRange = (
  data: { filter?: string; from?: string; to?: string },
  ctx: z.RefinementCtx,
) => {
  if (data.filter === 'custom' && (!data.from || !data.to)) {
    ctx.addIssue({
      code: 'custom',
      path: ['from'],
      message: 'from and to are required when filter is custom',
    });
  }
  if (data.from && data.to && data.from > data.to) {
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'to must be on/after from',
    });
  }
};

export const adminValidators = {
  listOrganizations: z.object({
    query: pagination
      .extend({
        status: statusList.optional(),
        excludeDrafts: booleanString.optional(),
        journeyStage: z.enum(ORGANIZATION_JOURNEY_STAGES).optional(),
      })
      .merge(dateRangeQuery)
      .superRefine(refineDateRange),
  }),

  getOrganizationsSummary: z.object({
    query: dateRangeQuery
      .extend({ search: z.string().min(1).optional() })
      .superRefine(refineDateRange),
  }),
  getOrganization: z.object({ params: organizationParams }),

  // Settings → Users & Roles "Seats on the plan". null resets to DEFAULT_ORG_SEAT_LIMIT.
  updateOrganizationSeatLimit: z.object({
    params: organizationParams,
    body: z.object({ seatLimit: z.number().int().min(1).max(10000).nullable() }).strict(),
  }),

  updateOrganization: z.object({
    params: organizationParams,
    body: z.object({
      // 'blacklisted' is set and cleared only by the Blacklist screen.
      status: z.enum(ORGANIZATION_STATUSES).exclude(['blacklisted']),
      reason: z.string().min(1),
    }),
  }),

  // Verifies/rejects one specific submitted document — separate from updateOrganization above,
  // which only ever touches the org's own status now. See organization-document.entity.ts for the
  // document-type/verification-status value sets. reason is required when rejecting (invalid) —
  // same rule as rejectOrganization/rejectDriver/rejectVehicle elsewhere. Verifying the last
  // outstanding document also completes online KYC as a side effect — see admin.service.ts's
  // verifyOrganizationDocument.
  verifyOrganizationDocument: z.object({
    params: organizationDocumentParams,
    body: z
      .object({
        verificationStatus: z.enum(['pending', 'verified', 'invalid']),
        reason: z.string().trim().min(1).optional(),
      })
      .superRefine((data, ctx) => {
        if (data.verificationStatus === 'invalid' && !data.reason) {
          ctx.addIssue({
            code: 'custom',
            path: ['reason'],
            message: 'reason is required when marking a document invalid',
          });
        }
      }),
  }),

  // Admin/reviewer-driven attach-or-replace of one document type — separate from
  // verifyOrganizationDocument above, which only ever flips verificationStatus, never the file
  // itself. fileKey/backFileKey must already be a confirmed upload (via POST /files + .../confirm)
  // — this endpoint never accepts raw file bytes; see admin.service.ts's
  // uploadOrganizationDocument for the storageService.getByKey check that enforces that.
  uploadOrganizationDocument: z.object({
    params: organizationParams,
    body: z.object({
      documentType: z.enum(ORGANIZATION_DOCUMENT_TYPES),
      documentNumber: z.string().trim().min(1).optional(),
      fileKey: z.string().trim().min(1),
      backFileKey: z.string().trim().min(1).optional(),
    }),
  }),

  // Record-keeping/routing assignment — see admin.service.ts's assignReviewer for the role check
  // (an Approval/Admin team member) this can't express at the schema level.
  assignOnlineVerifier: z.object({
    params: organizationParams,
    body: z.object({ userId: uuid }),
  }),
  assignPhysicalAgent: z.object({
    params: organizationParams,
    body: z.object({ userId: uuid }),
  }),
  // The shipper's salesperson — a Sales team member (checked in the service).
  assignSalesperson: z.object({
    params: organizationParams,
    body: z.object({ userId: uuid }),
  }),

  // Param-only, same shape as approveOrganization below — the physical agent's approval. See
  // admin.service.ts's approvePhysicalKyc for the gate it enforces.
  approvePhysicalKyc: z.object({ params: organizationParams }),

  approveOrganization: z.object({ params: organizationParams }),
  // Reason is mandatory on both — Reject's is meant to be one of the frontend's canned template
  // strings, Deny's free text, but that distinction is a frontend concern; the schema just
  // requires a non-empty reason either way.
  rejectOrganization: z.object({ params: organizationParams, body: decisionReasonBody }),
  denyOrganization: z.object({ params: organizationParams, body: decisionReasonBody }),

  getOrganizationAuditTrail: z.object({ params: organizationParams, query: pagination }),

  // The "Team members" form (notes §4). Team/role/sales consistency (a team role valid for the
  // team, sales fields only on the sales team, a real ASM, no reports-to cycle) needs the database
  // and is checked in auth.service.ts's createStaffUser/updateStaff.
  createStaff: z.object({
    body: z
      .object({
        fullName: trimmed,
        employeeId,
        // Optional: left empty, the backend generates one. Either way it is emailed to them.
        password: optionalStaffPassword,
        phoneNumber: z.string().min(10),
        email: z.string().email(),
        roleId: uuid,
        teamRole: z.enum(ALL_TEAM_ROLES as [string, ...string[]]),
        reportsToUserId: uuid.nullable().optional(),
        region: trimmed,
        sales: staffSalesBody.optional(),
      })
      .strict(),
  }),

  updateStaff: z.object({
    params: staffParams,
    body: z
      .object({
        fullName: trimmed.optional(),
        employeeId: employeeId.optional(),
        phoneNumber: z.string().min(10).optional(),
        email: z.string().email().optional(),
        roleId: uuid.optional(),
        teamRole: z.enum(ALL_TEAM_ROLES as [string, ...string[]]).optional(),
        reportsToUserId: uuid.nullable().optional(),
        region: trimmed.optional(),
        sales: staffSalesBody.nullable().optional(),
      })
      .strict(),
  }),

  getStaff: z.object({ params: staffParams }),
  deleteStaff: z.object({ params: staffParams }),
  resetStaffPassword: z.object({
    params: staffParams,
    body: z.object({ password: optionalStaffPassword }).strict(),
  }),

  // team narrows to one team — e.g. the KYC assignment dropdowns ask for ls_approval. `role` is the
  // pre-teams name for the same filter, kept for one release.
  listStaff: z.object({
    query: pagination.extend({
      team: z.enum(STAFF_TEAMS).optional(),
      role: z.enum(STAFF_TEAMS).optional(),
      teamRole: z.enum(ALL_TEAM_ROLES as [string, ...string[]]).optional(),
      region: z.string().min(1).optional(),
      status: z.enum(['invited', 'active']).optional(),
    }),
  }),

  // ownerUserId's role match (must be 'sales') can't be expressed at the schema level — see
  // admin.service.ts's createReferralCode. Only checked when ownerUserId is provided; a code can
  // be created unassigned and given an owner later via updateReferralCode.
  createReferralCode: z.object({
    body: z.object({
      code: z.string().regex(REFERRAL_CODE_REGEX, 'Invalid referral code format'),
      ownerUserId: uuid.optional(),
      validUntil: isoDate.optional(),
    }),
  }),
  listReferralCodes: z.object({ query: pagination.extend({ ownerUserId: uuid.optional() }) }),
  getReferralCode: z.object({ params: referralCodeParams }),
  updateReferralCode: z.object({
    params: referralCodeParams,
    body: z.object({
      ownerUserId: uuid.optional(),
      // null clears the expiry — the code then never expires.
      validUntil: isoDate.nullable().optional(),
    }),
  }),
  // Separate from updateReferralCode above — a dedicated, idempotent active/revoked toggle, not
  // an owner/validity edit. See ReferralCodeService.setStatus.
  setReferralCodeStatus: z.object({
    params: referralCodeParams,
    body: z.object({ status: z.enum(REFERRAL_CODE_SETTABLE_STATUSES) }).strict(),
  }),
  // Hard delete — blocked service-side (AdminService.deleteReferralCode) if any organization has
  // already redeemed the code.
  deleteReferralCode: z.object({ params: referralCodeParams }),
};
