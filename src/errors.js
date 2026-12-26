/** An error whose message is written for the person at the PC. */
export class AppError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/** Wrong input: names the field. */
export class InputError extends AppError {
  constructor(message, field) {
    super(400, 'invalid_input', message, field);
    this.name = 'InputError';
  }
}

/** A step could not be carried out for a reason that can be explained. */
export class StepError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'StepError';
    this.hint = hint;
  }
}

export const notFound = (what) => new AppError(404, 'not_found', `${what} was not found.`);
