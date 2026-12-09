import { WebPlugin } from '@capacitor/core';

import type { NativeIdentity, NativeInAppClick, NativeInboxMessage, NativeInboxPage, NativeInitOptions, PusheeNativePlugin } from './definitions';
import { PusheeError, type PusheeErrorCode } from './errors';

/** The parts of the Pushee web SDK (`/sdk/pushee-web.js`, global `Pushee`) this plugin uses. */
export interface PusheeWebSdk {
  init(options: { appKey: string; prompt: false; serviceWorkerPath?: string }): Promise<{ supported: boolean }>;
  requestPermission(): Promise<string>;
  login(externalId: string, identityHash: string | null): Promise<unknown>;
  logout(): Promise<unknown>;
  setTags(tags: Record<string, string | number | boolean | null>): Promise<unknown>;
  getSubscriberId(): Promise<string | null>;
  /** The Message Center (pushee-web.js with the inbox); absent in older web SDKs. */
  inbox?: PusheeWebInbox;
  /** In-app messages (pushee-web.js 1.2.0); absent in older web SDKs. */
  inAppMessages?: PusheeWebInAppMessages;
}

/**
 * `Pushee.inAppMessages` of the web SDK. The calls are synchronous and throw an `Error` with
 * `code: 'invalid_argument'` for a bad key or value.
 */
export interface PusheeWebInAppMessages {
  addTriggers(triggers: Record<string, string | number | boolean>): void;
  removeTriggers(keys: string[]): void;
  clearTriggers(): void;
  triggerEvent(name: string): void;
  pause(): void;
  resume(): void;
  /** `listener({ messageId, buttonId, action })` before the web SDK performs the action; returns a remover. */
  addClickListener(listener: (click: NativeInAppClick) => void): () => void;
}

/** `Pushee.inbox` of the web SDK: same retry and 401 rules as its other device calls. */
export interface PusheeWebInbox {
  list(options: { limit: number; cursor: string | null; unreadOnly: boolean }): Promise<NativeInboxPage>;
  unreadCount(): Promise<number>;
  markRead(id: string): Promise<NativeInboxMessage>;
  markUnread(id: string): Promise<NativeInboxMessage>;
  markAllRead(): Promise<void>;
  delete(id: string): Promise<void>;
}

const CONSENT_KEY = 'pushee:capacitor:consent';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked (privacy mode, sandboxed iframe)
  }
}

function failed(error: unknown): PusheeError {
  if (error instanceof PusheeError) return error;
  const message = error instanceof Error ? error.message : 'The Pushee web SDK call failed.';
  return new PusheeError('request_failed', message);
}

/**
 * The web implementation: delegates to the Pushee web SDK (Web Push), served at
 * `https://pushee.io/sdk/pushee-web.js`. The script is loaded on `init` unless the page already has a
 * global `Pushee` (for example from your own bundle). Custom events, delivery events, the identity
 * hash provider and Live Activities are not part of the web SDK. In-app messages go to the web
 * SDK's `Pushee.inAppMessages`, which shows them to browsers subscribed to push.
 */
export class PusheeWeb extends WebPlugin implements PusheeNativePlugin {
  private sdk: PusheeWebSdk | null = null;
  private options: NativeInitOptions | null = null;
  private started: Promise<void> | null = null;
  /** In-app state set before the web SDK runs (consent pending), handed over when it starts. */
  private pendingTriggers: Record<string, string | number | boolean> = {};
  private pendingPaused = false;

  constructor(private readonly loadSdk: (src: string) => Promise<PusheeWebSdk> = loadScript) {
    super();
  }

  async configure(options: NativeInitOptions): Promise<{ consentGiven: boolean }> {
    const consentGiven = !options.consentRequired || storage()?.getItem(CONSENT_KEY) === '1';
    if (this.options === null) {
      this.options = options;
      if (options.useIdentityHashProvider) {
        console.warn('[Pushee] identityHashProvider is not available on the web; pass identityHash to login().');
      }
    }
    if (consentGiven) await this.start();
    return { consentGiven };
  }

  async requestPermission(): Promise<{ granted: boolean }> {
    if (this.sdk === null) {
      // Consent pending: ask without subscribing; the browser registers once consent is given.
      if (typeof Notification === 'undefined') return { granted: false };
      return { granted: (await Notification.requestPermission()) === 'granted' };
    }
    const sdk = this.sdk;
    const permission = await this.call(() => sdk.requestPermission());
    return { granted: permission === 'granted' };
  }

  async login(options: { externalId: string; identityHash: string | null }): Promise<NativeIdentity> {
    const sdk = this.requireSdk();
    const body = await this.call(() => sdk.login(options.externalId, options.identityHash));
    const response = (body ?? {}) as { id?: unknown; external_id?: unknown; identity_verified?: unknown };
    return {
      id: typeof response.id === 'string' ? response.id : null,
      externalId: typeof response.external_id === 'string' ? response.external_id : options.externalId,
      identityVerified: response.identity_verified === true,
    };
  }

  async logout(options: { removeTags: string[] }): Promise<void> {
    const sdk = this.requireSdk();
    if (options.removeTags.length > 0) {
      await this.call(() => sdk.setTags(Object.fromEntries(options.removeTags.map((k) => [k, null]))));
    }
    await this.call(() => sdk.logout());
  }

  async setTags(options: { tags: Record<string, string | number | boolean | null> }): Promise<{ tags: Record<string, string> }> {
    const sdk = this.requireSdk();
    const body = await this.call(() => sdk.setTags(options.tags));
    // Not subscribed yet: the web SDK applies the tags after subscribing and has no tag set to return.
    const tags = (body as { tags?: unknown } | undefined)?.tags;
    return { tags: tags !== null && typeof tags === 'object' ? (tags as Record<string, string>) : {} };
  }

  removeTags(options: { keys: string[] }): Promise<{ tags: Record<string, string> }> {
    return this.setTags({ tags: Object.fromEntries(options.keys.map((k) => [k, null])) });
  }

  async trackEvent(): Promise<void> {
    throw new PusheeError('unsupported_platform', 'Custom events are available on iOS and Android.');
  }

  async trackNotificationEvent(): Promise<void> {
    throw new PusheeError('unsupported_platform', 'The service worker reports web notification events itself.');
  }

  async setConsentGiven(options: { given: boolean }): Promise<void> {
    storage()?.setItem(CONSENT_KEY, options.given ? '1' : '0');
    // Revoking cannot stop a web SDK that already started; it stays stopped from the next page load.
    if (options.given && this.options !== null) await this.start();
  }

  async enterLiveActivity(): Promise<void> {
    throw liveActivitiesUnsupported();
  }

  async exitLiveActivity(): Promise<void> {
    throw liveActivitiesUnsupported();
  }

  async setPushToStartToken(): Promise<void> {
    throw liveActivitiesUnsupported();
  }

  async removePushToStartToken(): Promise<void> {
    throw liveActivitiesUnsupported();
  }

  async setupDefaultLiveActivities(): Promise<void> {
    throw liveActivitiesUnsupported();
  }

  // In-app messages: the web SDK's `Pushee.inAppMessages` (local state only, nothing is sent).
  async inAppAddTriggers(options: { triggers: Record<string, string | number | boolean> }): Promise<void> {
    if (this.sdk === null) {
      Object.assign(this.pendingTriggers, options.triggers);
      return;
    }
    this.inApp((m) => m.addTriggers(options.triggers));
  }

  async inAppRemoveTriggers(options: { keys: string[] }): Promise<void> {
    if (this.sdk === null) {
      for (const key of options.keys) delete this.pendingTriggers[key];
      return;
    }
    this.inApp((m) => m.removeTriggers(options.keys));
  }

  async inAppClearTriggers(): Promise<void> {
    if (this.sdk === null) {
      this.pendingTriggers = {};
      return;
    }
    this.inApp((m) => m.clearTriggers());
  }

  async inAppTriggerEvent(options: { name: string }): Promise<void> {
    // Before the web SDK runs there is no session to show anything in; the event has no effect (like native).
    if (this.sdk === null) return;
    this.inApp((m) => m.triggerEvent(options.name));
  }

  async inAppSetPaused(options: { paused: boolean }): Promise<void> {
    if (this.sdk === null) {
      this.pendingPaused = options.paused;
      return;
    }
    this.inApp((m) => (options.paused ? m.pause() : m.resume()));
  }

  async getSubscriberId(): Promise<{ subscriberId: string | null }> {
    const sdk = this.sdk;
    if (sdk === null) return { subscriberId: null };
    return { subscriberId: (await this.call(() => sdk.getSubscriberId())) ?? null };
  }

  async flush(): Promise<void> {
    // The web SDK sends at once; there is no queue to flush.
  }

  async provideIdentityHash(): Promise<void> {
    // Never requested on the web.
  }

  inboxList(options: { limit: number; cursor: string | null; unreadOnly: boolean }): Promise<NativeInboxPage> {
    return this.inbox((inbox) => inbox.list(options));
  }

  async inboxUnreadCount(): Promise<{ unreadCount: number }> {
    return { unreadCount: await this.inbox((inbox) => inbox.unreadCount()) };
  }

  inboxMarkRead(options: { messageId: string }): Promise<NativeInboxMessage> {
    return this.inbox((inbox) => inbox.markRead(options.messageId));
  }

  inboxMarkUnread(options: { messageId: string }): Promise<NativeInboxMessage> {
    return this.inbox((inbox) => inbox.markUnread(options.messageId));
  }

  async inboxMarkAllRead(): Promise<{ unreadCount: number }> {
    await this.inbox((inbox) => inbox.markAllRead());
    return { unreadCount: 0 };
  }

  inboxDelete(options: { messageId: string }): Promise<void> {
    return this.inbox((inbox) => inbox.delete(options.messageId));
  }

  private start(): Promise<void> {
    if (this.started === null) {
      const options = this.options as NativeInitOptions;
      this.started = (async () => {
        const sdk = await this.loadSdk('https://pushee.io/sdk/pushee-web.js');
        await sdk.init({ appKey: options.appKey, prompt: false, serviceWorkerPath: options.serviceWorkerPath });
        this.sdk = sdk;
        this.startInApp(sdk);
      })();
      const attempt = this.started;
      attempt.catch(() => {
        if (this.started === attempt) this.started = null;
      });
    }
    return this.started.catch((e: unknown) => {
      throw failed(e);
    });
  }

  /** Forwards the web SDK's in-app clicks as `inAppMessageClicked` and hands over the pending state. */
  private startInApp(sdk: PusheeWebSdk): void {
    const inApp = sdk.inAppMessages;
    if (inApp === undefined) return;
    inApp.addClickListener((click) => this.notifyListeners('inAppMessageClicked', click));
    try {
      if (Object.keys(this.pendingTriggers).length > 0) inApp.addTriggers(this.pendingTriggers);
      if (this.pendingPaused) inApp.pause();
    } catch {
      // Checked in TypeScript before they were kept; nothing to report this late.
    }
    this.pendingTriggers = {};
    this.pendingPaused = false;
  }

  /** Runs a web SDK in-app call; its `invalid_argument` errors keep their code. */
  private inApp(fn: (inApp: PusheeWebInAppMessages) => void): void {
    const inApp = this.requireSdk().inAppMessages;
    if (inApp === undefined) {
      throw new PusheeError('unsupported_platform', 'This Pushee web SDK has no in-app messages; serve pushee-web.js 1.2.0 or newer.');
    }
    try {
      fn(inApp);
    } catch (e) {
      throw webSdkFailed(e, 'The in-app call failed.');
    }
  }

  private requireSdk(): PusheeWebSdk {
    if (this.sdk === null) throw new PusheeError('not_initialized', 'The Pushee web SDK is not running.');
    return this.sdk;
  }

  /** Runs a web SDK inbox call; its errors keep their code and HTTP status. */
  private async inbox<T>(fn: (inbox: PusheeWebInbox) => Promise<T>): Promise<T> {
    const inbox = this.requireSdk().inbox;
    if (inbox === undefined) throw new PusheeError('unsupported_platform', 'This Pushee web SDK has no inbox; serve a newer pushee-web.js.');
    try {
      return await fn(inbox);
    } catch (e) {
      throw webSdkFailed(e, 'The inbox call failed.');
    }
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw failed(e);
    }
  }
}

const WEB_CODES: Record<string, PusheeErrorCode> = {
  invalid_argument: 'invalid_argument',
  not_registered: 'not_registered',
  unauthenticated: 'unauthenticated',
  unsupported: 'unsupported_platform',
};

/** A web SDK inbox or in-app error (`Error` with `code`, `status`, `fields`) as a PusheeError. */
function webSdkFailed(error: unknown, fallback: string): PusheeError {
  if (error instanceof PusheeError) return error;
  const e = (error ?? {}) as { message?: unknown; code?: unknown; status?: unknown; fields?: unknown };
  const code = (typeof e.code === 'string' ? WEB_CODES[e.code] : undefined) ?? 'request_failed';
  const message = typeof e.message === 'string' && e.message !== '' ? e.message.replace(/^Pushee: /, '') : fallback;
  const status = typeof e.status === 'number' ? e.status : null;
  const fields = Array.isArray(e.fields) ? e.fields.filter((f): f is string => typeof f === 'string') : [];
  return new PusheeError(code, message, status, fields);
}

function liveActivitiesUnsupported(): PusheeError {
  return new PusheeError('unsupported_platform', 'Live Activities are only available on iOS.');
}

function globalSdk(): PusheeWebSdk | null {
  const candidate = (globalThis as { Pushee?: unknown }).Pushee as Partial<PusheeWebSdk> | undefined;
  return candidate !== undefined && typeof candidate.init === 'function' ? (candidate as PusheeWebSdk) : null;
}

/** Uses a global `Pushee` web SDK when present, else loads `src` with a script tag. */
export function loadScript(src: string): Promise<PusheeWebSdk> {
  const existing = globalSdk();
  if (existing !== null) return Promise.resolve(existing);
  if (typeof document === 'undefined') return Promise.reject(new PusheeError('unsupported_platform', 'No document to load the Pushee web SDK into.'));
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      const sdk = globalSdk();
      if (sdk !== null) resolve(sdk);
      else reject(new PusheeError('request_failed', `${src} did not define the Pushee web SDK.`));
    };
    script.onerror = () => reject(new PusheeError('request_failed', `Could not load ${src}.`));
    document.head.appendChild(script);
  });
}
