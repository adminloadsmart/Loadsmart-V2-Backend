import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { ORG_ADMIN_ROLE } from '../../shared/constants/roles';
import { UserEntity } from '../auth/entities/user.entity';
import { BrokerDocumentEntity } from '../brokers/broker-document.entity';
import { BrokerDriverEntity } from '../brokers/broker-driver.entity';
import { BrokerEntity } from '../brokers/broker.entity';
import { LoadBidEntity } from '../loads/bids/load-bid.entity';
import { LoadEntity } from '../loads/entities/load.entity';
import { LOAD_STATUSES } from '../loads/utils/loads.types';
import { LsPartnerBidEntity } from '../loadsmart-ops/entities/ls-partner-bid.entity';
import { LsPartnerEntity } from '../loadsmart-ops/entities/ls-partner.entity';
import { LsSourcingEntity } from '../loadsmart-ops/entities/ls-sourcing.entity';
import { OrganizationDocumentEntity } from '../organization/entities/organization-document.entity';
import {
  OrganizationEntity,
  OrganizationStatus,
} from '../organization/entities/organization.entity';
import type { BrokerStatus } from '../brokers/broker.types';
import type { BrokerDriverStatus } from '../brokers/broker-driver.entity';
import { BlacklistKey } from './blacklist.normalize';
import { BlacklistPartyType } from './blacklist.types';
import { BlacklistCatchEntity } from './entities/blacklist-catch.entity';
import { BlacklistEntryEntity } from './entities/blacklist-entry.entity';
import { BlacklistIdentifierEntity } from './entities/blacklist-identifier.entity';

/** Truck Assigned (3) until Closed (13), neither end's earlier or later stages. */
const OPEN_STAGES = LOAD_STATUSES.slice(
  LOAD_STATUSES.indexOf('truck_assigned'),
  LOAD_STATUSES.indexOf('closed'),
);

export type NewBlacklistEntry = Pick<
  BlacklistEntryEntity,
  | 'partyType'
  | 'partyId'
  | 'partyKey'
  | 'name'
  | 'detail'
  | 'reasonCode'
  | 'reason'
  | 'prevStatus'
  | 'prevDriverStatuses'
  | 'rcOwnerName'
  | 'blacklistedBy'
>;

export class BlacklistRepository {
  constructor(private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  // --- Matching ------------------------------------------------------------

  findMatches(
    partyType: BlacklistPartyType,
    keys: BlacklistKey[],
  ): Promise<BlacklistIdentifierEntity[]> {
    if (!keys.length) return Promise.resolve([]);
    return this.dataSource.getRepository(BlacklistIdentifierEntity).find({
      where: keys.map(({ kind, value }) => ({ partyType, kind, value, active: true })),
      relations: { entry: true },
    });
  }

  async addCatch(
    data: Pick<BlacklistCatchEntity, 'entryId' | 'step' | 'matchedOn' | 'value' | 'context'>,
  ): Promise<void> {
    const repo = this.dataSource.getRepository(BlacklistCatchEntity);
    await repo.save(repo.create(data));
  }

  async tagNewOwner(identifierId: string): Promise<void> {
    await this.dataSource
      .getRepository(BlacklistIdentifierEntity)
      .update({ id: identifierId }, { tag: 'new_owner' });
  }

  // --- Entries -------------------------------------------------------------

  listEntries(): Promise<BlacklistEntryEntity[]> {
    return this.dataSource.getRepository(BlacklistEntryEntity).find({
      relations: { identifiers: true, catches: true },
      order: { blacklistedAt: 'DESC', catches: { at: 'DESC' } },
    });
  }

  findEntry(id: string): Promise<BlacklistEntryEntity | null> {
    return this.dataSource.getRepository(BlacklistEntryEntity).findOne({
      where: { id },
      relations: { identifiers: true, catches: true },
      order: { catches: { at: 'DESC' } },
    });
  }

  async liveKeys(partyType: BlacklistPartyType): Promise<Set<string>> {
    const rows = await this.dataSource.getRepository(BlacklistEntryEntity).find({
      where: { partyType, status: 'blacklisted' },
      select: { id: true, partyKey: true },
    });
    return new Set(rows.map((row) => row.partyKey));
  }

  async userNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { id: In(ids) },
      select: { id: true, fullName: true },
    });
    return new Map(users.flatMap((user) => (user.fullName ? [[user.id, user.fullName]] : [])));
  }

  async createEntry(
    manager: EntityManager,
    data: NewBlacklistEntry,
    keys: BlacklistKey[],
  ): Promise<string> {
    const entries = manager.getRepository(BlacklistEntryEntity);
    const entry = await entries.save(entries.create({ ...data, status: 'blacklisted' }));
    const identifiers = manager.getRepository(BlacklistIdentifierEntity);
    await identifiers.save(
      keys.map((key) =>
        identifiers.create({ ...key, entryId: entry.id, partyType: data.partyType }),
      ),
    );
    return entry.id;
  }

  async markLifted(
    manager: EntityManager,
    entryId: string,
    liftedBy: string,
    liftReason: string,
  ): Promise<void> {
    await manager
      .getRepository(BlacklistEntryEntity)
      .update({ id: entryId }, { status: 'lifted', liftedBy, liftReason, liftedAt: new Date() });
    await manager.getRepository(BlacklistIdentifierEntity).update({ entryId }, { active: false });
  }

  // --- Who can be blacklisted ----------------------------------------------

  shippers(id?: string): Promise<OrganizationEntity[]> {
    return this.dataSource.getRepository(OrganizationEntity).find({
      ...(id ? { where: { id } } : {}),
      order: { name: 'ASC' },
    });
  }

  async gstinsOfShippers(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const documents = await this.dataSource.getRepository(OrganizationDocumentEntity).findBy({
      organizationId: In(ids),
      documentType: 'gst_certificate',
      deletedAt: IsNull(),
    });
    return new Map(
      documents.flatMap((doc) =>
        doc.documentNumber ? [[doc.organizationId, doc.documentNumber]] : [],
      ),
    );
  }

  async adminPhonesOfShippers(ids: string[]): Promise<Map<string, string[]>> {
    const phones = new Map<string, string[]>();
    if (!ids.length) return phones;
    const users = await this.dataSource.getRepository(UserEntity).find({
      where: { tenantId: In(ids), deletedAt: IsNull(), role: { name: ORG_ADMIN_ROLE } },
    });
    for (const user of users) {
      if (!user.tenantId || !user.phoneNumber) continue;
      phones.set(user.tenantId, [...(phones.get(user.tenantId) ?? []), user.phoneNumber]);
    }
    return phones;
  }

  brokers(id?: string): Promise<BrokerEntity[]> {
    return this.dataSource.getRepository(BrokerEntity).find({
      ...(id ? { where: { id } } : {}),
      order: { truckerCompany: 'ASC' },
    });
  }

  async gstinsOfBrokers(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const documents = await this.dataSource
      .getRepository(BrokerDocumentEntity)
      .findBy({ brokerId: In(ids), docType: 'gst_certificate' });
    return new Map(
      documents.flatMap((doc) => (doc.docNumber ? [[doc.brokerId, doc.docNumber]] : [])),
    );
  }

  brokerDrivers(): Promise<BrokerDriverEntity[]> {
    return this.dataSource.getRepository(BrokerDriverEntity).find({
      relations: { broker: true },
      order: { fullName: 'ASC' },
    });
  }

  // --- Open loads ----------------------------------------------------------

  /** Every load from Truck Assigned until Closed, with what identifies its truck and driver. */
  openLoads(): Promise<LoadEntity[]> {
    return this.dataSource.getRepository(LoadEntity).find({
      where: { status: In(OPEN_STAGES) },
      relations: {
        posting: true,
        requisition: { loadingPoint: true, customerDeliveryPoint: true },
        vehicle: true,
        driver: true,
      },
      order: { createdAt: 'DESC' },
    });
  }

  /** The broker Loadsmart placed on each of these loads. */
  async placedBrokers(
    loadIds: string[],
  ): Promise<Map<string, { brokerId: string | null; name: string }>> {
    if (!loadIds.length) return new Map();
    const sourcings = await this.dataSource.getRepository(LsSourcingEntity).find({
      where: { loadId: In(loadIds), status: 'won' },
      relations: { partner: true },
    });
    return new Map(
      sourcings.flatMap((sourcing) =>
        sourcing.partner
          ? [
              [
                sourcing.loadId,
                { brokerId: sourcing.partner.brokerId, name: sourcing.partner.name },
              ],
            ]
          : [],
      ),
    );
  }

  // --- The party's own record ----------------------------------------------

  async setShipperStatus(
    manager: EntityManager,
    id: string,
    status: OrganizationStatus,
  ): Promise<void> {
    await manager.getRepository(OrganizationEntity).update({ id }, { status });
  }

  async setBrokerStatus(manager: EntityManager, id: string, status: BrokerStatus): Promise<void> {
    await manager.getRepository(BrokerEntity).update({ id }, { status });
  }

  async setDriverStatus(
    manager: EntityManager,
    id: string,
    status: BrokerDriverStatus,
  ): Promise<void> {
    await manager.getRepository(BrokerDriverEntity).update({ id }, { status });
  }

  /** The broker's bids not yet won or lost are withdrawn; one already with the shipper comes off
   *  their screen too, so it can't be accepted. */
  async withdrawBrokerBids(manager: EntityManager, brokerId: string): Promise<number> {
    const partners = await manager.getRepository(LsPartnerEntity).findBy({ brokerId });
    if (!partners.length) return 0;
    const bidRepo = manager.getRepository(LsPartnerBidEntity);
    const bids = await bidRepo.findBy({
      partnerId: In(partners.map((partner) => partner.id)),
      status: In(['received', 'sent']),
    });
    if (!bids.length) return 0;
    const ids = bids.map((bid) => bid.id);
    await bidRepo.update({ id: In(ids) }, { status: 'withdrawn' });
    await manager
      .getRepository(LoadBidEntity)
      .update({ lsPartnerBidId: In(ids), status: 'received' }, { status: 'rejected' });
    // A load whose only price with the shipper was this broker's goes back to collecting bids.
    for (const bid of bids.filter((row) => row.status === 'sent')) {
      const othersSent = await bidRepo.countBy({ sourcingId: bid.sourcingId, status: 'sent' });
      if (!othersSent) {
        await manager
          .getRepository(LsSourcingEntity)
          .update(
            { id: bid.sourcingId, status: 'bid_sent' },
            { placementStatus: 'collecting_bids' },
          );
      }
    }
    return ids.length;
  }
}
