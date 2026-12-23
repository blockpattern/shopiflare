/** Base class for service errors that map straight to an HTTP response: `{ error: code, message, ...extra }`. */
export class ServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 400,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
