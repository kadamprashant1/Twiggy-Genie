// Error type that carries an HTTP status + machine-readable code through the API.
// Services throw HttpError; the Express error handler turns it into JSON:
//   { error: "<code>", message: "<human readable>", details?: ... }
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message?: string, details?: unknown) {
    super(message ?? code);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return err instanceof HttpError;
}
