import type { PluginListenerHandle } from '@capacitor/core';

import type { NativeInboxMessage, NativeInboxPage, NativeInitOptions, PusheeNativePlugin } from '../definitions';

// `any`: stands in for the three typed overloads of addListener.
type Listener = (payload: any) => void;

/** Records every bridge call; answers can be overridden per method. */
export class FakePlugin implements PusheeNativePlugin {
  calls: Array<[string, unknown]> = [];
  listeners = new Map<string, Listener[]>();
  removedHandles = 0;
  consentGiven = false;
  failures = new Map<string, unknown>();
  /** Inbox answers; set them per test. */
  inboxPage: NativeInboxPage = { messages: [], nextCursor: null, unreadCount: 0 };
  inboxUnread = 0;
  inboxMessage = (id: string, read: boolean): NativeInboxMessage => ({
    id,
    notificationId: 'n-1',
    title: 'Title',
    body: null,
    imageUrl: null,
    data: null,
    read,
    readAt: read ? '2026-12-06T10:00:00+00:00' : null,
    createdAt: '2026-12-06T09:30:00+00:00',
  });

  private record<T>(method: string, args: unknown, answer: T): Promise<T> {
    this.calls.push([method, args]);
    const failure = this.failures.get(method);
    if (failure !== undefined) return Promise.reject(failure);
    return Promise.resolve(answer);
  }

  methods(): string[] {
    return this.calls.map(([m]) => m);
  }

  emit(event: string, payload: unknown): void {
    for (const l of this.listeners.get(event) ?? []) l(payload);
  }

  configure(options: NativeInitOptions) {
    return this.record('configure', options, { consentGiven: this.consentGiven });
  }
  requestPermission() {
    return this.record('requestPermission', undefined, { granted: true });
  }
  login(options: { externalId: string; identityHash: string | null }) {
    return this.record('login', options, { id: 'sub-1', externalId: options.externalId, identityVerified: options.identityHash !== null });
  }
  logout(options: { removeTags: string[] }) {
    return this.record('logout', options, undefined);
  }
  setTags(options: { tags: Record<string, string | number | boolean | null> }) {
    const tags = Object.fromEntries(Object.entries(options.tags).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)]));
    return this.record('setTags', options, { tags });
  }
  removeTags(options: { keys: string[] }) {
    return this.record('removeTags', options, { tags: {} });
  }
  trackEvent(options: { name: string; properties: Record<string, string | number | boolean | null> | null; value: number | null }) {
    return this.record('trackEvent', options, undefined);
  }
  trackNotificationEvent(options: { notificationId: string; type: 'received' | 'opened' | 'clicked'; action: string | null }) {
    return this.record('trackNotificationEvent', options, undefined);
  }
  setConsentGiven(options: { given: boolean }) {
    return this.record('setConsentGiven', options, undefined);
  }
  enterLiveActivity(options: { activityId: string; activityType: string; token: string }) {
    return this.record('enterLiveActivity', options, undefined);
  }
  exitLiveActivity(options: { activityId: string }) {
    return this.record('exitLiveActivity', options, undefined);
  }
  setPushToStartToken(options: { activityType: string; token: string }) {
    return this.record('setPushToStartToken', options, undefined);
  }
  removePushToStartToken(options: { activityType: string }) {
    return this.record('removePushToStartToken', options, undefined);
  }
  setupDefaultLiveActivities() {
    return this.record('setupDefaultLiveActivities', undefined, undefined);
  }
  getSubscriberId() {
    return this.record('getSubscriberId', undefined, { subscriberId: 'sub-1' });
  }
  flush() {
    return this.record('flush', undefined, undefined);
  }
  provideIdentityHash(options: { requestId: string; identityHash: string | null }) {
    return this.record('provideIdentityHash', options, undefined);
  }
  inboxList(options: { limit: number; cursor: string | null; unreadOnly: boolean }) {
    return this.record('inboxList', options, this.inboxPage);
  }
  inboxUnreadCount() {
    return this.record('inboxUnreadCount', undefined, { unreadCount: this.inboxUnread });
  }
  inboxMarkRead(options: { messageId: string }) {
    return this.record('inboxMarkRead', options, this.inboxMessage(options.messageId, true));
  }
  inboxMarkUnread(options: { messageId: string }) {
    return this.record('inboxMarkUnread', options, this.inboxMessage(options.messageId, false));
  }
  inboxMarkAllRead() {
    return this.record('inboxMarkAllRead', undefined, { unreadCount: 0 });
  }
  inboxDelete(options: { messageId: string }) {
    return this.record('inboxDelete', options, undefined);
  }
  inAppAddTriggers(options: { triggers: Record<string, string | number | boolean> }) {
    return this.record('inAppAddTriggers', options, undefined);
  }
  inAppRemoveTriggers(options: { keys: string[] }) {
    return this.record('inAppRemoveTriggers', options, undefined);
  }
  inAppClearTriggers() {
    return this.record('inAppClearTriggers', undefined, undefined);
  }
  inAppTriggerEvent(options: { name: string }) {
    return this.record('inAppTriggerEvent', options, undefined);
  }
  inAppSetPaused(options: { paused: boolean }) {
    return this.record('inAppSetPaused', options, undefined);
  }
  addListener(event: string, listener: Listener): Promise<PluginListenerHandle> {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return Promise.resolve({
      remove: async () => {
        this.removedHandles++;
        this.listeners.set(event, (this.listeners.get(event) ?? []).filter((l) => l !== listener));
      },
    });
  }
}

/** Lets pending promise callbacks run. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
