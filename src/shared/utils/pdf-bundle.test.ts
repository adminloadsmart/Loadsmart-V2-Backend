import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { bundleIntoPdf } from './pdf-bundle';

// A 1x1 transparent PNG.
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  for (let i = 0; i < count; i += 1) document.addPage([200, 200]);
  return document.save();
}

describe('bundleIntoPdf', () => {
  it('keeps the invoice pages, then adds the POD photos, one page each', async () => {
    const merged = await bundleIntoPdf([
      { bytes: await pdfWithPages(2), label: 'invoice' },
      { bytes: PNG, label: 'POD front' },
      { bytes: PNG, label: 'POD back' },
    ]);
    expect((await PDFDocument.load(merged)).getPageCount()).toBe(4);
  });

  it('merges a POD that is itself a PDF', async () => {
    const merged = await bundleIntoPdf([
      { bytes: await pdfWithPages(1), label: 'invoice' },
      { bytes: await pdfWithPages(3), label: 'POD' },
    ]);
    expect((await PDFDocument.load(merged)).getPageCount()).toBe(4);
  });

  it('refuses a file that is not a PDF or a photo, and an empty list', async () => {
    await expect(
      bundleIntoPdf([{ bytes: Buffer.from('hello'), label: 'POD front' }]),
    ).rejects.toThrow('POD front is not a PDF, PNG or JPEG file');
    await expect(bundleIntoPdf([])).rejects.toThrow('Nothing to put');
  });
});
