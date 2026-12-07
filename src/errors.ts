export type PusheeErrorCode =
  | 'not_initialized'
  | 'invalid_tags'
  | 'invalid_event'
  | 'invalid_argument'
  | 'unauthenticated'
  | 'subscriber_limit_reached'
  | 'not_registered'
  | 'request_failed'
  | 'storage_failed'
  /** `consentRequired` is set and `setConsentGiven(true)` was not called yet. */
  | 'consent_required'
  /** Live Activities outside iOS (or an iOS version without ActivityKit); events on the web. */
  | 'unsupported_platform';

const CODES: ReadonlySet<string> = new Set<PusheeErrorCode>([
  'not_initialized',
  'invalid_tags',
  'invalid_event',
  'invalid_argument',
  'unauthenticated',
  'subscriber_limit_reached',
  'not_registered',
  'request_failed',
  'storage_failed',
  'consent_required',
  'unsupported_platform',
]);

export class PusheeError extends Error {
  readonly code: PusheeErrorCode;
  /** HTTP status when the error came from the server. */
  readonly status: number | null;
  /** Field names from a 422 `errors` object (never the submitted values). */
  readonly fields: string[];

  constructor(code: PusheeErrorCode, message: string, status: number | null = null, fields: string[] = []) {
    super(message);
    this.name = 'PusheeError';
    this.code = code;
    this.status = status;
    this.fields = fields;
  }
}

/**
 * Turns a rejection from the native layer (Capacitor's `{ message, code, data }`) into a
 * `PusheeError`. Unknown codes become `request_failed`; the message is kept as is (the native SDKs
 * never put secrets, tokens or the app key into it).
 */
export function toPusheeError(error: unknown): PusheeError {
  if (error instanceof PusheeError) return error;
  const e = (error ?? {}) as { message?: unknown; code?: unknown; data?: unknown };
  const code = typeof e.code === 'string' && CODES.has(e.code) ? (e.code as PusheeErrorCode) : 'request_failed';
  const message = typeof e.message === 'string' && e.message !== '' ? e.message : 'The Pushee call failed.';
  const data = (e.data ?? {}) as { status?: unknown; fields?: unknown };
  const status = typeof data.status === 'number' ? data.status : null;
  const fields = Array.isArray(data.fields) ? data.fields.filter((f): f is string => typeof f === 'string') : [];
  return new PusheeError(code, message, status, fields);
}
