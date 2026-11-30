import { DataSource, IsNull } from 'typeorm';
import { CustomerEntity } from '../customers/entities/customer.entity';
import { TransporterEntity } from './transporter/entities/transporter.entity';

/** The record already holding a GSTIN, for the error message. */
export interface GstinOwner {
  id: string;
  name: string;
  code: string | null;
}

const label = (owner: GstinOwner) => (owner.code ? `${owner.name} (${owner.code})` : owner.name);

export const gstinUsedByCustomer = (gstin: string, owner: GstinOwner) =>
  `GSTIN "${gstin}" is already used by customer ${label(owner)}`;

export const gstinUsedByTransporter = (gstin: string, owner: GstinOwner) =>
  `GSTIN "${gstin}" is already used by transporter ${label(owner)}`;

/**
 * One GSTIN is one business: within a tenant it can't be both a customer and a transporter. Each
 * master already keeps its own GSTINs unique; this is the cross-check between the two, used by
 * add, edit and Excel import on both sides. Other tenants are never looked at.
 */
export class GstinOwnerLookup {
  constructor(private readonly dataSource: DataSource) {}

  customerWith(tenantId: string, gstin: string): Promise<GstinOwner | null> {
    return this.dataSource.getRepository(CustomerEntity).findOne({
      where: { tenantId, gstin, deletedAt: IsNull() },
      select: { id: true, name: true, code: true },
    });
  }

  transporterWith(tenantId: string, gstin: string): Promise<GstinOwner | null> {
    return this.dataSource.getRepository(TransporterEntity).findOne({
      where: { tenantId, gstin, deletedAt: IsNull() },
      select: { id: true, name: true, code: true },
    });
  }
}
