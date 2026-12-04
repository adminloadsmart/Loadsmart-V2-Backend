import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Loadsmart's coloured logo, a copy of Loadsmart-V2-Frontend public/assets/LoadSmartColoured_SVG.svg.
 *  Kept outside src (tsc copies no assets); src/… and dist/… are equally deep, so this resolves in both. */
const LOGO_FILE = path.resolve(__dirname, '../../../../assets/loadsmart-logo.svg');

export interface SvgLogo {
  width: number;
  height: number;
  paths: { d: string; fill: string }[];
}

/** PDFKit can't draw SVG, so we read the file's filled <path>s and draw each with doc.path().
 *  Only handles a flat SVG of filled paths with a viewBox, which is all the logo is. */
export function parseSvgLogo(svg: string): SvgLogo {
  const viewBox = /viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*"/.exec(svg);
  if (!viewBox) throw new Error('Logo SVG has no viewBox');
  const paths = [...svg.matchAll(/<path\b[^>]*>/g)].map(([tag]) => ({
    d: /\sd="([^"]+)"/.exec(tag)?.[1] ?? '',
    fill: /\sfill="([^"]+)"/.exec(tag)?.[1] ?? '#000000',
  }));
  return { width: Number(viewBox[1]), height: Number(viewBox[2]), paths: paths.filter((p) => p.d) };
}

let cached: SvgLogo | undefined;

/** Read once, on the first memo PDF. */
export function loadsmartLogo(): SvgLogo {
  cached ??= parseSvgLogo(readFileSync(LOGO_FILE, 'utf8'));
  return cached;
}
