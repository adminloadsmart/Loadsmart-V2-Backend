import { DataSource, In, IsNull, MoreThanOrEqual, Not } from 'typeorm';
import { UserEntity } from '../../auth/entities/user.entity';
import { DriverEntity } from '../../driver/entities/driver.entity';
import { DriverDocumentEntity } from '../../driver/entities/driver-document.entity';
import { LoadDocumentEntity } from '../../loads/documents/load-document.entity';
import { DriverSessionEntity } from '../../driver/entities/driver-session.entity';
import { LoadBidEntity } from '../../loads/bids/load-bid.entity';
import { LoadEntity } from '../../loads/entities/load.entity';
import { LoadPaymentEntity } from '../../loads/entities/load-payment.entity';
import { LoadChargeEntity } from '../../loads/money/load-charge.entity';
import { LoadPostingEntity } from '../../loads/load-posting/entities/load-posting.entity';
import { PostAddress } from '../../loads/load-posting/utils/load-posting.types';
import { newTripDetailsOf } from '../../loads/utils/new-trip-details';
import { LoadMemoEntity } from '../../loads/memo/load-memo.entity';
import { LoadRecipientEntity } from '../../loads/load-posting/entities/load-recipient.entity';
import { LsRequirementRecipientEntity } from '../../loadsmart-ops/entities/ls-requirement-recipient.entity';
import { LsOriginalPodEntity } from '../../loadsmart-ops/entities/ls-original-pod.entity';
import { LsPartnerEntity } from '../../loadsmart-ops/entities/ls-partner.entity';
import { LsPartnerBidEntity } from '../../loadsmart-ops/entities/ls-partner-bid.entity';
import { LsPartnerPaymentEntity } from '../../loadsmart-ops/entities/ls-partner-payment.entity';
import { LsSourcingEntity } from '../../loadsmart-ops/entities/ls-sourcing.entity';
import { tripAmount } from '../../loadsmart-ops/loadsmart-rules';
import { TransporterEntity } from '../../masters/transporter/entities/transporter.entity';
import { MessageLogEntity } from '../entities/message-log.entity';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import {
  LIVE_BID_STATUS,
  DISPATCH_ITEM_LABELS,
  LOADSMART_WON_SOURCING_STATUS,
  ORIGINAL_POD_CHASED_STATUSES,
  TRUCK_LABEL_FALLBACK,
} from '../messaging.constants';
import { TemplateKey } from '../templates/template-registry';
import { TypeormShipperNames } from './shipper-names';
import { storedPhoneVariantsOf } from './phone-variants';
import {
  AwaitedOriginalPod,
  LastSent,
  LiveBidSummary,
  LoadNoticeStore,
  LoadPartner,
  NoticeContact,
  PartnerBidderContact,
  NewTripNotice,
  NoticeLoad,
} from './load-notices.interface';

/** "Gurugram 122001" — the area (or city) and PIN, as on the offers. */
function placeLabelOf(address: PostAddress): string {
  const place = address.areaLocality || address.city || address.label;
  return address.pinCode ? `${place} ${address.pinCode}` : place;
}

function mapsQueryOf(address: PostAddress): string {
  if (address.latitude !== null && address.longitude !== null) {
    return `${address.latitude},${address.longitude}`;
  }
  return [address.addressLine1, address.areaLocality, address.city, address.pinCode]
    .filter(Boolean)
    .join(', ');
}

/** The reads behind the load notices, through TypeORM (no raw SQL). */
export class TypeormLoadNoticeStore implements LoadNoticeStore {
  private readonly shipperNames: TypeormShipperNames;

  constructor(private readonly dataSource: DataSource) {
    this.shipperNames = new TypeormShipperNames(dataSource);
  }

  async findLoad(tenantId: string, loadId: string): Promise<NoticeLoad | null> {
    const load = await this.dataSource
      .getRepository(LoadEntity)
      .findOneBy({ id: loadId, tenantId });
    if (!load) return null;
    const posting = load.postingId
      ? await this.dataSource
          .getRepository(LoadPostingEntity)
          .findOneBy({ id: load.postingId, tenantId })
      : null;
    if (!posting) {
      return {
        load,
        origin: load.code,
        destination: load.code,
        destinationQuery: '',
        reportingAt: null,
        deliverByAt: null,
        truckLabel: TRUCK_LABEL_FALLBACK,
      };
    }
    return {
      load,
      origin: placeLabelOf(posting.pickupAddress),
      destination: posting.dropAddress.city || placeLabelOf(posting.dropAddress),
      destinationQuery: mapsQueryOf(posting.dropAddress),
      reportingAt: posting.pickupAt,
      deliverByAt: posting.deliverByAt,
      truckLabel: posting.truckLengthFt ? `${posting.truckLengthFt} ft` : TRUCK_LABEL_FALLBACK,
    };
  }

  async findTransporter(tenantId: string, transporterId: string): Promise<NoticeContact | null> {
    const transporter = await this.dataSource
      .getRepository(TransporterEntity)
      .findOneBy({ id: transporterId, tenantId });
    return transporter
      ? { id: transporter.id, name: transporter.name, phone: transporter.phone }
      : null;
  }

  async findPartner(partnerId: string): Promise<NoticeContact | null> {
    const partner = await this.dataSource
      .getRepository(LsPartnerEntity)
      .findOneBy({ id: partnerId });
    return partner ? { id: partner.id, name: partner.name, phone: partner.phone } : null;
  }

  async findLoadPartner(loadId: string): Promise<LoadPartner | null> {
    const sourcing = await this.dataSource.getRepository(LsSourcingEntity).findOne({
      where: { loadId, status: LOADSMART_WON_SOURCING_STATUS },
      relations: { load: true },
    });
    if (!sourcing?.partnerId) return null;
    const partner = await this.dataSource
      .getRepository(LsPartnerEntity)
      .findOneBy({ id: sourcing.partnerId });
    if (!partner) return null;
    return {
      contact: { id: partner.id, name: partner.name, phone: partner.phone },
      // The trip total — brokers quote the whole trip, never per tonne.
      partnerRate: sourcing.partnerRate
        ? String(
            tripAmount(
              Number(sourcing.partnerRate),
              sourcing.load.freightType,
              Number(sourcing.load.plannedCapacityTonnes),
            ),
          )
        : null,
    };
  }

  async findUser(userId: string) {
    const user = await this.dataSource
      .getRepository(UserEntity)
      .findOneBy({ id: userId, deletedAt: IsNull() });
    return user
      ? { id: user.id, name: user.fullName, phone: user.phoneNumber, tenantId: user.tenantId }
      : null;
  }

  async listAccountUsersWithPhone(tenantId: string) {
    const users = await this.dataSource
      .getRepository(UserEntity)
      .findBy({ tenantId, deletedAt: IsNull(), phoneNumber: Not(IsNull()) });
    return users
      .filter((user) => user.phoneNumber.trim().length > 0)
      .map((user) => ({ id: user.id, name: user.fullName, phone: user.phoneNumber }));
  }

  async latestMemoId(tenantId: string, loadId: string): Promise<string | null> {
    const memo = await this.dataSource.getRepository(LoadMemoEntity).findOne({
      where: { tenantId, loadId },
      order: { version: 'DESC' },
      select: { id: true },
    });
    return memo?.id ?? null;
  }

  shipperName(tenantId: string): Promise<string | null> {
    return this.shipperNames.nameOf(tenantId);
  }

  findBid(tenantId: string, bidId: string): Promise<LoadBidEntity | null> {
    return this.dataSource.getRepository(LoadBidEntity).findOneBy({ id: bidId, tenantId });
  }

  findMemo(tenantId: string, memoId: string): Promise<LoadMemoEntity | null> {
    return this.dataSource.getRepository(LoadMemoEntity).findOneBy({ id: memoId, tenantId });
  }

  findPartnerPayment(partnerPaymentId: string): Promise<LsPartnerPaymentEntity | null> {
    return this.dataSource
      .getRepository(LsPartnerPaymentEntity)
      .findOneBy({ id: partnerPaymentId });
  }

  findLoadPayment(tenantId: string, paymentId: string): Promise<LoadPaymentEntity | null> {
    return this.dataSource.getRepository(LoadPaymentEntity).findOneBy({ id: paymentId, tenantId });
  }

  findLoadCharge(tenantId: string, chargeId: string): Promise<LoadChargeEntity | null> {
    return this.dataSource.getRepository(LoadChargeEntity).findOneBy({ id: chargeId, tenantId });
  }

  async findNewTrip(tenantId: string, loadId: string): Promise<NewTripNotice | null> {
    const load = await this.dataSource.getRepository(LoadEntity).findOne({
      where: { id: loadId, tenantId },
      relations: {
        driver: true,
        loadingPoint: true,
        requisition: { loadingPoint: true, customerDeliveryPoint: true, customer: true },
        posting: { pickupLoadingPoint: true },
      },
    });
    if (!load) return null;
    return {
      load,
      driverPhone: load.driverNumber || load.driver?.phoneNumber || null,
      driverName: load.driverName || load.driver?.fullName || null,
      trip: newTripDetailsOf(load),
    };
  }

  async driverHasApp(phone: string): Promise<boolean> {
    const drivers = await this.dataSource
      .getRepository(DriverEntity)
      .find({ where: { phoneNumber: In(storedPhoneVariantsOf(phone)) }, select: { id: true } });
    if (drivers.length === 0) return false;
    return this.dataSource.getRepository(DriverSessionEntity).exists({
      where: {
        driverId: In(drivers.map((driver) => driver.id)),
        fcmToken: Not(IsNull()),
        revokedAt: IsNull(),
        expiresAt: MoreThanOrEqual(new Date()),
      },
    });
  }

  hasSent(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
    since?: Date,
  ): Promise<boolean> {
    return this.dataSource.getRepository(MessageLogEntity).exists({
      where: {
        loadId,
        templateKey,
        recipientRefId,
        channel: 'whatsapp',
        status: Not('suppressed'),
        ...(since ? { createdAt: MoreThanOrEqual(since) } : {}),
      },
    });
  }

  async listAwaitedOriginalPods(): Promise<AwaitedOriginalPod[]> {
    const rows = await this.dataSource.getRepository(LsOriginalPodEntity).find({
      where: { status: In([...ORIGINAL_POD_CHASED_STATUSES]) },
      select: { tenantId: true, loadId: true, deliveredOn: true },
    });
    return rows.map((row) => ({
      tenantId: row.tenantId,
      loadId: row.loadId,
      deliveredOn: row.deliveredOn,
    }));
  }

  partnerRepliedSince(loadId: string, partnerId: string, since: Date): Promise<boolean> {
    return this.dataSource.getRepository(WhatsappInboundEntity).exists({
      where: { loadId, recipientRefId: partnerId, receivedAt: MoreThanOrEqual(since) },
    });
  }

  async liveBidSummary(tenantId: string, loadId: string): Promise<LiveBidSummary> {
    const bids = await this.dataSource.getRepository(LoadBidEntity).find({
      where: { tenantId, loadId, status: LIVE_BID_STATUS },
      select: { id: true, rate: true },
    });
    const rates = bids.map((bid) => Number(bid.rate)).filter((rate) => Number.isFinite(rate));
    return { count: bids.length, bestRate: rates.length ? String(Math.min(...rates)) : null };
  }

  async lastSentAt(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<Date | null> {
    const row = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: {
        loadId,
        templateKey,
        recipientRefId,
        channel: 'whatsapp',
        status: Not('suppressed'),
      },
      order: { createdAt: 'DESC' },
      select: { id: true, createdAt: true },
    });
    return row?.createdAt ?? null;
  }

  async hasLoadingSlip(tenantId: string, loadId: string): Promise<boolean> {
    return this.dataSource.getRepository(LoadDocumentEntity).exists({
      where: { tenantId, loadId, docType: 'loading_slip', supersededAt: IsNull() },
    });
  }

  async missingDispatchItems(tenantId: string, load: LoadEntity): Promise<string[]> {
    // DL photos filed on the load, else on the named driver's app account (LoadService does the same).
    const [filed, onAccount] = await Promise.all([
      this.dataSource.getRepository(LoadDocumentEntity).find({
        where: {
          tenantId,
          loadId: load.id,
          docType: In(['driver_licence_front', 'driver_licence_back']),
          supersededAt: IsNull(),
        },
        select: { id: true, docType: true },
      }),
      load.driverId
        ? this.dataSource.getRepository(DriverDocumentEntity).find({
            where: {
              driverId: load.driverId,
              documentType: In(['driving_license_front', 'driving_license_back']),
              deletedAt: IsNull(),
            },
            select: { id: true, documentType: true },
          })
        : Promise.resolve([]),
    ]);
    const has = (loadType: string, driverType: string) =>
      filed.some((doc) => doc.docType === loadType) ||
      onAccount.some((doc) => doc.documentType === driverType);
    return [
      !load.vehicleNumber && DISPATCH_ITEM_LABELS.truck,
      !load.driverName && DISPATCH_ITEM_LABELS.driverName,
      !load.driverNumber && DISPATCH_ITEM_LABELS.driverMobile,
      !has('driver_licence_front', 'driving_license_front') && DISPATCH_ITEM_LABELS.dlFront,
      !has('driver_licence_back', 'driving_license_back') && DISPATCH_ITEM_LABELS.dlBack,
    ].filter((item): item is (typeof DISPATCH_ITEM_LABELS)[keyof typeof DISPATCH_ITEM_LABELS] =>
      Boolean(item),
    );
  }

  async sentVariables(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.dataSource.getRepository(MessageLogEntity).find({
      where: {
        loadId,
        templateKey,
        recipientRefId,
        channel: 'whatsapp',
        status: Not('suppressed'),
      },
      select: { id: true, variables: true },
    });
    return rows.map((row) => row.variables ?? {});
  }

  async lastSent(
    loadId: string,
    templateKey: TemplateKey,
    recipientRefId: string,
  ): Promise<LastSent | null> {
    const row = await this.dataSource.getRepository(MessageLogEntity).findOne({
      where: {
        loadId,
        templateKey,
        recipientRefId,
        channel: 'whatsapp',
        status: Not('suppressed'),
      },
      order: { createdAt: 'DESC' },
      select: { id: true, createdAt: true, variables: true },
    });
    return row ? { createdAt: row.createdAt, variables: row.variables } : null;
  }

  async listTransporterBidders(tenantId: string, loadId: string): Promise<NoticeContact[]> {
    const bids = await this.dataSource.getRepository(LoadBidEntity).find({
      where: { tenantId, loadId, source: 'transporter' },
      select: { id: true, transporterId: true },
    });
    const ids = [...new Set(bids.map((bid) => bid.transporterId).filter(Boolean))] as string[];
    if (ids.length === 0) return [];
    const transporters = await this.dataSource
      .getRepository(TransporterEntity)
      .find({ where: { tenantId, id: In(ids) } });
    return transporters.map((transporter) => ({
      id: transporter.id,
      name: transporter.name,
      phone: transporter.phone,
    }));
  }

  listReceivedBids(tenantId: string, loadId: string): Promise<LoadBidEntity[]> {
    return this.dataSource
      .getRepository(LoadBidEntity)
      .find({ where: { tenantId, loadId, status: 'received' } });
  }

  async listTransporterRequirementRecipients(
    tenantId: string,
    loadId: string,
  ): Promise<NoticeContact[]> {
    const load = await this.dataSource
      .getRepository(LoadEntity)
      .findOne({ where: { tenantId, id: loadId }, select: { id: true, postingId: true } });
    const recipients = load?.postingId
      ? await this.dataSource.getRepository(LoadRecipientEntity).find({
          where: { tenantId, postingId: load.postingId, transporterId: Not(IsNull()) },
          select: { id: true, transporterId: true },
        })
      : [];
    const bidders = await this.listTransporterBidders(tenantId, loadId);
    const ids = [
      ...new Set([
        ...recipients.map((recipient) => recipient.transporterId as string),
        ...bidders.map((bidder) => bidder.id),
      ]),
    ];
    if (ids.length === 0) return [];
    const transporters = await this.dataSource
      .getRepository(TransporterEntity)
      .find({ where: { tenantId, id: In(ids) } });
    return transporters.map((transporter) => ({
      id: transporter.id,
      name: transporter.name,
      phone: transporter.phone,
    }));
  }

  async listPartnerRequirementRecipients(loadId: string): Promise<NoticeContact[]> {
    const sourcing = await this.dataSource
      .getRepository(LsSourcingEntity)
      .findOne({ where: { loadId }, select: { id: true } });
    const recipients = sourcing
      ? await this.dataSource
          .getRepository(LsRequirementRecipientEntity)
          .find({ where: { sourcingId: sourcing.id }, select: { id: true, partnerId: true } })
      : [];
    const bidders = await this.listPartnerBidders(loadId);
    const ids = [
      ...new Set([
        ...recipients.map((recipient) => recipient.partnerId),
        ...bidders.map((bidder) => bidder.id),
      ]),
    ];
    if (ids.length === 0) return [];
    const partners = await this.dataSource
      .getRepository(LsPartnerEntity)
      .find({ where: { id: In(ids) } });
    return partners.map((partner) => ({
      id: partner.id,
      name: partner.name,
      phone: partner.phone,
    }));
  }

  async listPartnerBidders(loadId: string): Promise<PartnerBidderContact[]> {
    const sourcing = await this.dataSource
      .getRepository(LsSourcingEntity)
      .findOne({ where: { loadId }, select: { id: true } });
    if (!sourcing) return [];
    const bids = await this.dataSource.getRepository(LsPartnerBidEntity).find({
      where: { sourcingId: sourcing.id },
      select: { id: true, partnerId: true, vehicleNumber: true },
      order: { createdAt: 'DESC' },
    });
    // Newest bid first: each partner's latest truck number wins.
    const vehicleByPartner = new Map<string, string | null>();
    for (const bid of bids) {
      if (!vehicleByPartner.get(bid.partnerId)) {
        vehicleByPartner.set(bid.partnerId, bid.vehicleNumber);
      }
    }
    const ids = [...vehicleByPartner.keys()];
    if (ids.length === 0) return [];
    const partners = await this.dataSource
      .getRepository(LsPartnerEntity)
      .find({ where: { id: In(ids) } });
    return partners.map((partner) => ({
      id: partner.id,
      name: partner.name,
      phone: partner.phone,
      vehicleNumber: vehicleByPartner.get(partner.id) ?? null,
    }));
  }
}
