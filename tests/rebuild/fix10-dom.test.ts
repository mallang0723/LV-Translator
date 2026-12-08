import { expect, test } from 'bun:test';
import { fixture } from './fix4-dom.fixture';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { mountBulk } from '../../src/host-emu/rebuild-bulk';
const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');

test('fix10 사용자 기록이 생기면 하단 줄 생성, 상태별 단추 유지, 지우면 제거', () => {
  const f = fixture(); let attempted = false, translating = false, complete = false;
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, eligible: () => false, status: () => '', run: async () => '',
    view: () => ({ attempted, translating, assessment: { complete } }) as any, action: async () => {} } });
  try {
    bridge.scan(); expect(f.doc.querySelector('[data-rebuild-bar]')).toBeNull();
    attempted = true; bridge.scan();
    const bar = f.doc.querySelector('[data-rebuild-bar]'); expect(bar).not.toBeNull();
    expect(bar!.querySelectorAll('button').filter(b => !b.hidden).map(b => b.getAttribute('data-rebuild-action'))).toEqual(['compare', 'retranslate', 'clear', 'continue']);
    translating = true; bridge.scan(); expect(bar!.querySelectorAll('button').every(b => b.disabled)).toBe(true);
    translating = false; complete = true; bridge.scan();
    expect(bar!.querySelectorAll('button').filter(b => !b.disabled).map(b => b.getAttribute('data-rebuild-action'))).toEqual(['compare', 'retranslate', 'clear']);
    bridge.scan(); expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(1);
    attempted = false; bridge.scan(); expect(f.doc.querySelector('[data-rebuild-bar]')).toBeNull();
  } finally { bridge.destroy(); f.restore(); }
});

test('fix10 일괄 실패 사유는 진행 중과 완료 뒤 설정 안에 남음', async () => {
  const dom = new JSDOM('<div><button data-tpg-bulk>일괄</button></div>'), root = dom.window.document.querySelector('div');
  let release!: (value: any) => void;
  const mounted = mountBulk(root, { enabled: () => true, room: () => 'chat', cards: () => [], run: () => new Promise(r => { release = r; }), cancel: async () => {} });
  const value = { total: 3, processed: 3, done: 2, failed: 1, partial: 0, skipped: 0, cancelled: 0, stopped: false,
    failures: [{ position: 3, stage: 'body' as const, reasons: ['reply'] }] };
  try {
    root.querySelector('button').click(); mounted.progress('chat', value);
    expect(root.textContent).toContain('3번째'); expect(root.textContent).toContain('응답 검증 실패');
    release(value); await new Promise(r => setTimeout(r, 0));
    expect(root.textContent).toContain('실패 1개'); expect(root.textContent).toContain('응답 검증 실패');
  } finally { mounted.stop(); dom.window.close(); }
});
