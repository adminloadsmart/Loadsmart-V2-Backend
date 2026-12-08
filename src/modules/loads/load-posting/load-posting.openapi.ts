import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { LOADS_POST } from '../../../shared/constants/permissions';
import { API_VERSION_PREFIX } from '../../../shared/constants/api';
import { TAGS, permissionGated, errorContent, json } from '../../../shared/openapi/core';
import { loadPostingValidators as v } from './load-posting.validators';

/** OpenAPI docs for editing a posted load (load-posting.routes.ts). The rest of the posting
 *  routes are not documented yet. */

const BASE = `${API_VERSION_PREFIX}/loads/post`;

export function registerLoadPostingOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: `${BASE}/{postingId}`,
    tags: [TAGS.LOADS],
    operationId: 'loads.getPosting',
    ...permissionGated(
      [LOADS_POST],
      'The posting, its loads and who it went to (`recipients`: WhatsApp delivery — ' +
        '`messageStatus`, `sentAt`, `deliveredAt`, `readAt`, `failReason` — and the answer, ' +
        '`replyStatus`: accepted / rejected / negotiating). With `loadId` (one of its loads) each ' +
        'recipient also carries `bid` (its bid on that load: rate, truck and its check, counter, ' +
        'who typed it in) and `quote` — its furthest `step` there with `stepAt`, and `needsCall` ' +
        'when the offer was delivered or seen 30 minutes ago with no answer. Delivery and the ' +
        'answer are kept per posting; the bid is per load. Each recipient also carries ' +
        '`nudgeCount` and `lastNudgedAt` (BID-T8).',
    ),
    request: {
      params: v.getPosting.shape.params,
      query: v.getPosting.shape.query,
    },
    responses: {
      200: { description: '{ posting, recipients, loads }' },
      404: { description: 'No such posting, or the load is not on it', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${BASE}/{postingId}`,
    tags: [TAGS.LOADS],
    operationId: 'loads.editPosting',
    ...permissionGated(
      [LOADS_POST],
      'Edit everything on a posted load — the same body as posting it — until it receives bids ' +
        '(bids were given against the original source, destination and price). The load type ' +
        'and the number of trucks stay; an indent keeps its contract; an own-fleet load keeps ' +
        'its truck and driver and can be edited until the trip starts. Every truck of the ' +
        'posting changes together.',
    ),
    request: { params: v.editPosting.shape.params, body: json(v.editPosting.shape.body) },
    responses: {
      200: { description: 'The posting, its loads and recipients' },
      400: {
        description: 'A changed load type, truck count, contract, truck or driver',
        ...errorContent,
      },
      409: {
        description: 'Bids are in, a truck is awarded, or the trip has started',
        ...errorContent,
      },
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${BASE}/{postingId}/details`,
    tags: [TAGS.LOADS],
    operationId: 'loads.editPostingDetails',
    ...permissionGated(
      [LOADS_POST],
      'After bids, change only the truck reporting time (until a truck reaches the loading ' +
        'point), the deliver-by (`deliverByAt`, only when the posted one has passed or the reporting ' +
        'time now comes after it) and the pickup / drop area — address line, locality, PIN, map pin — never the ' +
        'city or state (pickup until Loaded, drop until delivered). Or move the pickup / drop, as on ' +
        'Post a load: `pickup` (`loadingPointId` or `newAddress`) and `drop` ' +
        "(`customerDeliveryPointId` of the posting's customer, `loadingPointId` when it has none, " +
        'or `newAddress`) — always in the posted city and state (400 otherwise); pickup until ' +
        'Loaded, drop until the truck reaches it. A new address is saved as a master point (the ' +
        "Loading Point master, or the customer's unloading point) and gets its geofence. A new " +
        'pickup clears a loading point changed on a load by itself. Applies to every live truck of ' +
        'the posting. Contacts have their own endpoints (loading contact, unloading details).',
    ),
    request: { params: v.editDetails.shape.params, body: json(v.editDetails.shape.body) },
    responses: {
      200: { description: 'The posting, its loads and recipients' },
      409: { description: 'A truck is already past that point', ...errorContent },
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/{postingId}/recipients/{recipientId}/nudge`,
    tags: [TAGS.LOADS],
    operationId: 'loads.nudgePostingRecipient',
    ...permissionGated(
      [LOADS_POST],
      'BID-T8 — nudge a transporter who has not answered the rate request: a "rate request still ' +
        'open" WhatsApp reminder on the loads he has no bid on. Only on a market load that asked ' +
        'for quotes, until bidding closes; up to 3 nudges, at least 10 minutes apart.',
    ),
    request: { params: v.nudgeRecipient.shape.params },
    responses: {
      200: { description: '{ nudgeCount, lastNudgedAt }' },
      404: { description: 'That transporter is not on this posting', ...errorContent },
      409: {
        description:
          'Answered, rejected, nudged 3 times, nudged within 10 minutes, or bidding closed',
        ...errorContent,
      },
    },
  });
}
