/** A minimal DOM for the drop-in inbox. Setting innerHTML fails the test: the view must build nodes with textContent. */
export class FakeNode {
  tagName: string;
  children: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  className = '';
  text = '';
  hidden = false;
  disabled = false;
  id = '';
  type = '';
  alt = '';
  src = '';
  loading = '';
  referrerPolicy = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  set innerHTML(_: string) {
    throw new Error('innerHTML must not be used');
  }

  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this.children.forEach((c) => (c.parentNode = null));
    this.children = [];
    this.text = String(value);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  appendChild(node: FakeNode): FakeNode {
    return this.insertBefore(node, null);
  }

  insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode {
    if (node.parentNode) node.parentNode.removeChild(node);
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, node);
    else this.children.push(node);
    node.parentNode = this;
    return node;
  }

  removeChild(node: FakeNode): FakeNode {
    const i = this.children.indexOf(node);
    if (i < 0) throw new Error('removeChild of a non-child');
    this.children.splice(i, 1);
    node.parentNode = null;
    return node;
  }

  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node));
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    (this.listeners[type] = this.listeners[type] ?? []).push(fn);
  }

  click(): void {
    if (!this.disabled) (this.listeners.click ?? []).forEach((fn) => fn({ target: this }));
  }

  focus(): void {
    fakeDocument.activeElement = this;
  }

  all(cls: string): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode): void => {
      if (n.className.split(/\s+/).includes(cls)) out.push(n);
      n.children.forEach(walk);
    };
    walk(this);
    return out;
  }

  one(cls: string): FakeNode {
    const hit = this.all(cls)[0];
    if (hit === undefined) throw new Error(`no .${cls}`);
    return hit;
  }

  has(cls: string): boolean {
    return this.className.split(/\s+/).includes(cls);
  }
}

const docListeners: Record<string, Array<() => void>> = {};

export const fakeDocument = {
  head: new FakeNode('head'),
  documentElement: new FakeNode('html'),
  activeElement: null as FakeNode | null,
  visibilityState: 'visible',
  createElement: (tag: string) => new FakeNode(tag),
  getElementById(id: string): FakeNode | null {
    return fakeDocument.head.children.find((n) => n.id === id) ?? null;
  },
  addEventListener(type: string, fn: () => void): void {
    (docListeners[type] = docListeners[type] ?? []).push(fn);
  },
  dispatch(type: string): void {
    (docListeners[type] ?? []).forEach((fn) => fn());
  },
};

export function installFakeDom(): void {
  (globalThis as { document?: unknown }).document = fakeDocument;
}

export function removeFakeDom(): void {
  delete (globalThis as { document?: unknown }).document;
  for (const key of Object.keys(docListeners)) delete docListeners[key];
  fakeDocument.head = new FakeNode('head');
  fakeDocument.activeElement = null;
  fakeDocument.visibilityState = 'visible';
}
