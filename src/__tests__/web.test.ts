import type { NativeInAppClick, NativeInitOptions } from '../definitions';
import { PusheeError } from '../errors';
import { loadScript, PusheeWeb, type PusheeWebSdk } from '../web';

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

function fakeSdk(overrides: Partial<PusheeWebSdk> = {}): PusheeWebSdk & { calls: Array<[string, unknown[]]> } {
  const calls: Array<[string, unknown[]]> = [];
  const track =
    <T>(name: string, answer: T) =>
    (...args: unknown[]): Promise<T> => {
      calls.push([name, args]);
      return Promise.resolve(answer);
    };
  return {
    calls,
    init: track('init', { supported: true }),
    requestPermission: track('requestPermission', 'granted'),
    login: track('login', { id: 'sub-1', external_id: 'user-1', identity_verified: true }),
    logout: track('logout', { id: 'sub-1', external_id: null, identity_verified: false }),
    setTags: track('setTags', { tags: { plan: 'pro' } }),
    getSubscriberId: track('getSubscriberId', 'sub-1'),
    ...overrides,
  };
}

const OPTIONS: NativeInitOptions = {
  appKey: 'pk_web',
  logLevel: 'warn',
  consentRequired: false,
  openLaunchUrl: true,
  useIdentityHashProvider: false,
};

beforeEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  delete (globalThis as { Pushee?: unknown }).Pushee;
});

describe('web plugin', () => {
  it('loads the web SDK from the server and starts it without the soft prompt', async () => {
    const sdk = fakeSdk();
    const sources: string[] = [];
    const web = new PusheeWeb(async (src) => {
      sources.push(src);
      return sdk;
    });
    await expect(web.configure({ ...OPTIONS, serviceWorkerPath: '/sw/pushee-sw.js' })).resolves.toEqual({ consentGiven: true });
    expect(sources).toEqual(['https://pushee.io/sdk/pushee-web.js']);
    expect(sdk.calls).toEqual([['init', [{ appKey: 'pk_web', prompt: false, serviceWorkerPath: '/sw/pushee-sw.js' }]]]);
  });

  it('maps login, logout, tags and the subscriber id', async () => {
    const sdk = fakeSdk();
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    await expect(web.login({ externalId: 'user-1', identityHash: null })).resolves.toEqual({ id: 'sub-1', externalId: 'user-1', identityVerified: true });
    await web.logout({ removeTags: ['plan'] });
    await expect(web.setTags({ tags: { plan: 'pro' } })).resolves.toEqual({ tags: { plan: 'pro' } });
    await web.removeTags({ keys: ['plan'] });
    await expect(web.getSubscriberId()).resolves.toEqual({ subscriberId: 'sub-1' });
    await expect(web.requestPermission()).resolves.toEqual({ granted: true });
    expect(sdk.calls.slice(1).map(([name, args]) => [name, args])).toEqual([
      ['login', ['user-1', null]],
      ['setTags', [{ plan: null }]],
      ['logout', []],
      ['setTags', [{ plan: 'pro' }]],
      ['setTags', [{ plan: null }]],
      ['getSubscriberId', []],
      ['requestPermission', []],
    ]);
  });

  it('answers calls made before the browser subscribed (applied later by the web SDK)', async () => {
    const sdk = fakeSdk({ login: async () => undefined, setTags: async () => undefined });
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    await expect(web.login({ externalId: 'user-1', identityHash: null })).resolves.toEqual({ id: null, externalId: 'user-1', identityVerified: false });
    await expect(web.setTags({ tags: { plan: 'pro' } })).resolves.toEqual({ tags: {} });
  });

  it('waits for consent before loading the web SDK, and remembers it', async () => {
    const sdk = fakeSdk();
    let loads = 0;
    const loader = async () => {
      loads++;
      return sdk;
    };
    const web = new PusheeWeb(loader);
    await expect(web.configure({ ...OPTIONS, consentRequired: true })).resolves.toEqual({ consentGiven: false });
    expect(loads).toBe(0);
    await expect(web.getSubscriberId()).resolves.toEqual({ subscriberId: null });

    await web.setConsentGiven({ given: true });
    expect(loads).toBe(1);
    expect(sdk.calls.map(([name]) => name)).toEqual(['init']);

    const reloaded = new PusheeWeb(loader);
    await expect(reloaded.configure({ ...OPTIONS, consentRequired: true })).resolves.toEqual({ consentGiven: true });
    expect(loads).toBe(2);

    await reloaded.setConsentGiven({ given: false });
    const third = new PusheeWeb(loader);
    await expect(third.configure({ ...OPTIONS, consentRequired: true })).resolves.toEqual({ consentGiven: false });
    expect(loads).toBe(2);
  });

  it('rejects what the web SDK does not have with unsupported_platform', async () => {
    const web = new PusheeWeb(async () => fakeSdk());
    await web.configure(OPTIONS);
    for (const call of [
      web.trackEvent(),
      web.trackNotificationEvent(),
      web.enterLiveActivity(),
      web.exitLiveActivity(),
      web.setPushToStartToken(),
      web.removePushToStartToken(),
      web.setupDefaultLiveActivities(),
    ]) {
      await expect(call).rejects.toMatchObject({ code: 'unsupported_platform' });
    }
  });

  it('turns web SDK failures into request_failed and allows a retry after a failed start', async () => {
    let attempt = 0;
    const sdk = fakeSdk({
      setTags: async () => {
        throw new Error('Pushee: tags failed (HTTP 422).');
      },
    });
    const web = new PusheeWeb(async () => {
      if (++attempt === 1) throw new Error('offline');
      return sdk;
    });
    await expect(web.configure(OPTIONS)).rejects.toMatchObject({ code: 'request_failed', message: 'offline' });
    await web.configure(OPTIONS);
    const error = await web.setTags({ tags: { plan: 'pro' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PusheeError);
    expect(error).toMatchObject({ code: 'request_failed', message: 'Pushee: tags failed (HTTP 422).' });
  });

  it('rejects identity and tag calls while the web SDK is not running', async () => {
    const web = new PusheeWeb(async () => fakeSdk());
    await expect(web.login({ externalId: 'user-1', identityHash: null })).rejects.toMatchObject({ code: 'not_initialized' });
  });
});

describe('loadScript', () => {
  it('uses a global Pushee web SDK when the page already has one', async () => {
    const sdk = fakeSdk();
    (globalThis as { Pushee?: unknown }).Pushee = sdk;
    await expect(loadScript('https://pushee.io/sdk/pushee-web.js')).resolves.toBe(sdk);
  });

  it('fails cleanly without a document', async () => {
    await expect(loadScript('https://pushee.io/sdk/pushee-web.js')).rejects.toMatchObject({ code: 'unsupported_platform' });
  });
});

describe('web inbox', () => {
  const MESSAGE = {
    id: 'm1',
    notificationId: 'n1',
    title: 'Shipped',
    body: null,
    imageUrl: null,
    data: null,
    read: true,
    readAt: '2026-12-06T10:00:00+00:00',
    createdAt: '2026-12-06T09:30:00+00:00',
  };

  function inboxSdk(overrides: Partial<NonNullable<PusheeWebSdk['inbox']>> = {}) {
    const calls: Array<[string, unknown[]]> = [];
    const track =
      <T>(name: string, answer: T) =>
      (...args: unknown[]): Promise<T> => {
        calls.push([name, args]);
        return Promise.resolve(answer);
      };
    const inbox = {
      list: track('list', { messages: [MESSAGE], nextCursor: 'c2', unreadCount: 4 }),
      unreadCount: track('unreadCount', 4),
      markRead: track('markRead', MESSAGE),
      markUnread: track('markUnread', { ...MESSAGE, read: false, readAt: null }),
      markAllRead: track('markAllRead', undefined),
      delete: track('delete', undefined),
      ...overrides,
    };
    return { sdk: fakeSdk({ inbox }), calls };
  }

  it('delegates every inbox call to the web SDK', async () => {
    const { sdk, calls } = inboxSdk();
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    await expect(web.inboxList({ limit: 10, cursor: 'c1', unreadOnly: true })).resolves.toEqual({ messages: [MESSAGE], nextCursor: 'c2', unreadCount: 4 });
    await expect(web.inboxUnreadCount()).resolves.toEqual({ unreadCount: 4 });
    await expect(web.inboxMarkRead({ messageId: 'm1' })).resolves.toEqual(MESSAGE);
    await expect(web.inboxMarkUnread({ messageId: 'm1' })).resolves.toMatchObject({ read: false });
    await expect(web.inboxMarkAllRead()).resolves.toEqual({ unreadCount: 0 });
    await web.inboxDelete({ messageId: 'm1' });
    expect(calls).toEqual([
      ['list', [{ limit: 10, cursor: 'c1', unreadOnly: true }]],
      ['unreadCount', []],
      ['markRead', ['m1']],
      ['markUnread', ['m1']],
      ['markAllRead', []],
      ['delete', ['m1']],
    ]);
  });

  it('keeps the code and HTTP status of web SDK errors', async () => {
    const fail = (code: string, status: number | null, fields: string[] = []) => async () => {
      throw Object.assign(new Error(`Pushee: failed with ${code}`), { code, status, fields });
    };
    const { sdk } = inboxSdk({
      list: fail('request_failed', 422, ['cursor']),
      unreadCount: fail('unauthenticated', 401),
      markRead: fail('not_registered', null),
      delete: fail('unsupported', null),
    });
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    const errorOf = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as PusheeError;
    const list = await errorOf(web.inboxList({ limit: 20, cursor: 'x', unreadOnly: false }));
    expect([list.code, list.status, list.fields, list.message]).toEqual(['request_failed', 422, ['cursor'], 'failed with request_failed']);
    expect((await errorOf(web.inboxUnreadCount())).code).toBe('unauthenticated');
    expect((await errorOf(web.inboxMarkRead({ messageId: 'm1' }))).code).toBe('not_registered');
    expect((await errorOf(web.inboxDelete({ messageId: 'm1' }))).code).toBe('unsupported_platform');
  });

  it('rejects before the web SDK runs, and with an old web SDK without an inbox', async () => {
    const web = new PusheeWeb(async () => fakeSdk());
    await expect(web.inboxUnreadCount()).rejects.toMatchObject({ code: 'not_initialized' });
    await web.configure(OPTIONS);
    await expect(web.inboxUnreadCount()).rejects.toMatchObject({ code: 'unsupported_platform' });
  });
});

describe('web in-app messages', () => {
  function inAppSdk(overrides: Partial<NonNullable<PusheeWebSdk['inAppMessages']>> = {}) {
    const calls: Array<[string, unknown[]]> = [];
    const clickListeners: Array<(click: NativeInAppClick) => void> = [];
    const track =
      (name: string) =>
      (...args: unknown[]): void => {
        calls.push([name, args]);
      };
    const inAppMessages = {
      addTriggers: track('addTriggers'),
      removeTriggers: track('removeTriggers'),
      clearTriggers: track('clearTriggers'),
      triggerEvent: track('triggerEvent'),
      pause: track('pause'),
      resume: track('resume'),
      addClickListener: (listener: (click: NativeInAppClick) => void) => {
        clickListeners.push(listener);
        const remove = () => undefined;
        return Object.assign(remove, { remove });
      },
      ...overrides,
    };
    const click = (c: NativeInAppClick) => clickListeners.forEach((l) => l(c));
    return { sdk: fakeSdk({ inAppMessages }), calls, click };
  }

  it('delegates every in-app call to the web SDK', async () => {
    const { sdk, calls } = inAppSdk();
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    await web.inAppAddTriggers({ triggers: { level: 7, plan: 'free' } });
    await web.inAppRemoveTriggers({ keys: ['level'] });
    await web.inAppClearTriggers();
    await web.inAppTriggerEvent({ name: 'checkout_done' });
    await web.inAppSetPaused({ paused: true });
    await web.inAppSetPaused({ paused: false });
    expect(calls).toEqual([
      ['addTriggers', [{ level: 7, plan: 'free' }]],
      ['removeTriggers', [['level']]],
      ['clearTriggers', []],
      ['triggerEvent', ['checkout_done']],
      ['pause', []],
      ['resume', []],
    ]);
  });

  it('forwards web SDK clicks as inAppMessageClicked, in the native payload shape', async () => {
    const { sdk, click } = inAppSdk();
    const web = new PusheeWeb(async () => sdk);
    const listener = jest.fn();
    await web.addListener('inAppMessageClicked', listener);
    await web.configure(OPTIONS);
    const payload = { messageId: '9b2f', buttonId: 'upgrade', action: { type: 'deep_link', url: 'myapp://upgrade' } };
    click(payload);
    expect(listener).toHaveBeenCalledWith(payload);
  });

  it('keeps triggers and the pause switch set before consent and hands them over on start', async () => {
    const { sdk, calls } = inAppSdk();
    const web = new PusheeWeb(async () => sdk);
    await web.configure({ ...OPTIONS, consentRequired: true });
    await web.inAppAddTriggers({ triggers: { a: 1, b: true } });
    await web.inAppRemoveTriggers({ keys: ['a'] });
    await web.inAppAddTriggers({ triggers: { c: 'x' } });
    await web.inAppTriggerEvent({ name: 'too_early' });
    await web.inAppSetPaused({ paused: true });
    expect(calls).toEqual([]);

    await web.setConsentGiven({ given: true });
    expect(calls).toEqual([
      ['addTriggers', [{ b: true, c: 'x' }]],
      ['pause', []],
    ]);
  });

  it('keeps the code of web SDK errors and rejects with an old web SDK without in-app messages', async () => {
    const { sdk } = inAppSdk({
      triggerEvent: () => {
        throw Object.assign(new Error('Pushee: event names are 1 to 64 characters'), { code: 'invalid_argument', status: null, fields: [] });
      },
    });
    const web = new PusheeWeb(async () => sdk);
    await web.configure(OPTIONS);
    await expect(web.inAppTriggerEvent({ name: 'x' })).rejects.toMatchObject({ code: 'invalid_argument', message: 'event names are 1 to 64 characters' });

    const old = new PusheeWeb(async () => fakeSdk());
    await old.configure(OPTIONS);
    await expect(old.inAppAddTriggers({ triggers: { a: 1 } })).rejects.toMatchObject({ code: 'unsupported_platform' });
    await expect(old.inAppSetPaused({ paused: true })).rejects.toMatchObject({ code: 'unsupported_platform' });
  });
});
