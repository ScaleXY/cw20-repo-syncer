import type { ApiError } from "../shared/api";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409 | 422 | 500 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toJSON(): ApiError {
    return { error: { code: this.code, message: this.message } };
  }
}

export function notFound(resource: string): HttpError {
  return new HttpError(404, "not_found", `${resource} not found`);
}

export function conflict(message: string): HttpError {
  return new HttpError(409, "conflict", message);
}

export function validationError(message: string): HttpError {
  return new HttpError(422, "validation", message);
}

export function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
