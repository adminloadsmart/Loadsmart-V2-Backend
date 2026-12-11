import { AppError } from './AppError';
import { MessageRef } from '../i18n/translate';

/** A hard stop: the party, driver or truck matches a live blacklist entry. */
export class BlacklistedError extends AppError {
  constructor(message: string | MessageRef, details?: unknown) {
    super(message, 409, 'BLACKLISTED', details);
  }
}
