import { AppError } from './AppError';
import { MessageRef } from '../i18n/translate';

/** Refused while the party or truck is on a load that hasn't closed. */
export class OpenLoadsError extends AppError {
  constructor(message: string | MessageRef, details?: unknown) {
    super(message, 409, 'OPEN_LOADS', details);
  }
}
