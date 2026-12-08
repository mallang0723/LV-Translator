import { expect, test } from 'bun:test';
import { originalUUIDPlugin } from '../../scripts/patches.mjs';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';

const until = async (fn: () => unknown) => { for (let i = 0; i < 500; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('화면 대기 시간 초과'); };
let counter = 0;
export async function rpc(h: any, op: string, args: any[]) {
  const id = `fix11-${++counter}`; await h.send({ type: 'emu', id, op, args });
  await until(() => h.sent.some((r: any) => r.type === 'emu_result' && r.id === id));
  const r = h.sent.find((r: any) => r.type === 'emu_result' && r.id === id);
  if (!r.ok) throw new Error(r.error); return r.data;
}
const seed = { glossary: 'Tree = 나무', incomingVoicePrompt: '[Guard]\n기존 말투', incomingVoiceEnabled: true, freeContext: '기존 세계관', freeContextEnabled: true, autoCollectEnabled: true, autoCollectEvery: 1 };
async function scenario(on: boolean, run: (w: any, h: any, api: any) => Promise<void>, denied = '', automatic = false, overrides = {}) {
  const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
  const build = await Bun.build({ entrypoints: ['tests/fixtures/rebuild/fix11.ts'], target: 'browser', plugins: [originalUUIDPlugin] });
  expect(build.success).toBe(true);
  await withHost({ caps: { 'chat-lean-messages-v1': 1 }, store: { rebuildTrial: on, rebuildRepairs: 0, defaults: { autoTranslate: automatic } }, ttConfig: { config: { defaults: { ...seed, ...overrides } } } }, async h => {
    h.api.chats.get = async () => ({ id: 'chat', character_id: 'char', metadata: {} });
    const deny = () => { throw Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' }); };
    h.api.characters = { get: async () => denied === 'characters' ? deny() : ({ name: 'Guard', description: 'A castle in winter.' }) };
    h.api.personas = { getActive: async () => denied === 'personas' ? deny() : null, get: async () => null };
    h.api.world_books = { list: async () => denied === 'world_books' ? deny() : ({ data: [] }), entries: { list: async () => ({ data: [] }) } };
    h.messages.push(makeMessage('m', 'The Tree stands by the Castle.'));
    h.setComplete(async req => {
      const sys = req.messages[0].content;
      if (sys.includes('"glossary"')) return { content: JSON.stringify({ glossary: [{ original: 'Tree', translation: '수목' }, { original: 'Castle', translation: '성채' }] }), finish_reason: 'stop' };
      if (sys.includes('"characters"')) return { content: JSON.stringify({ characters: [{ character: 'Guard', speech: '새 말투' }, { character: 'Merchant', speech: '정중한 말투' }] }), finish_reason: 'stop' };
      if (sys.includes('describe the world')) return { content: '겨울 왕국의 성채', finish_reason: 'stop' };
      const text = req.messages.at(-1).content;
      if (text.includes('<segment id=')) return { content: [...text.matchAll(/<segment id="(\d+)">/g)].map((m: any) => `<segment id="${m[1]}">나무가 성채 곁에 서 있다.</segment>`).join('\n'), finish_reason: 'stop' };
      if (text.startsWith('{')) return { content: JSON.stringify(JSON.parse(text).units.map((u: any) => ({ id: u.id, text: '나무가 성채 곁에 서 있다.' }))), finish_reason: 'stop' };
      return { content: '나무가 성채 곁에 서 있다.', finish_reason: 'stop' };
    });
    const dom = new JSDOM('<!doctype html><body>', { url: 'https://local.invalid/chat/chat', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.IntersectionObserver = w.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
    w.CSS = { escape: (s: string) => s }; w.fetch = async () => { throw new Error('네트워크 금지'); };
    Object.assign(w, { Request, Response, Headers, AbortController, ReadableStream, TextEncoder, TextDecoder });
    w.HTMLElement.prototype.scrollIntoView = () => {}; w.HTMLCanvasElement.prototype.getContext = () => null;
    w.eval(await build.outputs[0]!.text());
    const api = w.setupFix11(on, (op: string, args: any[]) => rpc(h, op, args));
    try { await until(() => w.document.querySelector('.tpg-form')); if (on) await until(() => w.document.querySelector('[data-rebuild-guide="glossary"]')?.value === ((overrides as any).glossary ?? seed.glossary)); await run(w, h, api); }
    finally { api.stop(); w.close(); await settle(); }
  });
}
const guides = (h: any, on: boolean) => on ? (h.settingsFiles.get(SETTINGS_FILE) as any)?.guides.rooms.chat?.original : (() => { const s = h.ttConfig().config.chats.chat; return { glossary: s.glossary, voice: s.incomingVoicePrompt, context: s.freeContext }; })();
for (const kind of ['glossary', 'speech', 'world'] as const) test(`fix11 실제 ${kind} 선택창: OFF와 ON 저장·표시·다음 요청 동일`, async () => {
  const results: any[] = [];
  for (const on of [false, true]) await scenario(on, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    q(kind === 'world' ? '[data-tpg-world]' : `[data-tpg-scan="${kind}"]`).click();
    await until(() => q('[data-yes]'));
    if (kind !== 'world') { expect(q('input[data-i="0"]').checked).toBe(false); q('input[data-i="0"]').checked = true; }
    q(kind === 'world' ? '[data-append]' : '[data-yes]').click();
    await until(() => q('[data-tpg-status]')?.dataset.kind === 'success' || q('[data-tpg-status]')?.dataset.kind === 'error');
    expect(q('[data-tpg-status]').textContent).toBe('저장했습니다.');
    const saved = guides(h, on); results.push(saved);
    const field = kind === 'speech' ? 'voice' : kind === 'world' ? 'context' : 'glossary';
    const marker = kind === 'speech' ? '정중한 말투' : kind === 'world' ? '겨울 왕국의 성채' : 'Castle = 성채';
    expect(saved[field]).toContain(marker);
    if (on) {
      await until(() => q(`[data-rebuild-guide="${field}"]`).value === saved[field]);
      expect(h.settingsWrites.every((p: string) => p === SETTINGS_FILE)).toBe(true);
      await rpc(h, 'rebuild.action', ['chat', 'm', 'retranslate']);
      expect(h.calls.at(-1).messages.map((m: any) => m.content).join('\n')).toContain(kind === 'glossary' ? '"Castle" → "성채"' : marker);
      expect(h.counts.fullReads).toBe(0);
    }
  });
  expect(results[1]).toMatchObject(results[0]);
}, 20000);
for (const permission of ['characters', 'personas', 'world_books']) test(`fix11 ON ${permission} 권한 부족 구분`, async () => {
  await scenario(true, async (w, h) => {
    w.document.querySelector('[data-tpg-world]').click();
    await until(() => w.document.querySelector('.ptx-toast'));
    expect(w.document.querySelector('.ptx-toast').textContent).toContain('확장 권한');
    expect(h.calls).toHaveLength(0);
  }, permission);
});
test('fix11 NPC 생성 1회: OFF·ON 모두 번역 1회 + 스캔 2회, 기존 항목 보존', async () => {
  const results: any[] = [];
  for (const on of [false, true]) await scenario(on, async (w, h, api) => {
    if (on) {
      h.event('GENERATION_STARTED', { chatId: 'chat', generationId: 'npc' });
      await h.emit({ generationId: 'npc', messageId: 'm', content: h.messages[0].content });
      await until(() => h.sent.some((m: any) => m.type === 'rebuild_collect'));
      expect(await rpc(h, 'rebuild.collect.claim', ['chat', 'npc'])).toBe(true);
      expect(await rpc(h, 'rebuild.collect.claim', ['chat', 'npc'])).toBe(false);
      await api.collect();
    } else {
      api.driver.started({ chatId: 'chat' });
      await until(() => api.hasStream());
      api.driver.ended({ chatId: 'chat', messageId: 'm', content: h.messages[0].content });
    }
    await until(() => w.document.querySelector('.ptx-toast')?.textContent.includes('NPC 자동 수집'));
    expect(h.calls).toHaveLength(3);
    expect(h.calls.slice(1).map((r: any) => r.messages[0].content.includes('"characters"') ? 'speech' : 'glossary')).toEqual(['speech', 'glossary']);
    const saved = guides(h, on); results.push(saved);
    expect(saved.glossary).toBe('Tree = 나무\nCastle = 성채');
    expect(saved.voice).toBe('[Guard]\n기존 말투\n\n[Merchant]\n정중한 말투');
    if (on) {
      await until(() => w.document.querySelector('[data-rebuild-guide="voice"]').value === saved.voice);
      expect(h.settingsWrites.every((p: string) => p === SETTINGS_FILE)).toBe(true);
      await rpc(h, 'rebuild.action', ['chat', 'm', 'retranslate']);
      expect(h.calls.at(-1).messages[0].content).toContain('정중한 말투');
      expect(h.calls.at(-1).messages[0].content).toContain('"Castle" → "성채"');
    }
    expect(h.counts.fullReads).toBe(0);
  }, '', true);
  expect(results[1]).toMatchObject(results[0]);
}, 20000);

test('fix11 빈 대사 지침 토글을 켠 뒤 스캔 결과 저장', async () => {
  await scenario(true, async (w, h) => {
    w.document.querySelector('[data-tpg-scan="speech"]').click();
    await until(() => w.document.querySelector('[data-yes]'));
    w.document.querySelector('[data-yes]').click();
    await until(() => w.document.querySelector('[data-tpg-status]')?.dataset.kind === 'success');
    expect(guides(h, true).voice).toContain('[Merchant]');
  }, '', false, { incomingVoicePrompt: '', incomingVoiceEnabled: true });
});

test('fix11 저장 거절: 성공 문구 0, 결과 입력 보존, 옛 파일 쓰기 0', async () => {
  await scenario(true, async (w, h) => {
    await settle(); const before = h.settingsWrites.length;
    h.api.userStorage.setJson = async () => { throw new Error('시험 저장 거절'); };
    w.document.querySelector('[data-tpg-scan="glossary"]').click();
    await until(() => w.document.querySelector('[data-yes]'));
    w.document.querySelector('[data-yes]').click();
    await until(() => w.document.querySelector('[data-tpg-status]')?.dataset.kind === 'error');
    expect(w.document.querySelector('[data-tpg-status]').textContent).not.toContain('저장했습니다');
    expect(w.document.querySelector('[data-rebuild-guide="glossary"]').value).toContain('Castle = 성채');
    expect(h.settingsWrites.slice(before)).toHaveLength(0);
  });
});

test('fix11 OFF 권한 부족은 기존 빈 자료 안내 유지', async () => {
  await scenario(false, async w => {
    w.document.querySelector('[data-tpg-world]').click();
    await until(() => w.document.querySelector('.ptx-toast'));
    expect(w.document.querySelector('.ptx-toast').textContent).toContain('읽을 캐릭터 카드나 대화가 없습니다');
    expect(w.document.querySelector('.ptx-toast').textContent).not.toContain('확장 권한');
  }, 'characters');
});

for (const append of [false, true]) test(`fix11 세계관 ${append ? '덧붙임' : '덮어쓰기'}: 미저장 지침을 포함해 OFF와 같음`, async () => {
  const results: string[] = [];
  for (const on of [false, true]) await scenario(on, async (w, h) => {
    const area = w.document.querySelector(on ? '[data-rebuild-guide="context"]' : '[name="freeContext"]');
    area.value = '미저장 세계관'; area.dispatchEvent(new w.Event('input', { bubbles: true }));
    w.document.querySelector('[data-tpg-world]').click();
    await until(() => w.document.querySelector('[data-yes]'));
    w.document.querySelector(append ? '[data-append]' : '[data-yes]').click();
    await until(() => w.document.querySelector('[data-tpg-status]')?.dataset.kind === 'success');
    results.push(guides(h, on).context);
    if (on) expect(w.document.querySelector('[data-rebuild-guide="context"]').value).toBe(results.at(-1));
  });
  expect(results).toEqual(Array(2).fill(append ? '미저장 세계관\n\n겨울 왕국의 성채' : '겨울 왕국의 성채'));
});

test('fix11 단어장 결과 일부 선택: 선택한 변경만 저장, 미선택 새 항목 제외', async () => {
  const results: string[] = [];
  for (const on of [false, true]) await scenario(on, async (w, h) => {
    w.document.querySelector('[data-tpg-scan="glossary"]').click();
    await until(() => w.document.querySelector('[data-yes]'));
    w.document.querySelector('input[data-i="0"]').checked = true;
    w.document.querySelector('input[data-i="1"]').checked = false;
    w.document.querySelector('[data-yes]').click();
    await until(() => w.document.querySelector('[data-tpg-status]')?.dataset.kind === 'success');
    results.push(guides(h, on).glossary);
  });
  expect(results).toEqual(['Tree = 수목', 'Tree = 수목']);
});

test('fix11 NPC 2회 간격과 진행 중 중복: 스캔 총 2회', async () => {
  await scenario(true, async (w, h, api) => {
    await api.collect(); await settle(); expect(h.calls).toHaveLength(0);
    await api.collect(); await api.collect(); await api.collect();
    await until(() => w.document.querySelector('.ptx-toast')?.textContent.includes('NPC 자동 수집'));
    expect(h.calls).toHaveLength(2);
  }, '', false, { autoCollectEvery: 2 });
}, 10000);
