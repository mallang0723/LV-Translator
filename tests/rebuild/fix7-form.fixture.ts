import { fixture, Node } from './fix4-dom.fixture';
// Structural DOM adapter: parses generic tags/attributes, never calculates browser layout.
export function formFixture() {
  const f = fixture(), doc = f.doc as any;
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const n = create(tag) as any;
    n.value = ''; n.checked = false; n.dataset = {};
    n.dispatchEvent = (event: Event) => { n.handlers.get(event.type)?.(event); return true; };
    n.requestSubmit = () => { n.handlers.get('submit')?.({ preventDefault() {}, stopImmediatePropagation() {} }); };
    n.replaceChildren = (...children: Node[]) => { for (const child of [...n.children]) child.remove(); n.append(...children); };
    n.before = (child: Node) => { const parent = n.parentElement; if (parent) { child.remove(); child.parentElement = parent; parent.children.splice(parent.children.indexOf(n), 0, child); } };
    const matches = n.matches.bind(n);
    n.matches = (selector: string) => {
      const combined = /^([\w-]+)\.([\w-]+)$/.exec(selector);
      return combined ? n.tagName === combined[1]!.toUpperCase() && n.classList.contains(combined[2]) : matches(selector);
    };
    n.elements = { namedItem: (name: string) => n.querySelector(`[name="${name}"]`) };
    Object.defineProperty(n, 'innerHTML', { configurable: true, set(html: string) {
      n.replaceChildren(); const stack = [n];
      for (const token of html.match(/<[^>]*>|[^<]+/g) ?? []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        if (!token.startsWith('<')) { stack.at(-1).textContent += token; continue; }
        const name = /^<([\w-]+)/.exec(token)?.[1]; if (!name) continue;
        const child = doc.createElement(name);
        for (const a of token.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
          if (a.index === 1) continue;
          child.setAttribute(a[1], a[2] ?? '');
          if (a[1] === 'class') child.className = a[2] ?? '';
          if (a[1] === 'name') child.name = a[2] ?? '';
        }
        stack.at(-1).append(child);
        if (!['input', 'br', 'hr'].includes(name)) stack.push(child);
      }
    } });
    return n;
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  Object.defineProperty(globalThis, 'Option', { configurable: true, value: function(text: string, value: string) { const n = doc.createElement('option'); n.textContent = text; n.value = value; return n; } });
  const form = doc.createElement('form'); form.className = 'tpg-form'; doc.body.append(form);
  form.append(Object.assign(doc.createElement('div'), { className: 'tpg-savebar' }));
  for (const name of ['glossary', 'freeContext', 'incomingVoicePrompt', 'freeContextEnabled', 'incomingVoiceEnabled']) {
    const n = doc.createElement('textarea'); n.setAttribute('name', name); form.append(n);
  }
  const scan = f.make('button', 'data-tpg-scan', 'glossary'); form.append(scan);
  const voiceGroup = f.make('div', 'data-tpg-incoming-voice'); voiceGroup.hidden = true; form.append(voiceGroup);
  const bundle = f.make('section', 'data-lv-section', 'bundle');
  const asDefault = f.make('div', 'data-lv-switch', 'asDefault'); bundle.append(asDefault); form.append(bundle);
  return { ...f, form, scan, asDefault, close() { if (previous) Object.defineProperty(globalThis, 'Option', previous); else Reflect.deleteProperty(globalThis, 'Option'); f.restore(); } };
}
