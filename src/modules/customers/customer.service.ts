import { ConflictError, NotFoundError, rethrow } from '../../shared/errors';
import { isUniqueViolation } from '../maintenance/utils/unique-violation';
import { GstinOwnerLookup, gstinUsedByTransporter } from '../masters/gstin-owner';
import { CustomerDeliveryPointGeofenceSync } from './customer-delivery-point-geofence.sync';
import { AuditService } from '../audit/audit.service';
import { CUSTOMERS_APPROVE } from '../../shared/constants/permissions';
import {
  hasPermission,
  PermissionHolder,
} from '../../shared/middleware/require-permission.middleware';
import { paginate } from '../admin/utils/admin.types';
import { CustomerColumns, CustomerRepository, CustomerWithCreator } from './customer.repository';
import { MasterApprovalNotifier } from '../notifications/notifications.interface';
import { CodeSequenceRepository } from '../loads/code-sequence/code-sequence.repository';
import { formatCustomerCode } from '../loads/utils/code.util';
import { GstVerificationService, gstNameMatches } from '../masters/gst/gst.service';
import { GstVerificationEntity } from '../masters/gst/entities/gst-verification.entity';
import { MasterUsageRepository } from '../masters/masters.usage';
import { gstStateName } from '../../shared/constants/gst-state-codes';
import { buildCsv, CSV_EXPORT_MAX_ROWS, CsvColumn } from '../../shared/utils/csv';
import { AddressPinLookup, pinForAddress } from '../places/address-pin';
import {
  CreateCustomerInput,
  CustomerContactInput,
  DeliveryPointInput,
  ListCustomersInput,
  UpdateCustomerInput,
} from './customer.types';

/**
 * The customer as Settings → Customers reads it: every entity column (so existing consumers keep
 * working) plus the list/drawer's derived fields. `balanceDue` (overdue / due-in days) stays null
 * until invoicing exists — see the settings redesign plan.
 */
export function toCustomerView(customer: CustomerWithCreator) {
  const { createdByUser, ...rest } = customer;
  const firstPoint = customer.deliveryPoints?.[0];
  return {
    ...rest,
    createdByUser: createdByUser
      ? { id: createdByUser.id, fullName: createdByUser.fullName }
      : null,
    registeredCity: customer.registeredCity ?? firstPoint?.city ?? null,
    deliveryPointCount: customer.deliveryPoints?.length ?? 0,
    archivedAt: customer.deletedAt,
    balanceDue: null as { status: 'overdue' | 'due' | 'paid_on_time'; days: number } | null,
  };
}

/** Old single-contact fields → a contacts[] entry, for callers that don't send contacts yet. */
function legacyContacts(input: CreateCustomerInput): CustomerContactInput[] {
  const phone = input.contactPersonNumber ?? input.mobile;
  if (!phone && !input.contactPersonName && !input.contactPersonEmail) return [];
  return [
    {
      fullName: input.contactPersonName ?? null,
      designation: input.contactPersonDesignation ?? null,
      phone: phone ?? null,
      email: input.contactPersonEmail ?? input.email ?? null,
    },
  ];
}

/** The first contact is mirrored onto the legacy contact_person_* columns, which Post a load and
 *  older screens still read. */
function primaryContactColumns(contacts: CustomerContactInput[]): CustomerColumns {
  const primary = contacts[0];
  return {
    contactPersonName: primary?.fullName ?? null,
    contactPersonNumber: primary?.phone ?? null,
    contactPersonEmail: primary?.email ?? null,
    contactPersonDesignation: primary?.designation ?? null,
  };
}

/** GST bookkeeping columns for a verified register lookup — shared by the save path (a lookup
 *  attached from the Verify button) and the bulk-import 'gst-verification' worker. */
export function verifiedGstColumns(
  verified: GstVerificationEntity,
  gstin: string,
  name: string,
): CustomerColumns {
  return {
    gstVerificationStatus: 'verified',
    gstVerificationId: verified.id,
    gstVerifiedAt: verified.createdAt,
    gstRegistryName: verified.legalName,
    gstNameMatched: gstNameMatches(name, verified),
    gstVerificationError: null,
    placeOfSupply: verified.addressParts?.state || gstStateName(gstin),
    registeredCity: verified.addressParts?.city || null,
  };
}

const CUSTOMER_EXPORT_COLUMNS: CsvColumn<ReturnType<typeof toCustomerView>>[] = [
  { header: 'Code', value: (c) => c.code },
  { header: 'Name', value: (c) => c.name },
  { header: 'GSTIN', value: (c) => c.gstin },
  { header: 'GST Verification', value: (c) => c.gstVerificationStatus },
  { header: 'Place of Supply', value: (c) => c.placeOfSupply },
  { header: 'Registered Address', value: (c) => c.registeredAddress },
  { header: 'Contact Name', value: (c) => c.contacts?.[0]?.fullName },
  { header: 'Contact Designation', value: (c) => c.contacts?.[0]?.designation },
  { header: 'Contact Phone', value: (c) => c.contacts?.[0]?.phone },
  { header: 'Contact Email', value: (c) => c.contacts?.[0]?.email },
  {
    header: 'Delivery Points',
    value: (c) => (c.deliveryPoints ?? []).map((point) => point.location).join(' | '),
  },
  { header: 'Invoice Against', value: (c) => c.invoiceAgainst },
  { header: 'Credit Days', value: (c) => c.creditDays },
  { header: 'Credit Limit', value: (c) => c.creditLimit },
  { header: 'Balance Amount', value: (c) => c.balanceAmount },
  { header: 'Free Hours At Drop', value: (c) => c.freeHoursAtDrop },
  {
    header: 'Freight Balance Paid By Customer',
    value: (c) => (c.freightBalancePaidByCustomer ? 'Yes' : 'No'),
  },
  { header: 'Status', value: (c) => c.status },
  { header: 'Created By', value: (c) => c.createdByUser?.fullName },
  { header: 'Created At', value: (c) => c.createdAt?.toISOString().slice(0, 10) },
];

export class CustomerService {
  constructor(
    private readonly repository: CustomerRepository,
    private readonly dataSource: import('typeorm').DataSource,
    private readonly audit: AuditService,
    private readonly codeSequences: CodeSequenceRepository,
    private readonly gstVerification: GstVerificationService,
    private readonly usage: MasterUsageRepository,
    // LS_N_0009/0010 — optional; only queues a notification after the existing logic and never
    // throws (see notifications/master-approvals.ts).
    private readonly approvalNotifier?: MasterApprovalNotifier,
    // Keeps an unloading-point geofence on each delivery point; optional so tests can skip it.
    private readonly geofenceSync?: CustomerDeliveryPointGeofenceSync,
    // Pins a typed-in delivery point (no Google Places pick) so it still gets its geofence.
    private readonly pinLookup?: AddressPinLookup,
    // A GSTIN on a transporter of this tenant can't be a customer's too.
    private readonly gstinOwners?: GstinOwnerLookup,
  ) {}

  /** Delivery points sent without a pin (typed in by hand) get one from their address. */
  private async pinned(points: DeliveryPointInput[]): Promise<DeliveryPointInput[]> {
    return Promise.all(
      points.map(async (point) => {
        if (point.latitude != null && point.longitude != null) return point;
        const pin = await pinForAddress(this.pinLookup, { title: point.location, ...point });
        return pin ? { ...point, ...pin } : point;
      }),
    );
  }
  /** GST bookkeeping columns for a GSTIN + optional verification id. Verified only when backed by
   *  a verified lookup row (GstVerificationService.resolveVerified); otherwise a manual entry. */
  private async gstColumns(
    tenantId: string,
    gstin: string | null | undefined,
    verificationId: string | null | undefined,
    name: string,
  ): Promise<CustomerColumns> {
    const verified = await this.gstVerification.resolveVerified(tenantId, gstin, verificationId);
    if (!verified) {
      return {
        gstVerificationStatus: 'unverified',
        gstVerificationId: null,
        gstVerifiedAt: null,
        gstRegistryName: null,
        gstNameMatched: null,
        gstVerificationError: null,
        placeOfSupply: gstStateName(gstin),
      };
    }
    return verifiedGstColumns(verified, gstin!, name);
  }

  private async assertGstinFree(tenantId: string, gstin: string | null | undefined, id?: string) {
    if (!gstin) return;
    if (await this.repository.findByGstin(tenantId, gstin, id))
      throw new ConflictError(`A customer with GSTIN "${gstin}" already exists`);
    const transporter = await this.gstinOwners?.transporterWith(tenantId, gstin);
    if (transporter) throw new ConflictError(gstinUsedByTransporter(gstin, transporter));
  }

  private async assertNotInUse(tenantId: string, id: string, action: string) {
    const activeLoads = await this.usage.activeLoads(tenantId, { kind: 'customer', id });
    if (activeLoads.length)
      throw new ConflictError(
        `Customer is in use right now — ${activeLoads[0].code} is still running, so it cannot be ${action}`,
        { activeLoads },
      );
  }

  async create(
    tenantId: string,
    actorId: string,
    actor: PermissionHolder,
    input: CreateCustomerInput,
    source: 'manual' | 'csv_import' = 'manual',
    // Bulk import: an unverified GSTIN is saved as 'pending' — the caller enqueues the
    // 'gst-verification' job (CustomerGstVerificationService.enqueue) once the row exists.
    options: { queueGstVerification?: boolean } = {},
  ) {
    try {
      if (input.mobile && (await this.repository.findByMobile(tenantId, input.mobile)))
        throw new ConflictError(`A customer with mobile "${input.mobile}" already exists`);
      await this.assertGstinFree(tenantId, input.gstin);
      const contacts = input.contacts?.length ? input.contacts : legacyContacts(input);
      const extra: CustomerColumns = {
        ...(input.gstin
          ? await this.gstColumns(tenantId, input.gstin, input.gstVerificationId, input.name)
          : {}),
        ...(input.contacts?.length ? primaryContactColumns(contacts) : {}),
      };
      if (options.queueGstVerification && input.gstin && extra.gstVerificationStatus !== 'verified')
        extra.gstVerificationStatus = 'pending';
      // Whoever could approve the customer themselves skips the approval queue.
      const status = hasPermission(actor, CUSTOMERS_APPROVE) ? 'active' : 'pending';
      const deliveryPoints = await this.pinned(input.deliveryPoints ?? []);
      const customer = await this.dataSource.transaction(async (manager) => {
        const code = formatCustomerCode(
          await this.codeSequences.next('customer', tenantId, manager),
        );
        const value = await this.repository.create(
          tenantId,
          actorId,
          status,
          input,
          manager,
          code,
          extra,
        );
        await this.repository.addPoints(value.id, tenantId, deliveryPoints, manager);
        if (contacts.length)
          await this.repository.syncContacts(tenantId, value.id, contacts, manager);
        return this.repository.findById(tenantId, value.id, manager);
      });
      if (!customer) throw new NotFoundError('Customer was not created');
      await this.geofenceSync?.sync(customer, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_CREATED',
        resourceType: 'customer',
        newData: {
          id: customer.id,
          status: customer.status,
          name: customer.name,
          gstVerificationStatus: customer.gstVerificationStatus,
          source,
        },
      });
      await this.approvalNotifier?.requested({
        kind: 'customer',
        tenantId,
        recordId: customer.id,
        masterValue: customer.name,
        createdBy: customer.createdBy,
        pending: customer.status === 'pending',
      });
      return toCustomerView(customer);
    } catch (error) {
      rethrow(error, 'Failed to create customer');
    }
  }
  /** Name-only add from Post a load — mobile, GSTIN and contacts are completed later in the
   *  Customer master. Same approval split as `create`. */
  quickAdd(tenantId: string, actorId: string, actor: PermissionHolder, name: string) {
    return this.create(tenantId, actorId, actor, { name });
  }
  async list(tenantId: string, input: ListCustomersInput) {
    try {
      const result = await this.repository.list(tenantId, input);
      return paginate(result.items.map(toCustomerView), result.total, input);
    } catch (error) {
      rethrow(error, 'Failed to list customers');
    }
  }
  async export(
    tenantId: string,
    filters: Omit<ListCustomersInput, 'page' | 'limit'>,
  ): Promise<string> {
    try {
      const items = await this.repository.listForExport(tenantId, filters, CSV_EXPORT_MAX_ROWS);
      return buildCsv(CUSTOMER_EXPORT_COLUMNS, items.map(toCustomerView));
    } catch (error) {
      rethrow(error, 'Failed to export customers');
    }
  }
  /** Detail — archived customers included (past loads link here), plus the unloading points
   *  archived on their own, for the drawer's "Archived" section. */
  async get(tenantId: string, id: string) {
    try {
      const value = await this.repository.findByIdIncludingArchived(tenantId, id);
      if (!value) throw new NotFoundError(`Customer ${id} not found`);
      const archivedDeliveryPoints = await this.repository.findArchivedPoints(tenantId, value);
      return {
        ...toCustomerView(value),
        archivedDeliveryPoints: archivedDeliveryPoints.map((point) => ({
          ...point,
          archivedAt: point.deletedAt,
        })),
      };
    } catch (error) {
      rethrow(error, 'Failed to fetch customer');
    }
  }

  /** Detail drawer "LOADS" — newest first, with stage label + progress per load. */
  async listLoads(tenantId: string, id: string, pagination: { page: number; limit: number }) {
    try {
      if (!(await this.repository.findByIdIncludingArchived(tenantId, id)))
        throw new NotFoundError(`Customer ${id} not found`);
      const result = await this.usage.loadHistory(
        tenantId,
        { kind: 'customer', id },
        pagination.page,
        pagination.limit,
      );
      return paginate(result.items, result.total, pagination);
    } catch (error) {
      rethrow(error, 'Failed to list customer loads');
    }
  }

  /** "In use right now. LOAD-1049 is still running." — checked before Make inactive / delete. */
  async usageOf(tenantId: string, id: string) {
    try {
      if (!(await this.repository.findByIdIncludingArchived(tenantId, id)))
        throw new NotFoundError(`Customer ${id} not found`);
      const activeLoads = await this.usage.activeLoads(tenantId, { kind: 'customer', id });
      return { inUse: activeLoads.length > 0, activeLoads };
    } catch (error) {
      rethrow(error, 'Failed to check customer usage');
    }
  }

  /**
   * Open read (no route permission behind it, unlike get() above) — for validating a customerId/deliveryPointId
   * reference from another module before using it, the same "any authenticated org member can
   * read master data, only writes are gated" convention masters/loading-point.service.ts's get()
   * and masters/truck-type.service.ts's assertTruckTypeExists() already follow. Used by
   * loads/requisitions/requisition.service.ts
   * returns `deliveryPoints` loaded so the caller can
   * validate a delivery point belongs to this customer without a second query.
   */
  async assertActive(tenantId: string, id: string) {
    try {
      const value = await this.repository.findById(tenantId, id);
      if (!value) throw new NotFoundError(`Customer ${id} not found`);
      if (value.status !== 'active') throw new ConflictError(`Customer ${id} is not active`);
      return value;
    } catch (error) {
      rethrow(error, 'Failed to verify customer is active');
    }
  }
  async update(tenantId: string, actorId: string, id: string, input: UpdateCustomerInput) {
    try {
      const existing = await this.repository.findById(tenantId, id);
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);
      if (
        input.mobile &&
        input.mobile !== existing.mobile &&
        (await this.repository.findByMobile(tenantId, input.mobile))
      )
        throw new ConflictError(`A customer with mobile "${input.mobile}" already exists`);

      const gstin = input.gstin === undefined ? existing.gstin : input.gstin;
      const gstinChanged = input.gstin !== undefined && input.gstin !== existing.gstin;
      if (gstinChanged) await this.assertGstinFree(tenantId, gstin, id);
      const extra: CustomerColumns = {};
      if (input.gstVerificationId || gstinChanged) {
        Object.assign(
          extra,
          await this.gstColumns(
            tenantId,
            gstin,
            input.gstVerificationId,
            input.name ?? existing.name,
          ),
        );
      } else if (input.name && existing.gstVerificationStatus === 'verified') {
        extra.gstNameMatched = gstNameMatches(input.name, {
          legalName: existing.gstRegistryName,
          tradeName: null,
        });
      }
      if (input.contacts) Object.assign(extra, primaryContactColumns(input.contacts));

      // Removing an unloading point a running load still points at would orphan that trip.
      if (input.deliveryPoints !== undefined) {
        const kept = new Set(input.deliveryPoints.map((point) => point.id).filter(Boolean));
        const removed = (await this.repository.livePointIds(tenantId, id)).filter(
          (pointId) => !kept.has(pointId),
        );
        const activeLoads = await this.usage.activeLoads(tenantId, {
          kind: 'delivery_points',
          ids: removed,
        });
        if (activeLoads.length)
          throw new ConflictError(
            `An unloading point you removed is in use — ${activeLoads[0].code} is still running`,
            { activeLoads },
          );
      }

      const deliveryPoints =
        input.deliveryPoints === undefined ? undefined : await this.pinned(input.deliveryPoints);
      const updated = await this.dataSource.transaction(async (manager) => {
        const value = await this.repository.update(tenantId, id, actorId, input, manager, extra);
        if (!value) throw new NotFoundError(`Customer ${id} not found`);
        if (deliveryPoints !== undefined)
          await this.repository.syncPoints(tenantId, id, deliveryPoints, manager);
        if (input.contacts !== undefined)
          await this.repository.syncContacts(tenantId, id, input.contacts, manager);
        return this.repository.findById(tenantId, id, manager);
      });
      if (!updated) throw new NotFoundError(`Customer ${id} not found`);
      await this.geofenceSync?.sync(updated, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_UPDATED',
        resourceType: 'customer',
        oldData: {
          id,
          status: existing.status,
          gstVerificationStatus: existing.gstVerificationStatus,
        },
        newData: {
          id,
          fields: Object.keys(input),
          gstVerificationStatus: updated.gstVerificationStatus,
        },
      });
      return toCustomerView(updated);
    } catch (error) {
      rethrow(error, 'Failed to update customer');
    }
  }
  async approve(tenantId: string, actorId: string, id: string) {
    try {
      const existing = await this.repository.findById(tenantId, id);
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);
      if (existing.status !== 'pending')
        throw new ConflictError('Only pending customers can be approved');
      const value = await this.repository.approve(tenantId, id, actorId);
      if (!value) throw new ConflictError('Customer approval failed');
      await this.geofenceSync?.sync(value, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_APPROVED',
        resourceType: 'customer',
        oldData: { id, status: 'pending' },
        newData: { id, status: 'active', approvedBy: actorId },
      });
      await this.approvalNotifier?.approved({
        kind: 'customer',
        tenantId,
        recordId: id,
        masterValue: existing.name,
        createdBy: existing.createdBy,
        approvedBy: actorId,
      });
      return toCustomerView(value);
    } catch (error) {
      rethrow(error, 'Failed to approve customer');
    }
  }
  async reject(tenantId: string, actorId: string, id: string, reason: string) {
    try {
      const existing = await this.repository.findById(tenantId, id);
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);
      if (existing.status !== 'pending')
        throw new ConflictError('Only pending customers can be rejected');
      const value = await this.repository.reject(tenantId, id, actorId, reason);
      if (!value) throw new ConflictError('Customer rejection failed');
      await this.geofenceSync?.sync(value, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_REJECTED',
        resourceType: 'customer',
        oldData: { id, status: 'pending' },
        newData: { id, status: 'rejected', rejectionReason: reason },
      });
      await this.approvalNotifier?.rejected({
        kind: 'customer',
        tenantId,
        recordId: existing.id,
        masterValue: existing.name,
        createdBy: existing.createdBy,
        rejectedBy: actorId,
        reason,
      });
      return toCustomerView(value);
    } catch (error) {
      rethrow(error, 'Failed to reject customer');
    }
  }

  async updateStatus(tenantId: string, actorId: string, id: string, status: 'active' | 'inactive') {
    try {
      const existing = await this.repository.findById(tenantId, id);
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);
      if (existing.status !== 'active' && existing.status !== 'inactive')
        throw new ConflictError('Only active or inactive customers can have their status updated');
      if (existing.status === status) throw new ConflictError(`Customer is already ${status}`);
      if (status === 'inactive') await this.assertNotInUse(tenantId, id, 'made inactive');
      const value = await this.repository.updateStatus(tenantId, id, actorId, status);
      if (!value) throw new ConflictError('Customer status update failed');
      await this.geofenceSync?.sync(value, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_STATUS_UPDATED',
        resourceType: 'customer',
        oldData: { id, status: existing.status },
        newData: { id, status },
      });
      return toCustomerView(value);
    } catch (error) {
      rethrow(error, 'Failed to update customer status');
    }
  }

  /** "Delete" archives: hidden from pickers and the default list, kept on past loads and reports.
   *  Its unloading points and contacts are archived with it and come back on restore. */
  async delete(tenantId: string, actorId: string, id: string): Promise<void> {
    try {
      await this.assertNotInUse(tenantId, id, 'deleted');
      const deleted = await this.dataSource.transaction((manager) =>
        this.repository.softDelete(tenantId, id, actorId, manager),
      );
      if (!deleted) throw new NotFoundError(`Customer ${id} not found`);
      await this.geofenceSync?.remove(tenantId, id);

      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_DELETED',
        resourceType: 'customer',
        oldData: { id },
      });
    } catch (error) {
      rethrow(error, 'Failed to delete customer');
    }
  }

  /** Un-archive a customer (with the points/contacts archived alongside it) and its geofences. */
  async restore(tenantId: string, actorId: string, id: string) {
    try {
      const existing = await this.repository.findByIdIncludingArchived(tenantId, id);
      if (!existing) throw new NotFoundError(`Customer ${id} not found`);
      if (!existing.deletedAt) throw new ConflictError('Customer is not archived');
      if (existing.mobile && (await this.repository.findByMobile(tenantId, existing.mobile)))
        throw new ConflictError(
          `Cannot restore — an active customer already uses mobile ${existing.mobile}`,
        );
      await this.assertGstinFree(tenantId, existing.gstin, id);
      const restored = await this.dataSource
        .transaction((manager) => this.repository.restore(tenantId, id, actorId, manager))
        .catch((error: unknown) => {
          if (isUniqueViolation(error))
            throw new ConflictError(
              'Cannot restore — an active customer already uses the same code or mobile',
            );
          throw error;
        });
      if (!restored) throw new ConflictError('Customer restore failed');
      const value = await this.repository.findById(tenantId, id);
      if (!value) throw new NotFoundError(`Customer ${id} not found`);
      await this.geofenceSync?.sync(value, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_RESTORED',
        resourceType: 'customer',
        newData: { id, name: value.name, status: value.status },
      });
      return toCustomerView(value);
    } catch (error) {
      rethrow(error, 'Failed to restore customer');
    }
  }

  /** Archive one unloading point: gone from the Post a load picker, kept on past loads. */
  async archiveDeliveryPoint(tenantId: string, actorId: string, id: string, pointId: string) {
    try {
      const customer = await this.repository.findById(tenantId, id);
      if (!customer) throw new NotFoundError(`Customer ${id} not found`);
      const point = await this.repository.findPoint(tenantId, id, pointId);
      if (!point || point.deletedAt)
        throw new NotFoundError(`Unloading point ${pointId} not found`);
      const activeLoads = await this.usage.activeLoads(tenantId, {
        kind: 'delivery_points',
        ids: [pointId],
      });
      if (activeLoads.length)
        throw new ConflictError(
          `Unloading point is in use right now — ${activeLoads[0].code} is still running, so it cannot be archived`,
          { activeLoads },
        );
      if (!(await this.repository.archivePoint(tenantId, id, pointId)))
        throw new NotFoundError(`Unloading point ${pointId} not found`);
      const updated = await this.repository.findById(tenantId, id);
      if (updated) await this.geofenceSync?.sync(updated, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_DELIVERY_POINT_DELETED',
        resourceType: 'customer',
        oldData: { id, deliveryPointId: pointId, location: point.location },
      });
    } catch (error) {
      rethrow(error, 'Failed to archive unloading point');
    }
  }

  /** Un-archive one unloading point. Its customer has to be active (not archived) first. */
  async restoreDeliveryPoint(tenantId: string, actorId: string, id: string, pointId: string) {
    try {
      const customer = await this.repository.findByIdIncludingArchived(tenantId, id);
      if (!customer) throw new NotFoundError(`Customer ${id} not found`);
      if (customer.deletedAt)
        throw new ConflictError('Restore the customer before restoring its unloading points');
      const point = await this.repository.findPoint(tenantId, id, pointId);
      if (!point) throw new NotFoundError(`Unloading point ${pointId} not found`);
      if (!point.deletedAt) throw new ConflictError('Unloading point is not archived');
      if (!(await this.repository.restorePoint(tenantId, id, pointId)))
        throw new ConflictError('Unloading point restore failed');
      const updated = await this.repository.findById(tenantId, id);
      if (!updated) throw new NotFoundError(`Customer ${id} not found`);
      await this.geofenceSync?.sync(updated, actorId);
      await this.audit.log({
        tenantId,
        userId: actorId,
        action: 'CUSTOMER_DELIVERY_POINT_RESTORED',
        resourceType: 'customer',
        newData: { id, deliveryPointId: pointId, location: point.location },
      });
      return toCustomerView(updated);
    } catch (error) {
      rethrow(error, 'Failed to restore unloading point');
    }
  }
}
