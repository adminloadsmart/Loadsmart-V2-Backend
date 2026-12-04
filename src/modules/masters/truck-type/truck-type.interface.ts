import type { BodyTruckPick } from '../transporter/transporter-truck.constants';
import { TruckTypeEntity } from './entities/truck-type.entity';
import { TruckBodyType } from './truck-type.types';
import { TruckTypePick } from '../vehicle/truck-type-picker.constants';

export interface CreateTruckTypeInput {
  name: string;
  bodyType: TruckBodyType;
  wheelConfiguration: number;
  capacityTons: number;
  deckVolumeCubicMeters: number;
}

export interface CreateTruckTypeData {
  tenantId: string;
  name: string;
  bodyType?: TruckBodyType | null;
  wheelConfiguration?: number | null;
  capacityTons?: string | null;
  deckVolumeCubicMeters?: string | null;
  createdBy: string | null;
}

/** The list view — each row plus how many vehicles currently reference it (truck-type.service.ts's delete guard). The `vehicles` relation itself is dropped; only the count is exposed. */
export type TruckTypeWithVehicleCount = Omit<TruckTypeEntity, 'vehicles' | 'setLabel'> & {
  vehicleCount: number;
};

/** "Add truck type" modal: org_admin picks names off the global catalog to add to their own list. */
export interface AddTruckTypesFromCatalogInput {
  names: string[];
}

/** Market Fleet's picker (body → tyres/axle → tonnes → feet) — resolves straight to a usable
 *  truckTypeId, get-or-create against the tenant's own list (TruckTypeService.findOrCreateFromPicker). */
/** With `wheel`: the Add Truck picker's exact pick. Without: body · tonnes · feet. */
export type ResolveTruckTypeInput = TruckTypePick | BodyTruckPick;

/* Route parameter shapes, used to type `Request<P>` in the controller. */

export type TruckTypeParams = { truckTypeId: string };
