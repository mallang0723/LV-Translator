import { expect, test } from 'bun:test';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { fixture } from './fix4-dom.fixture';

test('3-2 메시지당 한 벌, 옛 하단 문구, 이웃 아이콘 크기와 정상 줄 배치', async () => {
  const f = fixture(true); let on = true; const calls: string[] = [];
  const state = { attempted: true, original: false, assessment: { complete: false } };
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => on, eligible: () => true,
    status: () => '1개 문단 미번역 · 이어서 번역', run: async () => '', view: () => state as any,
    action: async (_id: string, act: string) => { calls.push(act); },
  } });
  try {
    bridge.scan(); bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(1);
    const bar = f.doc.querySelector('[data-rebuild-bar]')!;
    expect(bar.children.map(b => b.querySelector('span')?.textContent)).toEqual(['대조·수정', '재번역', '지우기', '이어서 번역']);
    expect(bar.parentElement).toBe(f.column); expect(bar.style.flexWrap).toBe('wrap');
    expect(f.doc.querySelector('[data-rebuild-translate]')!.style.width).toBe('28px');
    await bar.children[0]!.handlers.get('click')?.(); expect(calls).toEqual(['compare']);
    state.assessment.complete = true; bridge.scan();
    expect(f.doc.querySelector('[data-rebuild-translate]')!.title).toBe('원문 보기');
    state.original = true; bridge.scan();
    expect(f.doc.querySelector('[data-rebuild-translate]')!.title).toBe('번역 보기');
    on = false; bridge.scan(); expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(0);
  } finally { bridge.destroy(); f.restore(); }
});
