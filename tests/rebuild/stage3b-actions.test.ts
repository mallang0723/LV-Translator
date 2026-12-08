import { expect, test } from 'bun:test';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { fixture } from './fix4-dom.fixture';
import { readFileSync } from 'node:fs';

test('3-2 보류한 대조·수정은 비활성 + 보이는 사유, 나머지 단추 유지', () => {
  const f = fixture();
  const reason = '새 번역의 대조·수정 연결은 보류 중입니다. 새 번역 엔진을 끄면 기존 창을 사용할 수 있습니다.';
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, eligible: () => true,
    status: () => '', run: async () => '', view: () => ({ attempted: true, assessment: { complete: false } }) as any,
    action: async () => {}, compareUnavailable: reason,
  } } as any);
  try {
    bridge.scan(); bridge.scan();
    const compare = f.doc.querySelector('[data-rebuild-action="compare"]')!;
    expect(compare.disabled).toBe(true);
    expect(compare.title).toBe(reason);
    expect(f.doc.querySelector('[data-rebuild-compare-reason]')?.textContent).toBe(reason);
    expect(f.doc.querySelectorAll('[data-rebuild-bar]')).toHaveLength(1);
    expect(f.doc.querySelector('[data-rebuild-action="retranslate"]')?.disabled).toBe(false);
  } finally { bridge.destroy(); f.restore(); }
});
test('3-2 프런트의 실제 진입점은 primary/action/view를 연결한다', () => {
  const source = readFileSync('src/frontend.ts', 'utf8');
  expect(source).toContain("'rebuild.action'");
  expect(source).toContain('renderWatch.view(chatId, id)');
  expect(source).toContain('compareUnavailable:');
});
