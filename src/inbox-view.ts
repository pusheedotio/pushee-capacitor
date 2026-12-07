import { PusheeError } from './errors';
import type { PusheeInboxApi } from './inbox';
import { checkListOptions, formatRelativeTime, INBOX_DEFAULT_LIMIT, safeImageUrl } from './inbox-model';
import type { PusheeInboxLabels, PusheeInboxMessage, PusheeInboxMountOptions, PusheeInboxView, Subscription } from './types';

/** The same look as the web SDK's drop-in inbox; override the `--pushee-inbox-*` variables to theme it. */
export const INBOX_CSS =
  '.pushee-inbox{--pushee-inbox-bg:#fff;--pushee-inbox-fg:#111827;--pushee-inbox-muted:#4b5563;' +
  '--pushee-inbox-faint:#6b7280;--pushee-inbox-border:#e5e7eb;--pushee-inbox-unread-bg:#f5f7ff;' +
  '--pushee-inbox-accent:#4f46e5;--pushee-inbox-radius:12px;' +
  '--pushee-inbox-font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;' +
  'box-sizing:border-box;background:var(--pushee-inbox-bg);color:var(--pushee-inbox-fg);' +
  'font:var(--pushee-inbox-font);border:1px solid var(--pushee-inbox-border);' +
  'border-radius:var(--pushee-inbox-radius);overflow:hidden}' +
  '.pushee-inbox *,.pushee-inbox *::before{box-sizing:border-box}' +
  '.pushee-inbox--dark{--pushee-inbox-bg:#0b0f17;--pushee-inbox-fg:#f9fafb;--pushee-inbox-muted:#d1d5db;' +
  '--pushee-inbox-faint:#9ca3af;--pushee-inbox-border:#1f2937;--pushee-inbox-unread-bg:#111827;' +
  '--pushee-inbox-accent:#818cf8}' +
  '@media (prefers-color-scheme:dark){.pushee-inbox:not(.pushee-inbox--light){--pushee-inbox-bg:#0b0f17;' +
  '--pushee-inbox-fg:#f9fafb;--pushee-inbox-muted:#d1d5db;--pushee-inbox-faint:#9ca3af;' +
  '--pushee-inbox-border:#1f2937;--pushee-inbox-unread-bg:#111827;--pushee-inbox-accent:#818cf8}}' +
  '.pushee-inbox__header{display:flex;align-items:center;gap:8px;padding:10px 12px 10px 16px;' +
  'border-bottom:1px solid var(--pushee-inbox-border)}' +
  '.pushee-inbox__title{flex:1;margin:0;font-size:16px;font-weight:600}' +
  '.pushee-inbox button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;margin:0}' +
  '.pushee-inbox button:focus-visible{outline:2px solid var(--pushee-inbox-accent);outline-offset:-2px}' +
  '.pushee-inbox__action{color:var(--pushee-inbox-accent);font-weight:600;padding:8px 10px;border-radius:8px;min-height:44px}' +
  '.pushee-inbox__action:disabled{color:var(--pushee-inbox-faint);cursor:default}' +
  '.pushee-inbox__list{list-style:none;margin:0;padding:0}' +
  '.pushee-inbox__item{display:flex;align-items:flex-start;border-bottom:1px solid var(--pushee-inbox-border)}' +
  '.pushee-inbox__item:last-child{border-bottom:0}' +
  '.pushee-inbox__item--unread{background:var(--pushee-inbox-unread-bg)}' +
  '.pushee-inbox__open{flex:1;min-width:0;display:flex;align-items:flex-start;gap:10px;' +
  'padding:12px 0 12px 14px;text-align:left}' +
  '.pushee-inbox__dot{flex:none;width:8px;height:8px;border-radius:50%;margin-top:7px;background:transparent}' +
  '.pushee-inbox__item--unread .pushee-inbox__dot{background:var(--pushee-inbox-accent)}' +
  '.pushee-inbox__image{flex:none;width:48px;height:48px;border-radius:8px;object-fit:cover}' +
  '.pushee-inbox__text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}' +
  '.pushee-inbox__line{display:flex;align-items:baseline;gap:8px}' +
  '.pushee-inbox__item-title{flex:1;min-width:0;font-weight:500;overflow-wrap:anywhere}' +
  '.pushee-inbox__item--unread .pushee-inbox__item-title{font-weight:700}' +
  '.pushee-inbox__time{flex:none;font-size:12px;color:var(--pushee-inbox-faint)}' +
  '.pushee-inbox__body{color:var(--pushee-inbox-muted);overflow-wrap:anywhere}' +
  '.pushee-inbox__delete{flex:none;min-width:44px;min-height:44px;color:var(--pushee-inbox-faint);font-size:16px}' +
  '.pushee-inbox__delete:hover{color:var(--pushee-inbox-fg)}' +
  '.pushee-inbox__status{margin:0;padding:24px 16px;text-align:center;color:var(--pushee-inbox-muted)}' +
  '.pushee-inbox__status:empty{display:none}' +
  '.pushee-inbox__footer{display:flex;justify-content:center;padding:8px}' +
  '.pushee-inbox__sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;' +
  'clip:rect(0,0,0,0);white-space:nowrap;border:0}' +
  '.pushee-inbox [hidden]{display:none}';

export const INBOX_LABELS: PusheeInboxLabels = {
  title: 'Notifications',
  markAllRead: 'Mark all read',
  refresh: 'Refresh',
  delete: 'Delete',
  loadMore: 'Load more',
  empty: 'No messages yet.',
  error: 'The messages could not be loaded.',
  retry: 'Try again',
  loading: 'Loading messages…',
  unread: 'Unread',
};

const STYLE_ID = 'pushee-inbox-style';

/** Every text goes in with textContent: message data never becomes markup. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string | null, text?: string | null): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function setClass(node: HTMLElement, name: string, on: boolean): void {
  const names = String(node.className || '')
    .split(/\s+/)
    .filter((n) => n !== '' && n !== name);
  if (on) names.push(name);
  node.className = names.join(' ');
}

function injectCss(): void {
  if (document.getElementById(STYLE_ID) !== null) return;
  const style = el('style', null, INBOX_CSS);
  style.id = STYLE_ID;
  (document.head ?? document.documentElement).appendChild(style);
}

interface Item {
  li: HTMLLIElement;
  sr: HTMLSpanElement;
  open: HTMLButtonElement;
  message: PusheeInboxMessage;
}

export interface MountHooks {
  /** Listens for unread count changes without fetching one right away. */
  onUnreadCount(listener: (count: number) => void): Subscription;
}

/**
 * Renders the inbox into `element` (plain DOM, no framework): unread dot, title, body, relative
 * time, refresh, "load more" (also when it scrolls into view), tap to mark read, delete, mark all
 * read, empty and error states. Light and dark follow `prefers-color-scheme` unless `colorScheme` is set.
 */
export function mountInbox(api: PusheeInboxApi, element: HTMLElement, options: PusheeInboxMountOptions, hooks: MountHooks): PusheeInboxView {
  if (element === null || typeof element !== 'object' || typeof (element as { appendChild?: unknown }).appendChild !== 'function') {
    throw new PusheeError('invalid_argument', 'inbox.mount() needs a DOM element.');
  }
  const labels: PusheeInboxLabels = { ...INBOX_LABELS, ...(options.labels ?? {}) };
  const pageSize = options.pageSize ?? INBOX_DEFAULT_LIMIT;
  checkListOptions({ limit: pageSize }); // throws for an invalid page size
  const format = typeof options.formatTime === 'function' ? options.formatTime : (iso: string) => formatRelativeTime(iso, Date.now(), options.locale);
  const report = (error: unknown): void => {
    if (typeof options.onError !== 'function') return;
    try {
      options.onError(error instanceof PusheeError ? error : new PusheeError('request_failed', 'The inbox call failed.'));
    } catch {
      // A callback's error is not the SDK's.
    }
  };

  const view = {
    messages: [] as PusheeInboxMessage[],
    cursor: null as string | null,
    unread: null as number | null,
    loading: false,
    generation: 0,
    items: new Map<string, Item>(),
    mounted: true,
  };

  injectCss();
  const scheme = options.colorScheme === 'dark' ? ' pushee-inbox--dark' : options.colorScheme === 'light' ? ' pushee-inbox--light' : '';
  const root = el('section', `pushee-inbox${scheme}`);
  root.setAttribute('aria-label', labels.title);

  const header = el('div', 'pushee-inbox__header');
  if (options.title !== false) {
    header.appendChild(el('h2', 'pushee-inbox__title', typeof options.title === 'string' ? options.title : labels.title));
  }
  const refreshButton = el('button', 'pushee-inbox__action', labels.refresh);
  refreshButton.type = 'button';
  header.appendChild(refreshButton);
  const markAll = el('button', 'pushee-inbox__action', labels.markAllRead);
  markAll.type = 'button';
  if (options.showMarkAllRead !== false) header.appendChild(markAll);
  root.appendChild(header);

  const status = el('p', 'pushee-inbox__status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  root.appendChild(status);
  const retry = el('button', 'pushee-inbox__action', labels.retry);
  retry.type = 'button';
  const retryRow = el('div', 'pushee-inbox__footer');
  retryRow.hidden = true;
  retryRow.appendChild(retry);
  root.appendChild(retryRow);

  const list = el('ul', 'pushee-inbox__list');
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', labels.title);
  root.appendChild(list);

  const footer = el('div', 'pushee-inbox__footer');
  footer.hidden = true;
  const more = el('button', 'pushee-inbox__action', labels.loadMore);
  more.type = 'button';
  footer.appendChild(more);
  root.appendChild(footer);
  element.appendChild(root);

  const unreadTotal = (): number => view.unread ?? view.messages.filter((m) => !m.read).length;

  function syncChrome(): void {
    markAll.disabled = unreadTotal() === 0;
    footer.hidden = view.cursor === null;
    more.disabled = view.loading;
    if (!view.loading && view.messages.length === 0 && retryRow.hidden) status.textContent = labels.empty;
    else if (view.messages.length > 0 && retryRow.hidden) status.textContent = '';
  }

  function applyRead(message: PusheeInboxMessage): void {
    const item = view.items.get(message.id);
    if (item === undefined) return;
    const index = view.messages.indexOf(item.message);
    if (index >= 0) view.messages[index] = message;
    item.message = message;
    setClass(item.li, 'pushee-inbox__item--unread', !message.read);
    item.sr.textContent = message.read ? '' : `${labels.unread}: `;
  }

  function renderItem(message: PusheeInboxMessage): HTMLLIElement {
    const li = el('li', `pushee-inbox__item${message.read ? '' : ' pushee-inbox__item--unread'}`);
    const open = el('button', 'pushee-inbox__open');
    open.type = 'button';
    const sr = el('span', 'pushee-inbox__sr', message.read ? '' : `${labels.unread}: `);
    open.appendChild(sr);
    const dot = el('span', 'pushee-inbox__dot');
    dot.setAttribute('aria-hidden', 'true');
    open.appendChild(dot);
    const image = safeImageUrl(message.imageUrl);
    if (image !== null) {
      const img = el('img', 'pushee-inbox__image');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.src = image;
      open.appendChild(img);
    }
    const text = el('span', 'pushee-inbox__text');
    const line = el('span', 'pushee-inbox__line');
    line.appendChild(el('span', 'pushee-inbox__item-title', message.title));
    const time = el('time', 'pushee-inbox__time', format(message.createdAt));
    time.setAttribute('datetime', message.createdAt);
    line.appendChild(time);
    text.appendChild(line);
    if (message.body !== null) text.appendChild(el('span', 'pushee-inbox__body', message.body));
    open.appendChild(text);
    li.appendChild(open);

    const item: Item = { li, sr, open, message };
    open.addEventListener('click', () => select(item.message));
    if (options.allowDelete !== false) {
      const del = el('button', 'pushee-inbox__delete', '×');
      del.type = 'button';
      del.setAttribute('aria-label', `${labels.delete}: ${message.title}`);
      del.addEventListener('click', () => remove(item.message));
      li.appendChild(del);
    }
    view.items.set(message.id, item);
    return li;
  }

  function append(messages: PusheeInboxMessage[]): void {
    for (const message of messages) {
      if (view.items.has(message.id)) continue; // moved between pages
      view.messages.push(message);
      list.appendChild(renderItem(message));
    }
  }

  function load(reset: boolean): Promise<void> {
    if (!view.mounted || (view.loading && !reset)) return Promise.resolve();
    const generation = reset ? ++view.generation : view.generation;
    view.loading = true;
    retryRow.hidden = true;
    if (reset && view.messages.length === 0) status.textContent = labels.loading;
    syncChrome();
    return api.list({ limit: pageSize, cursor: reset ? null : view.cursor, unreadOnly: options.unreadOnly === true }).then(
      (page) => {
        if (generation !== view.generation || !view.mounted) return;
        view.loading = false;
        if (reset) {
          view.messages = [];
          view.items.clear();
          list.textContent = '';
        }
        view.cursor = page.nextCursor;
        view.unread = page.unreadCount;
        append(page.messages);
        syncChrome();
      },
      (error: unknown) => {
        if (generation !== view.generation || !view.mounted) return;
        view.loading = false;
        if (view.messages.length === 0) {
          status.textContent = labels.error;
          retryRow.hidden = false;
        }
        syncChrome();
        report(error);
      },
    );
  }

  function select(message: PusheeInboxMessage): void {
    const done = (m: PusheeInboxMessage): void => {
      if (typeof options.onSelect === 'function') options.onSelect(m);
    };
    if (message.read) {
      done(message);
      return;
    }
    applyRead({ ...message, read: true, readAt: new Date().toISOString() });
    if (view.unread !== null) view.unread = Math.max(0, view.unread - 1);
    syncChrome();
    api.markRead(message.id).then(
      (fresh) => {
        applyRead(fresh);
        done(fresh);
      },
      (error: unknown) => {
        report(error);
        if (error instanceof PusheeError && error.status === 404) {
          // Deleted on another device, or expired: it goes here too.
          drop(message.id);
          return;
        }
        applyRead(message);
        if (view.unread !== null) view.unread += 1;
        syncChrome();
        done(message);
      },
    );
  }

  /** Takes a message out of the list; focus moves to the next row (or the previous one). */
  function drop(id: string): { item: Item; index: number } | null {
    const item = view.items.get(id);
    if (item === undefined) return null;
    const index = view.messages.indexOf(item.message);
    view.messages.splice(index, 1);
    view.items.delete(id);
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const hadFocus = active !== null && typeof item.li.contains === 'function' && item.li.contains(active);
    list.removeChild(item.li);
    if (!item.message.read && view.unread !== null) view.unread = Math.max(0, view.unread - 1);
    const neighbour = view.messages[index] ?? view.messages[index - 1] ?? null;
    if (hadFocus) {
      const target = neighbour !== null ? view.items.get(neighbour.id)?.open : refreshButton;
      target?.focus();
    }
    syncChrome();
    return { item, index };
  }

  function remove(message: PusheeInboxMessage): void {
    const removed = drop(message.id);
    if (removed === null) return;
    api.delete(message.id).catch((error: unknown) => {
      // Put it back where it was.
      if (!view.mounted || view.items.has(message.id)) return;
      const next = view.messages[removed.index];
      view.messages.splice(removed.index, 0, removed.item.message);
      view.items.set(message.id, removed.item);
      list.insertBefore(removed.item.li, next !== undefined ? (view.items.get(next.id)?.li ?? null) : null);
      if (!removed.item.message.read && view.unread !== null) view.unread += 1;
      syncChrome();
      report(error);
    });
  }

  refreshButton.addEventListener('click', () => void load(true));
  retry.addEventListener('click', () => void load(true));
  more.addEventListener('click', () => void load(false));
  markAll.addEventListener('click', () => {
    const before = view.messages.slice();
    const unreadBefore = view.unread;
    for (const m of before) if (!m.read) applyRead({ ...m, read: true });
    view.unread = 0;
    syncChrome();
    api.markAllRead().catch((error: unknown) => {
      before.forEach(applyRead);
      view.unread = unreadBefore;
      syncChrome();
      report(error);
    });
  });

  // Older pages load when the "Load more" button scrolls into view (the button stays for keyboards).
  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && view.cursor !== null) void load(false);
    });
    observer.observe(more);
  }

  // A new push, the app coming back, or another device changed the count: reload the first page.
  const subscription = hooks.onUnreadCount((count) => {
    if (!view.loading && view.unread !== null && count !== view.unread) void load(true);
  });

  void load(true);

  return {
    element: root,
    refresh: () => load(true),
    unmount() {
      if (!view.mounted) return;
      view.mounted = false;
      subscription.remove();
      observer?.disconnect();
      root.parentNode?.removeChild(root);
    },
  };
}
