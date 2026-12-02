import { DataSource } from 'typeorm';
import { GooglePlacesClient } from '../../adapters/google-places.client';
import { AuditService } from '../audit/audit.service';
import { CustomerDeliveryPointGeofenceSync } from '../customers/customer-delivery-point-geofence.sync';
import { GeofenceRepository } from '../geofences/geofence.repository';
import { MasterPointGeofences } from '../geofences/master-point-geofences';
import { LoadingPointGeofenceSync } from '../masters/loading-point/loading-point-geofence.sync';
import { TrackingController } from './tracking.controller';
import { TrackingRepository } from './tracking.repository';
import { createTrackingRoutes } from './tracking.routes';
import { TrackingService } from './tracking.service';
import { TripImportController } from './trip-import/trip-import.controller';
import { TripImportRepository } from './trip-import/trip-import.repository';
import { createTripImportRoutes } from './trip-import/trip-import.routes';
import { TripImportDeps, TripImportService } from './trip-import/trip-import.service';

export function createTrackingModule(
  dataSource: DataSource,
  deps: {
    auditService: AuditService;
    vahan: TripImportDeps['vahan'];
    licences: TripImportDeps['licences'];
    trips: TripImportDeps['trips'];
  },
) {
  const repository = new TrackingRepository(dataSource);
  const service = new TrackingService(repository);
  const controller = new TrackingController(service);
  const router = createTrackingRoutes(controller);

  // Tracking → "Bulk upload trips": places resolved on Google, fenced like Post a load's points.
  const google = new GooglePlacesClient();
  const geofences = new GeofenceRepository(dataSource);
  const tripImportService = new TripImportService(
    new TripImportRepository(dataSource),
    {
      places: google,
      vahan: deps.vahan,
      licences: deps.licences,
      trips: deps.trips,
      geofences: new MasterPointGeofences(
        dataSource,
        geofences,
        new LoadingPointGeofenceSync(geofences),
        new CustomerDeliveryPointGeofenceSync(geofences),
        google,
      ),
    },
    deps.auditService,
  );
  router.use(createTripImportRoutes(new TripImportController(tripImportService)));
  return { service, router, tripImportService };
}
