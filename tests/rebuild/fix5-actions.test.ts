import { expect, test } from 'bun:test';
import { fixture } from './fix4-dom.fixture';
import { startDomBridge } from '../../src/host-emu/dom-bridge';

test('fix5-4 옛 하단 클래스·13px 아이콘·오른쪽 정렬·비활성 흐림·반복 스캔 한 벌', () => {
  const f = fixture();
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => '', run: async () => '',
    view: () => ({ attempted: true, assessment: { complete: true } }) as any, action: async () => {}, compareUnavailable: '연결 보류',
  } });
  try {
    bridge.scan(); bridge.scan();
    const bar = f.doc.querySelector('[data-rebuild-bar]')!;
    expect(bar.classList.contains('ptx-bar')).toBe(true);
    expect(bar.style.justifyContent).toBe('flex-end');
    expect(bar.style.flexWrap).toBe('wrap');
    for (const action of ['compare', 'retranslate', 'clear']) {
      const b = bar.querySelector(`[data-rebuild-action="${action}"]`)!;
      expect(b.querySelector('span')?.textContent.length).toBeGreaterThan(0);
      expect(b.innerHTML).toContain('width="13"');
    }
    expect(bar.querySelector('[data-rebuild-action="compare"]')!.style.opacity).toBe('0.45');
    expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(1);
  } finally { bridge.destroy(); f.restore(); }
});

test('fix5-5 RPC 응답 전에도 같은 메시지 단추 전부 잠금, 진행 알림 종료까지 유지', async () => {
  const f = fixture(); let release!: () => void, calls = 0, translating = false;
  const gate = new Promise<void>(r => { release = r; });
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => '', run: async () => '',
    view: () => ({ attempted: true, translating, assessment: { complete: true } }) as any,
    action: async () => { calls++; await gate; },
  } });
  try {
    bridge.scan();
    const again = f.doc.querySelector('[data-rebuild-action="retranslate"]')!;
    const clear = f.doc.querySelector('[data-rebuild-action="clear"]')!;
    const promise = again.handlers.get('click')!();
    expect(clear.disabled).toBe(true);
    expect(f.doc.querySelector('[data-rebuild-translate]')!.disabled).toBe(true);
    await clear.handlers.get('click')!(); expect(calls).toBe(1);
    translating = true; bridge.scan(); release(); await promise;
    expect(again.disabled).toBe(true); expect(clear.disabled).toBe(true);
    translating = false; bridge.scan(); expect(clear.disabled).toBe(false);
  } finally { release(); bridge.destroy(); f.restore(); }
});
