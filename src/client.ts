import type { PluginListenerHandle } from '@capacitor/core';

import type { PusheeNativePlugin } from './definitions';
import { PusheeError, toPusheeError } from './errors';
import { validateCustomEvent } from './events';
import { createInAppMessages, type PusheeInAppMessagesApi } from './in-app';
import { createInbox, type PusheeInboxApi } from './inbox';
import { normalizeLiveActivityToken, validateLiveActivityId, validateLiveActivityType } from './liveActivities';
import { validateTags } from './tags';
import type {
  EventPropertyValue,
  IdentityResult,
  PusheeEventType,
  PusheeInitOptions,
  PusheeLogLevel,
  PusheeNotification,
  PusheeNotificationOpenedEvent,
  Subscription,
  TagValue,
} from './types';

const LOG_LEVELS: PusheeLogLevel[] = ['debug', 'info', 'warn', 'error', 'silent'];
const HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/** The public API (`Pushee` from the package root). */
export interface PusheeApi {
  /**
   * Starts the SDK. Call it once, as early as possible (for example in `main.ts`), so the tap that
   * launched the app is reported. Later calls return the first call's promise.
   */
  init(options: PusheeInitOptions): Promise<void>;
  /** Asks for notification permission. Resolves `true` when notifications can be shown. */
  requestPermission(): Promise<boolean>;
  /**
   * Sets the external id (your user id). Pass `identityHash` (HMAC-SHA256 of the external id with
   * the project's identity secret, computed by YOUR server) when the project uses identity verification.
   */
  login(externalId: string, options?: { identityHash?: string | null }): Promise<IdentityResult>;
  /** Clears the external id and optionally removes user-specific tags. The device stays registered. */
  logout(options?: { removeTags?: string[] }): Promise<void>;
  /** Merges tags (`null` removes a key). Resolves with the device's complete tag set. */
  setTags(tags: Record<string, TagValue>): Promise<Record<string, string>>;
  removeTags(keys: string[]): Promise<Record<string, string>>;
  /**
   * Tracks a custom event, e.g. `trackEvent('purchase', { sku: 'A-1' }, 9.99)`. Validated locally
   * (an invalid event rejects at once and is never queued), batched, queued until the device is
   * registered, and attributed to a Pushee notification opened in the last 24 hours. iOS and Android.
   */
  trackEvent(name: string, properties?: Record<string, EventPropertyValue> | null, value?: number | null): Promise<void>;
  /** Reports `received` / `opened` / `clicked` for a Pushee notification id (the SDK already reports `received` and `clicked`). */
  trackNotificationEvent(notificationId: string, type: PusheeEventType, action?: string | null): Promise<void>;
  /** With `consentRequired`: starts (true) or stops (false) talking to Pushee. Persisted on the device. */
  setConsentGiven(given: boolean): Promise<void>;
  /** Whether privacy consent is given (always `true` without `consentRequired`). Read it after `init()` resolved: before, the stored answer is not loaded yet. */
  isConsentGiven(): boolean;
  /** iOS: registers a running Live Activity's update token (lowercase hex) under `activityId`. Elsewhere: rejects with `unsupported_platform`. */
  enterLiveActivity(activityId: string, activityType: string, token: string): Promise<void>;
  /** iOS: removes this device's token for an ended Live Activity. */
  exitLiveActivity(activityId: string): Promise<void>;
  /** iOS 17.2+: registers the push-to-start token (lowercase hex) of an activity type. */
  setPushToStartToken(activityType: string, token: string): Promise<void>;
  /** iOS: removes the push-to-start token of an activity type. */
  removePushToStartToken(activityType: string): Promise<void>;
  /** iOS 16.1+: registers the tokens of the default `PusheeLiveActivityAttributes` type automatically. */
  setupDefaultLiveActivities(): Promise<void>;
  /** A Pushee push arrived while the app was in the foreground (iOS, Android). */
  addNotificationReceivedListener(listener: (notification: PusheeNotification) => void): Subscription;
  /** The user opened a Pushee push, also the one that launched the app (iOS, Android). */
  addNotificationOpenedListener(listener: (event: PusheeNotificationOpenedEvent) => void): Subscription;
  /** The subscriber id once the device is registered, else `null`. Safe to send to YOUR backend. */
  getSubscriberId(): Promise<string | null>;
  /** Resolves when queued work that can run right now has finished. */
  flush(): Promise<void>;
  /**
   * The Message Center (inbox) of this device's owner: `list`, `unreadCount`, `markRead`,
   * `markUnread`, `markAllRead`, `delete`, `addUnreadCountListener` and the drop-in `mount`.
   * Needs `init` (and consent in consent mode). Opening a message does not report a push `opened` event.
   */
  readonly inbox: PusheeInboxApi;
  /**
   * In-app messages (iOS, Android and the web): triggers, `triggerEvent`, `pause` / `resume` and a
   * click listener. The native SDK (on the web: the web SDK, for browsers subscribed to push)
   * fetches and shows the messages; nothing is fetched or shown without consent in consent mode.
   */
  readonly inAppMessages: PusheeInAppMessagesApi;
}

/**
 * Builds the public API on top of the native plugin. Validation, error mapping and the consent
 * gate live here, once for all three platforms; the native layers own registration, storage,
 * queueing and retries (the Swift SDK, the Android SDK, the web SDK).
 */
export function createPushee(plugin: PusheeNativePlugin, getPlatform: () => string): PusheeApi {
  let ready: Promise<void> | null = null;
  let logLevel: PusheeLogLevel = 'warn';
  let consentRequired = false;
  let consentGiven = true;
  /** Calls made before consent; they run, in order, once consent is given. */
  let held: Array<() => Promise<void>> = [];

  const warn = (message: string): void => {
    if (LOG_LEVELS.indexOf(logLevel) <= LOG_LEVELS.indexOf('warn')) console.warn(`[Pushee] ${message}`);
  };

  const native = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (e) {
      throw toPusheeError(e);
    }
  };

  const requireInit = (): Promise<void> =>
    ready ?? Promise.reject(new PusheeError('not_initialized', 'Call Pushee.init({ appKey }) first.'));

  const consentPending = (): boolean => consentRequired && !consentGiven;

  /** Identity and tags: held in memory until consent is given (never sent or stored before). */
  const gated = async <T>(call: () => Promise<T>): Promise<T> => {
    await requireInit();
    if (!consentPending()) return native(call);
    return new Promise<T>((resolve, reject) => {
      held.push(() => native(call).then(resolve, reject));
    });
  };

  /** Events and Live Activities: rejected before consent (they are time-bound; holding them would replay stale data). */
  const consented = async <T>(call: () => Promise<T>): Promise<T> => {
    await requireInit();
    if (consentPending()) throw new PusheeError('consent_required', 'Call Pushee.setConsentGiven(true) first.');
    return native(call);
  };

  const iosOnly = (): void => {
    if (getPlatform() !== 'ios') throw new PusheeError('unsupported_platform', 'Live Activities are only available on iOS.');
  };

  const listen = <E>(event: 'notificationReceived' | 'notificationOpened' | 'inAppMessageClicked', listener: (payload: E) => void): Subscription => {
    let removed = false;
    let handle: PluginListenerHandle | null = null;
    const add = plugin.addListener as (name: string, fn: (payload: E) => void) => Promise<PluginListenerHandle>;
    void add.call(plugin, event, listener).then(
      (h) => {
        if (removed) void h.remove();
        else handle = h;
      },
      (e: unknown) => warn(`Could not add the ${event} listener: ${toPusheeError(e).message}`),
    );
    return {
      remove() {
        if (removed) return;
        removed = true;
        if (handle !== null) void handle.remove();
      },
    };
  };

  const answerHashRequests = (provider: (externalId: string) => Promise<string | null>): void => {
    void plugin.addListener('identityHashRequested', ({ requestId, externalId }) => {
      void (async () => {
        let hash: string | null = null;
        try {
          const value = await provider(externalId);
          if (value !== null && HASH_PATTERN.test(value)) hash = value.toLowerCase();
          else if (value !== null) warn('identityHashProvider returned something that is not 64 hexadecimal characters; ignored.');
        } catch {
          warn('identityHashProvider threw; the SDK continues without a hash.');
        }
        await plugin.provideIdentityHash({ requestId, identityHash: hash }).catch(() => undefined);
      })();
    });
  };

  const api: PusheeApi = {
    init(options) {
      if (ready !== null) {
        warn('init() was called more than once; the first configuration stays in effect.');
        return ready;
      }
      if (typeof options?.appKey !== 'string' || options.appKey.trim() === '') {
        return Promise.reject(new PusheeError('invalid_argument', "init() needs the project's public app key (appKey)."));
      }
      if (options.logLevel !== undefined && LOG_LEVELS.includes(options.logLevel)) logLevel = options.logLevel;
      consentRequired = options.consentRequired === true;
      if (options.identityHashProvider !== undefined) answerHashRequests(options.identityHashProvider);
      ready = native(() =>
        plugin.configure({
          appKey: options.appKey.trim(),
          appIdentifier: options.appIdentifier,
          logLevel,
          consentRequired,
          useIdentityHashProvider: options.identityHashProvider !== undefined,
          serviceWorkerPath: options.serviceWorkerPath,
          openLaunchUrl: options.openLaunchUrl !== false,
        }),
      ).then((state) => {
        consentGiven = !consentRequired || state.consentGiven === true;
      });
      if (options.requestPermissionOnInit === true) {
        ready = ready.then(() =>
          native(() => plugin.requestPermission()).then(
            () => undefined,
            (e: unknown) => warn(`requestPermission failed: ${toPusheeError(e).message}`),
          ),
        );
      }
      // A failed init may be retried.
      const attempt = ready;
      attempt.catch(() => {
        if (ready === attempt) ready = null;
      });
      return attempt;
    },

    async requestPermission() {
      await requireInit();
      const { granted } = await native(() => plugin.requestPermission());
      return granted === true;
    },

    async login(externalId, options = {}) {
      if (typeof externalId !== 'string' || externalId.trim() === '') {
        throw new PusheeError('invalid_argument', 'login() needs a non-empty external id; use logout() to clear it.');
      }
      if (externalId.length > 255) throw new PusheeError('invalid_argument', 'The external id is at most 255 characters.');
      const identityHash = options.identityHash ?? null;
      if (identityHash !== null && !HASH_PATTERN.test(identityHash)) {
        throw new PusheeError('invalid_argument', 'identityHash must be 64 hexadecimal characters.');
      }
      const result = await gated(() => plugin.login({ externalId, identityHash }));
      return { id: result.id ?? null, externalId: result.externalId ?? null, identityVerified: result.identityVerified === true };
    },

    async logout(options = {}) {
      const removeTags = options.removeTags ?? [];
      if (removeTags.length > 0) validateTags(Object.fromEntries(removeTags.map((k) => [k, null])));
      await gated(() => plugin.logout({ removeTags }));
    },

    async setTags(tags) {
      validateTags(tags);
      const { tags: all } = await gated(() => plugin.setTags({ tags: { ...tags } }));
      return all ?? {};
    },

    async removeTags(keys) {
      if (!Array.isArray(keys)) throw new PusheeError('invalid_tags', 'removeTags() needs an array of keys.');
      validateTags(Object.fromEntries(keys.map((k) => [k, null])));
      const { tags: all } = await gated(() => plugin.removeTags({ keys: [...keys] }));
      return all ?? {};
    },

    async trackEvent(name, properties, value) {
      try {
        validateCustomEvent(name, properties, value);
      } catch (e) {
        if (e instanceof PusheeError) warn(`trackEvent: ${e.message} The event was not queued.`);
        throw e;
      }
      await consented(() =>
        plugin.trackEvent({
          name,
          properties: properties !== undefined && properties !== null && Object.keys(properties).length > 0 ? { ...properties } : null,
          value: value ?? null,
        }),
      );
    },

    async trackNotificationEvent(notificationId, type, action = null) {
      if (typeof notificationId !== 'string' || notificationId === '' || notificationId.length > 64) {
        throw new PusheeError('invalid_argument', 'notificationId must be 1 to 64 characters.');
      }
      if (type !== 'received' && type !== 'opened' && type !== 'clicked') {
        throw new PusheeError('invalid_argument', 'type must be received, opened or clicked.');
      }
      if (action !== null && (typeof action !== 'string' || action === '' || action.length > 64)) {
        throw new PusheeError('invalid_argument', 'action must be 1 to 64 characters.');
      }
      await consented(() => plugin.trackNotificationEvent({ notificationId, type, action }));
    },

    isConsentGiven() {
      return !consentPending();
    },

    async setConsentGiven(given) {
      if (typeof given !== 'boolean') throw new PusheeError('invalid_argument', 'setConsentGiven() needs true or false.');
      await requireInit();
      await native(() => plugin.setConsentGiven({ given }));
      consentGiven = given;
      if (!given) return;
      const pending = held;
      held = [];
      for (const run of pending) await run();
    },

    async enterLiveActivity(activityId, activityType, token) {
      iosOnly();
      const args = { activityId: validateLiveActivityId(activityId), activityType: validateLiveActivityType(activityType), token: normalizeLiveActivityToken(token) };
      await consented(() => plugin.enterLiveActivity(args));
    },

    async exitLiveActivity(activityId) {
      iosOnly();
      const args = { activityId: validateLiveActivityId(activityId) };
      await consented(() => plugin.exitLiveActivity(args));
    },

    async setPushToStartToken(activityType, token) {
      iosOnly();
      const args = { activityType: validateLiveActivityType(activityType), token: normalizeLiveActivityToken(token) };
      await consented(() => plugin.setPushToStartToken(args));
    },

    async removePushToStartToken(activityType) {
      iosOnly();
      const args = { activityType: validateLiveActivityType(activityType) };
      await consented(() => plugin.removePushToStartToken(args));
    },

    async setupDefaultLiveActivities() {
      iosOnly();
      await consented(() => plugin.setupDefaultLiveActivities());
    },

    addNotificationReceivedListener(listener) {
      return listen('notificationReceived', listener);
    },

    addNotificationOpenedListener(listener) {
      return listen('notificationOpened', listener);
    },

    async getSubscriberId() {
      if (ready === null) return null;
      await ready;
      const { subscriberId } = await native(() => plugin.getSubscriberId());
      return subscriberId ?? null;
    },

    async flush() {
      await requireInit();
      await native(() => plugin.flush());
    },

    inbox: createInbox(plugin, {
      // Interactive and time-bound like events: rejected before consent rather than held.
      consented: (call) => consented(call),
      isReady: () => ready !== null && !consentPending(),
      onPushReceived: (listener) => listen<PusheeNotification>('notificationReceived', (n) => {
        if (n?.notificationId) listener();
      }),
    }),

    inAppMessages: createInAppMessages(plugin, {
      // Local state, not sent anywhere: allowed before consent. The native SDK shows nothing until then.
      initialized: async (call) => {
        await requireInit();
        return native(call);
      },
      listen: (event, listener) => listen<unknown>(event, listener),
      warn,
    }),
  };
  return api;
}
