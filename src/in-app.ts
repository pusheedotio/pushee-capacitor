import type { NativeInAppClick, PusheeNativePlugin } from './definitions';
import { PusheeError } from './errors';
import type { PusheeInAppAction, PusheeInAppClickEvent, PusheeInAppTriggerValue, Subscription } from './types';

const NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const BUTTON_ID_PATTERN = /^[a-z0-9_-]{1,32}$/;
export const MAX_TRIGGER_VALUE_LENGTH = 256;

/**
 * `Pushee.inAppMessages`: modals, banners, full-screen takeovers and cards shown inside the running
 * app by the native SDK (iOS: the Swift SDK, Android: the Android SDK). It fetches the messages when
 * a session starts and shows one when its triggers hold; these calls feed it the app's state.
 * Triggers and events are local only: nothing is sent to Pushee. Not available on the web
 * (`unsupported_platform`).
 */
export interface PusheeInAppMessagesApi {
  /**
   * Sets a trigger (memory only, cleared when the app process ends) and evaluates the messages.
   * Keys are 1 to 64 characters of `A-Z a-z 0-9 _ . : -`; values a string (at most 256
   * characters), a finite number or a boolean.
   */
  addTrigger(key: string, value: PusheeInAppTriggerValue): Promise<void>;
  /** Sets several triggers at once (one evaluation). */
  addTriggers(triggers: Record<string, PusheeInAppTriggerValue>): Promise<void>;
  removeTrigger(key: string): Promise<void>;
  removeTriggers(keys: string[]): Promise<void>;
  clearTriggers(): Promise<void>;
  /** Reports an app event for `event` triggers (local only). Names follow the trigger key rules, case sensitive. */
  triggerEvent(name: string): Promise<void>;
  /** While paused nothing is shown (evaluations are skipped, not queued). A message already on screen stays. */
  pause(): Promise<void>;
  /** Ends `pause()`; messages whose conditions hold now can show. */
  resume(): Promise<void>;
  /**
   * Called with the message id, the button id and its action when a button is tapped. The native
   * SDK performs the action itself (opens the URL, sets the tag, ...); the listener runs alongside it.
   */
  addClickListener(listener: (event: PusheeInAppClickEvent) => void): Subscription;
}

export interface InAppDeps {
  /** Runs a native call once `init` succeeded (else rejects with `not_initialized`); maps errors. */
  initialized<T>(call: () => Promise<T>): Promise<T>;
  /** `ios`, `android` or `web`. */
  platform(): string;
  /** Adds a native event listener; the subscription removes it. */
  listen(event: 'inAppMessageClicked', listener: (payload: unknown) => void): Subscription;
  warn(message: string): void;
}

function checkName(name: unknown, what: string): string {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new PusheeError('invalid_argument', `${what} are 1 to 64 characters from A-Z, a-z, 0-9, _ . : -`);
  }
  return name;
}

function checkValue(key: string, value: unknown): PusheeInAppTriggerValue {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new PusheeError('invalid_argument', `Trigger "${key}": numbers must be finite.`);
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_TRIGGER_VALUE_LENGTH) {
      throw new PusheeError('invalid_argument', `Trigger "${key}": strings are at most ${MAX_TRIGGER_VALUE_LENGTH} characters.`);
    }
    return value;
  }
  throw new PusheeError('invalid_argument', `Trigger "${key}": values are strings, numbers or booleans.`);
}

/** Checks a whole trigger map before anything is sent (all or nothing). */
export function checkTriggers(triggers: unknown): Record<string, PusheeInAppTriggerValue> {
  if (triggers === null || typeof triggers !== 'object' || Array.isArray(triggers)) {
    throw new PusheeError('invalid_argument', 'addTriggers() needs an object of trigger keys and values.');
  }
  const checked: Record<string, PusheeInAppTriggerValue> = {};
  for (const [key, value] of Object.entries(triggers as Record<string, unknown>)) {
    checked[checkName(key, 'Trigger keys')] = checkValue(key, value);
  }
  return checked;
}

/** The action of a click as the native layers hand it over, checked again; `null` when unusable. */
export function normalizeAction(raw: unknown): PusheeInAppAction | null {
  if (raw === null || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
  switch (a.type) {
    case 'dismiss':
    case 'request_push_permission':
      return { type: a.type };
    case 'open_url':
    case 'deep_link':
      return text(a.url) ? { type: a.type, url: a.url } : null;
    case 'set_tag': {
      if (!text(a.key)) return null;
      const v = a.value;
      if (v !== null && typeof v !== 'string' && typeof v !== 'boolean' && !(typeof v === 'number' && Number.isFinite(v))) return null;
      return { type: 'set_tag', key: a.key, value: v };
    }
    case 'track_event':
      return text(a.name) ? { type: 'track_event', name: a.name } : null;
    default:
      return null;
  }
}

/** A click event from the native layer, checked again; `null` when unusable. */
export function normalizeClick(raw: unknown): PusheeInAppClickEvent | null {
  if (raw === null || typeof raw !== 'object') return null;
  const c = raw as Partial<NativeInAppClick>;
  if (typeof c.messageId !== 'string' || c.messageId === '') return null;
  if (typeof c.buttonId !== 'string' || !BUTTON_ID_PATTERN.test(c.buttonId)) return null;
  const action = normalizeAction(c.action);
  if (action === null) return null;
  return { messageId: c.messageId, buttonId: c.buttonId, action };
}

/** Builds `Pushee.inAppMessages` on top of the native plugin. */
export function createInAppMessages(plugin: PusheeNativePlugin, deps: InAppDeps): PusheeInAppMessagesApi {
  const run = async (call: () => Promise<void>): Promise<void> => {
    if (deps.platform() === 'web') {
      throw new PusheeError('unsupported_platform', 'In-app messages are shown on iOS and Android; the web SDK does not show them.');
    }
    await deps.initialized(call);
  };

  return {
    async addTrigger(key, value) {
      const name = checkName(key, 'Trigger keys');
      const triggers = { [name]: checkValue(name, value) };
      await run(() => plugin.inAppAddTriggers({ triggers }));
    },

    async addTriggers(triggers) {
      const checked = checkTriggers(triggers);
      if (Object.keys(checked).length === 0) return;
      await run(() => plugin.inAppAddTriggers({ triggers: checked }));
    },

    async removeTrigger(key) {
      const name = checkName(key, 'Trigger keys');
      await run(() => plugin.inAppRemoveTriggers({ keys: [name] }));
    },

    async removeTriggers(keys) {
      if (!Array.isArray(keys)) throw new PusheeError('invalid_argument', 'removeTriggers() needs an array of keys.');
      const checked = keys.map((k) => checkName(k, 'Trigger keys'));
      if (checked.length === 0) return;
      await run(() => plugin.inAppRemoveTriggers({ keys: checked }));
    },

    async clearTriggers() {
      await run(() => plugin.inAppClearTriggers());
    },

    async triggerEvent(name) {
      const checked = checkName(name, 'Event names');
      await run(() => plugin.inAppTriggerEvent({ name: checked }));
    },

    async pause() {
      await run(() => plugin.inAppSetPaused({ paused: true }));
    },

    async resume() {
      await run(() => plugin.inAppSetPaused({ paused: false }));
    },

    addClickListener(listener) {
      if (typeof listener !== 'function') throw new PusheeError('invalid_argument', 'addClickListener() needs a function.');
      if (deps.platform() === 'web') {
        deps.warn('In-app messages are not shown on the web; the click listener is never called.');
        return { remove() {} };
      }
      return deps.listen('inAppMessageClicked', (payload) => {
        const click = normalizeClick(payload);
        if (click === null) {
          deps.warn('Ignored an in-app click the native layer sent in an unexpected shape.');
          return;
        }
        try {
          listener(click);
        } catch {
          // A listener's error is not the SDK's.
        }
      });
    },
  };
}
