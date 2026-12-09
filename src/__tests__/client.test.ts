import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createPushee, type PusheeApi } from '../client';
import { PusheeError } from '../errors';
import { SDK_VERSION } from '../version';
import { FakePlugin, settle } from './fake-plugin';

const HASH = 'A'.repeat(64);
const ACTIVITY_HEX = 'ABCDEF0123456789abcdef';

function setUp(platform = 'android'): { plugin: FakePlugin; pushee: PusheeApi } {
  const plugin = new FakePlugin();
  return { plugin, pushee: createPushee(plugin, () => platform) };
}

async function rejection(promise: Promise<unknown>): Promise<PusheeError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PusheeError);
    return e as PusheeError;
  }
  throw new Error('expected a rejection');
}

describe('package', () => {
  it('keeps SDK_VERSION equal to package.json', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
    expect(SDK_VERSION).toBe(pkg.version);
  });
});

describe('init', () => {
  it('passes the trimmed app key and the flags to the native layer', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: '  pk_test  ' });
    expect(plugin.calls).toEqual([
      [
        'configure',
        {
          appKey: 'pk_test',
          appIdentifier: undefined,
          logLevel: 'warn',
          consentRequired: false,
          useIdentityHashProvider: false,
          serviceWorkerPath: undefined,
          openLaunchUrl: true,
        },
      ],
    ]);
  });

  it('passes the launch URL opt-out to the native layer', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test', openLaunchUrl: false });
    expect((plugin.calls[0][1] as { openLaunchUrl: boolean }).openLaunchUrl).toBe(false);
  });

  it('rejects a missing app key without calling native code', async () => {
    const { plugin, pushee } = setUp();
    expect((await rejection(pushee.init({ appKey: ' ' }))).code).toBe('invalid_argument');
    expect(plugin.calls).toEqual([]);
  });

  it('starts once; a second call returns the first promise', async () => {
    const { plugin, pushee } = setUp();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first = pushee.init({ appKey: 'pk_a' });
    expect(pushee.init({ appKey: 'pk_b' })).toBe(first);
    await first;
    expect(plugin.methods()).toEqual(['configure']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('may be retried after the native init failed', async () => {
    const { plugin, pushee } = setUp();
    plugin.failures.set('configure', { code: 'storage_failed', message: 'Keystore unavailable' });
    expect((await rejection(pushee.init({ appKey: 'pk_a' }))).code).toBe('storage_failed');
    plugin.failures.delete('configure');
    await pushee.init({ appKey: 'pk_a' });
    expect(plugin.methods()).toEqual(['configure', 'configure']);
  });

  it('asks for permission during init when requested', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_a', requestPermissionOnInit: true });
    expect(plugin.methods()).toEqual(['configure', 'requestPermission']);
  });

  it('rejects calls before init', async () => {
    const { plugin, pushee } = setUp();
    expect((await rejection(pushee.login('user-1'))).code).toBe('not_initialized');
    expect((await rejection(pushee.setTags({ a: '1' }))).code).toBe('not_initialized');
    expect((await rejection(pushee.flush())).code).toBe('not_initialized');
    expect(await pushee.getSubscriberId()).toBeNull();
    expect(plugin.calls).toEqual([]);
  });
});

describe('identity, tags and events', () => {
  it('forwards login, logout, tags and events', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_a' });
    await expect(pushee.login('user-1', { identityHash: HASH })).resolves.toEqual({ id: 'sub-1', externalId: 'user-1', identityVerified: true });
    await pushee.logout({ removeTags: ['plan'] });
    await expect(pushee.setTags({ plan: 'pro', level: 7, beta: null })).resolves.toEqual({ plan: 'pro', level: '7' });
    await pushee.removeTags(['plan']);
    await pushee.trackEvent('purchase', { sku: 'A-1' }, 9.99);
    await pushee.trackEvent('level_up', {});
    await pushee.trackNotificationEvent('n-1', 'opened');
    expect(await pushee.getSubscriberId()).toBe('sub-1');
    expect(plugin.calls.slice(1, 8)).toEqual([
      ['login', { externalId: 'user-1', identityHash: HASH }],
      ['logout', { removeTags: ['plan'] }],
      ['setTags', { tags: { plan: 'pro', level: 7, beta: null } }],
      ['removeTags', { keys: ['plan'] }],
      ['trackEvent', { name: 'purchase', properties: { sku: 'A-1' }, value: 9.99 }],
      ['trackEvent', { name: 'level_up', properties: null, value: null }],
      ['trackNotificationEvent', { notificationId: 'n-1', type: 'opened', action: null }],
    ]);
  });

  it.each([
    ['empty external id', (p: PusheeApi) => p.login(' '), 'invalid_argument'],
    ['external id over 255 characters', (p: PusheeApi) => p.login('u'.repeat(256)), 'invalid_argument'],
    ['malformed identity hash', (p: PusheeApi) => p.login('user-1', { identityHash: 'abc' }), 'invalid_argument'],
    ['reserved tag key', (p: PusheeApi) => p.setTags({ pushee_x: '1' }), 'invalid_tags'],
    ['nested tag value', (p: PusheeApi) => p.setTags({ k: { a: 1 } as never }), 'invalid_tags'],
    ['invalid tag key on removal', (p: PusheeApi) => p.removeTags(['bad key']), 'invalid_tags'],
    ['invalid tag key on logout', (p: PusheeApi) => p.logout({ removeTags: ['bad key'] }), 'invalid_tags'],
    ['reserved event name', (p: PusheeApi) => p.trackEvent('pushee_open'), 'invalid_event'],
    ['nested event property', (p: PusheeApi) => p.trackEvent('buy', { a: [1] as never }), 'invalid_event'],
    ['event value out of range', (p: PusheeApi) => p.trackEvent('buy', null, 2e9), 'invalid_event'],
    ['unknown delivery event type', (p: PusheeApi) => p.trackNotificationEvent('n-1', 'dismissed' as never), 'invalid_argument'],
    ['empty action id', (p: PusheeApi) => p.trackNotificationEvent('n-1', 'clicked', ''), 'invalid_argument'],
  ])('rejects %s locally', async (_label, call, code) => {
    const { plugin, pushee } = setUp();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await pushee.init({ appKey: 'pk_a' });
    expect((await rejection(call(pushee))).code).toBe(code);
    expect(plugin.methods()).toEqual(['configure']);
    warn.mockRestore();
  });

  it('maps native rejections to PusheeError with status and field names', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_a' });
    plugin.failures.set('setTags', { code: 'invalid_tags', message: 'Validation failed (422)', data: { status: 422, fields: ['tags.plan'] } });
    const error = await rejection(pushee.setTags({ plan: 'pro' }));
    expect(error).toMatchObject({ code: 'invalid_tags', status: 422, fields: ['tags.plan'], message: 'Validation failed (422)' });

    plugin.failures.set('login', { code: 'SOMETHING_ELSE', message: '' });
    expect(await rejection(pushee.login('user-1'))).toMatchObject({ code: 'request_failed', status: null, fields: [] });
  });
});

describe('consent', () => {
  it('holds identity and tags until consent and rejects events', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_a', consentRequired: true });
    expect(plugin.calls[0][1]).toMatchObject({ consentRequired: true });

    let loggedIn = false;
    const login = pushee.login('user-1').then((r) => {
      loggedIn = true;
      return r;
    });
    const tags = pushee.setTags({ plan: 'pro' });
    expect((await rejection(pushee.trackEvent('purchase'))).code).toBe('consent_required');
    expect((await rejection(pushee.trackNotificationEvent('n-1', 'opened'))).code).toBe('consent_required');
    await settle();
    expect(loggedIn).toBe(false);
    expect(plugin.methods()).toEqual(['configure']);

    await pushee.setConsentGiven(true);
    await expect(login).resolves.toMatchObject({ externalId: 'user-1' });
    await expect(tags).resolves.toEqual({ plan: 'pro' });
    expect(plugin.methods()).toEqual(['configure', 'setConsentGiven', 'login', 'setTags']);

    await pushee.trackEvent('purchase');
    expect(plugin.methods()).toContain('trackEvent');
  });

  it('uses the consent the native layer persisted', async () => {
    const { plugin, pushee } = setUp();
    plugin.consentGiven = true;
    await pushee.init({ appKey: 'pk_a', consentRequired: true });
    await pushee.trackEvent('purchase');
    expect(plugin.methods()).toEqual(['configure', 'trackEvent']);
  });

  it('reports the consent state through isConsentGiven', async () => {
    const stored = setUp();
    stored.plugin.consentGiven = true;
    await stored.pushee.init({ appKey: 'pk_a', consentRequired: true });
    expect(stored.pushee.isConsentGiven()).toBe(true);
    await stored.pushee.setConsentGiven(false);
    expect(stored.pushee.isConsentGiven()).toBe(false);

    const fresh = setUp();
    await fresh.pushee.init({ appKey: 'pk_a', consentRequired: true });
    expect(fresh.pushee.isConsentGiven()).toBe(false);

    const off = setUp();
    off.plugin.consentGiven = false;
    await off.pushee.init({ appKey: 'pk_a' });
    expect(off.pushee.isConsentGiven()).toBe(true);
  });

  it('stops sending after consent is revoked', async () => {
    const { plugin, pushee } = setUp();
    plugin.consentGiven = true;
    await pushee.init({ appKey: 'pk_a', consentRequired: true });
    await pushee.setConsentGiven(false);
    expect((await rejection(pushee.trackEvent('purchase'))).code).toBe('consent_required');
    void pushee.setTags({ plan: 'pro' });
    await settle();
    expect(plugin.methods()).toEqual(['configure', 'setConsentGiven']);
  });

  it('ignores the stored answer when consent mode is off', async () => {
    const { plugin, pushee } = setUp();
    plugin.consentGiven = false;
    await pushee.init({ appKey: 'pk_a' });
    await pushee.trackEvent('purchase');
    expect(plugin.methods()).toEqual(['configure', 'trackEvent']);
  });
});

describe('Live Activities', () => {
  it.each(['android', 'web'])('rejects on %s with unsupported_platform', async (platform) => {
    const { plugin, pushee } = setUp(platform);
    await pushee.init({ appKey: 'pk_a' });
    for (const call of [
      pushee.enterLiveActivity('order-1', 'OrderAttributes', ACTIVITY_HEX),
      pushee.exitLiveActivity('order-1'),
      pushee.setPushToStartToken('OrderAttributes', ACTIVITY_HEX),
      pushee.removePushToStartToken('OrderAttributes'),
      pushee.setupDefaultLiveActivities(),
    ]) {
      expect((await rejection(call)).code).toBe('unsupported_platform');
    }
    expect(plugin.methods()).toEqual(['configure']);
  });

  it('validates and normalises on iOS', async () => {
    const { plugin, pushee } = setUp('ios');
    await pushee.init({ appKey: 'pk_a' });
    await pushee.enterLiveActivity('order-1', 'OrderAttributes', `  ${ACTIVITY_HEX} `);
    await pushee.setPushToStartToken('OrderAttributes', ACTIVITY_HEX);
    await pushee.exitLiveActivity('order-1');
    await pushee.removePushToStartToken('OrderAttributes');
    await pushee.setupDefaultLiveActivities();
    expect(plugin.calls.slice(1)).toEqual([
      ['enterLiveActivity', { activityId: 'order-1', activityType: 'OrderAttributes', token: ACTIVITY_HEX.toLowerCase() }],
      ['setPushToStartToken', { activityType: 'OrderAttributes', token: ACTIVITY_HEX.toLowerCase() }],
      ['exitLiveActivity', { activityId: 'order-1' }],
      ['removePushToStartToken', { activityType: 'OrderAttributes' }],
      ['setupDefaultLiveActivities', undefined],
    ]);
    expect((await rejection(pushee.enterLiveActivity('bad id', 'OrderAttributes', ACTIVITY_HEX))).code).toBe('invalid_argument');
    expect((await rejection(pushee.setPushToStartToken('1Bad', ACTIVITY_HEX))).code).toBe('invalid_argument');
    expect((await rejection(pushee.enterLiveActivity('order-1', 'OrderAttributes', 'xyz'))).code).toBe('invalid_argument');
  });
});

describe('listeners', () => {
  it('delivers native events and removes the native listener', async () => {
    const { plugin, pushee } = setUp();
    const opened: unknown[] = [];
    const subscription = pushee.addNotificationOpenedListener((e) => opened.push(e));
    await settle();
    const event = {
      notification: { notificationId: 'n-1', title: 'Hi', body: null, imageUrl: null, launchUrl: 'https://example.com/a', silent: false, data: { pushee_url: 'https://example.com/a' }, actions: [] },
      actionId: 'reply',
    };
    plugin.emit('notificationOpened', event);
    expect(opened).toEqual([event]);
    subscription.remove();
    subscription.remove();
    await settle();
    expect(plugin.removedHandles).toBe(1);
    plugin.emit('notificationOpened', event);
    expect(opened).toHaveLength(1);
  });

  it('removes a listener that is removed before the bridge answered', async () => {
    const { plugin, pushee } = setUp();
    const received: unknown[] = [];
    pushee.addNotificationReceivedListener((n) => received.push(n)).remove();
    await settle();
    plugin.emit('notificationReceived', { notificationId: 'n-1' });
    expect(received).toEqual([]);
    expect(plugin.removedHandles).toBe(1);
  });
});

describe('identity hash provider', () => {
  it('answers native requests with the provider result', async () => {
    const { plugin, pushee } = setUp();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const answers: Array<string | null | Error> = [HASH, 'not-a-hash', new Error('backend down'), null];
    const provider = jest.fn(async (externalId: string) => {
      expect(externalId).toBe('user-1');
      const next = answers.shift() ?? null;
      if (next instanceof Error) throw next;
      return next;
    });
    await pushee.init({ appKey: 'pk_a', identityHashProvider: provider });
    expect(plugin.calls[0][1]).toMatchObject({ useIdentityHashProvider: true });
    for (const requestId of ['r1', 'r2', 'r3', 'r4']) {
      plugin.emit('identityHashRequested', { requestId, externalId: 'user-1' });
      await settle();
    }
    expect(plugin.calls.filter(([m]) => m === 'provideIdentityHash').map(([, a]) => a)).toEqual([
      { requestId: 'r1', identityHash: HASH.toLowerCase() },
      { requestId: 'r2', identityHash: null },
      { requestId: 'r3', identityHash: null },
      { requestId: 'r4', identityHash: null },
    ]);
    warn.mockRestore();
  });
});

describe('native bridges', () => {
  const source = (path: string): string => readFileSync(join(__dirname, '..', '..', path), 'utf8');

  it('pass launchUrl and silent, and the openLaunchUrl option, on iOS', () => {
    const swift = source('ios/Sources/PusheePlugin/PusheePlugin.swift');
    expect(swift).toContain('"launchUrl": orNull(notification.launchURL?.absoluteString)');
    expect(swift).toContain('"silent": notification.isSilent');
    expect(swift).toContain('opensLaunchURL: call.getBool("openLaunchUrl") ?? true');
    expect(swift).toContain('opensLaunchURL: config.getBoolean("openLaunchUrl", true)');
    expect(swift).toContain('opensLaunchURL: configuration.opensLaunchURL');
    expect(swift).toMatch(/public static func didReceiveRemoteNotification[\s\S]*?Pushee\.didReceiveRemoteNotification\(userInfo, fetchCompletionHandler: completionHandler\)/);
  });

  it('pass launchUrl and silent, and the openLaunchUrl option, on Android', () => {
    const java = source('android/src/main/java/io/pushee/capacitor/PusheePlugin.java');
    expect(java).toContain('out.put("launchUrl", orNull(n.getLaunchUrl()));');
    expect(java).toContain('out.put("silent", n.getSilent());');
    expect(java).toContain('.openLaunchUrl(openLaunchUrl)');
    expect(java).toContain('config.getBoolean("openLaunchUrl", true)');
    expect(source('android/build.gradle')).toContain(": '1.2.0'");
  });
});

