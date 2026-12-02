import { EntityManager } from 'typeorm';
import { ConflictError, NotFoundError, rethrow, ValidationError } from '../../../shared/errors';
import { TruckTypeEntity } from './entities/truck-type.entity';
import { TruckTypeRepository } from './truck-type.repository';
import { TruckTypeCatalogRepository } from '../truck-type-catalog/truck-type-catalog.repository';
import {
  findPickerRow,
  pickerTruckTypeName,
  TruckTypePick,
} from '../vehicle/truck-type-picker.constants';
import { AXLE_TYPE_WHEEL_COUNTS } from '../vehicle/vehicle.type';
import { BodyTruckPick, rowsForTruckPick } from '../transporter/transporter-truck.constants';
import {
  AddTruckTypesFromCatalogInput,
  CreateTruckTypeInput,
  TruckTypeWithVehicleCount,
} from './truck-type.interface';

export class TruckTypeService {
  constructor(
    private readonly truckTypeRepository: TruckTypeRepository,
    private readonly truckTypeCatalogRepository: TruckTypeCatalogRepository,
  ) {}

  /**
   * Backs the "Add truck type" modal: org_admin picks names off the global catalog and they land
   * as this tenant's own TruckTypeEntity rows (same rows POST /truck-types creates, just several
   * at once from a fixed set instead of one free-text name). Names not in the catalog are rejected
   * — a fully custom name still goes through createTruckType below, not this endpoint.
   */
  async addFromCatalog(
    tenantId: string,
    actorId: string,
    input: AddTruckTypesFromCatalogInput,
  ): Promise<TruckTypeWithVehicleCount[]> {
    try {
      const names = [...new Set(input.names.map((name) => name.trim()))];
      const catalog = await this.truckTypeCatalogRepository.list();
      const catalogNames = new Set(catalog.map((entry) => entry.name));

      const unknown = names.filter((name) => !catalogNames.has(name));
      if (unknown.length > 0) {
        throw new ValidationError(`Not in the truck type catalog: ${unknown.join(', ')}`);
      }

      await this.truckTypeRepository.seedMissing(tenantId, names, actorId);
      return await this.truckTypeRepository.list(tenantId);
    } catch (error) {
      rethrow(error, 'Failed to add truck types from catalog');
    }
  }

  async listTruckTypes(tenantId: string): Promise<TruckTypeWithVehicleCount[]> {
    try {
      return await this.truckTypeRepository.list(tenantId);
    } catch (error) {
      rethrow(error, 'Failed to list truck types');
    }
  }

  async createTruckType(
    tenantId: string,
    actorId: string,
    input: CreateTruckTypeInput,
  ): Promise<TruckTypeEntity> {
    try {
      const name = input.name.trim();

      const existing = await this.truckTypeRepository.findByName(tenantId, name);
      if (existing) {
        throw new ConflictError(`A truck type named "${name}" already exists`);
      }

      return await this.truckTypeRepository.create({
        tenantId,
        name,
        bodyType: input.bodyType,
        wheelConfiguration: input.wheelConfiguration,
        capacityTons: String(input.capacityTons),
        deckVolumeCubicMeters: String(input.deckVolumeCubicMeters),
        createdBy: actorId,
      });
    } catch (error) {
      rethrow(error, 'Failed to create truck type');
    }
  }

  /**
   * The truck-type picker (body → tyres/axle → tonnes → feet) — get-or-create against
   * TRUCK_TYPE_PICKER_ROWS, the client's truck-type list. Backs the Add Truck drawer, load posting
   * and POST /truck-types/resolve (Market Fleet). Matched on the generated name, which is unique
   * per tenant, so the same pick always lands on one row. Takes the onboarding transaction.
   */
  async findOrCreateFromPicker(
    tenantId: string,
    actorId: string,
    pick: TruckTypePick,
    manager?: EntityManager,
  ): Promise<TruckTypeEntity> {
    try {
      const row = findPickerRow(pick);
      if (!row) throw new ValidationError('Not a truck type the picker offers');

      const name = pickerTruckTypeName(row, pick.bodyLengthFt);
      const existing = await this.truckTypeRepository.findByName(tenantId, name, manager);
      if (existing) return existing;

      return await this.truckTypeRepository.create(
        {
          tenantId,
          name,
          bodyType: row.family,
          wheelConfiguration:
            typeof row.wheel === 'number' ? row.wheel : AXLE_TYPE_WHEEL_COUNTS[row.wheel],
          capacityTons: String(row.capacityTons),
          createdBy: actorId,
        },
        manager,
      );
    } catch (error) {
      rethrow(error, 'Failed to resolve truck type from picker');
    }
  }

  /**
   * A pick without tyres (body · tonnes · feet, as Post a Load and Market Fleet offer) — get-or-
   * create every truck type it stands for. Usually one; Open 35 T 30 ft (16 or 18 tyre) and
   * Single axle 9.5 T 32 ft (two heights) give two, the first being the one to use.
   */
  async findOrCreateFromBodyPick(
    tenantId: string,
    actorId: string,
    pick: BodyTruckPick,
    manager?: EntityManager,
  ): Promise<TruckTypeEntity[]> {
    const rows = rowsForTruckPick(pick);
    if (!rows.length) throw new ValidationError('Not a truck type we offer');
    const types: TruckTypeEntity[] = [];
    for (const row of rows) {
      types.push(
        await this.findOrCreateFromPicker(
          tenantId,
          actorId,
          {
            body: row.body,
            wheel: row.wheel,
            capacityTons: row.capacityTons,
            bodyLengthFt: pick.bodyLengthFt,
          },
          manager,
        ),
      );
    }
    return types;
  }

  /** Suggests a smaller-capacity truck type of the same body type that would still fit the given
   *  cargo weight — backs the fit engine's "a smaller vehicle would do this job" verdict
   *  (loads/utils/fit-engine.ts). Market sourcing only; own-fleet has no catalog to suggest from. */
  async findSmallerFit(
    tenantId: string,
    bodyType: TruckTypeEntity['bodyType'],
    cargoTonnes: string,
    currentCapacityTons: string,
  ): Promise<TruckTypeEntity | null> {
    try {
      return await this.truckTypeRepository.findSmallerFit(
        tenantId,
        bodyType,
        cargoTonnes,
        currentCapacityTons,
      );
    } catch (error) {
      rethrow(error, 'Failed to look up a smaller-fit truck type');
    }
  }

  async deleteTruckType(tenantId: string, actorId: string, truckTypeId: string): Promise<void> {
    try {
      const truckType = await this.assertTruckTypeExists(tenantId, truckTypeId);

      const inUse = await this.truckTypeRepository.countVehicles(tenantId, truckTypeId);
      if (inUse > 0) {
        throw new ConflictError(
          `Cannot delete truck type "${truckType.name}" — ${inUse} vehicle(s) still use it`,
        );
      }

      await this.truckTypeRepository.softDelete(tenantId, truckTypeId, actorId);
    } catch (error) {
      rethrow(error, 'Failed to delete truck type');
    }
  }

  /** Shared by vehicle.service.ts to validate a `truckTypeId` before create/update. */
  async assertTruckTypeExists(tenantId: string, truckTypeId: string): Promise<TruckTypeEntity> {
    try {
      const truckType = await this.truckTypeRepository.findById(tenantId, truckTypeId);
      if (!truckType) throw new NotFoundError(`Truck type ${truckTypeId} not found`);
      return truckType;
    } catch (error) {
      rethrow(error, 'Failed to verify truck type exists');
    }
  }
}
