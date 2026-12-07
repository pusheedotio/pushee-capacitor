import type { PusheeNativePlugin } from './definitions';
import { PusheeError } from './errors';
import { checkListOptions, checkMessageId, countOrNull, normalizeMessage, normalizePage } from './inbox-model';
import { mountInbox } from './inbox-view';
import type {
  PusheeInboxListOptions,
  PusheeInboxMessage,
  PusheeInboxMountOptions,
  PusheeInboxPage,
  PusheeInboxView,
  Subscription,
} from './types';

/** `Pushee.inbox`: the Message Center of this device's owner (its verified user, else the device). */
export interface PusheeInboxApi {
  /** One page, newest first: `{ messages, nextCursor, unreadCount }`. Pass `nextCursor` as `cursor` for older messages. */
  list(options?: PusheeInboxListOptions): Promise<PusheeInboxPage>;
  /** Unread messages in the whole inbox. */
  unreadCount(): Promise<number>;
  /** Idempotent; resolves with the message. Does not report a push `opened` event. */
  markRead(id: string): Promise<PusheeInboxMessage>;
  /** Idempotent; resolves with the message. */
  markUnread(id: string): Promise<PusheeInboxMessage>;
  markAllRead(): Promise<void>;
  /** Deletes the message on every device of its owner; an id that is already gone resolves too. */
  delete(id: string): Promise<void>;
  /**
   * Called with the unread count now (when known) and whenever it changes. The count is refreshed
   * when the app comes back to the foreground, when a Pushee push arrives and after every change.
   */
  addUnreadCountListener(listener: (count: number) => void): Subscription;
  /** Renders the drop-in inbox (plain DOM) into `element`. */
  mount(element: HTMLElement, options?: PusheeInboxMountOptions): PusheeInboxView;
}

export interface InboxDeps {
  /** Runs a native call once the SDK is initialised and consent is given (else rejects); maps errors. */
  consented<T>(call: () => Promise<T>): Promise<T>;
  /** Whether `init` succeeded (the unread count is only refreshed then). */
  isReady(): boolean;
  /** Listens for Pushee pushes that arrive while the app runs. */
  onPushReceived(listener: () => void): Subscription;
}

/** Builds `Pushee.inbox` on top of the native plugin. */
export function createInbox(plugin: PusheeNativePlugin, deps: InboxDeps): PusheeInboxApi {
  let unread: number | null = null;
  const listeners = new Set<(count: number) => void>();
  let refreshing = false;
  let again = false;
  let watching = false;

  const setUnread = (count: number | null): void => {
    if (count === null || count === unread) return;
    unread = count;
    for (const listener of [...listeners]) {
      try {
        listener(count);
      } catch {
        // A listener's error is not the SDK's.
      }
    }
  };

  /** Fetches the unread count for the listeners (coalesced; errors are ignored). */
  const refreshUnread = (): void => {
    if (listeners.size === 0 || !deps.isReady()) return;
    if (refreshing) {
      again = true;
      return;
    }
    refreshing = true;
    again = false;
    void api
      .unreadCount()
      .catch(() => null)
      .then(() => {
        refreshing = false;
        if (again) refreshUnread();
      });
  };

  /** Once someone listens: refresh when the app comes back to the foreground and when a Pushee push arrives. */
  const watch = (): void => {
    if (watching) return;
    watching = true;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refreshUnread();
      });
    }
    deps.onPushReceived(() => refreshUnread());
  };

  const api: PusheeInboxApi = {
    async list(options) {
      const args = checkListOptions(options);
      const page = normalizePage(await deps.consented(() => plugin.inboxList(args)));
      setUnread(page.unreadCount);
      return page;
    },

    async unreadCount() {
      const answer = await deps.consented(() => plugin.inboxUnreadCount());
      const count = countOrNull(answer?.unreadCount);
      if (count === null) throw new PusheeError('request_failed', 'Unexpected inbox response.');
      setUnread(count);
      return count;
    },

    async markRead(id) {
      return mark(checkMessageId(id), true);
    },

    async markUnread(id) {
      return mark(checkMessageId(id), false);
    },

    async markAllRead() {
      const answer = await deps.consented(() => plugin.inboxMarkAllRead());
      setUnread(countOrNull(answer?.unreadCount) ?? 0);
    },

    async delete(id) {
      const messageId = checkMessageId(id);
      try {
        await deps.consented(() => plugin.inboxDelete({ messageId }));
      } catch (e) {
        // Already gone (another device deleted it, or it expired): that is what the app wanted.
        if (!(e instanceof PusheeError && e.status === 404)) throw e;
      }
      refreshUnread();
    },

    addUnreadCountListener(listener) {
      if (typeof listener !== 'function') throw new PusheeError('invalid_argument', 'addUnreadCountListener() needs a function.');
      listeners.add(listener);
      watch();
      if (unread !== null) {
        try {
          listener(unread);
        } catch {
          // A listener's error is not the SDK's.
        }
      } else {
        refreshUnread();
      }
      return {
        remove() {
          listeners.delete(listener);
        },
      };
    },

    mount(element, options) {
      return mountInbox(api, element, options ?? {}, {
        onUnreadCount: (fn) => {
          listeners.add(fn);
          watch();
          return { remove: () => void listeners.delete(fn) };
        },
      });
    },
  };

  async function mark(messageId: string, read: boolean): Promise<PusheeInboxMessage> {
    const raw = await deps.consented(() => (read ? plugin.inboxMarkRead({ messageId }) : plugin.inboxMarkUnread({ messageId })));
    const message = normalizeMessage(raw);
    if (message === null) throw new PusheeError('request_failed', 'Unexpected inbox response.');
    refreshUnread();
    return message;
  }

  return api;
}
