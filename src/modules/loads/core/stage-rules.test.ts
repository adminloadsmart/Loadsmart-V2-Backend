import { describe, expect, it } from 'vitest';
import { decideStage } from './stage-rules';

const loadsmartLoad = (over: Record<string, unknown> = {}) =>
  ({
    status: 'reached_loading',
    route: 'loadsmart',
    awardedParty: 'loadsmart',
    invoiceNumber: 'INV-1',
    invoiceFileKey: 'loads/invoice/a.png',
    ewayBillNumber: 'EWB-1',
    ewayBillFileKey: 'loads/eway-bill/a.png',
    elrFileKey: null,
    lsPapersApprovedAt: null,
    ...over,
  }) as never;

describe('releasing a Loadsmart load at the loading point', () => {
  it('lets the shipper mark it loaded with just their invoice and e-way bill', () => {
    expect(decideStage(loadsmartLoad(), 'papers_complete', 'shipper').ok).toBe(true);
  });

  it('still needs the e-way bill', () => {
    const decision = decideStage(
      loadsmartLoad({ ewayBillFileKey: null }),
      'papers_complete',
      'shipper',
    );
    expect(decision.ok).toBe(false);
  });

  it('never lets a driver do it', () => {
    expect(decideStage(loadsmartLoad(), 'papers_complete', 'driver').ok).toBe(false);
  });

  it('leaves Loadsmart’s own route (papers approved by Tracking) as it was', () => {
    expect(decideStage(loadsmartLoad(), 'papers_complete', 'ls_team').ok).toBe(false);
    expect(
      decideStage(
        loadsmartLoad({ elrFileKey: 'trips/lr/a.png', lsPapersApprovedAt: new Date() }),
        'papers_complete',
        'ls_team',
      ).ok,
    ).toBe(true);
  });

  it('releases a loaded truck for the drop', () => {
    expect(decideStage(loadsmartLoad({ status: 'loaded' }), 'left_loading', 'shipper').ok).toBe(
      true,
    );
  });
});

describe('the POD on a Loadsmart load', () => {
  const atUnloading = (over: Record<string, unknown> = {}) =>
    loadsmartLoad({
      status: 'reached_unloading',
      podFileKey: 'trips/pod/a.png',
      podStatus: 'accepted',
      shortageOrDamage: 'none',
      ...over,
    });

  it('moves to Delivered when the shipper recorded the POD themselves', () => {
    expect(decideStage(atUnloading(), 'pod_clean', 'shipper').ok).toBe(true);
  });

  it('still lets Loadsmart’s Tracking team decide a driver’s POD', () => {
    expect(decideStage(atUnloading(), 'pod_clean', 'ls_team').ok).toBe(true);
  });

  it('goes to Delivered with issues when something was noted', () => {
    expect(
      decideStage(atUnloading({ shortageOrDamage: 'shortage' }), 'pod_issue', 'shipper').ok,
    ).toBe(true);
  });
});

describe('closing needs an LR (e-LR or signed LR) and the POD', () => {
  const PAID = new Date('2026-11-20T10:00:00Z');
  const closable = (route: string, over: Record<string, unknown> = {}) =>
    ({
      status: route === 'own_fleet' ? 'delivered_ok' : 'payment',
      route,
      elrFileKey: 'trips/lr/signed.png',
      elrDocumentFileKey: null,
      podFileKey: 'trips/pod/a.png',
      podStatus: 'accepted',
      advancePaidAt: PAID,
      balancePaidAt: PAID,
      partnerBalancePaidAt: PAID,
      shortageOrDamage: 'none',
      deliveryIssueSettledAt: null,
      ...over,
    }) as never;
  const ROUTES = ['loadsmart', 'own_transporter', 'indent', 'own_fleet'];

  it('closes with a signed LR, or with the e-LR alone', () => {
    for (const route of ROUTES) {
      expect(decideStage(closable(route), 'settled', 'system').ok).toBe(true);
      const eLrOnly = closable(route, {
        elrFileKey: null,
        elrDocumentFileKey: 'trips/lr/LR-1001.pdf',
      });
      expect(decideStage(eLrOnly, 'settled', 'system').ok).toBe(true);
    }
  });

  it('refuses to close with no LR at all, on every route', () => {
    for (const route of ROUTES) {
      expect(decideStage(closable(route, { elrFileKey: null }), 'settled', 'system')).toMatchObject(
        { ok: false, missing: ['e-LR or signed LR'] },
      );
    }
  });

  it('waits for the advance only when one was agreed (U102)', () => {
    for (const route of ['own_transporter', 'indent']) {
      expect(
        decideStage(
          closable(route, { advancePercentage: '70', advancePaidAt: null }),
          'settled',
          'system',
        ),
      ).toMatchObject({ ok: false, missing: ['advance payment'] });
      // 0% advance: the shipper is never asked for one, so the load closes on the balance.
      for (const advancePercentage of ['0', null])
        expect(
          decideStage(
            closable(route, { advancePercentage, advancePaidAt: null }),
            'settled',
            'system',
          ).ok,
        ).toBe(true);
    }
  });

  it('refuses to close without an accepted POD', () => {
    for (const route of ROUTES) {
      expect(
        decideStage(closable(route, { podStatus: 'pending' }), 'settled', 'system'),
      ).toMatchObject({ ok: false, missing: ['POD accepted'] });
    }
  });
});
