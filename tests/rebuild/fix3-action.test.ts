import { test, expect } from 'bun:test';

// Minimal element port: checks DOM attributes/structure, not browser layout.
class Element {
  children: Element[] = []; attrs = new Map<string, string>(); style: Record<string, string> = {};
  className = ''; textContent = ''; innerHTML = ''; disabled = false; hidden = false; type = ''; title = '';
  handlers = new Map<string, () => unknown>();
  constructor(readonly tagName: string) {}
  ownerDocument = { createElement: (tag: string) => new Element(tag) };
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  append(...elements: Element[]) { this.children.push(...elements); }
  after(element: Element) { this.parent!.append(element); }
  parent?: Element;
  addEventListener(name: string, handler: () => unknown) { this.handlers.set(name, handler); }
  getBoundingClientRect() { return { width: 28, height: 28 }; }
}
for (const label of ['번역 저장됨 · 새로고침하면 표시됩니다', '12개 문단 표시 안 됨 · 이어서 번역']) {
  test(`fix3-4 아이콘 크기·접근성 이름·보이는 상태: ${label}`, async () => {
    const { createTrialAction } = await import('../../src/host-emu/trial-action');
    const message = new Element('article'), row = new Element('div'), neighbor = new Element('button');
    neighbor.className = 'host-icon'; row.append(neighbor);
    const action = createTrialAction(Object.assign(new Element('div'), { parent: message }) as any, row as any, neighbor as any, '<svg width="16" height="16"></svg>', async () => label);
    action.update(label);
    const button = row.children[1]!;
    expect(button.className).toBe(neighbor.className);
    expect(button.style.width).toBe('28px'); expect(button.style.height).toBe('28px');
    expect(button.style.flexShrink).toBe('0');
    expect(button.getAttribute('aria-label')).toBe(label); expect(button.title).toBe(label);
    expect(button.innerHTML).toContain('<svg');
    expect(button.innerHTML).not.toContain(label);
    expect(message.children[0]!.getAttribute('role')).toBe('status');
    expect(message.children[0]!.textContent).toBe(label); expect(message.children[0]!.hidden).toBe(false);
    expect(message.children[0]!.style.overflowWrap).toBe('anywhere');
    const running = button.handlers.get('click')!(); expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-label')).toBe('번역 중…');
    await running; expect(button.disabled).toBe(false); expect(button.title).toBe(label);
  });
}
test('fix3-4 실패도 아이콘을 긴 글자로 바꾸지 않고 보이는 상태·재시도 입구 유지', async () => {
  const { createTrialAction } = await import('../../src/host-emu/trial-action');
  const message = new Element('article'), row = new Element('div');
  createTrialAction(Object.assign(new Element('div'), { parent: message }) as any, row as any, undefined, '<svg></svg>', async () => { throw Error('request'); });
  const button = row.children[0]!;
  await button.handlers.get('click')!();
  expect(button.innerHTML).toBe('<svg></svg>');
  expect(button.title).toBe('번역 실패 · 다시 시도'); expect(button.disabled).toBe(false);
  expect(message.children[0]!.textContent).toBe('번역 실패 · 다시 시도');
});
