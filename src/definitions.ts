import type { PluginListenerHandle } from '@capacitor/core';

import type { PusheeEventType, PusheeLogLevel, PusheeNotification, PusheeNotificationOpenedEvent } from './types';

/**
 * The raw native plugin (`registerPlugin('Pushee')`). Apps use the `Pushee` wrapper from the
 * package root, which validates input, maps errors and handles consent; this interface is the
 * bridge contract the iOS (Swift), Android (Java) and web implementations follow.
 */
export interface NativeInitOptions {
  appKey: string;
  appIdentifier?: string;
  logLevel: PusheeLogLevel;
  consentRequired: boolean;
  /** The JS side answers `identityHashRequested` events with `provideIdentityHash`. */
  useIdentityHashProvider: boolean;
  serviceWorkerPath?: string;
  openLaunchUrl: boolean;
}

export interface NativeIdentity {
  id: string | null;
  externalId: string | null;
  identityVerified: boolean;
}

export interface IdentityHashRequest {
  requestId: string;
  externalId: string;
}

/**
 * An inbox message as the native layers hand it over (camelCase, like `PusheeInboxMessage`). The
 * JS layer checks every field again before an app sees it.
 */
export interface NativeInboxMessage {
  id: string;
  notificationId: string;
  title: string;
  body: string | null;
  imageUrl: string | null;
  data: Record<string, unknown> | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NativeInboxPage {
  messages: NativeInboxMessage[];
  nextCursor: string | null;
  unreadCount: number;
}

/** A button tap on an in-app message as the native layers hand it over (checked again in JS). */
export interface NativeInAppClick {
  messageId: string;
  buttonId: string;
  /** `{ type, url? , key?, value?, name? }`, the button's action in the server's names. */
  action: { type: string; url?: string; key?: string; value?: string | number | boolean | null; name?: string };
}

export interface PusheeNativePlugin {
  /** Starts the native SDK (once; later calls resolve with the current state). Not named `init`: Objective-C reserves that family. */
  configure(options: NativeInitOptions): Promise<{ consentGiven: boolean }>;
  requestPermission(): Promise<{ granted: boolean }>;
  login(options: { externalId: string; identityHash: string | null }): Promise<NativeIdentity>;
  logout(options: { removeTags: string[] }): Promise<void>;
  setTags(options: { tags: Record<string, string | number | boolean | null> }): Promise<{ tags: Record<string, string> }>;
  removeTags(options: { keys: string[] }): Promise<{ tags: Record<string, string> }>;
  trackEvent(options: { name: string; properties: Record<string, string | number | boolean | null> | null; value: number | null }): Promise<void>;
  trackNotificationEvent(options: { notificationId: string; type: PusheeEventType; action: string | null }): Promise<void>;
  setConsentGiven(options: { given: boolean }): Promise<void>;
  enterLiveActivity(options: { activityId: string; activityType: string; token: string }): Promise<void>;
  exitLiveActivity(options: { activityId: string }): Promise<void>;
  setPushToStartToken(options: { activityType: string; token: string }): Promise<void>;
  removePushToStartToken(options: { activityType: string }): Promise<void>;
  setupDefaultLiveActivities(): Promise<void>;
  getSubscriberId(): Promise<{ subscriberId: string | null }>;
  flush(): Promise<void>;
  provideIdentityHash(options: { requestId: string; identityHash: string | null }): Promise<void>;
  /**
   * Message Center calls under `/api/v1/sdk/devices/{id}/inbox`, made by the native SDK's inbox
   * (Swift `pushee.inbox`, Android `Pushee.getInbox()`, web `Pushee.inbox`) with the device secret
   * and the device-call rules: network, 5xx and 429 retried with backoff; a 401 registers again
   * once and repeats the call. A message that is already gone resolves `inboxDelete`.
   */
  inboxList(options: { limit: number; cursor: string | null; unreadOnly: boolean }): Promise<NativeInboxPage>;
  inboxUnreadCount(): Promise<{ unreadCount: number }>;
  inboxMarkRead(options: { messageId: string }): Promise<NativeInboxMessage>;
  inboxMarkUnread(options: { messageId: string }): Promise<NativeInboxMessage>;
  inboxMarkAllRead(): Promise<{ unreadCount: number }>;
  inboxDelete(options: { messageId: string }): Promise<void>;
  /**
   * In-app messages, shown by the native SDK (Swift `pushee.inAppMessages`, Android
   * `Pushee.getInAppMessages()`, web `Pushee.inAppMessages` of pushee-web.js 1.2.0). Local state
   * only. iOS and the web keep triggers and the pause switch set before the SDK started (consent
   * pending) and hand them over when it starts.
   */
  inAppAddTriggers(options: { triggers: Record<string, string | number | boolean> }): Promise<void>;
  inAppRemoveTriggers(options: { keys: string[] }): Promise<void>;
  inAppClearTriggers(): Promise<void>;
  inAppTriggerEvent(options: { name: string }): Promise<void>;
  inAppSetPaused(options: { paused: boolean }): Promise<void>;
  addListener(event: 'notificationReceived', listener: (notification: PusheeNotification) => void): Promise<PluginListenerHandle>;
  addListener(event: 'notificationOpened', listener: (event: PusheeNotificationOpenedEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: 'inAppMessageClicked', listener: (click: NativeInAppClick) => void): Promise<PluginListenerHandle>;
  addListener(event: 'identityHashRequested', listener: (request: IdentityHashRequest) => void): Promise<PluginListenerHandle>;
}
