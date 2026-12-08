import { expect, test } from 'bun:test';
import { fixture, Node } from './fix4-dom.fixture';
import { startDomBridge } from '../../src/host-emu/dom-bridge';

// Count assignments even when the value is identical, as reflected DOM attributes
// and textContent still produce mutation records in that case.
function countWrites(root: Node) {
  let writes = 0;
  const watch = (node: Node) => {
    for (const key of ['hidden', 'disabled', 'title', 'textContent', 'innerHTML', 'className'] as const) {
      let value = node[key];
      Object.defineProperty(node, key, { configurable: true, get: () => value, set: next => { writes++; value = next; } });
    }
    node.style = new Proxy(node.style, { set(target, key: string, value) { writes++; target[key] = value; return true; } });
    const set = node.setAttribute.bind(node); node.setAttribute = (key, value) => { writes++; set(key, value); };
    for (const key of ['append', 'after', 'remove', 'removeAttribute'] as const) {
      const method = node[key].bind(node) as (...args: any[]) => any;
      (node as any)[key] = (...args: any[]) => { writes++; return method(...args); };
    }
    node.children.forEach(watch);
  };
  watch(root);
  return { get writes() { return writes; }, reset() { writes = 0; } };
}

for (const state of [
  { name: '미시도', attempted: false, translating: false, complete: false, retained: 0 },
  { name: '진행', attempted: true, translating: true, complete: false, retained: 0 },
  { name: '완료', attempted: true, translating: false, complete: true, retained: 0 },
  { name: '부분 실패', attempted: true, translating: false, complete: false, retained: 0 },
  { name: '이전 번역 유지', attempted: true, translating: false, complete: false, retained: 2 },
]) test(`fix7 ${state.name}: 관찰자 100회 같은 상태 DOM 쓰기 0`, () => {
  const f = fixture(); const timers: (() => void)[] = [], observers: ((records: MutationRecord[]) => void)[] = [];
  const oldTimeout = globalThis.setTimeout, oldClear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: () => void) => { timers.push(fn); return timers.length; }) as any;
  globalThis.clearTimeout = (() => {}) as any;
  globalThis.MutationObserver = class { constructor(cb: (records: MutationRecord[]) => void) { observers.push(cb); } observe() {} disconnect() {} } as any;
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => state.name,
    run: async () => '', action: async () => {}, compareUnavailable: '연결 보류',
    view: () => ({ ...state, assessment: state }) as any } });
  try {
    const meter = countWrites(f.outer);
    for (let i = 0; i < 100; i++) { observers.forEach(cb => cb([])); timers.splice(0).forEach(fn => fn()); }
    console.log(`fix7 ${state.name} 100사이클 쓰기: ${meter.writes}`);
    expect(meter.writes).toBe(0);
  } finally { bridge.destroy(); globalThis.setTimeout = oldTimeout; globalThis.clearTimeout = oldClear; f.restore(); }
});

test('fix7 한 메시지 상태 문구 변경은 그 문구 한 번, 다른 메시지와 후속 100회는 쓰기 0', () => {
  const f = fixture(); let label = '1개 문단 미번역';
  const second = f.make('div', 'data-message-id', 'second');
  const body = f.make('div', 'data-component', 'MessageContent'), row = f.make('div', 'data-component', 'BubbleActions');
  const column = f.make('div'), footer = f.make('span', 'data-spindle-mount', 'message_footer');
  column.append(body, footer); row.append(f.make('button'), f.make('button'), f.make('button'));
  second.append(column, row); f.doc.body.append(second);
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: id => id === 'm' ? label : '',
    run: async () => '', action: async () => {}, view: () => ({ attempted: true, assessment: { complete: false } }) as any } });
  try {
    expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(2);
    const first = countWrites(f.outer), other = countWrites(second);
    label = '2개 문단 미번역'; bridge.scan();
    const changed = [first.writes, other.writes]; first.reset(); other.reset();
    for (let i = 0; i < 100; i++) bridge.scan();
    console.log('fix7 단일 변경 쓰기', changed, '후속 100회', [first.writes, other.writes]);
    expect(changed).toEqual([1, 0]); expect([first.writes, other.writes]).toEqual([0, 0]);
  } finally { bridge.destroy(); f.restore(); }
});
