import { UlipError } from '../../adapters/ulip.client';
import { BlacklistedError } from '../../shared/errors';
import type { VehicleRegistryClient } from '../loads/utils/load-verification.interface';
import { blacklistKeys } from './blacklist.normalize';
import { BlacklistRepository } from './blacklist.repository';
import {
  BLACKLIST_KIND_LABELS,
  BLACKLIST_KINDS,
  BlacklistChecks,
  BlacklistContext,
  BlacklistHit,
  BlacklistLookup,
  BlacklistPartyType,
} from './blacklist.types';
import { BlacklistIdentifierEntity } from './entities/blacklist-identifier.entity';

/** The RC owner VAHAN shows; null when it can't say. VAHAN being down never decides anything. */
export async function rcOwnerOf(
  registry: VehicleRegistryClient,
  vehicleNumber: string,
): Promise<string | null> {
  try {
    const result = await registry.lookupVehicle(vehicleNumber);
    return result.status === 'verified' ? (result.registeredName ?? null) : null;
  } catch (error) {
    if (error instanceof UlipError) return null;
    throw error;
  }
}

const ownerKey = (name: string) => name.replace(/[^a-z0-9]/gi, '').toUpperCase();

const hitOf = (match: BlacklistIdentifierEntity): BlacklistHit => ({
  entryId: match.entryId,
  partyType: match.partyType,
  reasonCode: match.entry!.reasonCode,
  matchedOn: match.kind,
  value: match.value,
});

/** The one match check every sign-up, posting, bid, truck and driver step calls. A match is by
 *  identity within the same party type — never by name. */
export class BlacklistGuard implements BlacklistChecks {
  constructor(
    private readonly repository: BlacklistRepository,
    private readonly vehicleRegistry: VehicleRegistryClient,
  ) {}

  async shipperLookup(tenantId: string): Promise<BlacklistLookup> {
    const [gstins, phones] = await Promise.all([
      this.repository.gstinsOfShippers([tenantId]),
      this.repository.adminPhonesOfShippers([tenantId]),
    ]);
    return { gstin: gstins.get(tenantId), phones: phones.get(tenantId) ?? [] };
  }

  async brokerLookup(brokerId: string | null, phone: string): Promise<BlacklistLookup> {
    if (!brokerId) return { phones: [phone] };
    const [[broker], gstins] = await Promise.all([
      this.repository.brokers(brokerId),
      this.repository.gstinsOfBrokers([brokerId]),
    ]);
    return {
      gstin: gstins.get(brokerId),
      pan: broker?.panNumber,
      phones: [phone, broker?.phone],
    };
  }

  async shipperMatches(tenantIds: string[]): Promise<Map<string, BlacklistHit>> {
    const [gstins, phones] = await Promise.all([
      this.repository.gstinsOfShippers(tenantIds),
      this.repository.adminPhonesOfShippers(tenantIds),
    ]);
    const keysOf = new Map(
      tenantIds.map((id) => [
        id,
        blacklistKeys({ gstin: gstins.get(id), phones: phones.get(id) ?? [] }),
      ]),
    );
    const rows = await this.repository.findMatches('shipper', [...keysOf.values()].flat());
    rows.sort((a, b) => BLACKLIST_KINDS.indexOf(a.kind) - BLACKLIST_KINDS.indexOf(b.kind));
    const matches = new Map<string, BlacklistHit>();
    for (const [id, keys] of keysOf) {
      const row = rows.find((r) => keys.some((k) => k.kind === r.kind && k.value === r.value));
      if (row) matches.set(id, hitOf(row));
    }
    return matches;
  }

  async find(partyType: BlacklistPartyType, lookup: BlacklistLookup): Promise<BlacklistHit | null> {
    const [first] = await this.matches(partyType, lookup);
    return first ? hitOf(first) : null;
  }

  async check(
    partyType: BlacklistPartyType,
    lookup: BlacklistLookup,
    context: BlacklistContext,
  ): Promise<BlacklistHit | null> {
    const matches = await this.matches(partyType, lookup);
    // One stop per entry, however many of its identifiers matched. Written outside the guarded
    // step's transaction: the refusal that follows must not roll the log back.
    const { step, ...rest } = context;
    for (const match of matches) {
      await this.repository.addCatch({
        entryId: match.entryId,
        step,
        matchedOn: match.kind,
        value: match.value,
        context: rest,
      });
      await this.tagIfSold(match);
    }
    return matches[0] ? hitOf(matches[0]) : null;
  }

  async assertClear(
    partyType: BlacklistPartyType,
    lookup: BlacklistLookup,
    context: BlacklistContext,
  ): Promise<void> {
    const hit = await this.check(partyType, lookup, context);
    if (!hit) return;
    const lead = hit.partyType === 'truck' ? 'This truck is blacklisted' : 'Blacklisted';
    throw new BlacklistedError(
      `${lead}: ${hit.reasonCode} (matched on ${BLACKLIST_KIND_LABELS[hit.matchedOn]})`,
      { reasonCode: hit.reasonCode, matchedOn: hit.matchedOn },
    );
  }

  /** One match per entry, strongest identifier first. */
  private async matches(
    partyType: BlacklistPartyType,
    lookup: BlacklistLookup,
  ): Promise<BlacklistIdentifierEntity[]> {
    const rows = await this.repository.findMatches(partyType, blacklistKeys(lookup));
    rows.sort((a, b) => BLACKLIST_KINDS.indexOf(a.kind) - BLACKLIST_KINDS.indexOf(b.kind));
    return rows.filter((row, i) => rows.findIndex((r) => r.entryId === row.entryId) === i);
  }

  /** A blacklisted truck now registered to someone else is tagged New owner and stays blocked
   *  until Super Admin lifts the entry. */
  private async tagIfSold(match: BlacklistIdentifierEntity): Promise<void> {
    const before = match.entry?.rcOwnerName;
    if (match.kind !== 'vehicle' || match.tag || !before) return;
    const now = await rcOwnerOf(this.vehicleRegistry, match.value);
    if (now && ownerKey(now) !== ownerKey(before)) {
      await this.repository.tagNewOwner(match.id);
    }
  }
}
