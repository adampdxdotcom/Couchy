/**
 * Shared runtime type-safe helpers for inspecting `unknown` caught errors
 * across both server and client code without `any` escape hatches.
 */

function isErrorRecord(err: unknown): err is Record<string, unknown> {
  return typeof err === 'object' && err !== null;
}

/**
 * Safely extracts a non-empty error message from an unknown caught value.
 */
export function getErrorMessage(err: unknown, fallback = 'Unknown error'): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (isErrorRecord(err) && typeof err.message === 'string' && err.message.trim()) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  return fallback;
}

/**
 * Extracts an optional string error code (e.g. `SQLITE_CONSTRAINT_UNIQUE`, `ENOENT`).
 */
export function getErrorCode(err: unknown): string | undefined {
  if (isErrorRecord(err) && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}

/**
 * Extracts an optional error `name` (e.g. `AbortError`).
 */
export function getErrorName(err: unknown): string | undefined {
  if (err instanceof Error) return err.name;
  if (isErrorRecord(err) && typeof err.name === 'string') {
    return err.name;
  }
  return undefined;
}

/**
 * Returns true if the caught error is an `AbortError`.
 */
export function isAbortError(err: unknown): boolean {
  return getErrorName(err) === 'AbortError';
}

/**
 * Extracts an HTTP status code from `statusCode`, `status`, or `httpStatus` if present.
 */
export function getErrorStatus(err: unknown): number | undefined {
  if (!isErrorRecord(err)) return undefined;
  for (const key of ['statusCode', 'status', 'httpStatus'] as const) {
    const val = Number(err[key]);
    if (Number.isInteger(val) && val >= 100 && val <= 599) {
      return val;
    }
  }
  return undefined;
}
