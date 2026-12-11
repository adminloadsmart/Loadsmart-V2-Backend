import { AppError } from './AppError';
import { MessageRef } from '../i18n/translate';

export class AlreadyBlacklistedError extends AppError {
  constructor(message: string | MessageRef = 'Already blacklisted', details?: unknown) {
    super(message, 409, 'ALREADY_BLACKLISTED', details);
  }
}
