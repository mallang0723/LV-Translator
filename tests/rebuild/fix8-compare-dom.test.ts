import { expect, test } from 'bun:test';
import { originalUUIDPlugin } from '../../scripts/patches.mjs';

const pref = 'translation-presets-glossary-sync-source';
const editor = { token: 'token', rows: [{ id: 'row', source: 'Source.', text: '번역.', edited: false }] };
async function setup() {
  const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
  const build = await Bun.build({ entrypoints: ['tests/fixtures/rebuild/fix8-compare.ts'], target: 'browser', plugins: [originalUUIDPlugin] });
  expect(build.success).toBe(true);
  const w = new JSDOM('<!doctype html><body>', { url: 'https://local.invalid/', runScripts: 'outside-only', pretendToBeVisual: true }).window;
  w.fetch = async () => { throw new Error('Unexpected network request'); };
  w.Request = Request; w.Response = Response; w.Headers = Headers;
  w.CSS = { escape: (s: string) => s };
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.HTMLDialogElement.prototype.showModal = function() { this.setAttribute('open', ''); };
  w.eval(await build.outputs[0]!.text());
  const host = w.startCompareHost();
  const calls: Array<{ op: string; args: any[] }> = [];
  const port = { current: () => true, saved() {}, async call(op: string, args: any[]) {
    calls.push({ op, args }); return op === 'rebuild.compare' ? editor : {};
  } };
  const open = async () => {
    await w.openRebuildCompare(w.document, 'chat', 'message', port);
    return w.document.querySelector('[data-rebuild-compare]');
  };
  return { w, calls, open, async close() { await Promise.resolve(); host.stop(); w.close(); } };
}

test('fix8 실제 부팅 스타일을 공유하는 옛 모달 구조·배경막·테마·폰 규칙', async () => {
  const f = await setup();
  try {
    const doc = f.w.document, dialog = await f.open();
    const vendor = doc.querySelector('style[data-translation-presets-glossary]');
    const shim = doc.querySelector('style[data-compare-shim]');
    expect(vendor?.sheet).toBeTruthy(); expect(shim?.sheet).toBeTruthy();
    const root = dialog.parentElement;
    console.log('fix8 모달 구조', { root: root.className, scrims: root.querySelectorAll('.ptx-scrim').length, styles: doc.styleSheets.length });
    expect(root.className).toBe('ptx-modal-root');
    expect(Array.from(root.children, (el: any) => el.className)).toEqual(['ptx-scrim', 'ptx-modal ptx-compare']);
    expect(dialog.tagName).toBe('DIV');
    expect(dialog.getAttribute('role')).toBe('dialog'); expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(Array.from(dialog.children, (el: any) => el.className)).toEqual(['ptx-modal-head', 'ptx-modal-body', 'ptx-modal-foot']);
    const style = f.w.getComputedStyle(root);
    expect(style.position).toBe('fixed'); expect(style.alignItems).toBe('center'); expect(style.justifyContent).toBe('center');
    expect(style.getPropertyValue('--background')).toContain('--lumiverse-bg');
    expect(vendor.textContent).toContain('background: rgb(0 0 0 / .55)');
    expect(vendor.textContent).toContain('background: var(--marinara-chat-chrome-panel-bg, var(--background))');
    const mobile = Array.from(vendor.sheet.cssRules as CSSRuleList).find((rule: any) => rule.conditionText === '(max-width: 640px)') as CSSMediaRule;
    const rules = Array.from(mobile.cssRules) as CSSStyleRule[];
    const mobileRoot = rules.find(rule => rule.selectorText === '.ptx-modal-root')!.style;
    const mobileDialog = rules.find(rule => rule.selectorText === '.ptx-modal, .ptx-modal.ptx-compare')!.style;
    expect(parseFloat(mobileRoot.padding)).toBe(0); expect(mobileRoot.alignItems).toBe('stretch');
    expect(mobileDialog.width).toBe('100%'); expect(mobileDialog.maxHeight).toBe('none'); expect(mobileDialog.height).toBe('100dvh');
    root.querySelector('.ptx-scrim').click();
    expect(root.isConnected).toBe(false); expect(f.calls.filter(c => c.op === 'rebuild.edit')).toHaveLength(0);
  } finally { await f.close(); }
});

for (const value of [null, '0', '1', 'other']) test(`fix8 옛 브라우저 설정 ${value}에 따른 체크 기본값`, async () => {
  const f = await setup();
  try {
    if (value !== null) f.w.localStorage.setItem(pref, value);
    const dialog = await f.open();
    expect(dialog.querySelector('[data-sync-src]').checked).toBe(value !== '0');
  } finally { await f.close(); }
});

test('fix8 체크 저장·재열기·취소는 옛 저장 시점을 따르고 Esc는 저장 없이 닫는다', async () => {
  const f = await setup();
  try {
    let dialog = await f.open();
    dialog.querySelector('[data-sync-src]').checked = false;
    dialog.querySelector('[data-cancel]').click();
    expect(f.w.localStorage.getItem(pref)).toBeNull();
    dialog = await f.open();
    expect(dialog.querySelector('[data-sync-src]').checked).toBe(true);
    dialog.querySelector('[data-sync-src]').checked = false;
    dialog.querySelector('[data-save]').click(); await Promise.resolve();
    expect(f.w.localStorage.getItem(pref)).toBe('0');
    expect(f.calls.filter(c => c.op === 'rebuild.edit').at(-1)?.args[4].syncSource).toBe(false);
    dialog = await f.open(); expect(dialog.querySelector('[data-sync-src]').checked).toBe(false);
    dialog.querySelector('[data-sync-src]').checked = true;
    dialog.querySelector('[data-save]').click(); await Promise.resolve();
    expect(f.w.localStorage.getItem(pref)).toBe('1');
    dialog = await f.open();
    const esc = new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    dialog.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true); expect(dialog.isConnected).toBe(false);
    expect(f.w.document.querySelectorAll('.ptx-modal-root')).toHaveLength(0);
    expect(f.calls.filter(c => c.op === 'rebuild.edit')).toHaveLength(2);
  } finally { await f.close(); }
});

test('fix8 브라우저 저장소 접근 실패도 기본 체크 및 저장 동작 유지', async () => {
  const f = await setup();
  try {
    Object.defineProperty(f.w, 'localStorage', { get() { throw new Error('blocked'); } });
    const dialog = await f.open();
    expect(dialog.querySelector('[data-sync-src]').checked).toBe(true);
    dialog.querySelector('[data-save]').click(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.calls.filter(c => c.op === 'rebuild.edit')).toHaveLength(1);
    expect(dialog.isConnected).toBe(false);
  } finally { await f.close(); }
});
