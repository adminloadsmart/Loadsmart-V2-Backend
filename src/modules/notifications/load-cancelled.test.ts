import { describe, expect, it } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';

const context = {
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  cancelledAt: '2026-12-08T10:00:00.000Z',
};

describe('LS_N_0101 — load cancelled (card)', () => {
  const definition = NOTIFICATION_CATALOG['load.load_cancelled'];

  it('is an in-app only P3 card, once per load, to the account and the poster', () => {
    expect(definition.severity).toBe('p3_info');
    expect(definition.channels).toEqual([]);
    expect(definition.dedupeKey(context)).toBe('load-1');
    expect(definition.alsoNotifyUserId?.({ ...context, createdBy: 'u1' })).toBe('u1');
  });

  it('says the load is cancelled and tracking stopped, with a View load button', () => {
    expect(definition.buildContent(context)).toMatchObject({
      title: 'Load cancelled',
      body: "LOAD-0042 is cancelled. We've told the transporter and stopped tracking.",
      metadata: { cta_label: 'View load', cta_path: '/loads/load-1' },
    });
  });
});
