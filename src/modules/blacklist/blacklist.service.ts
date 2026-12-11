import { QueryFailedError } from 'typeorm';
import {
  AlreadyBlacklistedError,
  ConflictError,
  NotFoundError,
  OpenLoadsError,
  rethrow,
  ValidationError,
} from '../../shared/errors';
import { humanizeStatus } from '../../shared/utils/humanize';
import { AuditService } from '../audit/audit.service';
import type { LoadEntity } from '../loads/entities/load.entity';
import type { VehicleRegistryClient } from '../loads/utils/load-verification.interface';
import { organizationDisplayName } from '../organization/organization.constants';
import type { OrganizationStatus } from '../organization/entities/organization.entity';
import type { BrokerStatus } from '../brokers/broker.types';
import type { BrokerDriverStatus } from '../brokers/broker-driver.entity';
import type { SettingsReader } from '../settings/settings.types';
import { rcOwnerOf } from './blacklist-guard';
import {
  blacklistKeys,
  formatTruckNumber,
  isTruckNumber,
  normaliseDl,
  normalisePhone,
  normaliseTruck,
  panOfGstin,
} from './blacklist.normalize';
import { BlacklistRepository } from './blacklist.repository';
import {
  BlacklistCandidate,
  BlacklistCandidateType,
  BlacklistEntryView,
  BlacklistIdentifiers,
  BlacklistOpenLoad,
  BlacklistPartyType,
} from './blacklist.types';
import { BlacklistEntryEntity } from './entities/blacklist-entry.entity';

export interface CreateBlacklistInput {
  partyType: BlacklistPartyType;
  partyId?: string | null;
  truckNumber?: string | null;
  reasonCode: string;
  reason: string;
}

/** A party before its open loads are worked out. */
interface Party {
  candidate: Omit<BlacklistCandidate, 'openLoads'>;
  partyKey: string;
  /** Its status today (shipper, broker), or each of its driver rows' by row id. */
  status: string | null;
  driverStatuses?: Record<string, string>;
}

type PlacedBrokers = Awaited<ReturnType<BlacklistRepository['placedBrokers']>>;

interface OpenLoads {
  loads: LoadEntity[];
  brokers: PlacedBrokers;
}

const isUniqueViolation = (error: unknown) =>
  error instanceof QueryFailedError &&
  (error.driverError as { code?: string } | undefined)?.code === '23505';

const clip = (value: string, length: number) => value.slice(0, length);

const detailOf = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');

const normalisedPhones = (phones: (string | null | undefined)[]) => [
  ...new Set(phones.flatMap((phone) => normalisePhone(phone ?? '') ?? [])),
];

function companyIdentifiers(
  gstin: string | undefined,
  pan: string | null | undefined,
  phones: (string | null | undefined)[],
): BlacklistIdentifiers {
  const derived = pan || (gstin ? panOfGstin(gstin) : null);
  return {
    ...(gstin ? { gstin } : {}),
    ...(derived ? { pan: derived } : {}),
    phones: normalisedPhones(phones),
  };
}

function routeOf(load: LoadEntity): string {
  const from = load.posting?.pickupAddress?.city ?? load.requisition?.loadingPoint?.city;
  const to = load.posting?.dropAddress?.city ?? load.requisition?.customerDeliveryPoint?.city;
  return `${from ?? '—'} → ${to ?? '—'}`;
}

const stageOf = (load: LoadEntity) => {
  const text = humanizeStatus(load.status);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Whether the party is the shipper, the placed broker, the driver or the truck on this load. */
function isOnLoad(party: Party, load: LoadEntity, brokers: PlacedBrokers): boolean {
  const { partyType, id, identifiers } = party.candidate;
  switch (partyType) {
    case 'shipper':
      return load.tenantId === id;
    case 'broker':
      return brokers.get(load.id)?.brokerId === id;
    case 'driver': {
      const licences = [load.driverLicenceNumber, load.driver?.licenseNumber];
      const phones = normalisedPhones([load.driverNumber, load.driver?.phoneNumber]);
      return (
        licences.some((dl) => !!dl && normaliseDl(dl) === party.partyKey) ||
        phones.some((phone) => identifiers.phones.includes(phone))
      );
    }
    case 'truck':
      return [load.vehicleNumber, load.vehicle?.registrationNumber].some(
        (plate) => !!plate && normaliseTruck(plate) === party.partyKey,
      );
  }
}

const openLoadsOf = (party: Party, open: OpenLoads): BlacklistOpenLoad[] =>
  open.loads
    .filter((load) => isOnLoad(party, load, open.brokers))
    .map((load) => ({ ref: load.code, route: routeOf(load), stage: stageOf(load) }));

/** Super Admin → Blacklist. */
export class BlacklistService {
  constructor(
    private readonly repository: BlacklistRepository,
    private readonly settings: SettingsReader,
    private readonly auditService: AuditService,
    private readonly vehicleRegistry: VehicleRegistryClient,
  ) {}

  async list() {
    try {
      const entries = await this.repository.listEntries();
      const names = await this.namesFor(entries);
      const items = entries.map((entry) => this.toView(entry, names));
      const live = items.filter((item) => item.status === 'blacklisted');
      const of = (type: BlacklistPartyType) => live.filter((i) => i.partyType === type).length;
      return {
        items,
        counts: {
          all: live.length,
          shipper: of('shipper'),
          broker: of('broker'),
          driver: of('driver'),
          truck: of('truck'),
          lifted: items.length - live.length,
        },
      };
    } catch (error) {
      rethrow(error, 'Failed to list the blacklist');
    }
  }

  async reasonCodes(): Promise<string[]> {
    try {
      return (await this.settings.current()).values.blacklistReasonCodes ?? [];
    } catch (error) {
      rethrow(error, 'Failed to read the blacklisting reasons');
    }
  }

  async candidates(type: BlacklistCandidateType): Promise<BlacklistCandidate[]> {
    try {
      const [parties, live, open] = await Promise.all([
        this.parties(type),
        this.repository.liveKeys(type),
        this.openLoads(),
      ]);
      return parties
        .filter((party) => !live.has(party.partyKey) && party.status !== 'blacklisted')
        .map((party) => ({ ...party.candidate, openLoads: openLoadsOf(party, open) }));
    } catch (error) {
      rethrow(error, 'Failed to list who can be blacklisted');
    }
  }

  async truck(number: string): Promise<BlacklistCandidate> {
    try {
      const party = this.truckParty(number);
      const open = await this.openLoads();
      const openLoads = openLoadsOf(party, open);
      const [first] = open.loads.filter((load) => isOnLoad(party, load, open.brokers));
      const broker = first ? open.brokers.get(first.id)?.name : null;
      return {
        ...party.candidate,
        detail: first
          ? `On ${first.code}${broker ? ` with ${broker}` : ''}`
          : party.candidate.detail,
        openLoads,
      };
    } catch (error) {
      rethrow(error, 'Failed to check the truck');
    }
  }

  async create(actorId: string, input: CreateBlacklistInput): Promise<BlacklistEntryView> {
    try {
      const party = await this.partyFor(input);
      const live = await this.repository.liveKeys(input.partyType);
      if (live.has(party.partyKey)) throw new AlreadyBlacklistedError();
      const openLoads = openLoadsOf(party, await this.openLoads());
      if (openLoads.length) {
        const plural = openLoads.length === 1 ? '' : 's';
        throw new OpenLoadsError(
          `On ${openLoads.length} open load${plural}. Try again once they close.`,
          { openLoads },
        );
      }
      if (!(await this.reasonCodes()).includes(input.reasonCode)) {
        throw new ValidationError('Pick a reason from Settings → Reason Codes → Blacklisting');
      }

      const { id, partyType, name, detail, identifiers } = party.candidate;
      const rcOwnerName =
        partyType === 'truck' ? await rcOwnerOf(this.vehicleRegistry, party.partyKey) : null;
      let withdrawnBids = 0;
      let entryId: string;
      try {
        entryId = await this.repository.transaction(async (manager) => {
          const created = await this.repository.createEntry(
            manager,
            {
              partyType,
              partyId: partyType === 'truck' ? null : id,
              partyKey: party.partyKey,
              name: clip(name, 200),
              detail: clip(partyType === 'truck' ? 'Truck · added by Super Admin' : detail, 300),
              reasonCode: input.reasonCode,
              reason: input.reason,
              prevStatus: party.status,
              prevDriverStatuses: party.driverStatuses ?? null,
              rcOwnerName,
              blacklistedBy: actorId,
            },
            blacklistKeys(identifiers),
          );
          if (partyType === 'shipper') {
            await this.repository.setShipperStatus(manager, id, 'blacklisted');
          }
          if (partyType === 'broker') {
            await this.repository.setBrokerStatus(manager, id, 'blacklisted');
            withdrawnBids = await this.repository.withdrawBrokerBids(manager, id);
          }
          for (const rowId of Object.keys(party.driverStatuses ?? {})) {
            await this.repository.setDriverStatus(manager, rowId, 'blacklisted');
          }
          return created;
        });
      } catch (error) {
        // Two Super Admins at once: the live-party unique index lets one through.
        if (isUniqueViolation(error)) throw new AlreadyBlacklistedError();
        throw error;
      }

      await this.auditService.log({
        tenantId: partyType === 'shipper' ? id : null,
        userId: actorId,
        action: 'BLACKLIST_ADDED',
        resourceType: 'blacklist_entry',
        newData: {
          id: entryId,
          partyType,
          name,
          reasonCode: input.reasonCode,
          reason: input.reason,
          withdrawnBids,
        },
      });
      return await this.entry(entryId);
    } catch (error) {
      rethrow(error, 'Failed to blacklist');
    }
  }

  async lift(actorId: string, entryId: string, reason: string): Promise<BlacklistEntryView> {
    try {
      const entry = await this.repository.findEntry(entryId);
      if (!entry) throw new NotFoundError('Blacklist entry not found');
      if (entry.status === 'lifted') throw new ConflictError('This blacklist is already lifted');

      await this.repository.transaction(async (manager) => {
        await this.repository.markLifted(manager, entryId, actorId, reason);
        const { partyType, partyId, prevStatus } = entry;
        if (partyType === 'shipper' && partyId && prevStatus) {
          await this.repository.setShipperStatus(
            manager,
            partyId,
            prevStatus as OrganizationStatus,
          );
        }
        if (partyType === 'broker' && partyId && prevStatus) {
          await this.repository.setBrokerStatus(manager, partyId, prevStatus as BrokerStatus);
        }
        for (const [rowId, status] of Object.entries(entry.prevDriverStatuses ?? {})) {
          await this.repository.setDriverStatus(manager, rowId, status as BrokerDriverStatus);
        }
      });

      await this.auditService.log({
        tenantId: entry.partyType === 'shipper' ? entry.partyId : null,
        userId: actorId,
        action: 'BLACKLIST_LIFTED',
        resourceType: 'blacklist_entry',
        newData: { id: entryId, partyType: entry.partyType, name: entry.name, reason },
      });
      return await this.entry(entryId);
    } catch (error) {
      rethrow(error, 'Failed to lift the blacklist');
    }
  }

  private async openLoads(): Promise<OpenLoads> {
    const loads = await this.repository.openLoads();
    return { loads, brokers: await this.repository.placedBrokers(loads.map((load) => load.id)) };
  }

  private async partyFor(input: CreateBlacklistInput): Promise<Party> {
    if (input.partyType === 'truck') return this.truckParty(input.truckNumber ?? '');
    const parties = await this.parties(input.partyType, input.partyId ?? undefined);
    const party = parties.find((p) => p.candidate.id === input.partyId);
    if (!party) throw new NotFoundError('That party was not found');
    return party;
  }

  private truckParty(number: string): Party {
    if (!isTruckNumber(number)) {
      throw new ValidationError('Enter a valid truck number, like PB 10 AB 1234');
    }
    const plate = normaliseTruck(number);
    const shown = formatTruckNumber(plate);
    return {
      candidate: {
        id: plate,
        partyType: 'truck',
        name: shown,
        detail: 'Truck',
        identifiers: { phones: [], vehicles: [shown] },
      },
      partyKey: plate,
      status: null,
    };
  }

  private async parties(type: BlacklistCandidateType, id?: string): Promise<Party[]> {
    if (type === 'shipper') return this.shipperParties(id);
    if (type === 'broker') return this.brokerParties(id);
    return this.driverParties();
  }

  private async shipperParties(id?: string): Promise<Party[]> {
    const orgs = await this.repository.shippers(id);
    const ids = orgs.map((org) => org.id);
    const [gstins, phones] = await Promise.all([
      this.repository.gstinsOfShippers(ids),
      this.repository.adminPhonesOfShippers(ids),
    ]);
    return orgs.map((org) => {
      const gstin = gstins.get(org.id);
      return {
        candidate: {
          id: org.id,
          partyType: 'shipper',
          name: organizationDisplayName(org),
          detail: detailOf(org.operationalCity ?? org.city, gstin),
          identifiers: companyIdentifiers(gstin, null, phones.get(org.id) ?? []),
        },
        partyKey: org.id,
        status: org.status,
      };
    });
  }

  private async brokerParties(id?: string): Promise<Party[]> {
    const brokers = await this.repository.brokers(id);
    const gstins = await this.repository.gstinsOfBrokers(brokers.map((broker) => broker.id));
    return brokers.map((broker) => ({
      candidate: {
        id: broker.id,
        partyType: 'broker',
        name: broker.truckerCompany,
        detail: detailOf(broker.base, broker.truckerName),
        identifiers: companyIdentifiers(gstins.get(broker.id), broker.panNumber, [broker.phone]),
      },
      partyKey: broker.id,
      status: broker.status,
    }));
  }

  /** One driver per licence, however many brokers have them on their list. */
  private async driverParties(): Promise<Party[]> {
    const rows = await this.repository.brokerDrivers();
    const byLicence = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = normaliseDl(row.licenceNumber);
      byLicence.set(key, [...(byLicence.get(key) ?? []), row]);
    }
    return [...byLicence.entries()].map(([dlNo, group]) => ({
      candidate: {
        id: group[0].id,
        partyType: 'driver',
        name: group[0].fullName,
        detail: detailOf(
          [...new Set(group.flatMap((row) => row.broker?.truckerCompany ?? []))].join(', '),
          dlNo,
        ),
        identifiers: { phones: normalisedPhones(group.map((row) => row.mobile)), dlNo },
      },
      partyKey: dlNo,
      status: group.some((row) => row.status === 'blacklisted') ? 'blacklisted' : null,
      driverStatuses: Object.fromEntries(group.map((row) => [row.id, row.status])),
    }));
  }

  private async entry(id: string): Promise<BlacklistEntryView> {
    const entry = await this.repository.findEntry(id);
    if (!entry) throw new NotFoundError('Blacklist entry not found');
    return this.toView(entry, await this.namesFor([entry]));
  }

  private namesFor(entries: BlacklistEntryEntity[]) {
    const ids = entries.flatMap((e) => [e.blacklistedBy, ...(e.liftedBy ? [e.liftedBy] : [])]);
    return this.repository.userNames([...new Set(ids)]);
  }

  private toView(entry: BlacklistEntryEntity, names: Map<string, string>): BlacklistEntryView {
    const rows = entry.identifiers ?? [];
    const values = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.value);
    const [gstin] = values('gstin');
    const [pan] = values('pan');
    const [dlNo] = values('dl');
    const vehicles = values('vehicle').map(formatTruckNumber);
    return {
      id: entry.id,
      partyType: entry.partyType,
      partyId: entry.partyId,
      name: entry.name,
      detail: entry.detail,
      identifiers: {
        ...(gstin ? { gstin } : {}),
        ...(pan ? { pan } : {}),
        phones: values('phone'),
        ...(dlNo ? { dlNo } : {}),
        ...(vehicles.length ? { vehicles } : {}),
      },
      reasonCode: entry.reasonCode,
      reason: entry.reason,
      status: entry.status,
      newOwner: rows.some((row) => row.tag === 'new_owner'),
      blacklistedBy: names.get(entry.blacklistedBy) ?? 'Super Admin',
      blacklistedAt: entry.blacklistedAt,
      ...(entry.status === 'lifted'
        ? {
            liftReason: entry.liftReason ?? '',
            liftedBy: (entry.liftedBy && names.get(entry.liftedBy)) || 'Super Admin',
            liftedAt: entry.liftedAt ?? undefined,
          }
        : {}),
      catches: (entry.catches ?? []).map((hit) => ({
        at: hit.at,
        where: hit.step,
        matchedOn: hit.matchedOn,
        value: hit.matchedOn === 'vehicle' ? formatTruckNumber(hit.value) : hit.value,
        note: hit.context.note ?? '',
      })),
    };
  }
}
