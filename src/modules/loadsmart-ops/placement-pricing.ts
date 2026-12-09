/**
 * Placement console v2 pricing (spec "Pricing, margin and floor"): every number Placement needs to
 * protect margin at the moment it types a rate. Pure — unit-tested in placement-pricing.test.ts.
 *
 * `centralMarginPercent` and `marginFloorPercent` are the Super Admin settings the load was posted
 * under (modules/settings). The floor is a margin and may be negative (−5 today).
 *
 * The floor check has two readings, and FLOOR_RULE picks one:
 *  - 'margin_based' (admin console handover doc §10.1, 7 Dec 2026 — the doc wins): a price is
 *    below the floor when its margin (price − rate) ÷ price is under floor% — lowest price
 *    ₹38,200 ÷ 1.05 = ₹36,381, shown rounded up to ₹36,390; max buy = shipper price × 1.05.
 *  - 'rate_based' (the spec's acceptance criterion 13, used until 7 Dec): price < broker rate ×
 *    (1 + floor%) — ₹38,200 × 0.95 = ₹36,290.
 * Max buy follows the same rule so every number on the screen agrees.
 */

export type FloorRule = 'rate_based' | 'margin_based';

export const FLOOR_RULE: FloorRule = 'margin_based';

export interface MarginSettings {
  centralMarginPercent: number;
  marginFloorPercent: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
/** Prices to the shipper are rounded to the nearest ₹100. */
export const roundTo100 = (value: number) => Math.round(value / 100) * 100;

/** "Target buy: shipper price × (1 − central margin)." */
export function targetBuy(shipperPrice: number, settings: MarginSettings): number {
  return Math.round(shipperPrice * (1 - settings.centralMarginPercent / 100));
}

/** "Max buy: the most Placement can pay a broker without going below the floor." Rounded down, so
 *  the amount shown itself passes the floor check. */
export function maxBuy(
  shipperPrice: number,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): number {
  const floor = settings.marginFloorPercent / 100;
  const exact = rule === 'rate_based' ? shipperPrice / (1 + floor) : shipperPrice * (1 - floor);
  return Math.floor(round2(exact));
}

/** "(Price − broker rate) ÷ price", as a percent to one decimal. Null without a price. */
export function marginPercent(price: number, brokerRate: number): number | null {
  if (!(price > 0)) return null;
  return Math.round(((price - brokerRate) / price) * 1000) / 10;
}

/** "Default price to shipper: broker rate + central margin on the broker rate, rounded to the
 *  nearest ₹100." Placement can edit it. */
export function defaultPriceToShipper(brokerRate: number, settings: MarginSettings): number {
  return roundTo100(brokerRate * (1 + settings.centralMarginPercent / 100));
}

/** The lowest price to the shipper this broker rate allows without Super Admin (exact, unrounded). */
export function lowestPriceExact(
  brokerRate: number,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): number {
  const floor = settings.marginFloorPercent / 100;
  return rule === 'rate_based' ? brokerRate * (1 + floor) : brokerRate / (1 - floor);
}

/** The same for the screen ("Lowest shipper price this rate allows: ₹36,390") — rounded up to
 *  the next ₹10, so the amount shown is itself allowed. */
export function lowestPriceAllowed(
  brokerRate: number,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): number {
  return Math.ceil(round2(lowestPriceExact(brokerRate, settings, rule)) / 10) * 10;
}

/** "The floor is a hard stop": this price can't be accepted, recorded or sent without Super
 *  Admin's approval. */
export function isBelowFloor(
  price: number,
  brokerRate: number,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): boolean {
  return round2(price) < round2(lowestPriceExact(brokerRate, settings, rule));
}

export type MarginTone = 'green' | 'amber' | 'red';

/** "Green at or above the central margin, amber below it but above the floor, red at or below the
 *  floor. Red blocks the action and offers Send to Super Admin." */
export function marginTone(
  price: number,
  brokerRate: number,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): MarginTone {
  if (round2(price) <= round2(lowestPriceExact(brokerRate, settings, rule))) return 'red';
  const margin = marginPercent(price, brokerRate);
  return margin !== null && margin >= settings.centralMarginPercent ? 'green' : 'amber';
}

/** A margin figure as the console shows it: the percent and its colour. */
export function marginView(
  price: number | null,
  brokerRate: number | null,
  settings: MarginSettings,
  rule: FloorRule = FLOOR_RULE,
): { percent: number; tone: MarginTone } | null {
  if (price === null || brokerRate === null) return null;
  const percent = marginPercent(price, brokerRate);
  if (percent === null) return null;
  return { percent, tone: marginTone(price, brokerRate, settings, rule) };
}
