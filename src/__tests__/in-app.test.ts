import { createPushee, type PusheeApi } from '../client';
import { PusheeError } from '../errors';
import { normalizeClick } from '../in-app';
import { PusheeWeb } from '../web';
import { FakePlugin, settle } from './fake-plugin';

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

const inAppCalls = (plugin: FakePlugin) => plugin.calls.filter(([m]) => m.startsWith('inApp'));

describe('inAppMessages triggers', () => {
  it('needs init', async () => {
    const { plugin, pushee } = setUp();
    expect((await rejection(pushee.inAppMessages.addTrigger('level', 7))).code).toBe('not_initialized');
    expect(inAppCalls(plugin)).toEqual([]);
  });

  it('hands valid triggers, events and the pause switch to the native SDK', async () => {
    const { plugin, pushee } = setUp('ios');
    await pushee.init({ appKey: 'pk_test' });
    const m = pushee.inAppMessages;
    await m.addTrigger('level', 7);
    await m.addTriggers({ plan: 'free', beta: true, score: 7.5 });
    await m.removeTrigger('level');
    await m.removeTriggers(['plan', 'beta']);
    await m.clearTriggers();
    await m.triggerEvent('checkout_done');
    await m.pause();
    await m.resume();
    expect(inAppCalls(plugin)).toEqual([
      ['inAppAddTriggers', { triggers: { level: 7 } }],
      ['inAppAddTriggers', { triggers: { plan: 'free', beta: true, score: 7.5 } }],
      ['inAppRemoveTriggers', { keys: ['level'] }],
      ['inAppRemoveTriggers', { keys: ['plan', 'beta'] }],
      ['inAppClearTriggers', undefined],
      ['inAppTriggerEvent', { name: 'checkout_done' }],
      ['inAppSetPaused', { paused: true }],
      ['inAppSetPaused', { paused: false }],
    ]);
  });

  it.each([
    ['an empty key', () => ['', 1]],
    ['a key with a space', () => ['my level', 1]],
    ['a key of 65 characters', () => ['k'.repeat(65), 1]],
    ['a string of 257 characters', () => ['k', 'v'.repeat(257)]],
    ['NaN', () => ['k', Number.NaN]],
    ['Infinity', () => ['k', Number.POSITIVE_INFINITY]],
    ['null', () => ['k', null]],
    ['an object', () => ['k', { a: 1 }]],
  ])('rejects %s with invalid_argument before calling native code', async (_, args) => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test' });
    const [key, value] = args() as [string, never];
    expect((await rejection(pushee.inAppMessages.addTrigger(key, value))).code).toBe('invalid_argument');
    expect(inAppCalls(plugin)).toEqual([]);
  });

  it('accepts a string of exactly 256 characters and a key of 64', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test' });
    await pushee.inAppMessages.addTrigger('k'.repeat(64), 'v'.repeat(256));
    expect(inAppCalls(plugin)).toHaveLength(1);
  });

  it('checks every trigger of addTriggers before sending any', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test' });
    expect((await rejection(pushee.inAppMessages.addTriggers({ ok: 1, 'bad key': 2 }))).code).toBe('invalid_argument');
    expect((await rejection(pushee.inAppMessages.addTriggers([] as never))).code).toBe('invalid_argument');
    expect((await rejection(pushee.inAppMessages.removeTriggers(['ok', '']))).code).toBe('invalid_argument');
    expect((await rejection(pushee.inAppMessages.triggerEvent('no spaces allowed'))).code).toBe('invalid_argument');
    await pushee.inAppMessages.addTriggers({});
    await pushee.inAppMessages.removeTriggers([]);
    expect(inAppCalls(plugin)).toEqual([]);
  });

  it('works before consent in consent mode (local state; the native SDK shows nothing until consent)', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test', consentRequired: true });
    await pushee.inAppMessages.addTrigger('level', 3);
    await pushee.inAppMessages.pause();
    expect(inAppCalls(plugin)).toEqual([
      ['inAppAddTriggers', { triggers: { level: 3 } }],
      ['inAppSetPaused', { paused: true }],
    ]);
  });

  it('maps native rejections to PusheeError', async () => {
    const { plugin, pushee } = setUp();
    await pushee.init({ appKey: 'pk_test' });
    plugin.failures.set('inAppTriggerEvent', { code: 'not_initialized', message: 'Call init first.' });
    const error = await rejection(pushee.inAppMessages.triggerEvent('opened_settings'));
    expect(error.code).toBe('not_initialized');
  });
});

describe('inAppMessages on the web', () => {
  it('rejects every call with unsupported_platform without calling the plugin', async () => {
    const { plugin, pushee } = setUp('web');
    await pushee.init({ appKey: 'pk_test' });
    const m = pushee.inAppMessages;
    for (const call of [
      () => m.addTrigger('a', 1),
      () => m.addTriggers({ a: 1 }),
      () => m.removeTrigger('a'),
      () => m.removeTriggers(['a']),
      () => m.clearTriggers(),
      () => m.triggerEvent('a'),
      () => m.pause(),
      () => m.resume(),
    ]) {
      expect((await rejection(call())).code).toBe('unsupported_platform');
    }
    expect(inAppCalls(plugin)).toEqual([]);
  });

  it('returns a click listener that is never called', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { plugin, pushee } = setUp('web');
    const listener = jest.fn();
    const sub = pushee.inAppMessages.addClickListener(listener);
    await settle();
    expect(plugin.listeners.get('inAppMessageClicked')).toBeUndefined();
    sub.remove();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('the web plugin itself rejects direct calls', async () => {
    const web = new PusheeWeb();
    for (const call of [
      () => web.inAppAddTriggers(),
      () => web.inAppRemoveTriggers(),
      () => web.inAppClearTriggers(),
      () => web.inAppTriggerEvent(),
      () => web.inAppSetPaused(),
    ]) {
      expect((await rejection(call())).code).toBe('unsupported_platform');
    }
  });
});

describe('inAppMessages click listener', () => {
  const click = {
    messageId: '9b2f',
    buttonId: 'upgrade',
    action: { type: 'deep_link', url: 'myapp://upgrade' },
  };

  it('passes checked clicks from the native layer and stops after remove()', async () => {
    const { plugin, pushee } = setUp('android');
    const listener = jest.fn();
    const sub = pushee.inAppMessages.addClickListener(listener);
    await settle();
    plugin.emit('inAppMessageClicked', click);
    expect(listener).toHaveBeenCalledWith({ messageId: '9b2f', buttonId: 'upgrade', action: { type: 'deep_link', url: 'myapp://upgrade' } });
    sub.remove();
    await settle();
    plugin.emit('inAppMessageClicked', click);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(plugin.removedHandles).toBe(1);
  });

  it('drops clicks in an unexpected shape and survives a throwing listener', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { plugin, pushee } = setUp('ios');
    const listener = jest.fn(() => {
      throw new Error('app bug');
    });
    pushee.inAppMessages.addClickListener(listener);
    await settle();
    plugin.emit('inAppMessageClicked', { ...click, buttonId: 'Not Valid' });
    plugin.emit('inAppMessageClicked', { ...click, action: { type: 'open_url' } });
    expect(listener).not.toHaveBeenCalled();
    expect(() => plugin.emit('inAppMessageClicked', click)).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('rejects a listener that is not a function', () => {
    const { pushee } = setUp();
    expect(() => pushee.inAppMessages.addClickListener(null as never)).toThrow(PusheeError);
  });
});

describe('normalizeClick', () => {
  const base = { messageId: 'm', buttonId: 'b' };
  it.each([
    [{ type: 'dismiss' }, { type: 'dismiss' }],
    [{ type: 'request_push_permission', url: 'ignored' }, { type: 'request_push_permission' }],
    [{ type: 'open_url', url: 'https://example.com' }, { type: 'open_url', url: 'https://example.com' }],
    [{ type: 'set_tag', key: 'plan', value: 'pro' }, { type: 'set_tag', key: 'plan', value: 'pro' }],
    [{ type: 'set_tag', key: 'plan', value: null }, { type: 'set_tag', key: 'plan', value: null }],
    [{ type: 'set_tag', key: 'level', value: 3 }, { type: 'set_tag', key: 'level', value: 3 }],
    [{ type: 'track_event', name: 'upsell_seen' }, { type: 'track_event', name: 'upsell_seen' }],
  ])('keeps %j', (action, expected) => {
    expect(normalizeClick({ ...base, action })).toEqual({ ...base, action: expected });
  });

  it.each([
    [null],
    [{ ...base, action: { type: 'launch_rockets' } }],
    [{ ...base, action: { type: 'set_tag', key: '', value: 'x' } }],
    [{ ...base, action: { type: 'set_tag', key: 'k', value: { nested: true } } }],
    [{ ...base, action: { type: 'track_event' } }],
    [{ messageId: '', buttonId: 'b', action: { type: 'dismiss' } }],
    [{ messageId: 'm', buttonId: 'b' }],
  ])('drops %j', (raw) => {
    expect(normalizeClick(raw)).toBeNull();
  });
});
