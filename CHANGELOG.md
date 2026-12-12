# Changelog

## 1.6.0

- Bundles the Swift SDK 1.3.0 and builds against `io.pushee:pushee-android` 1.4.0 (needed by this release). Both log tags the server left out at warning level: when the project declared a type for a tag key and a value does not fit it, that tag is not stored and the others are. `setTags` still resolves with the device's tag set.
- Android: `io.pushee:pushee-android` 1.3.0 and newer need `compileSdk` 36, Android Gradle Plugin 8.9.1 or newer and Kotlin 2.1 or newer in the app.
- Development dependencies: `@capacitor/core` and `@capacitor/android` 8.7.1.

## 1.5.1

- Built with TypeScript 6. The standalone Android build uses Android Gradle Plugin 9.5 and Gradle 9.9 (apps use their own). No API change.

## 1.5.0

- `Pushee.isConsentGiven()` tells whether consent was given (with `requiresConsent: true`), so the app can show the saved answer after a restart.

## 1.4.0

- In-app messages on the web: `Pushee.inAppMessages` (`addTrigger`, `addTriggers`, `removeTrigger`, `removeTriggers`, `clearTriggers`, `triggerEvent`, `pause`, `resume`, `addClickListener`) now delegates to the web SDK's `Pushee.inAppMessages` (needs `pushee-web.js` 1.2.0) instead of rejecting with `unsupported_platform`. Click events arrive in the same `{ messageId, buttonId, action }` shape as on iOS and Android. The web SDK only shows in-app messages to browsers subscribed to push. Triggers and the pause switch set before consent are kept and handed over when the web SDK starts. An older `pushee-web.js` still rejects with `unsupported_platform`.

## 1.3.0

- Launch URL: a tap on the notification itself (not an action button) opens its launch URL (http(s) in the browser or the app that handles it, other schemes as a deep link; unsafe URLs are refused). The native SDKs open it. Opt out with `openLaunchUrl: false` in `init()` and `plugins.Pushee.openLaunchUrl` in the config.
- New notification fields: `launchUrl` (`string | null`) and `silent` (`true` for a silent background push). On Android `pushee_url` now also stays in `data`.
- Silent pushes reach `addNotificationReceivedListener`. On iOS the app forwards `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)` to the new `PusheePlugin.didReceiveRemoteNotification(_:fetchCompletionHandler:)` and enables the Remote notifications background mode.
- Android: large icon and notification groups (with a summary) from the push, via `io.pushee:pushee-android` 1.2.0 (needed by this release). iOS: the Swift SDK's badge increment and the PR fixes from Swift SDK 1.2.0 (bundled).

## 1.2.0

- First public release on npm (`@pushee/capacitor`).
- In-app messages (`Pushee.inAppMessages`), shown by the native SDKs: iOS uses the Swift SDK's `pushee.inAppMessages`, Android the Android SDK's `Pushee.getInAppMessages()`. `addTrigger(key, value)`, `addTriggers(map)`, `removeTrigger(key)`, `removeTriggers(keys)`, `clearTriggers()`, `triggerEvent(name)`, `pause()` / `resume()` and `addClickListener(fn)` with `{ messageId, buttonId, action }`. Keys, event names and values are validated in TypeScript (`invalid_argument`). The calls work before consent in consent mode (local state only); the SDKs show nothing until consent is given, and iOS pauses in-app messages when consent is revoked. On the web the calls reject with `unsupported_platform`.
- The SDK started by `Pushee.init()` after the app came to the foreground now starts its first in-app session at once (needs the Swift SDK and `io.pushee:pushee-android` 1.1.0 from this release).

## 1.1.0 (not published)

- Removed: base URL option (`baseUrl` in `Pushee.init()` and in `plugins.Pushee` of the Capacitor config); the SDK always talks to https://pushee.io, and the web layer loads `https://pushee.io/sdk/pushee-web.js`.
- Message Center (inbox): `Pushee.inbox.list({ limit, cursor, unreadOnly })`, `unreadCount()`, `markRead(id)`, `markUnread(id)`, `markAllRead()`, `delete(id)` and `addUnreadCountListener(fn)` (refreshed when the app comes back to the foreground, when a Pushee push arrives and after every change). iOS uses the Swift SDK's `pushee.inbox`, Android the Android SDK's `Pushee.getInbox()` (needs `io.pushee:pushee-android` 1.1.0), the web the web SDK's `Pushee.inbox`, so the inbox shares their device secret, retries and 401 recovery.
- `Pushee.inbox.mount(element, options)`: a drop-in inbox in plain DOM (unread dot, relative times, refresh, load more and infinite scroll, tap to mark read with `onSelect`, delete, mark all read, empty and error states, light and dark, accessible labels). Message text is only ever set with `textContent`; images load only from `https` URLs.

## 1.0.0 (not published)

- First release: a Capacitor 8 plugin with the `@pushee/react-native-expo` API. iOS bridges the Pushee Swift SDK (Swift Package Manager), Android bridges `io.pushee:pushee-android`, the web bridges the Pushee web SDK. Registration, identity (with identity verification and a hash provider), tags, custom events, delivery events, notification listeners, privacy consent mode, iOS Live Activities (`unsupported_platform` elsewhere), native start from the Capacitor config, and a Notification Service Extension product for iOS rich pushes.
