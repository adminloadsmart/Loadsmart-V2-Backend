import PDFDocument from 'pdfkit';
import { loadsmartLogo } from './loadsmart-logo';

export interface MemoPdfContent {
  reference: string;
  sentAt: string;
  expiresAt: string;
  /** "Mohali → Ludhiana", under the title. */
  routeLine?: string;
  sections: { heading: string; rows: { label: string; value: string }[] }[];
  /** Driver / vehicle papers shown on a second page. `data` is a JPEG or PNG; `note` stands in
   *  when the file can't be embedded (a PDF, or one that couldn't be read). */
  attachments?: { label: string; data: Buffer | null; note?: string }[];
}

export interface MemoPdfSource {
  reference: string;
  loadCode: string;
  sentAt: Date;
  expiresAt: Date;
  shipperName: string | null;
  /** Full addresses, as the load's loading and unloading points carry them. */
  from: { city: string | null; full: string | null };
  to: { city: string | null; full: string | null };
  /** When the truck reports at the loading point. */
  reportingAt: Date | null;
  /** "Open · 24 ft · 25 T" — the load's truck type. */
  truckType: string | null;
  transporterName: string | null;
  vehicleNumber: string;
  driverName: string;
  driverMobile: string;
  driverLicenceNumber: string | null;
  freightType: 'per_ton' | 'flat' | null;
  freightValue: string | null;
  advancePercentage: string | null;
  balancePercentage: string | null;
  loadingContactName: string | null;
  loadingContactPhone: string | null;
}

const IST = 'Asia/Kolkata';
const formatIst = (at: Date) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

const rupees = (value: string) =>
  `Rs. ${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** What the memo says — the truck, driver, price and payment terms the shipper confirms. */
export function buildMemoPdfContent(source: MemoPdfSource): MemoPdfContent {
  const freight = source.freightValue
    ? `${rupees(source.freightValue)}${source.freightType === 'per_ton' ? ' per tonne' : ' per trip'}`
    : 'Not set';
  const terms =
    source.advancePercentage !== null
      ? `${Number(source.advancePercentage)}% advance, ${Number(source.balancePercentage ?? 0)}% balance`
      : 'As agreed';
  const route = [source.from.city, source.to.city].filter(Boolean);
  return {
    reference: source.reference,
    sentAt: formatIst(source.sentAt),
    expiresAt: formatIst(source.expiresAt),
    routeLine: route.length === 2 ? `${route[0]}  to  ${route[1]}` : undefined,
    sections: [
      {
        heading: 'Load',
        rows: [
          { label: 'Load', value: source.loadCode },
          { label: 'Shipper', value: source.shipperName ?? '—' },
          { label: 'Transporter', value: source.transporterName ?? '—' },
        ],
      },
      {
        heading: 'Route',
        rows: [
          { label: 'From', value: source.from.full ?? source.from.city ?? '—' },
          { label: 'To', value: source.to.full ?? source.to.city ?? '—' },
          {
            label: 'Reporting time',
            value: source.reportingAt ? formatIst(source.reportingAt) : '—',
          },
          { label: 'Truck type', value: source.truckType ?? '—' },
        ],
      },
      {
        heading: 'Truck and driver',
        rows: [
          { label: 'Truck number', value: source.vehicleNumber },
          { label: 'Driver', value: source.driverName },
          { label: 'Driver mobile', value: source.driverMobile },
          { label: 'Driving licence', value: source.driverLicenceNumber ?? '—' },
        ],
      },
      {
        heading: 'Price and payment',
        rows: [
          { label: 'Freight', value: freight },
          { label: 'Payment terms', value: terms },
        ],
      },
      {
        heading: 'Loading point contact',
        rows: [
          { label: 'Name', value: source.loadingContactName ?? '—' },
          { label: 'Mobile', value: source.loadingContactPhone ?? '—' },
        ],
      },
    ],
  };
}

/** Draws Loadsmart's logo at (x, y), `width` points wide. */
function drawLogo(doc: PDFKit.PDFDocument, x: number, y: number, width: number) {
  const logo = loadsmartLogo();
  const scale = width / logo.width;
  doc.save();
  doc.translate(x, y).scale(scale);
  doc.rect(0, 0, logo.width, logo.height).clip();
  for (const path of logo.paths) doc.path(path.d).fill(path.fill);
  doc.restore();
}

/** Renders the memo as an A4 PDF (Helvetica has no ₹ glyph — amounts use "Rs."). */
export function renderMemoPdf(content: MemoPdfContent): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: content.reference } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const width = doc.page.width - left * 2;
    const BRAND = '#264882';
    const MUTED = '#64748B';
    const LINE = '#E2E8F0';

    // Header: the Loadsmart logo on the left, the memo's title and reference on the right.
    drawLogo(doc, left, 44, 150);
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor(BRAND)
      .text('Load memo', left, 46, { width, align: 'right' });
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(MUTED)
      .text(content.reference, left, 70, { width, align: 'right' });
    doc
      .moveTo(left, 96)
      .lineTo(left + width, 96)
      .lineWidth(1.5)
      .strokeColor(BRAND)
      .stroke();

    let y = 108;
    if (content.routeLine) {
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0F172A').text(content.routeLine, left, y);
      y = doc.y + 2;
    }
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(MUTED)
      .text(`Sent ${content.sentAt}   ·   Valid until ${content.expiresAt}`, left, y);
    y = doc.y + 14;

    const labelWidth = 130;
    for (const section of content.sections) {
      if (y > doc.page.height - 140) {
        doc.addPage();
        y = 48;
      }
      // Section heading on a light band.
      doc.rect(left, y, width, 20).fill('#F1F5F9');
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor(BRAND)
        .text(section.heading.toUpperCase(), left + 8, y + 6, { width: width - 16 });
      y += 26;
      for (const row of section.rows) {
        doc.font('Helvetica').fontSize(10);
        const valueHeight = doc.heightOfString(row.value, { width: width - labelWidth - 16 });
        doc.fillColor(MUTED).text(row.label, left + 8, y, { width: labelWidth });
        doc
          .font('Helvetica-Bold')
          .fillColor('#0F172A')
          .text(row.value, left + 8 + labelWidth, y, { width: width - labelWidth - 16 });
        y += Math.max(valueHeight, 12) + 6;
        doc
          .moveTo(left + 8, y - 3)
          .lineTo(left + width - 8, y - 3)
          .lineWidth(0.5)
          .strokeColor(LINE)
          .stroke();
      }
      y += 8;
    }
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(
        'This memo is the only confirmation of the truck, driver and price. Accepting it assigns the truck to the load.',
        left,
        y + 6,
        { width },
      );
    doc.fillColor('#000000');
    if (content.attachments?.length) {
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).text('Driver and vehicle documents', 48, 48);
      let y = 80;
      for (const item of content.attachments) {
        const boxHeight = 220;
        if (y + boxHeight + 20 > doc.page.height - 48) {
          doc.addPage();
          y = 48;
        }
        doc.font('Helvetica-Bold').fontSize(10).text(item.label, 48, y);
        let drawn = false;
        if (item.data) {
          try {
            doc.image(item.data, 48, y + 16, { fit: [499, boxHeight - 20], align: 'center' });
            drawn = true;
          } catch {
            drawn = false;
          }
        }
        if (!drawn) {
          doc
            .font('Helvetica')
            .fontSize(9)
            .text(item.note ?? 'Document on file with Loadsmart', 48, y + 18);
        }
        y += boxHeight + 10;
      }
    }
    doc.end();
  });
}
