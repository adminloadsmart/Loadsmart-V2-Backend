import { ConflictError, NotFoundError } from '../../shared/errors';
import { isLoadsmartLoad } from '../loads/utils/load-stages';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/audit.types';
import { LoadActivityService } from '../loads/activity/load-activity.service';
import { LoadEntity } from '../loads/entities/load.entity';
import { LsSourcingEntity } from './entities/ls-sourcing.entity';
import { LoadsmartRepository } from './loadsmart.repository';
import { tripAmount } from './loadsmart-rules';
import { DEFAULT_TDS_PERCENT } from './loadsmart.types';
import { tdsPercentFor, tdsReasonFor } from './ls-charge-rules';
import { SourcingRef } from './loadsmart.interface';
import { LoadPartyNotifier } from '../loads/utils/load-party-notifier.interface';

/** What the Loadsmart services share: the repository, the load's timeline and the audit log. */
export abstract class LsServiceBase {
  constructor(
    protected readonly repository: LoadsmartRepository,
    protected readonly loadActivityService: LoadActivityService,
    protected readonly auditService: AuditService,
    protected readonly now: () => Date = () => new Date(),
  ) {}

  /** Tells the partner on WhatsApp about payments and the original POD (modules/messaging). */
  protected notifyParties?: LoadPartyNotifier;

  setPartyNotifier(notifier: LoadPartyNotifier): void {
    this.notifyParties = notifier;
  }

  protected async assertSourcing(id: string): Promise<LsSourcingEntity> {
    const sourcing = await this.repository.findSourcing(id);
    if (!sourcing) throw new NotFoundError(`Loadsmart sourcing ${id} not found`);
    return sourcing;
  }

  /** The sourcing of a load Loadsmart won — what every after-acceptance console action needs. */
  /** `tenantId` scopes it to one shipper — the shipper's own routes pass it. */
  protected async assertWonLoad(loadId: string, tenantId?: string): Promise<LsSourcingEntity> {
    const sourcing = await this.repository.findSourcingByLoad(loadId);
    if (
      !sourcing ||
      sourcing.status !== 'won' ||
      !isLoadsmartLoad(sourcing.load) ||
      (tenantId !== undefined && sourcing.tenantId !== tenantId)
    ) {
      throw new NotFoundError(`Loadsmart load ${loadId} not found`);
    }
    return sourcing;
  }

  /** One Loadsmart step on the shipper's load timeline and the audit log. */
  protected async step(
    sourcing: SourcingRef,
    actorId: string | null,
    step: string,
    auditAction: AuditAction,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.loadActivityService.record(
      sourcing.tenantId,
      sourcing.loadId,
      actorId,
      'LOADSMART_STEP',
      null,
      step,
      metadata,
    );
    await this.auditService.log({
      tenantId: sourcing.tenantId,
      userId: actorId,
      action: auditAction,
      resourceType: 'ls_sourcing',
      newData: { id: sourcing.id, loadId: sourcing.loadId, step, ...metadata },
    });
  }

  /** A rate kept in the load's basis as the trip total brokers and Placement work in. */
  protected tripRateOf(
    rate: string | null,
    load: Pick<LoadEntity, 'freightType' | 'plannedCapacityTonnes'>,
  ): number | null {
    if (rate === null) return null;
    return tripAmount(Number(rate), load.freightType, Number(load.plannedCapacityTonnes));
  }

  /** The partner's trip amount — their rate in the load's freight basis. */
  protected partnerTrip(sourcing: LsSourcingEntity, load: LoadEntity): number {
    if (!sourcing.partnerRate) throw new ConflictError('No partner rate on this load');
    return tripAmount(
      Number(sourcing.partnerRate),
      load.freightType,
      Number(load.plannedCapacityTonnes),
    );
  }

  /** TDS on the carrier's payments (194C — ls-charge-rules tdsPercentFor), worked out from the
   *  partner's broker PAN; a partner with no broker keeps the rate on its master. */
  protected async carrierTdsPercent(partnerId: string | null): Promise<number> {
    return (await this.carrierTds(partnerId)).percent;
  }

  /** The rate and why. */
  protected async carrierTds(
    partnerId: string | null,
  ): Promise<{ percent: number; reason: string }> {
    const partner = partnerId ? await this.repository.findPartnerWithBroker(partnerId) : null;
    if (!partner) return { percent: DEFAULT_TDS_PERCENT, reason: 'Default rate' };
    if (!partner.broker) {
      return partner.tdsDeclarationOnFile
        ? { percent: 0, reason: 'Declaration on file' }
        : { percent: Number(partner.tdsPercent), reason: 'Rate on the carrier master' };
    }
    const facts = {
      declarationOnFile: partner.tdsDeclarationOnFile,
      panNumber: partner.broker.panNumber,
      aadhaarLinkedToPan: partner.broker.aadhaarLinkedToPan,
    };
    return { percent: tdsPercentFor(facts), reason: tdsReasonFor(facts) };
  }
}
