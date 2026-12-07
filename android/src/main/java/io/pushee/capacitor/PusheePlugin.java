package io.pushee.capacitor;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginConfig;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import io.pushee.android.Pushee;
import io.pushee.android.PusheeOptions;
import io.pushee.core.IdentityResult;
import io.pushee.core.PusheeAction;
import io.pushee.core.PusheeCallback;
import io.pushee.core.PusheeEventType;
import io.pushee.core.PusheeException;
import io.pushee.core.PusheeInAppAction;
import io.pushee.core.PusheeInAppClick;
import io.pushee.core.PusheeInAppMessages;
import io.pushee.core.PusheeInbox;
import io.pushee.core.PusheeInboxMessage;
import io.pushee.core.PusheeInboxPage;
import io.pushee.core.PusheeLogLevel;
import io.pushee.core.PusheeNotification;
import io.pushee.core.PusheeNotificationOpened;
import io.pushee.core.PusheeResult;
import io.pushee.core.PusheeSubscription;
import io.pushee.core.PusheeTask;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Capacitor bridge to the Pushee Android SDK ({@code io.pushee:pushee-android}). The SDK does the
 * work (FCM, Keystore device secret, registration, queue, retries, notifications, the inbox, in-app
 * messages); this class maps
 * calls and events. Live Activities are iOS only: the JS layer answers {@code unsupported_platform}
 * before calling here, and these methods reject the same way for direct callers.
 *
 * With {@code appKey} in the plugin's Capacitor configuration, the SDK starts when the bridge
 * loads, before the web view; otherwise on {@code Pushee.init()} from JavaScript.
 */
@CapacitorPlugin(name = "Pushee")
public class PusheePlugin extends Plugin {

    private static final String TAG = "Pushee";
    private static final String PREFS = "io.pushee.capacitor";
    private static final String CONSENT_GIVEN = "consent_given";
    private static final long HASH_TIMEOUT_SECONDS = 30;

    private final Map<String, HashRequest> hashRequests = new ConcurrentHashMap<>();
    private final List<PusheeSubscription> subscriptions = new ArrayList<>();
    private volatile boolean hashProviderInstalled = false;

    private static final class HashRequest {
        final CountDownLatch answered = new CountDownLatch(1);
        volatile String hash;
    }

    @Override
    public void load() {
        PluginConfig config = getConfig();
        String appKey = config.getString("appKey");
        if (appKey == null || appKey.trim().isEmpty()) return;
        start(
            appKey,
            config.getString("appIdentifier"),
            config.getString("logLevel", "warn"),
            config.getBoolean("consentRequired", false),
            config.getBoolean("identityHashProvider", false),
            config.getBoolean("openLaunchUrl", true)
        );
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        // A tap on a background notification while the app is running (singleTask MainActivity).
        Pushee.handleIntent(intent);
    }

    // ---- lifecycle ----

    @PluginMethod
    public void configure(PluginCall call) {
        String appKey = call.getString("appKey");
        if (appKey == null || appKey.trim().isEmpty()) {
            call.reject("init() needs the project's public app key (appKey).", "invalid_argument");
            return;
        }
        boolean consentRequired = Boolean.TRUE.equals(call.getBoolean("consentRequired", false));
        try {
            start(
                appKey,
                call.getString("appIdentifier"),
                call.getString("logLevel", "warn"),
                consentRequired,
                Boolean.TRUE.equals(call.getBoolean("useIdentityHashProvider", false)),
                !Boolean.FALSE.equals(call.getBoolean("openLaunchUrl", true))
            );
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage(), "invalid_argument");
            return;
        }
        JSObject result = new JSObject();
        result.put("consentGiven", !consentRequired || prefs().getBoolean(CONSENT_GIVEN, false));
        call.resolve(result);
    }

    @PluginMethod
    public void setConsentGiven(PluginCall call) {
        boolean given = Boolean.TRUE.equals(call.getBoolean("given", false));
        prefs().edit().putBoolean(CONSENT_GIVEN, given).apply();
        // Persisted by the SDK too; revoking stops all requests and drops the queue.
        Pushee.setConsentGiven(given);
        call.resolve();
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getActivity() == null) {
            call.reject("No activity to ask for permission from.", "request_failed");
            return;
        }
        bridgeTask(call, Pushee.requestPermission(getActivity()), granted -> {
            JSObject result = new JSObject();
            result.put("granted", Boolean.TRUE.equals(granted));
            return result;
        });
    }

    // ---- identity and tags ----

    @PluginMethod
    public void login(PluginCall call) {
        String externalId = call.getString("externalId");
        if (externalId == null) {
            call.reject("externalId is required.", "invalid_argument");
            return;
        }
        bridgeTask(call, Pushee.login(externalId, call.getString("identityHash")), PusheePlugin::identity);
    }

    @PluginMethod
    public void logout(PluginCall call) {
        List<String> removeTags = strings(call.getArray("removeTags"));
        bridgeTask(call, Pushee.logout(removeTags), ignored -> null);
    }

    @PluginMethod
    public void setTags(PluginCall call) {
        JSObject tags = call.getObject("tags");
        if (tags == null) {
            call.reject("tags is required.", "invalid_tags");
            return;
        }
        bridgeTask(call, Pushee.setTags(toMap(tags)), PusheePlugin::tagSet);
    }

    @PluginMethod
    public void removeTags(PluginCall call) {
        bridgeTask(call, Pushee.removeTags(strings(call.getArray("keys"))), PusheePlugin::tagSet);
    }

    // ---- events ----

    @PluginMethod
    public void trackEvent(PluginCall call) {
        String name = call.getString("name");
        if (name == null) {
            call.reject("name is required.", "invalid_event");
            return;
        }
        JSObject properties = call.getObject("properties");
        Double value = call.getDouble("value");
        bridgeTask(call, Pushee.trackEvent(name, properties == null ? null : toMap(properties), value), ignored -> null);
    }

    @PluginMethod
    public void trackNotificationEvent(PluginCall call) {
        String notificationId = call.getString("notificationId");
        PusheeEventType type = eventType(call.getString("type"));
        if (notificationId == null || type == null) {
            call.reject("notificationId and type (received, opened, clicked) are required.", "invalid_argument");
            return;
        }
        bridgeTask(call, Pushee.trackNotificationEvent(notificationId, type, call.getString("action")), ignored -> null);
    }

    // ---- Live Activities (iOS only) ----

    @PluginMethod
    public void enterLiveActivity(PluginCall call) {
        unsupported(call);
    }

    @PluginMethod
    public void exitLiveActivity(PluginCall call) {
        unsupported(call);
    }

    @PluginMethod
    public void setPushToStartToken(PluginCall call) {
        unsupported(call);
    }

    @PluginMethod
    public void removePushToStartToken(PluginCall call) {
        unsupported(call);
    }

    @PluginMethod
    public void setupDefaultLiveActivities(PluginCall call) {
        unsupported(call);
    }

    // ---- state ----

    @PluginMethod
    public void getSubscriberId(PluginCall call) {
        JSObject result = new JSObject();
        String id = Pushee.getSubscriberId();
        result.put("subscriberId", id == null ? JSONObject.NULL : id);
        call.resolve(result);
    }

    @PluginMethod
    public void flush(PluginCall call) {
        bridgeTask(call, Pushee.flush(), ignored -> null);
    }

    @PluginMethod
    public void provideIdentityHash(PluginCall call) {
        HashRequest request = hashRequests.remove(call.getString("requestId", ""));
        if (request != null) {
            request.hash = call.getString("identityHash");
            request.answered.countDown();
        }
        call.resolve();
    }

    // ---- Message Center (inbox) ----
    // The SDK's Pushee.getInbox() sends these with the device secret, retries network errors, 5xx
    // and 429 with backoff, registers again once on a 401, and treats a 404 on delete as deleted.

    @PluginMethod
    public void inboxList(PluginCall call) {
        Integer limit = call.getInt("limit", PusheeInbox.DEFAULT_LIMIT);
        boolean unreadOnly = Boolean.TRUE.equals(call.getBoolean("unreadOnly", false));
        bridgeTask(
            call,
            Pushee.getInbox().list(limit == null ? PusheeInbox.DEFAULT_LIMIT : limit, call.getString("cursor"), unreadOnly),
            PusheePlugin::inboxPage
        );
    }

    @PluginMethod
    public void inboxUnreadCount(PluginCall call) {
        bridgeTask(call, Pushee.getInbox().unreadCount(), count -> {
            JSObject out = new JSObject();
            out.put("unreadCount", count == null ? 0 : count.intValue());
            return out;
        });
    }

    @PluginMethod
    public void inboxMarkRead(PluginCall call) {
        String id = messageId(call);
        if (id != null) bridgeTask(call, Pushee.getInbox().markRead(id), PusheePlugin::inboxMessage);
    }

    @PluginMethod
    public void inboxMarkUnread(PluginCall call) {
        String id = messageId(call);
        if (id != null) bridgeTask(call, Pushee.getInbox().markUnread(id), PusheePlugin::inboxMessage);
    }

    @PluginMethod
    public void inboxMarkAllRead(PluginCall call) {
        bridgeTask(call, Pushee.getInbox().markAllRead(), ignored -> {
            Integer count = Pushee.getInbox().getCurrentUnreadCount();
            JSObject out = new JSObject();
            out.put("unreadCount", count == null ? 0 : count.intValue());
            return out;
        });
    }

    @PluginMethod
    public void inboxDelete(PluginCall call) {
        String id = messageId(call);
        if (id != null) bridgeTask(call, Pushee.getInbox().delete(id), ignored -> null);
    }

    // ---- in-app messages ----
    // The SDK shows the messages (sessions, fetching, evaluation, its own consent gate); these calls
    // only change its local trigger state and pause switch, so they never wait for the network.

    @PluginMethod
    public void inAppAddTriggers(PluginCall call) {
        JSObject triggers = call.getObject("triggers");
        if (triggers == null) {
            call.reject("triggers is required.", "invalid_argument");
            return;
        }
        Map<String, Object> values = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : toMap(triggers).entrySet()) {
            Object value = entry.getValue();
            if (!(value instanceof String || value instanceof Number || value instanceof Boolean)) {
                call.reject("Trigger values are strings, numbers or booleans.", "invalid_argument");
                return;
            }
            values.put(entry.getKey(), value);
        }
        PusheeInAppMessages inApp = inApp(call);
        if (inApp == null) return;
        if (!values.isEmpty()) inApp.addTriggers(values);
        call.resolve();
    }

    @PluginMethod
    public void inAppRemoveTriggers(PluginCall call) {
        PusheeInAppMessages inApp = inApp(call);
        if (inApp == null) return;
        inApp.removeTriggers(strings(call.getArray("keys")));
        call.resolve();
    }

    @PluginMethod
    public void inAppClearTriggers(PluginCall call) {
        PusheeInAppMessages inApp = inApp(call);
        if (inApp == null) return;
        inApp.clearTriggers();
        call.resolve();
    }

    @PluginMethod
    public void inAppTriggerEvent(PluginCall call) {
        String name = call.getString("name");
        if (name == null) {
            call.reject("name is required.", "invalid_argument");
            return;
        }
        PusheeInAppMessages inApp = inApp(call);
        if (inApp == null) return;
        inApp.triggerEvent(name);
        call.resolve();
    }

    @PluginMethod
    public void inAppSetPaused(PluginCall call) {
        PusheeInAppMessages inApp = inApp(call);
        if (inApp == null) return;
        if (Boolean.TRUE.equals(call.getBoolean("paused", false))) inApp.pause();
        else inApp.resume();
        call.resolve();
    }

    private static PusheeInAppMessages inApp(PluginCall call) {
        if (!Pushee.isInitialized()) {
            call.reject("Call Pushee.init({ appKey }) first.", "not_initialized");
            return null;
        }
        return Pushee.getInAppMessages();
    }

    /** A click in the bridge shape ({@code NativeInAppClick} in definitions.ts). */
    static JSObject inAppClick(PusheeInAppClick click) {
        JSObject action = new JSObject();
        PusheeInAppAction a = click.getAction();
        if (a instanceof PusheeInAppAction.OpenUrl) {
            action.put("type", "open_url");
            action.put("url", ((PusheeInAppAction.OpenUrl) a).getUrl());
        } else if (a instanceof PusheeInAppAction.DeepLink) {
            action.put("type", "deep_link");
            action.put("url", ((PusheeInAppAction.DeepLink) a).getUrl());
        } else if (a instanceof PusheeInAppAction.SetTag) {
            action.put("type", "set_tag");
            action.put("key", ((PusheeInAppAction.SetTag) a).getKey());
            action.put("value", orNull(((PusheeInAppAction.SetTag) a).getValue()));
        } else if (a instanceof PusheeInAppAction.TrackEvent) {
            action.put("type", "track_event");
            action.put("name", ((PusheeInAppAction.TrackEvent) a).getName());
        } else if (a == PusheeInAppAction.RequestPushPermission.INSTANCE) {
            action.put("type", "request_push_permission");
        } else {
            action.put("type", "dismiss");
        }
        JSObject out = new JSObject();
        out.put("messageId", click.getMessageId());
        out.put("buttonId", click.getButtonId());
        out.put("action", action);
        return out;
    }

    // ---- internals ----

    private void start(String appKey, String appIdentifier, String logLevel, boolean consentRequired, boolean hashProvider, boolean openLaunchUrl) {
        if (Pushee.isInitialized()) {
            // A reload of the web view, or config and init() both set: the first options stay.
            if (hashProvider && !hashProviderInstalled) {
                Log.w(TAG, "identityHashProvider is ignored: the SDK started from the Capacitor config without it. Set plugins.Pushee.identityHashProvider to true.");
            }
            return;
        }
        hashProviderInstalled = hashProvider;
        PusheeOptions.Builder builder = new PusheeOptions.Builder(appKey.trim())
            .appIdentifier(appIdentifier)
            .consentRequired(consentRequired)
            .openLaunchUrl(openLaunchUrl)
            .logLevel(logLevel(logLevel));
        if (hashProvider) builder.identityHashProvider(this::requestHash);
        Pushee.init(getContext(), builder.build());

        synchronized (subscriptions) {
            subscriptions.add(Pushee.addNotificationReceivedListener(n -> notifyListeners("notificationReceived", notification(n))));
            // Retained until a JS listener takes it: the open that launched the app comes before the web view.
            subscriptions.add(Pushee.addNotificationOpenedListener(e -> notifyListeners("notificationOpened", opened(e), true)));
            subscriptions.add(Pushee.getInAppMessages().onClick(click -> notifyListeners("inAppMessageClicked", inAppClick(click))));
        }
        // The SDK reports taps for activities created after init; the bridge's activity already exists.
        if (getActivity() != null) Pushee.handleIntent(getActivity().getIntent());
    }

    /** Runs on the SDK's background thread; the JS layer answers with provideIdentityHash. */
    private String requestHash(String externalId) {
        String requestId = UUID.randomUUID().toString();
        HashRequest request = new HashRequest();
        hashRequests.put(requestId, request);
        JSObject event = new JSObject();
        event.put("requestId", requestId);
        event.put("externalId", externalId);
        // Retained: a request made before the web view loaded reaches the JS provider once it listens.
        notifyListeners("identityHashRequested", event, true);
        try {
            request.answered.await(HASH_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            hashRequests.remove(requestId);
        }
        return request.hash;
    }

    private interface Mapper<T> {
        JSObject map(T value) throws JSONException;
    }

    @SuppressWarnings("unchecked") // PusheeResult.Success<T> after the instanceof check
    private static <T> void bridgeTask(PluginCall call, PusheeTask<T> task, Mapper<T> mapper) {
        task.onComplete((PusheeCallback<T>) result -> {
            if (result instanceof PusheeResult.Success) {
                try {
                    JSObject data = mapper.map(((PusheeResult.Success<T>) result).getValue());
                    if (data == null) call.resolve();
                    else call.resolve(data);
                } catch (JSONException e) {
                    call.reject("Could not read the SDK's answer.", "request_failed");
                }
            } else {
                reject(call, ((PusheeResult.Failure) result).getError());
            }
        });
    }

    private static void reject(PluginCall call, PusheeException error) {
        JSObject data = new JSObject();
        if (error.getStatus() != null) data.put("status", error.getStatus().intValue());
        data.put("fields", new JSONArray(error.getFields()));
        String message = error.getMessage() == null ? "The Pushee call failed." : error.getMessage();
        call.reject(message, error.getCode().getWireName(), null, data);
    }

    private static void unsupported(PluginCall call) {
        call.reject("Live Activities are only available on iOS.", "unsupported_platform");
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static JSObject identity(IdentityResult result) {
        JSObject out = new JSObject();
        out.put("id", result.getSubscriberId());
        out.put("externalId", result.getExternalId() == null ? JSONObject.NULL : result.getExternalId());
        out.put("identityVerified", result.getIdentityVerified());
        return out;
    }

    static JSObject tagSet(Map<String, String> tags) {
        JSObject all = new JSObject();
        for (Map.Entry<String, String> entry : tags.entrySet()) all.put(entry.getKey(), entry.getValue());
        JSObject out = new JSObject();
        out.put("tags", all);
        return out;
    }

    private static String messageId(PluginCall call) {
        String id = call.getString("messageId");
        if (id == null) call.reject("messageId is required.", "invalid_argument");
        return id;
    }

    /** An inbox page in the bridge shape (NativeInboxPage in definitions.ts). */
    static JSObject inboxPage(PusheeInboxPage page) {
        JSONArray messages = new JSONArray();
        for (PusheeInboxMessage message : page.getMessages()) messages.put(inboxMessage(message));
        JSObject out = new JSObject();
        out.put("messages", messages);
        out.put("nextCursor", orNull(page.getNextCursor()));
        out.put("unreadCount", page.getUnreadCount());
        return out;
    }

    /** An inbox message in the bridge shape (NativeInboxMessage in definitions.ts). */
    static JSObject inboxMessage(PusheeInboxMessage m) {
        JSObject out = new JSObject();
        out.put("id", m.getId());
        out.put("notificationId", m.getNotificationId());
        out.put("title", m.getTitle());
        out.put("body", orNull(m.getBody()));
        out.put("imageUrl", orNull(m.getImageUrl()));
        out.put("data", m.getData() == null ? JSONObject.NULL : JSONObject.wrap(m.getData()));
        out.put("read", m.getRead());
        out.put("readAt", orNull(m.getReadAt()));
        out.put("createdAt", m.getCreatedAt());
        return out;
    }

    static JSObject notification(PusheeNotification n) {
        JSObject out = new JSObject();
        out.put("notificationId", orNull(n.getNotificationId()));
        out.put("title", orNull(n.getTitle()));
        out.put("body", orNull(n.getBody()));
        out.put("imageUrl", orNull(n.getImageUrl()));
        out.put("launchUrl", orNull(n.getLaunchUrl()));
        out.put("silent", n.getSilent());
        JSObject data = new JSObject();
        for (Map.Entry<String, String> entry : n.getData().entrySet()) data.put(entry.getKey(), entry.getValue());
        out.put("data", data);
        JSONArray actions = new JSONArray();
        for (PusheeAction action : n.getActions()) {
            JSObject a = new JSObject();
            a.put("id", action.getId());
            a.put("title", action.getTitle());
            actions.put(a);
        }
        out.put("actions", actions);
        return out;
    }

    static JSObject opened(PusheeNotificationOpened event) {
        JSObject out = new JSObject();
        out.put("notification", notification(event.getNotification()));
        out.put("actionId", orNull(event.getActionId()));
        return out;
    }

    /** JSON values to the SDK's types: strings, numbers, booleans; JSON null becomes null (removal). */
    static Map<String, Object> toMap(JSONObject object) {
        Map<String, Object> out = new LinkedHashMap<>();
        Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            Object value = object.opt(key);
            out.put(key, value == JSONObject.NULL ? null : value);
        }
        return out;
    }

    static List<String> strings(JSArray array) {
        List<String> out = new ArrayList<>();
        if (array == null) return out;
        for (int i = 0; i < array.length(); i++) {
            String value = array.optString(i, null);
            if (value != null) out.add(value);
        }
        return out;
    }

    static PusheeEventType eventType(String name) {
        for (PusheeEventType type : PusheeEventType.values()) {
            if (type.getWireName().equals(name)) return type;
        }
        return null;
    }

    static PusheeLogLevel logLevel(String name) {
        if ("debug".equals(name)) return PusheeLogLevel.DEBUG;
        if ("info".equals(name)) return PusheeLogLevel.INFO;
        if ("error".equals(name)) return PusheeLogLevel.ERROR;
        if ("silent".equals(name)) return PusheeLogLevel.SILENT;
        return PusheeLogLevel.WARN;
    }

    private static Object orNull(Object value) {
        return value == null ? JSONObject.NULL : value;
    }
}
