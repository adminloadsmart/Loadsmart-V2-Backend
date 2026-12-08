import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { createLoadAlertResolvers, createLoadEventNotifier } from './load-alerts';

const resolversFor = (repository: never) =>
  createLoadAlertResolvers(repository, {} as never, {} as never, {} as never, {} as never);

const context = { loadId: 'load-1', loadCode: 'LOAD-0042', issueType: 'shortage', createdBy: 'u1' };

describe('LS_N_0088 — issue noted on delivery', () => {
  it('is an in-app P1 card, once per load, to the account and the poster', () => {
    const definition = NOTIFICATION_CATALOG['load.delivery_issue'];
    expect(definition.channels).toEqual([]);
    expect(definition.severity).toBe('p1_critical');
    expect(definition.dedupeKey(context)).toBe('load-1');
    expect(definition.alsoNotifyUserId?.(context)).toBe('u1');
  });

  it('names the issue in readable words and offers Add claim details', () => {
    const content = NOTIFICATION_CATALOG['load.delivery_issue'].buildContent(context);
    expect(content.title).toBe('Issue on delivery: Shortage');
    expect(content.body).toBe(
      "The POD for LOAD-0042 notes shortage. Tell us if you'll deduct, and add your debit note.",
    );
    expect(content.metadata).toMatchObject({
      cta_label: 'Add claim details',
      cta_action: 'add_claim_details',
      cta_path: '/loads/load-1',
    });
  });

  it('reads other values in words, and an unknown or missing one as a POD remark', () => {
    const build = (issueType: string | null) =>
      NOTIFICATION_CATALOG['load.delivery_issue'].buildContent({ ...context, issueType }).title;
    expect(build('both')).toBe('Issue on delivery: Shortage and damage');
    expect(build('pilferage')).toBe('Issue on delivery: Pilferage');
    expect(build('other')).toBe('Issue on delivery: POD remark');
    expect(build(null)).toBe('Issue on delivery: POD remark');
  });

  it('is queued for a Loadsmart load only, with no generic card', async () => {
    const enqueue = vi.fn(async () => undefined);
    const notify = createLoadEventNotifier({ enqueue } as never);
    const event = {
      kind: 'stage_changed',
      tenantId: 'tenant-1',
      loadId: 'load-1',
      to: 'delivered_with_issues',
      at: new Date(),
    } as const;
    await notify({ ...event, loadRoute: 'loadsmart' });
    expect((enqueue.mock.calls as unknown as string[][]).map((call) => call[0])).toEqual([
      'load.delivery_issue',
    ]);
    enqueue.mockClear();
    await notify({ ...event, loadRoute: 'own_transporter' });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('resolver adds the issue, and drops the card once the issue is settled', async () => {
    const snapshot = (status: string) => ({
      status,
      code: 'LOAD-0042',
      shortageOrDamage: 'damage',
      createdBy: 'u1',
    });
    const repository = (status: string) =>
      ({ findSnapshot: vi.fn(async () => snapshot(status)) }) as never;
    const open = resolversFor(repository('delivered_with_issues'));
    expect((await open.deliveryIssue('tenant-1', { loadId: 'load-1' }))?.issueType).toBe('damage');
    const settled = resolversFor(repository('delivered_ok'));
    expect(await settled.deliveryIssue('tenant-1', { loadId: 'load-1' })).toBeNull();
  });
});
