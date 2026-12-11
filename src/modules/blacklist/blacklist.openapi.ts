import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { API_VERSION_PREFIX } from '../../shared/constants/api';
import { ADMIN_TEAM, PLATFORM_ADMIN_ROLE } from '../../shared/constants/roles';
import { TAGS, json } from '../../shared/openapi/core';
import { blacklistValidators as v } from './blacklist.validators';

const BASE = `${API_VERSION_PREFIX}/loadsmart-ops/blacklist`;

const superAdmin = (description: string) => ({
  security: [{ bearerAuth: [] }],
  description: `${description}\n\nRequires role: ${PLATFORM_ADMIN_ROLE} or ${ADMIN_TEAM}.`,
});

export function registerBlacklistOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: BASE,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.list',
    ...superAdmin('Every entry, live and lifted, with counts per party type.'),
    responses: { 200: { description: 'OK' } },
  });
  registry.registerPath({
    method: 'get',
    path: `${BASE}/reason-codes`,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.reasonCodes',
    ...superAdmin('The Blacklisting reasons from Settings.'),
    responses: { 200: { description: 'OK' } },
  });
  registry.registerPath({
    method: 'get',
    path: `${BASE}/candidates`,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.candidates',
    ...superAdmin('Shippers, brokers or drivers who can be blacklisted, with their open loads.'),
    request: { query: v.candidates.shape.query },
    responses: { 200: { description: 'OK' } },
  });
  registry.registerPath({
    method: 'get',
    path: `${BASE}/truck`,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.truck',
    ...superAdmin('A truck number, with any open loads it is on.'),
    request: { query: v.truck.shape.query },
    responses: { 200: { description: 'OK' } },
  });
  registry.registerPath({
    method: 'post',
    path: BASE,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.create',
    ...superAdmin('Blacklists a shipper, broker, driver or truck.'),
    request: { body: json(v.create.shape.body) },
    responses: {
      201: { description: 'Created' },
      409: { description: 'OPEN_LOADS or ALREADY_BLACKLISTED' },
    },
  });
  registry.registerPath({
    method: 'post',
    path: `${BASE}/{entryId}/lift`,
    tags: [TAGS.LOADS],
    operationId: 'blacklist.lift',
    ...superAdmin("Lifts an entry and restores the party's earlier status."),
    request: { params: v.lift.shape.params, body: json(v.lift.shape.body) },
    responses: { 200: { description: 'OK' }, 404: { description: 'Not found' } },
  });
}
