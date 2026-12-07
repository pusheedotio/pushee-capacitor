import Capacitor
import Foundation
import Pushee
import UserNotifications

/// Capacitor bridge to the Pushee Swift SDK. The SDK does the work (Keychain device secret,
/// registration, queue, retries, notification delegate); this class maps calls and events.
///
/// The APNs token arrives through Capacitor's `.capacitorDidRegisterForRemoteNotifications`
/// notification, which the app's `AppDelegate` posts (see the README). With `appKey` in the
/// plugin's Capacitor configuration, the SDK starts natively when the bridge loads, before the web
/// view, so the tap that launched the app is never missed; otherwise it starts on `Pushee.init()`.
@objc(PusheePlugin)
public class PusheePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PusheePlugin"
    public let jsName = "Pushee"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTags", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeTags", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "trackEvent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "trackNotificationEvent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setConsentGiven", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enterLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exitLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPushToStartToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removePushToStartToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setupDefaultLiveActivities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSubscriberId", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "flush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "provideIdentityHash", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxUnreadCount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxMarkRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxMarkUnread", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxMarkAllRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inboxDelete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inAppAddTriggers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inAppRemoveTriggers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inAppClearTriggers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inAppTriggerEvent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "inAppSetPaused", returnType: CAPPluginReturnPromise),
    ]

    private static let consentKey = "io.pushee.capacitor.consentGiven"
    private static let hashTimeout: UInt64 = 30_000_000_000

    private let lock = NSLock()
    private var pushee: Pushee?
    /// Options of an `init` that waits for consent.
    private var pendingConfiguration: Configuration?
    private var subscriptions: [PusheeSubscription] = []
    private var hashRequests: [String: CheckedContinuation<String?, Never>] = [:]
    private var observers: [NSObjectProtocol] = []
    /// In-app triggers set before the SDK started (consent pending); handed over when it starts.
    private var pendingTriggers: [String: TagValue] = [:]
    /// The app's `pause()` / `resume()`.
    private var inAppPausedByApp = false
    /// Consent revoked while the SDK runs: the Swift SDK has no stop, so nothing is shown until consent again.
    private var inAppPausedForConsent = false

    private struct Configuration {
        let appKey: String
        let appIdentifier: String?
        let logLevel: PusheeLogLevel
        let consentRequired: Bool
        let usesHashProvider: Bool
        let opensLaunchURL: Bool
    }

    /// Rich pushes: the App Group and Keychain access group shared with the Notification Service
    /// Extension (Capacitor config only: `plugins.Pushee.appGroup` / `keychainAccessGroup`).
    private var appGroup: String? { getConfig().getString("appGroup") }
    private var keychainAccessGroup: String? { getConfig().getString("keychainAccessGroup") }

    override public func load() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: .capacitorDidRegisterForRemoteNotifications, object: nil, queue: nil) { notification in
            // Buffered by the SDK until an instance exists.
            if let token = notification.object as? Data { Pushee.didRegisterForRemoteNotifications(deviceToken: token) }
        })
        observers.append(center.addObserver(forName: .capacitorDidFailToRegisterForRemoteNotifications, object: nil, queue: nil) { notification in
            if let error = notification.object as? Error { Pushee.didFailToRegisterForRemoteNotifications(error: error) }
        })

        let config = getConfig()
        if let appKey = config.getString("appKey"), !appKey.isEmpty {
            let configuration = Configuration(
                appKey: appKey,
                appIdentifier: config.getString("appIdentifier"),
                logLevel: Self.logLevel(config.getString("logLevel")),
                consentRequired: config.getBoolean("consentRequired", false),
                usesHashProvider: config.getBoolean("identityHashProvider", false),
                opensLaunchURL: config.getBoolean("openLaunchUrl", true)
            )
            if consentGiven(configuration) { start(configuration) } else { remember(configuration) }
        }
    }

    /// Forward `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)` from the app's
    /// AppDelegate here, so silent pushes reach `addNotificationReceivedListener` (`silent: true`).
    /// The completion handler is always called.
    @objc public static func didReceiveRemoteNotification(
        _ userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        Pushee.didReceiveRemoteNotification(userInfo, fetchCompletionHandler: completionHandler)
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: Lifecycle

    @objc func configure(_ call: CAPPluginCall) {
        guard let appKey = call.getString("appKey"), !appKey.trimmingCharacters(in: .whitespaces).isEmpty else {
            return call.reject("init() needs the project's public app key (appKey).", "invalid_argument")
        }
        let configuration = Configuration(
            appKey: appKey,
            appIdentifier: call.getString("appIdentifier"),
            logLevel: Self.logLevel(call.getString("logLevel")),
            consentRequired: call.getBool("consentRequired") ?? false,
            usesHashProvider: call.getBool("useIdentityHashProvider") ?? false,
            opensLaunchURL: call.getBool("openLaunchUrl") ?? true
        )
        let given = consentGiven(configuration)
        if given { start(configuration) } else { remember(configuration) }
        if configuration.usesHashProvider { installHashProvider() }
        call.resolve(["consentGiven": given])
    }

    @objc func setConsentGiven(_ call: CAPPluginCall) {
        let given = call.getBool("given") ?? false
        UserDefaults.standard.set(given, forKey: Self.consentKey)
        lock.lock()
        inAppPausedForConsent = !given
        lock.unlock()
        if given {
            lock.lock()
            let pending = pendingConfiguration
            pendingConfiguration = nil
            lock.unlock()
            if let pending { start(pending) }
        }
        applyInAppPause()
        // Revoking: the JS layer stops calling at once; the Swift SDK has no stop, so work it already
        // queued may still be sent until the app is relaunched (it then stays stopped).
        call.resolve()
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        guard let pushee = current() else {
            // Consent pending: ask without registering; registration follows once consent is given.
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                call.resolve(["granted": granted])
            }
            return
        }
        Task {
            do {
                let granted = try await pushee.requestPermission()
                call.resolve(["granted": granted])
            } catch {
                reject(call, error)
            }
        }
    }

    // MARK: Identity and tags

    @objc func login(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let externalId = call.getString("externalId") else { return call.reject("externalId is required.", "invalid_argument") }
        let hash = call.getString("identityHash")
        Task {
            do {
                let result = try await pushee.login(externalId: externalId, identityHash: hash)
                call.resolve(["id": result.subscriberId, "externalId": Self.orNull(result.externalId), "identityVerified": result.identityVerified])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func logout(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        let removeTags = (call.getArray("removeTags") ?? []).compactMap { $0 as? String }
        Task {
            do {
                if !removeTags.isEmpty { _ = try await pushee.removeTags(removeTags) }
                _ = try await pushee.logout()
                call.resolve()
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func setTags(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        var values: [String: TagValue] = [:]
        var removals: [String] = []
        for (key, value) in call.getObject("tags") ?? [:] {
            if value is NSNull {
                removals.append(key)
            } else if let tag = Self.tagValue(value) {
                values[key] = tag
            } else {
                return call.reject("Tag values are strings, numbers, booleans or null.", "invalid_tags")
            }
        }
        Task {
            do {
                // The Swift SDK sets and removes in separate calls; the last answer is the complete set.
                var tags: [String: String] = [:]
                if !values.isEmpty { tags = try await pushee.setTags(values) }
                if !removals.isEmpty { tags = try await pushee.removeTags(removals) }
                call.resolve(["tags": tags])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func removeTags(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        let keys = (call.getArray("keys") ?? []).compactMap { $0 as? String }
        Task {
            do {
                call.resolve(["tags": try await pushee.removeTags(keys)])
            } catch {
                reject(call, error)
            }
        }
    }

    // MARK: Events

    @objc func trackEvent(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let name = call.getString("name") else { return call.reject("name is required.", "invalid_event") }
        let properties = call.getObject("properties")
        let value = call.getDouble("value")
        Task {
            do {
                if let properties {
                    let untyped = Dictionary(uniqueKeysWithValues: properties.map { ($0.key, $0.value as Any) })
                    try await pushee.trackEvent(name: name, untypedProperties: untyped, value: value)
                } else {
                    try await pushee.trackEvent(name: name, properties: nil, value: value)
                }
                call.resolve()
            } catch let error as PusheeError {
                if case .invalidArgument = error { return call.reject(error.description, "invalid_event") }
                reject(call, error)
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func trackNotificationEvent(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let notificationId = call.getString("notificationId"),
              let type = PusheeEventType(rawValue: call.getString("type") ?? "") else {
            return call.reject("notificationId and type are required.", "invalid_argument")
        }
        let action = call.getString("action")
        Task {
            await pushee.trackEvent(type, notificationId: notificationId, action: action)
            call.resolve()
        }
    }

    // MARK: Live Activities

    @objc func enterLiveActivity(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let id = call.getString("activityId"), let type = call.getString("activityType"), let token = call.getString("token") else {
            return call.reject("activityId, activityType and token are required.", "invalid_argument")
        }
        run(call) { try await pushee.enterLiveActivity(activityId: id, activityType: type, token: token) }
    }

    @objc func exitLiveActivity(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let id = call.getString("activityId") else { return call.reject("activityId is required.", "invalid_argument") }
        run(call) { try await pushee.exitLiveActivity(activityId: id) }
    }

    @objc func setPushToStartToken(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let type = call.getString("activityType"), let token = call.getString("token") else {
            return call.reject("activityType and token are required.", "invalid_argument")
        }
        run(call) { try await pushee.setPushToStartToken(token, activityType: type) }
    }

    @objc func removePushToStartToken(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let type = call.getString("activityType") else { return call.reject("activityType is required.", "invalid_argument") }
        run(call) { try await pushee.removePushToStartToken(activityType: type) }
    }

    @objc func setupDefaultLiveActivities(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard #available(iOS 16.1, *) else {
            return call.reject("Live Activities need iOS 16.1 or later.", "unsupported_platform")
        }
        pushee.liveActivities.setupDefault()
        call.resolve()
    }

    // MARK: State

    @objc func getSubscriberId(_ call: CAPPluginCall) {
        guard let pushee = current() else { return call.resolve(["subscriberId": NSNull()]) }
        Task {
            let id = await pushee.subscriberId
            call.resolve(["subscriberId": Self.orNull(id)])
        }
    }

    @objc func flush(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        Task {
            await pushee.flush()
            call.resolve()
        }
    }

    @objc func provideIdentityHash(_ call: CAPPluginCall) {
        let requestId = call.getString("requestId") ?? ""
        let hash = call.getString("identityHash")
        takeHashRequest(requestId)?.resume(returning: hash)
        call.resolve()
    }

    // MARK: Inbox (Message Center)

    // The Swift SDK's `PusheeInbox` sends these with the device secret, retries network errors, 5xx
    // and 429 with backoff and registers again once on a 401, like its other device calls.

    @objc func inboxList(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        let limit = call.getInt("limit")
        let cursor = call.getString("cursor")
        let unreadOnly = call.getBool("unreadOnly") ?? false
        Task {
            do {
                let page = try await pushee.inbox.list(limit: limit, cursor: cursor, unreadOnly: unreadOnly)
                call.resolve([
                    "messages": page.messages.map(Self.dictionary),
                    "nextCursor": Self.orNull(page.nextCursor),
                    "unreadCount": page.unreadCount,
                ])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func inboxUnreadCount(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        Task {
            do {
                call.resolve(["unreadCount": try await pushee.inbox.fetchUnreadCount()])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func inboxMarkRead(_ call: CAPPluginCall) {
        markInbox(call, read: true)
    }

    @objc func inboxMarkUnread(_ call: CAPPluginCall) {
        markInbox(call, read: false)
    }

    @objc func inboxMarkAllRead(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        Task {
            do {
                let inbox = await pushee.inbox
                try await inbox.markAllRead()
                call.resolve(["unreadCount": await inbox.unreadCount])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func inboxDelete(_ call: CAPPluginCall) {
        guard let pushee = require(call) else { return }
        guard let messageId = call.getString("messageId") else { return call.reject("messageId is required.", "invalid_argument") }
        // Deleting a message that is already gone is not an error (the Swift SDK treats 404 as deleted).
        run(call) { try await pushee.inbox.delete(messageId) }
    }

    private func markInbox(_ call: CAPPluginCall, read: Bool) {
        guard let pushee = require(call) else { return }
        guard let messageId = call.getString("messageId") else { return call.reject("messageId is required.", "invalid_argument") }
        Task {
            do {
                let inbox = await pushee.inbox
                let message: PusheeInboxMessage
                if read {
                    message = try await inbox.markRead(messageId)
                } else {
                    message = try await inbox.markUnread(messageId)
                }
                call.resolve(Self.dictionary(message))
            } catch {
                reject(call, error)
            }
        }
    }

    // MARK: In-app messages

    @objc func inAppAddTriggers(_ call: CAPPluginCall) {
        var triggers: [String: TagValue] = [:]
        for (key, value) in call.getObject("triggers") ?? [:] {
            guard let trigger = Self.tagValue(value) else {
                return call.reject("Trigger values are strings, numbers or booleans.", "invalid_argument")
            }
            triggers[key] = trigger
        }
        guard !triggers.isEmpty else { return call.resolve() }
        lock.lock()
        let pushee = self.pushee
        if pushee == nil { pendingTriggers.merge(triggers) { _, new in new } }
        lock.unlock()
        pushee?.inAppMessages.addTriggers(triggers)
        call.resolve()
    }

    @objc func inAppRemoveTriggers(_ call: CAPPluginCall) {
        let keys = (call.getArray("keys") ?? []).compactMap { $0 as? String }
        lock.lock()
        let pushee = self.pushee
        if pushee == nil { keys.forEach { pendingTriggers[$0] = nil } }
        lock.unlock()
        pushee?.inAppMessages.removeTriggers(keys)
        call.resolve()
    }

    @objc func inAppClearTriggers(_ call: CAPPluginCall) {
        lock.lock()
        let pushee = self.pushee
        pendingTriggers.removeAll()
        lock.unlock()
        pushee?.inAppMessages.clearTriggers()
        call.resolve()
    }

    @objc func inAppTriggerEvent(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else { return call.reject("name is required.", "invalid_argument") }
        // Before the SDK started there is no session to show anything in: the moment passes, like on Android.
        current()?.inAppMessages.triggerEvent(name)
        call.resolve()
    }

    @objc func inAppSetPaused(_ call: CAPPluginCall) {
        lock.lock()
        inAppPausedByApp = call.getBool("paused") ?? false
        lock.unlock()
        applyInAppPause()
        call.resolve()
    }

    private func applyInAppPause() {
        lock.lock()
        let pushee = self.pushee
        let paused = inAppPausedByApp || inAppPausedForConsent
        lock.unlock()
        guard let inApp = pushee?.inAppMessages else { return }
        if paused { inApp.pause() } else { inApp.resume() }
    }

    static func anyValue(_ value: TagValue) -> Any {
        switch value {
        case let .string(string): return string
        case let .int(int): return int
        case let .double(double): return double
        case let .bool(bool): return bool
        }
    }

    static func dictionary(_ click: PusheeInAppClick) -> [String: Any] {
        let action: [String: Any]
        switch click.action {
        case .dismiss: action = ["type": "dismiss"]
        case let .openURL(url): action = ["type": "open_url", "url": url.absoluteString]
        case let .deepLink(url): action = ["type": "deep_link", "url": url.absoluteString]
        case .requestPushPermission: action = ["type": "request_push_permission"]
        case let .setTag(key, value): action = ["type": "set_tag", "key": key, "value": Self.anyValue(value)]
        case let .trackEvent(name): action = ["type": "track_event", "name": name]
        }
        return ["messageId": click.messageId, "buttonId": click.buttonId, "action": action]
    }

    // MARK: Internals

    private func consentGiven(_ configuration: Configuration) -> Bool {
        !configuration.consentRequired || UserDefaults.standard.bool(forKey: Self.consentKey)
    }

    private func remember(_ configuration: Configuration) {
        lock.lock()
        if pushee == nil { pendingConfiguration = configuration }
        lock.unlock()
    }

    private func start(_ configuration: Configuration) {
        lock.lock()
        if pushee != nil {
            lock.unlock()
            return
        }
        let options = PusheeOptions(
            appIdentifier: configuration.appIdentifier,
            appGroup: appGroup,
            keychainAccessGroup: keychainAccessGroup,
            logLevel: configuration.logLevel,
            opensLaunchURL: configuration.opensLaunchURL
        )
        let instance = Pushee(appKey: configuration.appKey, options: options)
        pushee = instance
        pendingConfiguration = nil
        lock.unlock()

        let received = instance.onNotificationReceived { [weak self] notification in
            self?.notifyListeners("notificationReceived", data: Self.dictionary(notification))
        }
        // Retained until a JS listener takes it: the open that launched the app comes before the web view.
        let opened = instance.onNotificationOpened { [weak self] open in
            self?.notifyListeners(
                "notificationOpened",
                data: ["notification": Self.dictionary(open.notification), "actionId": Self.orNull(open.actionId)],
                retainUntilConsumed: true
            )
        }
        let clicked = instance.inAppMessages.onClick { [weak self] click in
            self?.notifyListeners("inAppMessageClicked", data: Self.dictionary(click))
        }
        lock.lock()
        subscriptions = [received, opened, clicked]
        let triggers = pendingTriggers
        pendingTriggers = [:]
        lock.unlock()
        if !triggers.isEmpty { instance.inAppMessages.addTriggers(triggers) }
        applyInAppPause()
        if configuration.usesHashProvider { installHashProvider() }
    }

    /// The SDK calls the provider on its own task; the JS layer answers with `provideIdentityHash`.
    private func installHashProvider() {
        guard let pushee = current() else { return }
        pushee.identityHashProvider = { [weak self] externalId in
            guard let self else { return nil }
            return await self.requestHash(externalId: externalId)
        }
    }

    private func requestHash(externalId: String) async -> String? {
        let requestId = UUID().uuidString
        return await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
            lock.lock()
            hashRequests[requestId] = continuation
            lock.unlock()
            // Retained: a request made before the web view loaded reaches the JS provider once it listens.
            notifyListeners("identityHashRequested", data: ["requestId": requestId, "externalId": externalId], retainUntilConsumed: true)
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: Self.hashTimeout)
                self?.takeHashRequest(requestId)?.resume(returning: nil)
            }
        }
    }

    /// Removes a waiting hash request; whoever gets it resumes it (answer or timeout, never both).
    private func takeHashRequest(_ requestId: String) -> CheckedContinuation<String?, Never>? {
        lock.lock()
        defer { lock.unlock() }
        return hashRequests.removeValue(forKey: requestId)
    }

    private func current() -> Pushee? {
        lock.lock()
        defer { lock.unlock() }
        return pushee
    }

    private func require(_ call: CAPPluginCall) -> Pushee? {
        if let pushee = current() { return pushee }
        call.reject("Call Pushee.init({ appKey }) first (and setConsentGiven(true) in consent mode).", "not_initialized")
        return nil
    }

    private func run(_ call: CAPPluginCall, _ body: @escaping () async throws -> Void) {
        Task {
            do {
                try await body()
                call.resolve()
            } catch {
                reject(call, error)
            }
        }
    }

    private func reject(_ call: CAPPluginCall, _ error: Error) {
        let mapped = Self.map(error)
        var data: [String: Any] = ["fields": mapped.fields]
        if let status = mapped.status { data["status"] = status }
        if mapped.queued { data["queued"] = true }
        call.reject(mapped.message, mapped.code, nil, data)
    }

    /// Swift SDK errors to the JS error codes. Messages never contain secrets, tokens or the app key.
    static func map(_ error: Error) -> (code: String, message: String, status: Int?, fields: [String], queued: Bool) {
        guard let error = error as? PusheeError else {
            return ("request_failed", "The Pushee call failed.", nil, [], false)
        }
        let message = error.description
        switch error {
        case .notConfigured: return ("not_initialized", message, nil, [], false)
        case .unauthenticated: return ("unauthenticated", message, 401, [], false)
        case .subscriberLimitReached, .registrationPaused: return ("subscriber_limit_reached", message, 402, [], false)
        case .notFound: return ("request_failed", message, 404, [], false)
        case let .validation(_, fields): return ("request_failed", message, 422, fields.keys.sorted(), false)
        case .rateLimited: return ("request_failed", message, 429, [], false)
        case let .server(status), let .http(status): return ("request_failed", message, status, [], false)
        case .network, .invalidResponse: return ("request_failed", message, nil, [], false)
        case .storage: return ("storage_failed", message, nil, [], false)
        case .notRegistered: return ("not_registered", message, nil, [], false)
        case .invalidArgument: return ("invalid_argument", message, nil, [], false)
        // Queued: the SDK sends it later on its own; the app must not repeat the call.
        case .queued(.notRegistered): return ("not_registered", message, nil, [], true)
        case .queued: return ("request_failed", message, nil, [], true)
        }
    }

    static func tagValue(_ value: Any) -> TagValue? {
        if let string = value as? String { return .string(string) }
        guard let number = value as? NSNumber else { return nil }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return .bool(number.boolValue) }
        if CFNumberIsFloatType(number) { return .double(number.doubleValue) }
        return .int(number.intValue)
    }

    static func dictionary(_ notification: PusheeNotification) -> [String: Any] {
        [
            "notificationId": orNull(notification.id),
            "title": orNull(notification.title),
            "body": orNull(notification.body),
            "imageUrl": orNull(notification.imageURL?.absoluteString),
            "launchUrl": orNull(notification.launchURL?.absoluteString),
            "silent": notification.isSilent,
            "data": notification.data,
            "actions": notification.actions.map { ["id": $0.id, "title": $0.title] },
        ]
    }

    /// An inbox message in the bridge shape (`NativeInboxMessage` in definitions.ts).
    static func dictionary(_ message: PusheeInboxMessage) -> [String: Any] {
        [
            "id": message.id,
            "notificationId": message.notificationId,
            "title": message.title,
            "body": orNull(message.body),
            "imageUrl": orNull(message.imageURL?.absoluteString),
            "data": orNull(message.data?.mapValues(\.anyValue)),
            "read": message.isRead,
            "readAt": orNull(message.readAt.map(isoDate)),
            "createdAt": isoDate(message.createdAt),
        ]
    }

    /// ISO 8601 in UTC, like the server's timestamps.
    static func isoDate(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }

    /// `nil` as JSON `null` (an `Optional` inside `Any` is not serialised reliably).
    static func orNull(_ value: Any?) -> Any {
        value ?? NSNull()
    }

    static func logLevel(_ name: String?) -> PusheeLogLevel {
        switch name {
        case "debug": return .debug
        case "info": return .info
        case "error": return .error
        case "silent": return .none
        default: return .warning
        }
    }
}
