import { afterEach, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { originalUUIDPlugin } from '../scripts/patches.mjs';

const LABEL = '번역만 (원문 펼치지 않음)';
let script: string;
let stagingScript: string;
const sessions: any[] = [];
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: ['tests/fixtures/para-view.ts'], target: 'browser', plugins: [originalUUIDPlugin] });
  expect(build.success).toBe(true);
  script = await build.outputs[0]!.text();
  // Read the fixed 0.5.14 staging sources without changing the index or worktree.
  const staging = await Bun.build({ entrypoints: ['tests/fixtures/para-view.ts'], target: 'browser', plugins: [originalUUIDPlugin, {
    name: 'staging-0.5.14', setup(builder) {
      builder.onLoad({ filter: /\.ts$/ }, args => {
        const path = relative(resolve('.'), args.path);
        if (!path.startsWith('src/')) return;
        return { contents: execFileSync('git', ['show', `d9e1f63:${path}`], { encoding: 'utf8' }), loader: 'ts' };
      });
    },
  }] });
  expect(staging.success).toBe(true);
  stagingScript = await staging.outputs[0]!.text();
});
afterEach(() => { for (const { w, api } of sessions.splice(0)) { api.stop(); w.close(); } });
async function until(check: () => unknown) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('DOM update timed out');
}
async function setup(snapshot?: any, baseline = false) {
  const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
  const w = new JSDOM('<!doctype html><body>', { url: 'https://local.invalid/chat/chat', runScripts: 'outside-only', pretendToBeVisual: true }).window;
  w.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  w.CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, (c: string) => `\\${c}`) };
  w.fetch = async () => { throw new Error('Unexpected network request'); };
  Object.assign(w, { Request, Response, Headers, AbortController });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLCanvasElement.prototype.getContext = () => null;
  const errors: string[] = [];
  w.addEventListener('error', (e: any) => errors.push(e.message));
  w.eval(baseline ? stagingScript : script);
  const api = w.setupParaView(snapshot);
  const s = { w, api, errors, select: () => w.document.querySelector('[name="paraViewMode"]') };
  sessions.push(s);
  await until(() => s.select() && w.document.querySelector('[data-lv-sections]'));
  return s;
}
function choose(s: any, mode: string) {
  const select = s.select();
  select.value = mode === 'locked' ? [...select.options].find((o: any) => o.textContent === LABEL)?.value ?? 'missing' : mode;
  select.dispatchEvent(new s.w.Event('change', { bubbles: true }));
}
async function save(s: any, mode: string) {
  choose(s, mode);
  s.w.document.querySelector('.tpg-save').click();
  await until(() => s.w.document.querySelector('[data-tpg-status][data-kind="success"]'));
}
const unit = (s: any, id = 'first') => s.w.document.querySelector(`[data-message-id="${id}"] .ptx-view .ptx-u[data-k]`);
const toggle = (s: any, id = 'first') => s.w.document.querySelector(`[data-message-id="${id}"] .mari-message-actions button:has(svg.lucide-languages)`);
async function translate(s: any, id = 'first') { toggle(s, id).click(); await until(() => unit(s, id)); return unit(s, id); }

test('paragraph mode: exact third option, save, reload and settings remount', async () => {
  const s = await setup();
  expect([...s.select().options].map((o: any) => o.textContent)).toEqual(['번역만 (문단을 누르면 원문)', '번역과 원문 함께', LABEL]);
  await save(s, 'locked');
  expect(s.api.snapshot().paraNoExpand).toBe(true);
  expect(s.api.snapshot().config.paragraph.viewMode).toBe('tr');
  expect(s.api.patches.every((p: any) => !p.config || ['tr', 'both'].includes(p.config.paragraph.viewMode))).toBe(true);
  const reloaded = await setup(s.api.snapshot());
  expect(reloaded.select().selectedOptions[0].textContent).toBe(LABEL);
  const p = await translate(reloaded);
  p.querySelector('.ptx-t').click();
  expect(p.classList.contains('is-open')).toBe(false);
  reloaded.api.remount();
  await until(() => reloaded.select());
  expect(reloaded.select().selectedOptions[0].textContent).toBe(LABEL);
  expect(s.errors.concat(reloaded.errors)).toEqual([]);
});

test('paragraph mode: live locked/tr/both transitions and keyboard activation', async () => {
  const s = await setup();
  let p = await translate(s);
  p.querySelector('.ptx-t').click();
  expect(p.classList.contains('is-open')).toBe(true);
  await save(s, 'locked');
  p = unit(s);
  expect(p.classList.contains('is-open')).toBe(false);
  p.querySelector('.ptx-t').click();
  p.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  expect(p.classList.contains('is-open')).toBe(false);
  expect(p.getAttribute('aria-expanded')).not.toBe('true');
  await save(s, 'tr');
  p = unit(s);
  const before = p.classList.contains('is-open');
  p.querySelector('.ptx-t').click();
  expect(p.classList.contains('is-open')).toBe(!before);
  await save(s, 'both');
  expect(s.api.snapshot().paraNoExpand).toBe(false);
  expect(s.api.snapshot().config.paragraph.viewMode).toBe('both');
  p = await translate(s, 'second');
  expect(p.classList.contains('is-open')).toBe(true);
  p.click();
  expect(p.classList.contains('is-open')).toBe(false);
  expect(s.errors).toEqual([]);
});

test('paragraph mode: nested links/buttons/regex actions and message controls remain usable', async () => {
  const s = await setup();
  await save(s, 'locked');
  let p = await translate(s);
  const content = p.querySelector('.ptx-t');
  content.innerHTML += '<a href="#target"><span>링크</span></a><button><span>버튼</span></button><button data-regex-action="test"><span>동작</span></button><span role="button" tabindex="0"><b>사용자 동작</b></span>';
  let hits = 0;
  for (const control of content.querySelectorAll('a, button, [role="button"]')) {
    control.addEventListener('click', (e: Event) => { e.preventDefault(); hits++; });
    control.firstElementChild.click();
    expect(p.classList.contains('is-open')).toBe(false);
  }
  expect(hits).toBe(4);
  toggle(s).click();
  await until(() => !unit(s));
  toggle(s).click();
  await until(() => unit(s));
  s.w.document.querySelector('[data-message-id="first"] [data-ptx-act="compare"]').click();
  await until(() => s.w.document.querySelector('.ptx-modal-root textarea'));
  expect(s.w.document.querySelector('.ptx-modal-root').textContent).toContain('대조');
  expect(s.errors).toEqual([]);
});

test('paragraph mode: unsaved choice and failed save do not change click behavior', async () => {
  const s = await setup();
  const p = await translate(s);
  choose(s, 'locked');
  p.click();
  expect(p.classList.contains('is-open')).toBe(true);
  s.api.failSave(true);
  s.w.document.querySelector('.tpg-save').click();
  await until(() => s.w.document.querySelector('[data-tpg-status][data-kind="error"]'));
  expect(s.api.snapshot().paraNoExpand).toBe(false);
  p.click();
  expect(p.classList.contains('is-open')).toBe(false);
});

for (const mode of ['tr', 'both', 'locked']) test(`default-off: 0.5.14 ${mode} 요청·화면 동일`, async () => {
  const baseline = await setup(undefined, true);
  const current = await setup();
  expect(current.w.document.querySelector('[name="lv:rebuildTrial"]').checked).toBe(false);
  expect(current.w.document.querySelector('[data-lv-view-note]').hidden).toBe(true);
  expect([...current.select().options].map((o: any) => o.textContent)).toEqual([...baseline.select().options].map((o: any) => o.textContent));
  for (const s of [baseline, current]) await save(s, mode);
  const before = await translate(baseline), after = await translate(current);
  expect(current.api.requests).toEqual(baseline.api.requests);
  expect(after.outerHTML).toBe(before.outerHTML);
  for (const p of [before, after]) p.querySelector('.ptx-t').click();
  expect(after.outerHTML).toBe(before.outerHTML);
  expect(current.w.document.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
  expect(current.errors.concat(baseline.errors)).toEqual([]);
});

test('새 엔진: 세 표시 선택지·안내·저장·다시 열기 유지', async () => {
  const s = await setup({ rebuildTrial: true });
  expect([...s.select().options].map((o: any) => o.textContent)).toEqual(['번역만 (문단을 누르면 원문)', '번역과 원문 함께', LABEL]);
  const note = s.w.document.querySelector('[data-lv-view-note]');
  expect(note.hidden).toBe(false);
  expect(note.textContent).toContain('같은 동작');
  await save(s, 'locked');
  const reopened = await setup(s.api.snapshot());
  expect(reopened.select().selectedOptions[0].textContent).toBe(LABEL);
  await save(reopened, 'both');
  expect(reopened.api.snapshot().config.paragraph.viewMode).toBe('both');
  expect(reopened.api.snapshot().paraNoExpand).toBe(false);
  const field = reopened.w.document.querySelector('[name="lv:rebuildTrial"]');
  field.checked = false; field.dispatchEvent(new reopened.w.Event('change', { bubbles: true }));
  expect(reopened.w.document.querySelector('[data-lv-view-note]').hidden).toBe(true);
});
