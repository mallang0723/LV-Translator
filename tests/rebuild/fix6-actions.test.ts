import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fixture } from './fix4-dom.fixture';
import { startDomBridge } from '../../src/host-emu/dom-bridge';

test('fix6-1 새 하단 줄과 단추의 hidden은 옛 display 및 인라인 display보다 우선', () => {
  const css = readFileSync('src/frontend.ts', 'utf8').split('const PANEL_CSS = `')[1]!.split('`;')[0]!;
  for (const selector of ['[data-rebuild-bar][hidden]', '[data-rebuild-bar] button[hidden]']) {
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].find(m => m[1]!.split(',').some(s => s.trim() === selector));
    expect(rule?.[2] ?? '').toMatch(/display:\s*none\s*!important\s*;/);
  }
});

const standard = ['compare', 'retranslate', 'clear'];
for (const state of [
  { name: '미시도', attempted: false, translating: false, complete: false, retained: 0, visible: [], enabled: [] },
  { name: '진행', attempted: true, translating: true, complete: false, retained: 3, visible: standard, enabled: [] },
  { name: '완료', attempted: true, translating: false, complete: true, retained: 0, visible: standard, enabled: ['retranslate', 'clear'] },
  { name: '부분 실패', attempted: true, translating: false, complete: false, retained: 0, visible: [...standard, 'continue'], enabled: ['retranslate', 'clear', 'continue'] },
  { name: '이전 번역 유지', attempted: true, translating: false, complete: false, retained: 3, visible: [...standard, 'continue'], enabled: ['retranslate', 'clear', 'continue'] },
]) test(`fix6-1·2 ${state.name}: 보여야 할 하단 단추와 활성 집합`, async () => {
  const f = fixture(); let calls = 0;
  const bridge = startDomBridge(f.doc as any, { trial: {
    enabled: () => true, status: () => '', run: async () => '', compareUnavailable: '연결 보류',
    view: () => ({ attempted: state.attempted, translating: state.translating,
      assessment: { complete: state.complete, retained: state.retained } }) as any,
    action: async () => { calls++; },
  } });
  try {
    bridge.scan(); bridge.scan();
    const bar = f.doc.querySelector('[data-rebuild-bar]')!;
    const buttons = bar.querySelectorAll('button');
    const action = (b: typeof bar) => b.getAttribute('data-rebuild-action');
    expect(buttons.filter(b => !bar.hidden && !b.hidden).map(action)).toEqual(state.visible);
    expect(buttons.filter(b => !b.disabled).map(action)).toEqual(state.enabled);
    expect(f.doc.querySelector('[data-rebuild-translate]')!.disabled).toBe(state.translating);
    const resume = bar.querySelector('[data-rebuild-action="continue"]')!;
    expect(resume.querySelector('span')!.textContent).toBe(state.retained ? '다시 시도' : '이어서 번역');
    if (!state.attempted || state.translating) {
      for (const b of buttons) await b.handlers.get('click')!();
      expect(calls).toBe(0);
    }
    expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(1);
  } finally { bridge.destroy(); f.restore(); }
});

test('fix6-1 부분 실패 재시도는 RPC 대기부터 숨고 완료 후에도 숨김', async () => {
  const f = fixture(); let release!: () => void, complete = false;
  const gate = new Promise<void>(r => { release = r; });
  const bridge = startDomBridge(f.doc as any, { trial: {
    enabled: () => true, status: () => '', run: async () => '',
    view: () => ({ attempted: true, assessment: { complete, retained: complete ? 0 : 3 } }) as any,
    action: async () => { await gate; complete = true; },
  } });
  try {
    bridge.scan();
    const resume = f.doc.querySelector('[data-rebuild-action="continue"]')!;
    expect(resume.hidden).toBe(false);
    const pending = resume.handlers.get('click')!();
    try { expect(resume.hidden).toBe(true); expect(resume.disabled).toBe(true); }
    finally { release(); await pending; }
    expect(resume.hidden).toBe(true);
    expect(f.doc.querySelector('[data-rebuild-action="retranslate"]')!.disabled).toBe(false);
  } finally { release(); bridge.destroy(); f.restore(); }
});

test('fix6-4 새 엔진 스위치 아래 재시작 안내와 별도 저장 안내', () => {
  const source = readFileSync('src/host-emu/lv-form.ts', 'utf8');
  expect(/switchRow\(cls, 'rebuildTrial'[^\n]+\}\s*<p[^>]*data-lv-restart-note[^>]*>[^<]+<\/p>\s*<p[^>]*>새 엔진 설정은 번역 연결을 포함해 따로 저장됩니다\.<\/p>/.test(source)).toBe(true);
});
