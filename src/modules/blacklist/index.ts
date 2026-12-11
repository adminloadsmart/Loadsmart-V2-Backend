import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import type { VehicleRegistryClient } from '../loads/utils/load-verification.interface';
import type { SettingsReader } from '../settings/settings.types';
import { BlacklistGuard } from './blacklist-guard';
import { BlacklistController } from './blacklist.controller';
import { BlacklistRepository } from './blacklist.repository';
import { createBlacklistRoutes } from './blacklist.routes';
import { BlacklistService } from './blacklist.service';

/** Super Admin → Blacklist. `guard` is handed to every step that must stop a match; the router is
 *  mounted on the ops console at /loadsmart-ops/blacklist. */
export function createBlacklistModule(
  dataSource: DataSource,
  deps: {
    auditService: AuditService;
    settings: SettingsReader;
    vehicleRegistry: VehicleRegistryClient;
  },
) {
  const repository = new BlacklistRepository(dataSource);
  const service = new BlacklistService(
    repository,
    deps.settings,
    deps.auditService,
    deps.vehicleRegistry,
  );
  return {
    guard: new BlacklistGuard(repository, deps.vehicleRegistry),
    router: createBlacklistRoutes(new BlacklistController(service)),
  };
}
