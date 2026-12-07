/** Message Center (inbox): `Pushee.inbox.*` on top of the bridge, the unread count, and the drop-in view. */
import { createPushee, type PusheeApi } from '../client';
import type { NativeInboxMessage } from '../definitions';
import { PusheeError } from '../errors';
import { formatRelativeTime, normalizeMessage, normalizePage } from '../inbox-model';
import type { PusheeInboxMessage } from '../types';
import { FakeNode, fakeDocument, installFakeDom, removeFakeDom } from './fake-dom';
import { FakePlugin, settle } from './fake-plugin';

async function setUp(options: { consentRequired?: boolean } = {}): Promise<{ plugin: FakePlugin; pushee: PusheeApi }> {
  const plugin = new FakePlugin();
  const pushee = createPushee(plugin, () => 'ios');
  await pushee.init({ appKey: 'pk_test', consentRequired: options.consentRequired });
  plugin.calls = [];
  return { plugin, pushee };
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

function message(id: string, overrides: Partial<NativeInboxMessage> = {}): NativeInboxMessage {
  return {
    id,
    notificationId: `n-${id}`,
    title: `Title ${id}`,
    body: `Body ${id}`,
    imageUrl: null,
    data: { deep_link: `app://m/${id}` },
    read: false,
    readAt: null,
    createdAt: '2026-12-06T09:30:00+00:00',
    ...overrides,
  };
}

describe('inbox calls', () => {
  it('lists with the defaults and answers camelCase messages', async () => {
    const { plugin, pushee } = await setUp();
    plugin.inboxPage = { messages: [message('m1')], nextCursor: 'c1', unreadCount: 3 };
    const page = await pushee.inbox.list();
    expect(plugin.calls).toEqual([['inboxList', { limit: 20, cursor: null, unreadOnly: false }]]);
    expect(page).toEqual({
      messages: [
        {
          id: 'm1',
          notificationId: 'n-m1',
          title: 'Title m1',
          body: 'Body m1',
          imageUrl: null,
          data: { deep_link: 'app://m/m1' },
          read: false,
          readAt: null,
          createdAt: '2026-12-06T09:30:00+00:00',
        },
      ],
      nextCursor: 'c1',
      unreadCount: 3,
    });
  });

  it('passes limit, cursor and unreadOnly through', async () => {
    const { plugin, pushee } = await setUp();
    await pushee.inbox.list({ limit: 50, cursor: 'abc+/=', unreadOnly: true });
    expect(plugin.calls).toEqual([['inboxList', { limit: 50, cursor: 'abc+/=', unreadOnly: true }]]);
  });

  it.each([0, 51, 2.5, Number.NaN, '10'])('rejects limit %p without calling native code', async (limit) => {
    const { plugin, pushee } = await setUp();
    const error = await rejection(pushee.inbox.list({ limit: limit as number }));
    expect(error.code).toBe('invalid_argument');
    expect(plugin.calls).toEqual([]);
  });

  it('rejects an empty or oversized cursor', async () => {
    const { plugin, pushee } = await setUp();
    expect((await rejection(pushee.inbox.list({ cursor: '' }))).code).toBe('invalid_argument');
    expect((await rejection(pushee.inbox.list({ cursor: 'x'.repeat(1025) }))).code).toBe('invalid_argument');
    expect(plugin.calls).toEqual([]);
  });

  it.each(['', 'x'.repeat(65), 42, null])('rejects message id %p', async (id) => {
    const { plugin, pushee } = await setUp();
    for (const call of [pushee.inbox.markRead, pushee.inbox.markUnread, pushee.inbox.delete]) {
      expect((await rejection(call(id as string))).code).toBe('invalid_argument');
    }
    expect(plugin.calls).toEqual([]);
  });

  it('marks read and unread, marks all read, counts and deletes', async () => {
    const { plugin, pushee } = await setUp();
    plugin.inboxUnread = 7;
    expect(await pushee.inbox.unreadCount()).toBe(7);
    expect((await pushee.inbox.markRead('m1')).read).toBe(true);
    expect((await pushee.inbox.markUnread('m1')).read).toBe(false);
    await pushee.inbox.markAllRead();
    await pushee.inbox.delete('m1');
    expect(plugin.calls).toEqual([
      ['inboxUnreadCount', undefined],
      ['inboxMarkRead', { messageId: 'm1' }],
      ['inboxMarkUnread', { messageId: 'm1' }],
      ['inboxMarkAllRead', undefined],
      ['inboxDelete', { messageId: 'm1' }],
    ]);
  });

  it('treats a 404 on delete as deleted, other failures reject with their status', async () => {
    const { plugin, pushee } = await setUp();
    plugin.failures.set('inboxDelete', { code: 'request_failed', message: 'Not found.', data: { status: 404, fields: [] } });
    await expect(pushee.inbox.delete('gone')).resolves.toBeUndefined();
    plugin.failures.set('inboxDelete', { code: 'request_failed', message: 'Server error.', data: { status: 500, fields: [] } });
    const error = await rejection(pushee.inbox.delete('m1'));
    expect([error.code, error.status]).toEqual(['request_failed', 500]);
  });

  it('maps native errors (unauthenticated, not_registered, 422 fields)', async () => {
    const { plugin, pushee } = await setUp();
    plugin.failures.set('inboxList', { code: 'unauthenticated', message: 'Unauthenticated.', data: { status: 401, fields: [] } });
    expect((await rejection(pushee.inbox.list())).code).toBe('unauthenticated');
    plugin.failures.set('inboxList', { code: 'not_registered', message: 'Not registered.' });
    expect((await rejection(pushee.inbox.list())).code).toBe('not_registered');
    plugin.failures.set('inboxList', { code: 'request_failed', message: 'Invalid.', data: { status: 422, fields: ['cursor'] } });
    const error = await rejection(pushee.inbox.list({ cursor: 'stale' }));
    expect([error.status, error.fields]).toEqual([422, ['cursor']]);
  });

  it('rejects a mark answer that is not a message', async () => {
    const { plugin, pushee } = await setUp();
    plugin.inboxMessage = () => ({}) as NativeInboxMessage;
    expect((await rejection(pushee.inbox.markRead('m1'))).code).toBe('request_failed');
  });

  it('needs init', async () => {
    const plugin = new FakePlugin();
    const pushee = createPushee(plugin, () => 'ios');
    expect((await rejection(pushee.inbox.list())).code).toBe('not_initialized');
    expect(plugin.calls).toEqual([]);
  });

  it('rejects before consent and works after it', async () => {
    const { plugin, pushee } = await setUp({ consentRequired: true });
    expect((await rejection(pushee.inbox.unreadCount())).code).toBe('consent_required');
    expect(plugin.methods()).toEqual([]);
    await pushee.setConsentGiven(true);
    plugin.inboxUnread = 2;
    expect(await pushee.inbox.unreadCount()).toBe(2);
  });
});

describe('normalising native answers', () => {
  it('keeps only https images and drops entries that are not messages', () => {
    const page = normalizePage({
      messages: [
        message('a', { imageUrl: 'https://cdn.example.com/a.png' }),
        message('b', { imageUrl: 'http://cdn.example.com/b.png' }),
        message('c', { imageUrl: 'javascript:alert(1)' }),
        { id: '', title: 'x' } as unknown as NativeInboxMessage,
        null as unknown as NativeInboxMessage,
      ],
      nextCursor: '',
      unreadCount: -1,
    });
    expect(page.messages.map((m) => [m.id, m.imageUrl])).toEqual([
      ['a', 'https://cdn.example.com/a.png'],
      ['b', null],
      ['c', null],
    ]);
    expect(page.nextCursor).toBeNull();
    expect(page.unreadCount).toBe(3); // counted from the page when the native count is unusable
  });

  it('rejects a page without a message list', () => {
    expect(() => normalizePage(null)).toThrow(PusheeError);
    expect(() => normalizePage({} as never)).toThrow(PusheeError);
  });

  it('normalises odd field types', () => {
    expect(normalizeMessage({ id: 'x', title: 't', createdAt: 'now', body: '', data: [1], read: 'yes', notificationId: 5 })).toEqual({
      id: 'x',
      notificationId: '',
      title: 't',
      body: null,
      imageUrl: null,
      data: null,
      read: false,
      readAt: null,
      createdAt: 'now',
    });
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  it.each([
    ['2026-12-07T11:59:50Z', 'now'],
    ['2026-12-07T11:55:00Z', '5 min. ago'],
    ['2026-12-07T09:00:00Z', '3 hr. ago'],
    ['2026-12-06T12:00:00Z', 'yesterday'],
  ])('%s → %s (en)', (at, text) => {
    expect(formatRelativeTime(at, now, 'en')).toBe(text);
  });

  it('shows a date after a week and nothing for an invalid date', () => {
    expect(formatRelativeTime('2026-11-01T12:00:00Z', now, 'en')).toBe('Nov 1');
    expect(formatRelativeTime('not a date', now, 'en')).toBe('');
  });
});

describe('unread count listener', () => {
  afterEach(removeFakeDom);

  it('fetches the count for the first listener and reports changes', async () => {
    const { plugin, pushee } = await setUp();
    plugin.inboxUnread = 4;
    const counts: number[] = [];
    const sub = pushee.inbox.addUnreadCountListener((n) => counts.push(n));
    await settle();
    expect(counts).toEqual([4]);
    // A later listener gets the known count at once, without another request.
    const late: number[] = [];
    pushee.inbox.addUnreadCountListener((n) => late.push(n));
    expect(late).toEqual([4]);
    expect(plugin.methods().filter((m) => m === 'inboxUnreadCount')).toHaveLength(1);
    // A list answer updates it.
    plugin.inboxPage = { messages: [], nextCursor: null, unreadCount: 9 };
    await pushee.inbox.list();
    expect(counts).toEqual([4, 9]);
    sub.remove();
    await pushee.inbox.markAllRead();
    expect(counts).toEqual([4, 9]);
    expect(late).toEqual([4, 9, 0]);
  });

  it('refreshes after a mutation, when a Pushee push arrives and when the app comes back', async () => {
    installFakeDom();
    const { plugin, pushee } = await setUp();
    plugin.inboxUnread = 1;
    const counts: number[] = [];
    pushee.inbox.addUnreadCountListener((n) => counts.push(n));
    await settle();

    plugin.inboxUnread = 0;
    await pushee.inbox.markRead('m1');
    await settle();
    expect(counts).toEqual([1, 0]);

    plugin.inboxUnread = 2;
    plugin.emit('notificationReceived', { notificationId: 'n-9', title: 'Hi', body: null, imageUrl: null, data: {}, actions: [] });
    await settle();
    expect(counts).toEqual([1, 0, 2]);

    // Not a Pushee push: no request.
    const before = plugin.calls.length;
    plugin.emit('notificationReceived', { notificationId: null, title: 'x', body: null, imageUrl: null, data: {}, actions: [] });
    await settle();
    expect(plugin.calls.length).toBe(before);

    plugin.inboxUnread = 5;
    fakeDocument.visibilityState = 'hidden';
    fakeDocument.dispatch('visibilitychange');
    await settle();
    expect(counts).toEqual([1, 0, 2]);
    fakeDocument.visibilityState = 'visible';
    fakeDocument.dispatch('visibilitychange');
    await settle();
    expect(counts).toEqual([1, 0, 2, 5]);
  });

  it('ignores refresh failures and a throwing listener', async () => {
    const { plugin, pushee } = await setUp();
    plugin.failures.set('inboxUnreadCount', { code: 'request_failed', message: 'offline' });
    const counts: number[] = [];
    pushee.inbox.addUnreadCountListener(() => {
      throw new Error('app bug');
    });
    pushee.inbox.addUnreadCountListener((n) => counts.push(n));
    await settle();
    expect(counts).toEqual([]);
    plugin.failures.delete('inboxUnreadCount');
    plugin.inboxUnread = 3;
    await pushee.inbox.unreadCount();
    expect(counts).toEqual([3]);
  });

  it('rejects a listener that is not a function', async () => {
    const { pushee } = await setUp();
    expect(() => pushee.inbox.addUnreadCountListener(null as never)).toThrow(PusheeError);
  });
});

describe('drop-in view', () => {
  beforeEach(installFakeDom);
  afterEach(removeFakeDom);

  async function mounted(messages: NativeInboxMessage[], options: Parameters<PusheeApi['inbox']['mount']>[1] = {}, nextCursor: string | null = null) {
    const { plugin, pushee } = await setUp();
    plugin.inboxPage = { messages, nextCursor, unreadCount: messages.filter((m) => !m.read).length };
    const host = new FakeNode('div');
    const view = pushee.inbox.mount(host as unknown as HTMLElement, options);
    await settle();
    const root = view.element as unknown as FakeNode;
    return { plugin, pushee, host, view, root };
  }

  it('renders the messages with text only, an unread marker and https images', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { root, plugin } = await mounted([
      message('m1', { title: evil, body: evil, imageUrl: 'https://cdn.example.com/1.png' }),
      message('m2', { read: true, readAt: '2026-12-06T10:00:00+00:00', imageUrl: 'http://insecure.example.com/2.png' }),
    ]);
    expect(plugin.calls[0]).toEqual(['inboxList', { limit: 20, cursor: null, unreadOnly: false }]);
    const items = root.all('pushee-inbox__item');
    expect(items).toHaveLength(2);
    expect(items[0].has('pushee-inbox__item--unread')).toBe(true);
    expect(items[1].has('pushee-inbox__item--unread')).toBe(false);
    expect(items[0].one('pushee-inbox__item-title').textContent).toBe(evil);
    expect(items[0].one('pushee-inbox__body').textContent).toBe(evil);
    expect(items[0].one('pushee-inbox__sr').textContent).toBe('Unread: ');
    expect(items[0].one('pushee-inbox__image').src).toBe('https://cdn.example.com/1.png');
    expect(items[1].all('pushee-inbox__image')).toHaveLength(0);
    expect(items[0].one('pushee-inbox__time').getAttribute('datetime')).toBe('2026-12-06T09:30:00+00:00');
    expect(items[0].one('pushee-inbox__delete').getAttribute('aria-label')).toBe(`Delete: ${evil}`);
    expect(root.getAttribute('aria-label')).toBe('Notifications');
    expect(root.one('pushee-inbox__status').getAttribute('aria-live')).toBe('polite');
    expect(fakeDocument.getElementById('pushee-inbox-style')).not.toBeNull();
  });

  it('shows the empty state and keeps "mark all read" disabled', async () => {
    const { root } = await mounted([]);
    expect(root.one('pushee-inbox__status').textContent).toBe('No messages yet.');
    const [, markAll] = root.one('pushee-inbox__header').all('pushee-inbox__action');
    expect(markAll.disabled).toBe(true);
  });

  it('shows the error state with a retry button and reports the error', async () => {
    const errors: PusheeError[] = [];
    const { plugin, pushee } = await setUp();
    plugin.failures.set('inboxList', { code: 'request_failed', message: 'offline' });
    const host = new FakeNode('div');
    const view = pushee.inbox.mount(host as unknown as HTMLElement, { onError: (e) => errors.push(e) });
    await settle();
    const root = view.element as unknown as FakeNode;
    expect(root.one('pushee-inbox__status').textContent).toBe('The messages could not be loaded.');
    expect(errors).toHaveLength(1);
    const retryRow = root.all('pushee-inbox__footer')[0];
    expect(retryRow.hidden).toBe(false);
    plugin.failures.delete('inboxList');
    plugin.inboxPage = { messages: [message('m1')], nextCursor: null, unreadCount: 1 };
    retryRow.one('pushee-inbox__action').click();
    await settle();
    expect(retryRow.hidden).toBe(true);
    expect(root.all('pushee-inbox__item')).toHaveLength(1);
  });

  it('tap marks read and calls onSelect; a read message is selected without a request', async () => {
    const selected: PusheeInboxMessage[] = [];
    const { root, plugin } = await mounted([message('m1'), message('m2', { read: true })], { onSelect: (m) => selected.push(m) });
    plugin.calls = [];
    root.all('pushee-inbox__open')[0].click();
    expect(root.all('pushee-inbox__item')[0].has('pushee-inbox__item--unread')).toBe(false); // optimistic
    await settle();
    expect(plugin.calls[0]).toEqual(['inboxMarkRead', { messageId: 'm1' }]);
    expect(selected.map((m) => [m.id, m.read])).toEqual([['m1', true]]);
    plugin.calls = [];
    root.all('pushee-inbox__open')[1].click();
    expect(selected.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(plugin.calls).toEqual([]);
  });

  it('puts the unread state back when marking read fails, drops the row on 404', async () => {
    const { root, plugin } = await mounted([message('m1'), message('m2')]);
    plugin.failures.set('inboxMarkRead', { code: 'request_failed', message: 'offline' });
    root.all('pushee-inbox__open')[0].click();
    await settle();
    expect(root.all('pushee-inbox__item')[0].has('pushee-inbox__item--unread')).toBe(true);
    plugin.failures.set('inboxMarkRead', { code: 'request_failed', message: 'Not found.', data: { status: 404 } });
    root.all('pushee-inbox__open')[0].click();
    await settle();
    expect(root.all('pushee-inbox__item')).toHaveLength(1);
  });

  it('deletes a row, moves focus to the next one, and restores it when the delete fails', async () => {
    const { root, plugin } = await mounted([message('m1'), message('m2'), message('m3')]);
    plugin.inboxUnread = 2; // the server's count after the delete
    const rows = root.all('pushee-inbox__item');
    rows[1].one('pushee-inbox__delete').focus();
    rows[1].one('pushee-inbox__delete').click();
    expect(root.all('pushee-inbox__item')).toHaveLength(2);
    expect(fakeDocument.activeElement).toBe(root.all('pushee-inbox__open')[1]);
    await settle();
    expect(plugin.calls.some(([m, a]) => m === 'inboxDelete' && (a as { messageId: string }).messageId === 'm2')).toBe(true);

    plugin.failures.set('inboxDelete', { code: 'request_failed', message: 'Server error.', data: { status: 500 } });
    root.all('pushee-inbox__item')[0].one('pushee-inbox__delete').click();
    expect(root.all('pushee-inbox__item')).toHaveLength(1);
    await settle();
    const titles = root.all('pushee-inbox__item-title').map((n) => n.textContent);
    expect(titles).toEqual(['Title m1', 'Title m3']);
  });

  it('marks all read and rolls back on failure', async () => {
    const { root, plugin } = await mounted([message('m1'), message('m2')]);
    const markAll = root.one('pushee-inbox__header').all('pushee-inbox__action')[1];
    plugin.failures.set('inboxMarkAllRead', { code: 'request_failed', message: 'offline' });
    markAll.click();
    expect(root.all('pushee-inbox__item--unread')).toHaveLength(0);
    await settle();
    expect(root.all('pushee-inbox__item--unread')).toHaveLength(2);
    plugin.failures.delete('inboxMarkAllRead');
    markAll.click();
    await settle();
    expect(root.all('pushee-inbox__item--unread')).toHaveLength(0);
    expect(markAll.disabled).toBe(true);
  });

  it('loads older pages with the cursor and skips duplicates', async () => {
    const { root, plugin } = await mounted([message('m1'), message('m2')], { pageSize: 2 }, 'c1');
    const footer = root.all('pushee-inbox__footer')[1];
    expect(footer.hidden).toBe(false);
    plugin.inboxPage = { messages: [message('m2'), message('m3')], nextCursor: null, unreadCount: 3 };
    footer.one('pushee-inbox__action').click();
    await settle();
    expect(plugin.calls.at(-1)).toEqual(['inboxList', { limit: 2, cursor: 'c1', unreadOnly: false }]);
    expect(root.all('pushee-inbox__item-title').map((n) => n.textContent)).toEqual(['Title m1', 'Title m2', 'Title m3']);
    expect(footer.hidden).toBe(true);
  });

  it('reloads when the unread count changes elsewhere, and stops after unmount', async () => {
    const { root, plugin, pushee, host, view } = await mounted([message('m1')]);
    plugin.inboxPage = { messages: [message('m0'), message('m1')], nextCursor: null, unreadCount: 2 };
    plugin.inboxUnread = 2;
    await pushee.inbox.unreadCount();
    await settle();
    expect(root.all('pushee-inbox__item')).toHaveLength(2);
    view.unmount();
    expect(host.children).toHaveLength(0);
    const calls = plugin.calls.length;
    plugin.inboxUnread = 5;
    await pushee.inbox.unreadCount();
    await settle();
    expect(plugin.calls.length).toBe(calls + 1); // only the count itself
  });

  it('takes labels, title, colour scheme and options', async () => {
    const { root, plugin } = await mounted([message('m1')], {
      labels: { refresh: 'Neu laden', unread: 'Ungelesen' },
      title: 'Posteingang',
      colorScheme: 'dark',
      allowDelete: false,
      showMarkAllRead: false,
      unreadOnly: true,
      formatTime: () => 'gerade eben',
    });
    expect(plugin.calls[0]).toEqual(['inboxList', { limit: 20, cursor: null, unreadOnly: true }]);
    expect(root.has('pushee-inbox--dark')).toBe(true);
    expect(root.one('pushee-inbox__title').textContent).toBe('Posteingang');
    expect(root.one('pushee-inbox__header').all('pushee-inbox__action').map((b) => b.textContent)).toEqual(['Neu laden']);
    expect(root.all('pushee-inbox__delete')).toHaveLength(0);
    expect(root.one('pushee-inbox__sr').textContent).toBe('Ungelesen: ');
    expect(root.one('pushee-inbox__time').textContent).toBe('gerade eben');
  });

  it('rejects a missing element and an invalid page size', async () => {
    const { pushee } = await setUp();
    expect(() => pushee.inbox.mount(null as never)).toThrow(PusheeError);
    expect(() => pushee.inbox.mount(new FakeNode('div') as unknown as HTMLElement, { pageSize: 99 })).toThrow(PusheeError);
  });
});
