import { describe, expect, it } from 'vitest';
import {
  buildInvoiceDraft,
  rebalance,
  gstRows,
  placeOfSupplyLabel,
  splitFor,
  gstView,
  type InvoiceDraftInput,
} from './billing-rules';

const base: InvoiceDraftInput = {
  freight: { label: 'Transportation — LD-1', amount: 10_000 },
  charges: [],
  instructions: [],
  gstPercent: 5,
  reverseCharge: false,
  loadsmartStateCode: '27',
  shipperStateCode: '27',
  advanceReceived: 0,
};

describe('invoice GST split', () => {
  it('splits CGST + SGST inside Loadsmart’s state, never one GST line', () => {
    const draft = buildInvoiceDraft(base);
    expect(draft.split).toMatchObject({ interState: false, cgst: 250, sgst: 250, igst: 0 });
    expect(gstRows(draft.split, draft.gstPercent)).toEqual([
      { label: 'CGST 2.5%', percent: 2.5, amount: 250 },
      { label: 'SGST 2.5%', percent: 2.5, amount: 250 },
    ]);
  });

  it('puts the odd paisa on SGST so the halves add up to the GST', () => {
    const draft = buildInvoiceDraft({ ...base, freight: { label: 'x', amount: 1_000.1 } });
    expect(draft.gst).toBe(50.01);
    expect(draft.split.cgst).toBe(25.01);
    expect(draft.split.sgst).toBe(25);
    expect(draft.split.cgst + draft.split.sgst).toBeCloseTo(draft.gst, 2);
  });

  it('charges IGST outside Loadsmart’s state', () => {
    const draft = buildInvoiceDraft({ ...base, shipperStateCode: '29' });
    expect(draft.split).toMatchObject({ interState: true, cgst: 0, sgst: 0, igst: 500 });
    expect(gstRows(draft.split, draft.gstPercent)).toEqual([
      { label: 'IGST 5%', percent: 5, amount: 500 },
    ]);
  });

  it('names the place of supply from the shipper’s GSTIN state', () => {
    const draft = buildInvoiceDraft({ ...base, shipperStateCode: '29' });
    expect(draft.split.placeOfSupply).toBe('29');
    expect(draft.split.placeOfSupplyName).toBe('Karnataka');
    expect(placeOfSupplyLabel(draft.split)).toBe('29 – Karnataka');
  });

  it('falls back to the code for an invoice saved before the name was kept', () => {
    const { placeOfSupplyName: _omit, ...older } = buildInvoiceDraft(base).split;
    expect(placeOfSupplyLabel(older)).toBe('27 – Maharashtra');
    expect(placeOfSupplyLabel({ ...older, placeOfSupply: '00' })).toBe('00');
  });

  it('leaves GST out of the total under reverse charge, adds it under forward charge', () => {
    expect(buildInvoiceDraft({ ...base, reverseCharge: true }).total).toBe(10_000);
    expect(buildInvoiceDraft(base).total).toBe(10_500);
  });
});

describe('recalculating an issued invoice (B48)', () => {
  it('keeps the advance it was issued with and adds an approved charge', () => {
    const draft = buildInvoiceDraft({
      freight: { label: 'Transportation', amount: 11_800 },
      charges: [{ head: 'loading', amount: 500 }],
      instructions: [],
      gstPercent: 5,
      reverseCharge: true,
      loadsmartStateCode: '03',
      shipperStateCode: '03',
      advanceReceived: 9_000,
    });
    const fixed = rebalance(draft, 8_260);
    expect(fixed.total).toBe(12_300);
    expect(fixed.advanceReceived).toBe(8_260);
    expect(fixed.balanceDue).toBe(4_040);
  });
});

describe('splitFor (also rebuilds the split of invoices issued before it was stored)', () => {
  it('halves the GST into CGST + SGST inside Loadsmart’s state', () => {
    expect(
      splitFor({
        gst: 500.01,
        reverseCharge: false,
        loadsmartStateCode: '03',
        shipperStateCode: '03',
      }),
    ).toMatchObject({ interState: false, cgst: 250.01, sgst: 250, igst: 0, placeOfSupply: '03' });
  });

  it('charges IGST outside it, with the place of supply named', () => {
    const split = splitFor({
      gst: 500,
      reverseCharge: true,
      loadsmartStateCode: '03',
      shipperStateCode: '27',
    });
    expect(split).toMatchObject({
      interState: true,
      cgst: 0,
      sgst: 0,
      igst: 500,
      reverseCharge: true,
    });
    const view = gstView(split, { percent: 5, taxable: 10_000, gst: 500, total: 10_000 });
    expect(view.rows).toEqual([{ label: 'IGST 5%', percent: 5, amount: 500 }]);
    expect(view.placeOfSupply.label).toBe('27 – Maharashtra');
  });

  it('matches what buildInvoiceDraft stores', () => {
    const draft = buildInvoiceDraft({ ...base, shipperStateCode: '09' });
    expect(
      splitFor({
        gst: draft.gst,
        reverseCharge: false,
        loadsmartStateCode: '27',
        shipperStateCode: '09',
      }),
    ).toEqual(draft.split);
  });
});
