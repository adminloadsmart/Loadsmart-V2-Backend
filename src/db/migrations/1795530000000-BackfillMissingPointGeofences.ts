import { MigrationInterface, QueryRunner } from 'typeorm';
import { CustomerEntity } from '../../modules/customers/entities/customer.entity';
import { GeofenceEntity } from '../../modules/geofences/entities/geofence.entity';
import { FENCED_MASTER_STATUSES } from '../../shared/constants/location-source';

const join = (parts: Array<string | null>) => parts.filter(Boolean).join(', ');

interface LoadingPointRow {
  id: string;
  tenantId: string;
  title: string;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  pinCode: string | null;
  latitude: string;
  longitude: string;
  radiusM: number;
  status: string;
}

interface DeliveryPointRow {
  id: string;
  tenantId: string;
  location: string;
  addressLine1: string | null;
  areaLocality: string | null;
  city: string | null;
  state: string | null;
  pinCode: string | null;
  latitude: string;
  longitude: string;
  radiusM: number;
  customerName: string;
  customerStatus: string;
}

/**
 * Some loading / unloading points have a pin but no geofence, so arrival there was never
 * detected: ones typed on Post a load (saved without the masters' geofence syncs), and pending
 * points from before pending ones were fenced (FencePendingMasterPoints only switched on
 * geofences that already existed). This creates the missing ones, the same as the syncs would
 * (LoadingPointGeofenceSync / CustomerDeliveryPointGeofenceSync). From now on Post a load fences
 * its points itself (MasterPointGeofences).
 *
 * Reads name their columns rather than going through the entity classes: those carry columns
 * added by later migrations (e.g. loading_points.contacts), which don't exist yet when this runs.
 *
 * down() is a no-op: these are the geofences the points should always have had, and loads already
 * on the road may depend on them.
 */
export class BackfillMissingPointGeofences1795530000000 implements MigrationInterface {
  name = 'BackfillMissingPointGeofences1795530000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.backfillLoadingPoints(queryRunner);
    await this.backfillDeliveryPoints(queryRunner);
  }

  public async down(): Promise<void> {
    // Intentionally empty (see the class comment).
  }

  private async backfillLoadingPoints(queryRunner: QueryRunner): Promise<void> {
    const points: LoadingPointRow[] = await queryRunner.manager
      .createQueryBuilder()
      .select('lp.id', 'id')
      .addSelect('lp.tenant_id', 'tenantId')
      .addSelect('lp.title', 'title')
      .addSelect('lp.address_line_1', 'addressLine1')
      .addSelect('lp.city', 'city')
      .addSelect('lp.state', 'state')
      .addSelect('lp.pin_code', 'pinCode')
      .addSelect('lp.latitude', 'latitude')
      .addSelect('lp.longitude', 'longitude')
      .addSelect('lp.geofence_radius_m', 'radiusM')
      .addSelect('lp.status', 'status')
      .from('masters.loading_points', 'lp')
      // Joins take the entity class: a dotted string here reads as a relation path (alias.property).
      .leftJoin(GeofenceEntity, 'g', 'g.loading_point_id = lp.id AND g.deleted_at IS NULL')
      .where('lp.deleted_at IS NULL')
      .andWhere('lp.latitude IS NOT NULL AND lp.longitude IS NOT NULL')
      .andWhere('g.id IS NULL')
      .getRawMany();
    if (points.length === 0) return;

    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into(GeofenceEntity)
      .values(
        points.map((p) => ({
          tenantId: p.tenantId,
          name: p.title,
          type: 'loading_point' as const,
          address: join([p.addressLine1, p.city, p.state, p.pinCode]),
          latitude: p.latitude,
          longitude: p.longitude,
          shape: 'circle' as const,
          radiusM: p.radiusM,
          polygon: null,
          alertOnEnter: true,
          alertOnExit: true,
          dwellAlertMinutes: null,
          engineOnAlertMinutes: null,
          appliesToAllVehicles: true,
          loadingPointId: p.id,
          customerDeliveryPointId: null,
          isActive: FENCED_MASTER_STATUSES.includes(p.status),
          createdBy: null,
          updatedBy: null,
        })),
      )
      .execute();
  }

  private async backfillDeliveryPoints(queryRunner: QueryRunner): Promise<void> {
    const points: DeliveryPointRow[] = await queryRunner.manager
      .createQueryBuilder()
      .select('p.id', 'id')
      .addSelect('p.tenant_id', 'tenantId')
      .addSelect('p.location', 'location')
      .addSelect('p.address_line_1', 'addressLine1')
      .addSelect('p.area_locality', 'areaLocality')
      .addSelect('p.city', 'city')
      .addSelect('p.state', 'state')
      .addSelect('p.pin_code', 'pinCode')
      .addSelect('p.latitude', 'latitude')
      .addSelect('p.longitude', 'longitude')
      .addSelect('p.geofence_radius_m', 'radiusM')
      .addSelect('c.name', 'customerName')
      .addSelect('c.status', 'customerStatus')
      .from('customers.customer_delivery_points', 'p')
      .innerJoin(CustomerEntity, 'c', 'c.id = p.customer_id AND c.deleted_at IS NULL')
      .leftJoin(GeofenceEntity, 'g', 'g.customer_delivery_point_id = p.id AND g.deleted_at IS NULL')
      .where('p.deleted_at IS NULL')
      .andWhere('p.latitude IS NOT NULL AND p.longitude IS NOT NULL')
      .andWhere('g.id IS NULL')
      .getRawMany();
    if (points.length === 0) return;

    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into(GeofenceEntity)
      .values(
        points.map((p) => ({
          tenantId: p.tenantId,
          name: `${p.customerName} · ${p.city || p.location}`.slice(0, 150),
          type: 'unloading_point' as const,
          address: join([p.addressLine1, p.areaLocality, p.city, p.state, p.pinCode]) || p.location,
          latitude: p.latitude,
          longitude: p.longitude,
          shape: 'circle' as const,
          radiusM: p.radiusM,
          polygon: null,
          alertOnEnter: true,
          alertOnExit: true,
          dwellAlertMinutes: null,
          engineOnAlertMinutes: null,
          appliesToAllVehicles: true,
          loadingPointId: null,
          customerDeliveryPointId: p.id,
          isActive: FENCED_MASTER_STATUSES.includes(p.customerStatus),
          createdBy: null,
          updatedBy: null,
        })),
      )
      .execute();
  }
}
