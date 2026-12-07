import { randomInt } from 'node:crypto';

/** A team member's password: 8 to 72 characters (bcrypt reads at most 72 bytes). */
export const STAFF_PASSWORD_MIN = 8;
export const STAFF_PASSWORD_MAX = 72;

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '@#$%&*?';
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

const pick = (chars: string): string => chars[randomInt(chars.length)]!;

/**
 * A strong password for a team member whose admin left it empty: 14 characters with at least one
 * upper-case letter, lower-case letter, digit and symbol (look-alikes like 0/O and 1/l left out),
 * shuffled with the crypto RNG. Emailed to them once; only its hash is stored.
 */
export function generateStaffPassword(length = 14): string {
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < length) chars.push(pick(ALL));
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [chars[index], chars[swap]] = [chars[swap]!, chars[index]!];
  }
  return chars.join('');
}
