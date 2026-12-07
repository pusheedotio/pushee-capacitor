import type { PusheeError } from './errors';

/** Log levels, from most to least verbose. `silent` turns the SDK's logging off. */
export type PusheeLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

export interface PusheeInitOptions {
  /** The project's public app key (`pk_...`). Public by design: it ships in every build. */
  appKey: string;
  /** Override the iOS bundle id / Android application id (native only). Defaults to the running app's. */
  appIdentifier?: string;
  /**
   * Fetches a fresh identity hash for `externalId` from YOUR backend (never compute it in the app).
   * Called when registration answers `identity.verified: false` for the signed-in user, and once
   * after the server rejected a stored hash (identity secret rotated). Return `null` if unavailable.
   * Native only; it must answer within 30 seconds.
   */
  identityHashProvider?: (externalId: string) => Promise<string | null>;
  /** Ask for notification permission during `init`. Default `false`: call `requestPermission()` yourself. */
  requestPermissionOnInit?: boolean;
  /** Default `warn`. Secrets, tokens and the app key are never logged at any level. */
  logLevel?: PusheeLogLevel;
  /**
   * Privacy consent mode: nothing is sent to Pushee, and nothing it would send is stored, until
   * `setConsentGiven(true)`. The answer is persisted on the device.
   */
  consentRequired?: boolean;
  /** Web only: path of the Pushee service worker your app serves. Default `/pushee-sw.js`. */
  serviceWorkerPath?: string;
  /**
   * iOS and Android: a tap on the notification (not an action button) opens its launch URL
   * (`launchUrl`): http(s) in the browser or the app that handles the link, other schemes as a
   * deep link. Unsafe URLs (`javascript:`, `data:`, `file:` ...) are never opened. Default `true`.
   * Also `plugins.Pushee.openLaunchUrl` in the Capacitor config.
   */
  openLaunchUrl?: boolean;
}

export interface PusheeAction {
  id: string;
  title: string;
}

/** A Pushee push, normalised from the iOS `userInfo` or the Android FCM `data` map. */
export interface PusheeNotification {
  /** The Pushee notification id; `null` for pushes not sent by Pushee. */
  notificationId: string | null;
  title: string | null;
  body: string | null;
  imageUrl: string | null;
  /** The launch URL set when sending (iOS and Android); `null` when there is none. */
  launchUrl: string | null;
  /** `true` for a silent (background, data-only) push: nothing was shown. */
  silent: boolean;
  /** The customer's `data` keys, as strings. */
  data: Record<string, string>;
  actions: PusheeAction[];
}

export interface PusheeNotificationOpenedEvent {
  notification: PusheeNotification;
  /** The id of the tapped action button, or `null` when the notification itself was tapped. */
  actionId: string | null;
}

export type PusheeEventType = 'received' | 'opened' | 'clicked';

export type TagValue = string | number | boolean | null;

/** A custom event property value. Nested objects and arrays are not allowed. */
export type EventPropertyValue = string | number | boolean | null;

export interface IdentityResult {
  /** The subscriber id. `null` on the web while the browser is not subscribed yet (the login is applied when it subscribes). */
  id: string | null;
  externalId: string | null;
  identityVerified: boolean;
}

export interface Subscription {
  remove(): void;
}

/** One Message Center (inbox) message. */
export interface PusheeInboxMessage {
  /** The inbox message id (pass it to `markRead`, `markUnread`, `delete`). */
  id: string;
  /** The Pushee notification id, the same as `PusheeNotification.notificationId` of its push. */
  notificationId: string;
  /** Rendered for this recipient (language variant and merge tags applied). */
  title: string;
  body: string | null;
  /** An `https` URL, or `null`. */
  imageUrl: string | null;
  /** The notification's `data` (for example `deep_link`), or `null`. */
  data: Record<string, unknown> | null;
  read: boolean;
  /** When it was first read (ISO 8601, UTC), or `null` while unread. */
  readAt: string | null;
  /** When it was put into the inbox (ISO 8601, UTC). */
  createdAt: string;
}

export interface PusheeInboxListOptions {
  /** 1 to 50, default 20. */
  limit?: number;
  /** `nextCursor` of the previous page; omit for the first (newest) page. */
  cursor?: string | null;
  /** Only unread messages. */
  unreadOnly?: boolean;
}

export interface PusheeInboxPage {
  /** Newest first. */
  messages: PusheeInboxMessage[];
  /** Pass it as `cursor` for the next (older) page; `null` on the last page. */
  nextCursor: string | null;
  /** Unread messages in the whole inbox (not just this page). */
  unreadCount: number;
}

/** Texts of the drop-in inbox; every key is optional when passed to `mount`. */
export interface PusheeInboxLabels {
  title: string;
  markAllRead: string;
  refresh: string;
  delete: string;
  loadMore: string;
  empty: string;
  error: string;
  retry: string;
  loading: string;
  /** Read out before an unread message's title. */
  unread: string;
}

export interface PusheeInboxMountOptions {
  /** The message the user tapped, after it was marked read. Open `data.deep_link` here. */
  onSelect?: (message: PusheeInboxMessage) => void;
  /** A call of the view failed (it shows the error state itself when the list is empty). */
  onError?: (error: PusheeError) => void;
  /** Messages per page, 1 to 50 (default 20). */
  pageSize?: number;
  /** Only unread messages. */
  unreadOnly?: boolean;
  /** The heading; `false` hides it. Default `labels.title`. */
  title?: string | false;
  labels?: Partial<PusheeInboxLabels>;
  /** Locale of the relative times (`Intl.RelativeTimeFormat`). Default: the device's. */
  locale?: string;
  /** Replaces the relative time ("5 min. ago") with your own text. */
  formatTime?: (createdAt: string) => string;
  /** Default `true`. */
  allowDelete?: boolean;
  /** Default `true`. */
  showMarkAllRead?: boolean;
  /** Default `auto` (follows `prefers-color-scheme`). */
  colorScheme?: 'auto' | 'light' | 'dark';
}

/** What `Pushee.inbox.mount` returns. */
export interface PusheeInboxView {
  /** The `<section>` the view rendered into your element. */
  element: HTMLElement;
  /** Loads the first page again. */
  refresh(): Promise<void>;
  /** Removes the view and its listeners. */
  unmount(): void;
}

/** The value of an in-app message trigger (`addTrigger`). Strings are at most 256 characters. */
export type PusheeInAppTriggerValue = string | number | boolean;

/** What a button of an in-app message does. Every action also closes the message. */
export type PusheeInAppAction =
  | { type: 'dismiss' }
  /** An `http`/`https` URL, opened outside the app. */
  | { type: 'open_url'; url: string }
  /** A URL for the app's own URL handling (Capacitor's `appUrlOpen` for your scheme). */
  | { type: 'deep_link'; url: string }
  | { type: 'request_push_permission' }
  | { type: 'set_tag'; key: string; value: string | number | boolean | null }
  /** Reported locally as an `event` trigger. */
  | { type: 'track_event'; name: string };

/** A button tap on an in-app message. */
export interface PusheeInAppClickEvent {
  messageId: string;
  buttonId: string;
  action: PusheeInAppAction;
}
