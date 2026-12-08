import { expect, test } from 'bun:test';
import { mountBulk } from '../../src/host-emu/rebuild-bulk';
import { SHIM_CSS } from '../../src/host-emu/shim-css';
import { normalizeForKey } from '../../src/adapter/keys';
import { planSource } from '../../src/core/units';
const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
const vendor = await Bun.file('src/vendor/tt-1.10.0/personal-extension/extension.js').text();
const ui = vendor.slice(vendor.indexOf('const UI = Object.freeze({'));
const buttonClass = /button: "([^"]+)"/.exec(ui)![1]!;
const helpClass = /help: "([^"]+)"/.exec(ui)![1]!;

test('fix9 진행 영역은 설정 단추·안내 클래스와 크기를 공유', async () => {
  const dom = new JSDOM(`<style>${SHIM_CSS}</style><form class="tpg-form"><section class="tpg-group"><div class="tpg-inline-actions"><button type="button" class="${buttonClass}" data-tpg-bulk>일괄</button></div><label class="block ${helpClass}">안내</label></section></form>`);
  const w = dom.window, root = w.document.querySelector('form'), button = root.querySelector('button');
  const mounted = mountBulk(root, { enabled: () => true, room: () => 'chat', cards: () => [], cardsEnabled: () => true,
    run: async () => new Promise(() => {}), cancel: async () => {} });
  try {
    button.click();
    const stop = root.querySelector('[data-rebuild-bulk-stop]'), output = root.querySelector('[role="status"]');
    expect(stop.className).toBe(button.className);
    expect(output.classList.contains('text-[0.625rem]')).toBe(true);
    expect(w.getComputedStyle(output).fontSize).toBe(w.getComputedStyle(root.querySelector('label')).fontSize);
    expect(w.getComputedStyle(stop).fontSize).toBe(w.getComputedStyle(button).fontSize);
    expect(w.getComputedStyle(stop).boxShadow).toBe(w.getComputedStyle(button).boxShadow);
    expect(root.querySelector('[data-rebuild-bulk] p').classList.contains('text-[0.625rem]')).toBe(true);
  } finally { mounted.stop(); w.close(); }
});

test('fix9 중지 결과는 중지됨 개수와 미착수 남음 개수를 구분', async () => {
  const dom = new JSDOM('<div><button data-tpg-bulk>일괄</button></div>');
  const root = dom.window.document.querySelector('div');
  const mounted = mountBulk(root, { enabled: () => true, room: () => 'chat', cards: () => [],
    run: async () => ({ total: 3, processed: 2, done: 1, partial: 0, failed: 0, skipped: 0, cancelled: 1, stopped: true }), cancel: async () => {} });
  try {
    root.querySelector('button').click(); await new Promise(r => setTimeout(r, 0));
    expect(root.textContent).toContain('성공 1개'); expect(root.textContent).toContain('중지됨 1개');
    expect(root.textContent).toContain('실패 0개'); expect(root.textContent).toContain('남음 1개');
  } finally { mounted.stop(); dom.window.close(); }
});

test('fix9 원본 vendor 문단 분리와 새 엔진: 중간 think 밖의 본문 세 단위는 모두 대상', () => {
  const dom = new JSDOM(''), w = dom.window;
  // Run the pinned source directly, without modifying vendor or copying its logic.
  const collectSource = vendor.slice(vendor.indexOf('  const DIALOGUE_RE ='), vendor.indexOf('  /** Unit → model source:'));
  const fallbackSource = vendor.slice(vendor.indexOf('  function fallbackRoot('), vendor.indexOf('  /** Translation units of a message,'));
  const old = new Function('document', 'NodeFilter', 'settings', 'normalizeForKey',
    `${collectSource}\n${fallbackSource}\nreturn content => collectUnits(fallbackRoot(content), content).map(u => u.text);`)(
      w.document, w.NodeFilter, () => ({ keepTags: 'think' }), normalizeForKey);
  try {
    const source = 'Before. <think>Private thought.</think> After.\n\nLast.';
    expect(old(source)).toEqual(['Before.', 'After.', 'Last.']);
    expect(planSource(source).units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(old(source));
  } finally { w.close(); }
});
