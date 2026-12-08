import { PDFDocument } from 'pdf-lib';

/** One page-worth of a paper: a PDF (all its pages are kept) or a PNG / JPEG photo. */
export interface PdfSourcePart {
  bytes: Uint8Array;
  /** Where the bytes came from, for the error message. */
  label: string;
}

const A4_PORTRAIT: [number, number] = [595.28, 841.89];
const PAGE_MARGIN = 24;

const startsWith = (bytes: Uint8Array, signature: number[]): boolean =>
  signature.every((byte, index) => bytes[index] === byte);

const isPdf = (bytes: Uint8Array) => startsWith(bytes, [0x25, 0x50, 0x44, 0x46]); // %PDF
const isPng = (bytes: Uint8Array) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]);
const isJpeg = (bytes: Uint8Array) => startsWith(bytes, [0xff, 0xd8, 0xff]);

async function appendPart(target: PDFDocument, part: PdfSourcePart): Promise<void> {
  if (isPdf(part.bytes)) {
    const source = await PDFDocument.load(part.bytes, { ignoreEncryption: true });
    const pages = await target.copyPages(source, source.getPageIndices());
    pages.forEach((page) => target.addPage(page));
    return;
  }
  if (!isPng(part.bytes) && !isJpeg(part.bytes)) {
    throw new Error(`${part.label} is not a PDF, PNG or JPEG file`);
  }
  const image = isPng(part.bytes)
    ? await target.embedPng(part.bytes)
    : await target.embedJpg(part.bytes);
  const page = target.addPage(A4_PORTRAIT);
  const scale = Math.min(
    (A4_PORTRAIT[0] - PAGE_MARGIN * 2) / image.width,
    (A4_PORTRAIT[1] - PAGE_MARGIN * 2) / image.height,
    1,
  );
  const width = image.width * scale;
  const height = image.height * scale;
  page.drawImage(image, {
    x: (A4_PORTRAIT[0] - width) / 2,
    y: (A4_PORTRAIT[1] - height) / 2,
    width,
    height,
  });
}

/** Joins PDFs and photos, in the order given, into one PDF: a photo becomes one A4 page. Throws on
 *  a part that is none of PDF, PNG or JPEG, or an empty list. */
export async function bundleIntoPdf(parts: readonly PdfSourcePart[]): Promise<Buffer> {
  if (!parts.length) throw new Error('Nothing to put in the PDF');
  const document = await PDFDocument.create();
  for (const part of parts) await appendPart(document, part);
  return Buffer.from(await document.save());
}
