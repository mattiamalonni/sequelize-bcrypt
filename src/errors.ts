import type * as SequelizeModule from 'sequelize';
import SequelizeDefault, { type ValidationError } from 'sequelize';

// Node.js finds them as named exports only since Sequelize 6.12
export const errors: Pick<
  typeof SequelizeModule,
  'AggregateError' | 'BulkRecordError' | 'ValidationError' | 'ValidationErrorItem'
> = SequelizeDefault as never;

export class BcryptError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'BcryptError';
  }
}

/** Creates the same error as a validator of Sequelize. It leaves out the value, which is secret. */
export function createTooLongError(field: string): ValidationError {
  const message = `${field} cannot be longer than 72 bytes`;
  const item = new errors.ValidationErrorItem(
    message,
    'Validation error' as never,
    field,
    '',
    null as never,
    'bcrypt',
    'maxBytes',
    [72],
  );
  return new errors.ValidationError(`Validation error: ${message}`, [item]);
}
