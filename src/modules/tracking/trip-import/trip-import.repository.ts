import { DataSource, EntityManager, IsNull, Not } from 'typeorm';
import { CustomerDeliveryPointEntity } from '../../customers/entities/customer-delivery-point.entity';
import { CustomerEntity } from '../../customers/entities/customer.entity';
import { LoadingPointEntity } from '../../masters/loading-point/entities/loading-point.entity';
import { TripImportMasterPlace, TripImportNewPlace } from './trip-import.types';

/** "  Tata  Steel " → "tata steel": names are matched case- and spacing-insensitively. */
export const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

const addressOf = (point: {
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  pinCode: string | null;
}) =>
  [point.addressLine1, point.city, [point.state, point.pinCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');

const coordinate = (value: string | null) => (value === null ? null : Number(value));

export interface TripImportCustomer {
  id: string;
  name: string;
}

/** The masters a trip import reads and writes: customers, loading points, delivery points. */
export class TripImportRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** The tenant's usable customers (not deleted or rejected), by normalized name. */
  async customersByName(tenantId: string): Promise<Map<string, TripImportCustomer>> {
    const customers = await this.dataSource.getRepository(CustomerEntity).find({
      select: { id: true, name: true },
      where: { tenantId, deletedAt: IsNull(), status: Not('rejected') },
    });
    return new Map(customers.map((customer) => [normalizeName(customer.name), customer]));
  }

  /** The tenant's usable loading points (not deleted or rejected), by normalized title. */
  async loadingPointsByTitle(tenantId: string): Promise<Map<string, TripImportMasterPlace>> {
    const points = await this.dataSource.getRepository(LoadingPointEntity).find({
      where: { tenantId, deletedAt: IsNull(), status: Not('rejected') },
    });
    return new Map(
      points.map((point) => [
        normalizeName(point.title),
        {
          kind: 'loading_point',
          match: 'master',
          id: point.id,
          name: point.title,
          address: addressOf(point) || point.title,
          city: point.city,
          lat: coordinate(point.latitude),
          lng: coordinate(point.longitude),
        },
      ]),
    );
  }

  /** One customer's delivery points, by normalized location name. */
  async deliveryPointsByName(
    tenantId: string,
    customerId: string,
  ): Promise<Map<string, TripImportMasterPlace>> {
    const points = await this.dataSource.getRepository(CustomerDeliveryPointEntity).find({
      where: { tenantId, customerId, deletedAt: IsNull() },
    });
    return new Map(
      points.map((point) => [
        normalizeName(point.location),
        {
          kind: 'customer_address',
          match: 'master',
          id: point.id,
          name: point.location,
          address: addressOf(point) || point.location,
          city: point.city,
          lat: coordinate(point.latitude),
          lng: coordinate(point.longitude),
        },
      ]),
    );
  }

  customerExists(tenantId: string, customerId: string): Promise<boolean> {
    return this.dataSource
      .getRepository(CustomerEntity)
      .exists({ where: { id: customerId, tenantId, deletedAt: IsNull() } });
  }

  loadingPointExists(tenantId: string, id: string): Promise<boolean> {
    return this.dataSource
      .getRepository(LoadingPointEntity)
      .exists({ where: { id, tenantId, deletedAt: IsNull() } });
  }

  deliveryPointExists(tenantId: string, customerId: string, id: string): Promise<boolean> {
    return this.dataSource
      .getRepository(CustomerDeliveryPointEntity)
      .exists({ where: { id, tenantId, customerId, deletedAt: IsNull() } });
  }

  /** A Google-found source (or customer-less destination) as an active loading point. Active at
   *  once, like a drop typed on Post a load, so the trip is never blocked on an approval. */
  async createLoadingPoint(
    tenantId: string,
    actorId: string,
    place: TripImportNewPlace,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<string> {
    const repo = manager.getRepository(LoadingPointEntity);
    const saved = await repo.save(
      repo.create({
        tenantId,
        title: place.name.slice(0, 150),
        addressLine1: place.address.slice(0, 255),
        areaLocality: null,
        city: place.city.slice(0, 100),
        state: place.state.slice(0, 100),
        pinCode: place.pinCode,
        latitude: String(place.lat),
        longitude: String(place.lng),
        googlePlaceId: place.googlePlaceId,
        locationSource: 'google_places',
        status: 'active',
        approvedBy: actorId,
        approvedAt: new Date(),
        createdBy: actorId,
        deletedAt: null,
      }),
    );
    return saved.id;
  }

  /** A Google-found destination as one of the customer's delivery points. */
  async createDeliveryPoint(
    tenantId: string,
    customerId: string,
    place: TripImportNewPlace,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<string> {
    const repo = manager.getRepository(CustomerDeliveryPointEntity);
    const saved = await repo.save(
      repo.create({
        tenantId,
        customerId,
        location: place.name.slice(0, 255),
        addressLine1: place.address.slice(0, 255),
        city: place.city.slice(0, 100),
        state: place.state.slice(0, 100),
        pinCode: place.pinCode,
        latitude: String(place.lat),
        longitude: String(place.lng),
        googlePlaceId: place.googlePlaceId,
        locationSource: 'google_places',
        deletedAt: null,
      }),
    );
    return saved.id;
  }
}
