import { Capacitor, registerPlugin } from '@capacitor/core';

import { createPushee } from './client';
import type { PusheeNativePlugin } from './definitions';

export { PusheeError } from './errors';
export type { PusheeErrorCode } from './errors';
export type { PusheeApi } from './client';
export type { PusheeInboxApi } from './inbox';
export type { PusheeInAppMessagesApi } from './in-app';
export { formatRelativeTime } from './inbox-model';
export { SDK_VERSION } from './version';
export { DEFAULT_LIVE_ACTIVITY_TYPE } from './liveActivities';
export type {
  EventPropertyValue,
  IdentityResult,
  PusheeAction,
  PusheeEventType,
  PusheeInAppAction,
  PusheeInAppClickEvent,
  PusheeInAppTriggerValue,
  PusheeInboxLabels,
  PusheeInboxListOptions,
  PusheeInboxMessage,
  PusheeInboxMountOptions,
  PusheeInboxPage,
  PusheeInboxView,
  PusheeInitOptions,
  PusheeLogLevel,
  PusheeNotification,
  PusheeNotificationOpenedEvent,
  Subscription,
  TagValue,
} from './types';

const native = registerPlugin<PusheeNativePlugin>('Pushee', {
  web: () => import('./web').then((m) => new m.PusheeWeb()),
});

/**
 * The Pushee SDK. Call `Pushee.init({ appKey })` once, as early as possible (in `main.ts`, before
 * the app renders), so the tap that launched the app is reported.
 */
export const Pushee = createPushee(native, () => Capacitor.getPlatform());

export default Pushee;
