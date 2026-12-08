// Small DOM port for structure/event assertions; it does not calculate pixel layout.
export class Node {
  children: Node[] = []; parentElement: Node | null = null;
  attrs = new Map<string, string>(); style: Record<string, string> = {};
  className = ''; textContent = ''; innerHTML = ''; disabled = false; hidden = false; type = ''; title = '';
  handlers = new Map<string, () => unknown>();
  constructor(readonly tagName: string, readonly ownerDocument: Doc) {}
  classList = {
    contains: (name: string) => this.className.split(' ').includes(name),
    add: (...names: string[]) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
    remove: (...names: string[]) => { this.className = this.className.split(' ').filter(n => !names.includes(n)).join(' '); },
  };
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  append(...nodes: Node[]) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
  after(node: Node) { if (!this.parentElement) return; node.remove(); node.parentElement = this.parentElement; this.parentElement.children.splice(this.parentElement.children.indexOf(this) + 1, 0, node); }
  remove() { if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
  get nextElementSibling(): Node | null { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null; }
  get firstElementChild(): Node | null { return this.children[0] ?? null; }
  get isConnected(): boolean { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  contains(node: Node): boolean { return node === this || this.children.some(c => c.contains(node)); }
  matches(selector: string): boolean {
    return selector.split(',').some(part => {
      const s = part.trim();
      if (/^[\w-]+$/.test(s)) return this.tagName === s.toUpperCase();
      if (/^\.[\w-]+$/.test(s)) return this.classList.contains(s.slice(1));
      const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(s);
      return !!a && this.hasAttribute(a[1]!) && (a[2] === undefined || this.getAttribute(a[1]!) === a[2]);
    });
  }
  closest(selector: string): Node | null { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  querySelectorAll(selector: string): Node[] {
    if (selector.startsWith(':scope > ')) return this.children.filter(n => n.matches(selector.slice(9)));
    return this.children.flatMap(n => [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)]);
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(name: string, fn: () => unknown) { this.handlers.set(name, fn); }
  removeEventListener() {}
  getBoundingClientRect() { return { width: 28, height: 28 }; }
}
class Doc {
  body = new Node('BODY', this);
  createElement(tag: string) { return new Node(tag.toUpperCase(), this); }
  querySelectorAll(selector: string) { return this.body.querySelectorAll(selector); }
  querySelector(selector: string) { return this.body.querySelector(selector); }
  addEventListener() {} removeEventListener() {}
}
export function fixture(nested = false) {
  const doc = new Doc();
  const make = (tag: string, attr?: string, value = '') => { const n = doc.createElement(tag); if (attr) n.setAttribute(attr, value); return n; };
  const outer = make('div', 'data-message-id', 'm');
  const card = make('article'); card.style.display = 'flex'; card.style.flexDirection = 'row';
  if (nested) card.setAttribute('data-message-id', 'm');
  const avatar = make('div'), column = make('div'), name = make('header');
  const body = make('div', 'data-component', 'MessageContent'); body.textContent = 'Original body.';
  const footer = make('span', 'data-spindle-mount', 'message_footer');
  const row = make('div', 'data-component', 'BubbleActions');
  row.append(make('button'), make('button'), make('button'));
  column.append(name, body, footer); card.append(avatar, column, row); outer.append(card); doc.body.append(outer);
  const globals: Record<string, unknown> = { document: doc, window: { addEventListener() {}, removeEventListener() {} }, HTMLElement: Node, HTMLInputElement: Node, Element: Node,
    MutationObserver: class { observe() {} disconnect() {} } };
  const previous = new Map(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  return { doc, outer, card, column, name, body, footer, row, make,
    restore() { for (const [k, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, k, descriptor); else Reflect.deleteProperty(globalThis, k); } },
  };
}
