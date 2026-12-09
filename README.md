# @pushee/capacitor

[![CI](https://github.com/pusheedotio/pushee-capacitor/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/pusheedotio/pushee-capacitor/actions/workflows/ci.yml)

Pushee push notifications for Capacitor apps (Ionic, Vue, React, Angular, plain TypeScript), through [Pushee](https://pushee.io), the EU-hosted OneSignal alternative. One TypeScript API on three platforms:

| Platform | Bridges | Delivers through |
| --- | --- | --- |
| iOS | the [Pushee Swift SDK](https://github.com/pusheedotio/pushee-swift) (bundled in the npm package) | APNs |
| Android | the Pushee Android SDK (`io.pushee:pushee-android` from Maven Central) | Firebase Cloud Messaging |
| Web | the Pushee web SDK (`https://pushee.io/sdk/pushee-web.js`) | Web Push |

The native SDKs do the work (device secret in the Keychain / Android Keystore, registration on every launch, the offline queue, retries, notification display); this plugin maps calls and events and validates input in TypeScript, so a wrong call fails at once, without a request. The API mirrors `@pushee/react-native-expo`.

- Capacitor 8+, iOS 15+ (Swift Package Manager), Android 7 (API 24)+.
- **Replaces `@capacitor/push-notifications`** for Pushee pushes. Do not use both: Android delivers FCM messages to one service only.

## Quickstart

You need a Pushee project with an iOS and/or Android app (bundle id / application id = your Capacitor `appId`), its **public app key** (`pk_...`) and, for the test send, a **REST key** (`sk_...`).

**1. Install**

```bash
npm install @pushee/capacitor
npx cap sync
```

The Android part pulls `io.pushee:pushee-android` from Maven Central (`mavenCentral()` is in every Capacitor project's repositories).

**2. Push credentials (once per app)**

- **iOS:** create an **APNs key** in the Apple Developer portal and upload the `.p8` with its key id and team id in the Pushee dashboard (project, iOS app). In Xcode, add the **Push Notifications** capability to the App target, and forward the APNs token to Capacitor in `AppDelegate.swift` (the same lines `@capacitor/push-notifications` needs):

  ```swift
  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
      NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
      NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
  }
  ```

- **Android:** add an Android app in the Firebase console, put its **`google-services.json`** into `android/app/` (the Capacitor template applies the Google services plugin when the file exists) and upload a Firebase **service account JSON** in the Pushee dashboard (project, Android app).
- **Web:** add the site in the Pushee dashboard and put a `pushee-sw.js` into your app's public folder (served from your app's origin as `/pushee-sw.js`, or pass `serviceWorkerPath`) with the one line `importScripts('https://pushee.io/sdk/pushee-sw.js');`.

**3. Configure** (`capacitor.config.ts`; recommended, so the SDK starts before the web view and the tap that launched the app is never missed)

```ts
plugins: {
  Pushee: {
    appKey: 'pk_your_public_app_key',
  },
},
```

**4. Code** (in `main.ts`, before your app renders)

```ts
import { Pushee } from '@pushee/capacitor';

Pushee.addNotificationOpenedListener(({ notification, actionId }) => {
  const link = notification.data.deep_link; // your own data key
  if (link) router.push(link);
});

await Pushee.init({ appKey: 'pk_your_public_app_key' });

// When it makes sense in your onboarding (on the web: from a click):
await Pushee.requestPermission();

// After your own login; the identity hash comes from YOUR server:
await Pushee.login(user.id, { identityHash });
await Pushee.setTags({ plan: 'pro', level: 7 });
await Pushee.trackEvent('purchase', { sku: 'A-1' }, 9.99);
```

Use the same `appKey` and `consentRequired` in the config and in `init()`: the SDK starts once, with the first options it sees.

**5. Run on a device and send a push** (the subscriber id is `await Pushee.getSubscriberId()`, also in the dashboard):

```bash
npx cap run ios        # a real iPhone (or an Apple-silicon simulator)
npx cap run android

curl -X POST https://pushee.io/api/v1/notifications \
  -H 'Authorization: Bearer sk_your_rest_key' \
  -H 'Content-Type: application/json' -H 'Accept: application/json' \
  -d '{"title":"Hello","body":"From Pushee","subscriber_ids":["<subscriber id>"]}'
```

## API

| Call | |
| --- | --- |
| `Pushee.init({ appKey, appIdentifier?, identityHashProvider?, requestPermissionOnInit?, logLevel?, consentRequired?, serviceWorkerPath?, openLaunchUrl? })` | Once per launch; later calls return the first promise. |
| `Pushee.requestPermission(): Promise<boolean>` | iOS alert/sound/badge, Android 13+ `POST_NOTIFICATIONS`, the browser's notification permission (then subscribes). |
| `Pushee.login(externalId, { identityHash? })` | Resolves `{ id, externalId, identityVerified }`. |
| `Pushee.logout({ removeTags? })` | Clears the external id (and the given tags). The device stays registered. |
| `Pushee.setTags(tags)` / `Pushee.removeTags(keys)` | Merge; `null` removes. Validated locally (100 per call, keys `[A-Za-z0-9_.:-]{1,64}`, no `pushee_` prefix, values up to 256 characters). Resolves the full tag set. |
| `Pushee.trackEvent(name, properties?, value?)` | Custom event. Validated locally (`invalid_event`, never queued), batched, attributed to a Pushee notification opened in the last 24 hours. iOS and Android. |
| `Pushee.trackNotificationEvent(notificationId, type, action?)` | `received` / `opened` / `clicked`; the SDK reports `received` and `clicked` itself. iOS and Android. |
| `Pushee.setConsentGiven(given)` | With `consentRequired`. Persisted on the device. |
| `Pushee.isConsentGiven()` | Whether consent is given (always `true` without `consentRequired`); read it after `init()` resolved. |
| `Pushee.addNotificationReceivedListener(fn)` / `addNotificationOpenedListener(fn)` | Return `{ remove() }`. iOS and Android. The notification has `launchUrl` (`string \| null`, also kept in `data` on Android) and `silent` (`true` for a background push that showed nothing). |
| `Pushee.getSubscriberId(): Promise<string \| null>` | Safe to send to YOUR backend. |
| `Pushee.flush()` | Resolves when queued work that can run now has finished. |
| `Pushee.inbox.*` | The Message Center, see [Message Center (inbox)](#message-center-inbox). |
| `Pushee.inAppMessages.*` | Triggers, events, pause and a click listener for in-app messages, see [In-app messages](#in-app-messages). iOS, Android and the web (browsers subscribed to push). |
| `Pushee.enterLiveActivity(activityId, activityType, token)`, `exitLiveActivity(activityId)`, `setPushToStartToken(activityType, token)`, `removePushToStartToken(activityType)`, `setupDefaultLiveActivities()` | iOS Live Activities (16.1+, push-to-start 17.2+). Android and web: reject with `unsupported_platform`. |

Errors are `PusheeError` with `code` (`not_initialized`, `invalid_tags`, `invalid_event`, `invalid_argument`, `unauthenticated`, `subscriber_limit_reached`, `not_registered`, `request_failed`, `storage_failed`, `consent_required`, `unsupported_platform`), `status` (HTTP status from the server, else `null`) and `fields` (field names of a 422, never the values).

### Launch URL and silent pushes

- **Launch URL:** a tap on the notification itself (not an action button) opens its launch URL: http(s) in the browser or the app that handles the link, other schemes as a deep link. Unsafe URLs (`javascript:`, `data:`, `file:` ...) are never opened. Turn it off with `openLaunchUrl: false` in `init()` and `plugins.Pushee.openLaunchUrl: false` in the config, and open `notification.launchUrl` yourself in the opened listener.
- **Silent pushes** reach `addNotificationReceivedListener` with `silent: true`. Android needs nothing extra. On iOS, enable **Background Modes > Remote notifications** and forward background pushes in `AppDelegate.swift`:

  ```swift
  import PusheePlugin

  func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
      PusheePlugin.didReceiveRemoteNotification(userInfo, fetchCompletionHandler: completionHandler)
  }
  ```

### Platform differences

- **iOS offline:** the Swift SDK answers `login` / tags calls it could not send yet with an error (`not_registered` or `request_failed`, with `data.queued` on the native error) and sends them on its own later; do not repeat the call. Android waits and resolves when the server accepted the call.
- **Web:** custom events, delivery events (the service worker reports them), notification listeners, the identity hash provider and Live Activities are not available. In-app messages are shown only to browsers subscribed to push (see [In-app messages](#in-app-messages)). `login` and `setTags` before the browser subscribed resolve at once (`id: null`, an empty tag set) and are applied when it subscribes. The inbox needs a subscribed browser (`not_registered` before).
- **`appIdentifier`** and **`identityHashProvider`** are native only. The provider must answer within 30 seconds. With the SDK started from the Capacitor config, set `plugins.Pushee.identityHashProvider: true` as well (Android reads its options once, at start).

## Message Center (inbox)

A notification sent with `"inbox": true` also lands in the inbox of each recipient: the device's own, or the inbox its identity-verified user shares across devices. All calls need `init` (and consent in consent mode; before it they reject with `consent_required`). iOS, Android and the web each use their native SDK's inbox, so the device secret, retries (network errors, 5xx and 429 with backoff, honouring `Retry-After`) and the 401 recovery (register again once, repeat the call) are the same as for tags and events.

```ts
const page = await Pushee.inbox.list({ limit: 20 });          // { messages, nextCursor, unreadCount }, newest first
const older = await Pushee.inbox.list({ cursor: page.nextCursor });
await Pushee.inbox.markRead(page.messages[0].id);              // resolves with the message
await Pushee.inbox.markUnread(id);
await Pushee.inbox.markAllRead();
await Pushee.inbox.delete(id);                                 // gone on every device; an id that is already gone resolves
const count = await Pushee.inbox.unreadCount();

const badge = Pushee.inbox.addUnreadCountListener((n) => setBadge(n)); // now (when known) and on every change
badge.remove();
```

A message is `{ id, notificationId, title, body, imageUrl, data, read, readAt, createdAt }` (`imageUrl` is `https` or `null`, times are ISO 8601). The unread count is refreshed while a listener is attached: when the app comes back to the foreground, when a Pushee push arrives (iOS, Android) and after every mark or delete. Opening a message from the inbox does **not** report a push `opened` event; call `trackEvent` if you want to count it. Invalid arguments (`limit` outside 1 to 50, an empty `cursor` or id) reject with `invalid_argument` before anything is sent; a stale cursor rejects with `status` 422.

### Drop-in view

Capacitor apps are web apps, so the ready-made inbox is plain DOM, no framework:

```ts
const view = Pushee.inbox.mount(document.getElementById('inbox')!, {
  onSelect: (message) => {
    const link = message.data?.deep_link;
    if (typeof link === 'string') router.push(link);
  },
  onError: (error) => console.warn(error.code, error.message), // a PusheeError
  // pageSize: 20, unreadOnly: false, title: 'Inbox' | false, locale: 'de', allowDelete: true,
  // showMarkAllRead: true, colorScheme: 'auto' | 'light' | 'dark', formatTime: (iso) => ..., labels: { ... }
});
view.refresh();
view.unmount();
```

It shows each message with an unread dot, title, body, image and relative time (`Intl.RelativeTimeFormat`), a refresh button, "Mark all read", a delete button per row, and loads older pages when "Load more" scrolls into view. Tapping a message marks it read and calls `onSelect`. Empty, loading and error states (with "Try again") are built in, and so are screen reader labels (`labels` translates every text). It follows `prefers-color-scheme`; theme it with the `--pushee-inbox-*` CSS variables on `.pushee-inbox`. Message text is set with `textContent` only and images load only from `https` URLs.

## In-app messages

Modals, banners, full-screen takeovers and cards you create in the dashboard (**In-app messages**) are shown inside the running app by the native SDK: the Swift SDK on iOS, the Android SDK on Android, the Pushee web SDK (`pushee-web.js` 1.2.0) on the web. On iOS and Android they need no push permission; on the web see below. The SDK fetches the active messages when a session starts (the app comes to the foreground for the first time, or again after 30 minutes in the background), keeps them for offline use, and shows the one with the highest priority when its triggers hold, one at a time, over the web view. Impressions, clicks and dismissals are reported by the SDK.

```ts
await Pushee.inAppMessages.addTrigger('level', 7);                  // string (max 256), finite number or boolean
await Pushee.inAppMessages.addTriggers({ plan: 'free', beta: true });
await Pushee.inAppMessages.removeTrigger('level');                  // also removeTriggers(keys), clearTriggers()
await Pushee.inAppMessages.triggerEvent('checkout_done');           // for "event" triggers; local only, nothing is sent

await Pushee.inAppMessages.pause();                                 // e.g. during checkout: nothing is shown
await Pushee.inAppMessages.resume();

const clicks = Pushee.inAppMessages.addClickListener(({ messageId, buttonId, action }) => {
  analytics.track('in_app_click', { messageId, buttonId, type: action.type });
});
clicks.remove();
```

- **Triggers** live in memory and are cleared when the app process ends. Keys and event names are 1 to 64 characters of `A-Z a-z 0-9 _ . : -` (case sensitive); invalid ones reject with `invalid_argument` before anything reaches the native SDK. While paused, evaluations are skipped, not queued; a message already on screen stays.
- **Button actions** are performed by the native SDK: `open_url` opens the browser, `deep_link` hands the URL to the system so your app's own URL handling receives it (Capacitor: `App.addListener('appUrlOpen', ...)` for your scheme), `request_push_permission` asks like `requestPermission()`, `set_tag` sets the tag, `track_event` counts as `triggerEvent`. The click listener gets `{ messageId, buttonId, action }`, with `action` one of `{ type: 'dismiss' }`, `{ type: 'open_url' | 'deep_link', url }`, `{ type: 'request_push_permission' }`, `{ type: 'set_tag', key, value }`, `{ type: 'track_event', name }`. It arrives over the bridge, so it runs alongside the action, not before it.
- **Consent:** the calls only change local state, so they work before consent in consent mode; nothing is fetched, shown, stored or reported until `setConsentGiven(true)`. On iOS, revoking consent also pauses in-app messages for the rest of the launch.
- **Start:** messages can show as soon as the SDK starts. With `appKey` in the Capacitor config the SDK starts before the web view; with `Pushee.init()` from JavaScript, the session starts when `init` (or consent) arrives.
- **Web:** the calls go to the web SDK's `Pushee.inAppMessages`, which draws the messages in a shadow root over the page. The web SDK only shows in-app messages to a browser **subscribed to push** (permission granted and registered); before that it fetches nothing, and triggers and events simply stay in memory. A session spans page loads (a new one starts after 30 minutes away); triggers live as long as the page. Clicks reach `addClickListener` with the same `{ messageId, buttonId, action }` as on iOS and Android, before the web SDK performs the action. `open_url` opens a new tab; `deep_link` navigates the page when the URL is http(s) and otherwise does nothing beyond the click listener (route your custom scheme there). `request_push_permission` asks from the click, `set_tag` and `track_event` work as on the phone. Triggers and the pause switch set before consent are kept and handed over when the web SDK starts; an event reported before that is dropped. A `pushee-web.js` older than 1.2.0 rejects the calls with `unsupported_platform`.

## Privacy consent

```ts
await Pushee.init({ appKey: 'pk_...', consentRequired: true }); // also consentRequired: true in the config
// after your consent dialog:
await Pushee.setConsentGiven(true);
```

Before consent the SDK sends nothing and stores nothing it would send: iOS does not create the Swift SDK, Android's SDK waits, the web SDK is not loaded. `login`, `logout` and tag calls made before consent wait in memory and run, in order, once consent is given; events and Live Activity calls reject with `consent_required`. Revoking stops the JavaScript calls at once and Android's SDK immediately; on iOS and the web, work already queued may still go out until the next launch. Revoking deletes nothing on the server (erasure: `DELETE /api/v1/subscribers/{id}` from your backend).

## Images and buttons on iOS

Pushee sets `mutable-content: 1` for pushes with an image or buttons; showing them needs a Notification Service Extension. In Xcode add a **Notification Service Extension** target, add the `PusheeNotificationService` product of this package to it (File, Add Package Dependencies, Add Local, `node_modules/@pushee/capacitor`), and follow step 5 of the Swift SDK's README (`PusheeNotificationServiceHandler`, App Group and Keychain Sharing). Then tell the plugin the shared groups:

```ts
plugins: { Pushee: { appKey: 'pk_...', appGroup: 'group.com.acme.app.pushee', keychainAccessGroup: 'ABCDE12345.com.acme.app.shared' } }
```

Android needs nothing extra: the SDK draws image and buttons itself for foreground pushes; in the background the system shows the notification without buttons.

## How it works

- **iOS** bridges the Swift SDK (`Pushee(appKey:options:)`). Its notification-center delegate reports `received` / `clicked` and forwards to Capacitor's own delegate, so local notifications keep working. The APNs token arrives through Capacitor's `capacitorDidRegisterForRemoteNotifications` notification. Swift Package Manager cannot depend on a subfolder of a git repository, so the Swift SDK's sources are copied into `ios/Vendor` (`npm run sync:ios`, automatic on `npm pack`) and built as local targets. CocoaPods is not supported.
- **Android** bridges `io.pushee:pushee-android` (Java, no Kotlin plugin needed in the app). The SDK's `FirebaseMessagingService` and activities come with the library's manifest.
- **Web** loads `https://pushee.io/sdk/pushee-web.js` (or uses a global `Pushee` you bundled) and starts it with its soft prompt off.
- **In-app messages:** the native SDKs fetch, evaluate and draw them (Swift `pushee.inAppMessages`, Android `Pushee.getInAppMessages()`, which needs `io.pushee:pushee-android` 1.1.0, web `Pushee.inAppMessages` of `pushee-web.js` 1.2.0); the JavaScript layer validates triggers and event names and checks every click event again.
- **Inbox:** the native layers make the calls (Swift `pushee.inbox`, Android `Pushee.getInbox()`, web `Pushee.inbox`) because only they hold the device secret; the JavaScript layer validates arguments, checks every answer again, keeps the unread count and renders the drop-in view.

## Development

```bash
npm install
npm test            # the TypeScript layer (validation, consent, error mapping, web bridge, inbox and its view, in-app messages)
npm run lint        # type check
npm run build       # dist/esm
npm run verify:ios      # copies the Swift SDK into ios/Vendor and builds the plugin for iOS (Xcode; maintainers only)
npm run verify:android  # builds the Android library (needs the Android SDK, JDK 17+)
```

`example/` is a minimal Capacitor app with every call behind a button (`cd example && npm install && npm run android`).

### Not verified on a device

The TypeScript layer has unit tests and both native layers compile, but these paths need a phone and push credentials and have not been run on one yet: APNs token forwarding and the notification delegate chain with Capacitor's, Android FCM delivery and the launch-tap intent, the identity hash round trip through the bridge, consent across relaunch, the inbox against a server through each native SDK and the drop-in view in a real web view, opening the launch URL and silent pushes through the iOS AppDelegate, in-app messages drawn over the Capacitor web view (sessions, triggers from JavaScript, button actions and the click event through the bridge, deep links reaching `appUrlOpen`), and the web bridge in a real browser (including in-app messages through the web SDK).
