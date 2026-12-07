import type { NativeInboxPage } from './definitions';
import { PusheeError } from './errors';
import type { PusheeInboxListOptions, PusheeInboxMessage, PusheeInboxPage } from './types';

/** Contract, `GET .../inbox`: `limit` 1 to 50, default 20. */
export const INBOX_MAX_LIMIT = 50;
export const INBOX_DEFAULT_LIMIT = 20;
const MAX_ID_LENGTH = 64;
const MAX_CURSOR_LENGTH = 1024;

/** Checks the options of `inbox.list()`; answers the values the native layer gets. */
export function checkListOptions(options: PusheeInboxListOptions | undefined): { limit: number; cursor: string | null; unreadOnly: boolean } {
  const limit = options?.limit ?? INBOX_DEFAULT_LIMIT;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > INBOX_MAX_LIMIT) {
    throw new PusheeError('invalid_argument', `limit must be a whole number from 1 to ${INBOX_MAX_LIMIT}.`);
  }
  const cursor = options?.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string' || cursor === '' || cursor.length > MAX_CURSOR_LENGTH)) {
    throw new PusheeError('invalid_argument', 'cursor must be the nextCursor of the previous page.');
  }
  return { limit, cursor, unreadOnly: options?.unreadOnly === true };
}

/** An inbox message id as the app passes it; anything else is rejected before the native layer is called. */
export function checkMessageId(id: unknown): string {
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) {
    throw new PusheeError('invalid_argument', 'The inbox message id must be 1 to 64 characters.');
  }
  return id;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Only `https` image URLs reach the app (the server stores nothing else; checked again here). */
export function safeImageUrl(value: unknown): string | null {
  return typeof value === 'string' && /^https:\/\//i.test(value) ? value : null;
}

/** A message from the native layer as a `PusheeInboxMessage`; `null` when it is not one. */
export function normalizeMessage(raw: unknown): PusheeInboxMessage | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || m.id === '' || typeof m.title !== 'string' || typeof m.createdAt !== 'string') return null;
  const data = m.data !== null && typeof m.data === 'object' && !Array.isArray(m.data) ? (m.data as Record<string, unknown>) : null;
  return {
    id: m.id,
    notificationId: typeof m.notificationId === 'string' ? m.notificationId : '',
    title: m.title,
    body: stringOrNull(m.body),
    imageUrl: safeImageUrl(m.imageUrl),
    data,
    read: m.read === true,
    readAt: stringOrNull(m.readAt),
    createdAt: m.createdAt,
  };
}

export function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** A page from the native layer; entries that are not messages are skipped. */
export function normalizePage(raw: NativeInboxPage | null | undefined): PusheeInboxPage {
  const list = raw !== null && raw !== undefined && Array.isArray(raw.messages) ? raw.messages : null;
  if (list === null) throw new PusheeError('request_failed', 'Unexpected inbox response.');
  const messages = list.map(normalizeMessage).filter((m): m is PusheeInboxMessage => m !== null);
  return {
    messages,
    nextCursor: stringOrNull(raw?.nextCursor),
    unreadCount: countOrNull(raw?.unreadCount) ?? messages.filter((m) => !m.read).length,
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "5 min. ago", "yesterday", or a date for anything older than a week. Uses Intl.RelativeTimeFormat
 * when the web view has it, else a compact English form ("5m", "3h", "2d").
 */
export function formatRelativeTime(createdAt: string, now: number = Date.now(), locale?: string): string {
  const at = Date.parse(createdAt);
  if (Number.isNaN(at)) return '';
  const diff = Math.max(0, now - at);
  if (diff >= 7 * DAY) {
    try {
      return new Date(at).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: diff >= 300 * DAY ? 'numeric' : undefined });
    } catch {
      return new Date(at).toISOString().slice(0, 10);
    }
  }
  const [value, unit]: [number, 'second' | 'minute' | 'hour' | 'day'] =
    diff < MINUTE ? [0, 'second'] : diff < HOUR ? [Math.floor(diff / MINUTE), 'minute'] : diff < DAY ? [Math.floor(diff / HOUR), 'hour'] : [Math.floor(diff / DAY), 'day'];
  const Rtf = typeof Intl !== 'undefined' ? (Intl as { RelativeTimeFormat?: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat : undefined;
  if (Rtf !== undefined) {
    try {
      return new Rtf(locale, { numeric: 'auto', style: 'short' }).format(-value, unit);
    } catch {
      // fall through to the compact form
    }
  }
  if (unit === 'second') return 'now';
  return `${value}${unit === 'minute' ? 'm' : unit === 'hour' ? 'h' : 'd'}`;
}
