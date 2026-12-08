import { expect, test } from 'bun:test';
import { translate } from '../../src/core/engine';
import { compose } from '../../src/host/display';
import { planSource } from '../../src/core/units';
import { createRenderWatch } from '../../src/host/render-watch';
import { withHost, makeMessage } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';
import { TranslationHost } from '../../src/host/service';

const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = String(h.sent.length); await h.send({ type: 'emu', id, op, args });
  return h.sent.findLast((r: any) => r.id === id && r.type === 'emu_result');
};
const settings = { targetLanguage: '한국어', repairAttempts: 0 };
const source = Array.from({ length: 5 }, (_, i) => `Original paragraph number ${i}.`).join('\n\n');
const reply = (req: any, prefix: string, limit?: number) => ({ text: JSON.stringify(JSON.parse(req.messages[1].content).units.slice(0, limit).map((u: any) => ({ id: u.id, text: `${prefix} 한국어 번역문입니다.` }))) });

test('fix5-1 재번역 2/5: 이전 번역 보존·콜드 판정·실패 3개만 다시 시도', async () => {
  const first = await translate(source, settings, { complete: async req => reply(req, '이전') });
  for (const o of Object.values(first.record.outcomes)) if (o.state === 'translated') o.at = 1;
  const partial = await translate(source, settings, { retranslate: true, complete: async req => reply(req, '새', 2) }, first.record);
  const cold = compose(planSource(source), structuredClone(partial.record), 'translation');
  expect(cold.content.match(/이전 한국어/g)).toHaveLength(3);
  expect(cold.content.match(/새 한국어/g)).toHaveLength(2);
  expect(cold.assessment.complete).toBe(false);
  expect(cold.status).toContain('3개 문단은 이전 번역 그대로');
  const requests: any[] = [];
  const resumed = await translate(source, settings, { complete: async req => { requests.push(req); return reply(req, '보충'); } }, partial.record);
  expect(JSON.parse(requests[0].messages[1].content).units).toHaveLength(3);
  expect(resumed.assessment.complete).toBe(true);
  expect(Object.values(partial.record.outcomes).filter(o => o.state === 'translated' && o.at === 1)).toHaveLength(3);
});

test('fix5-2 미시도 메시지는 콜드 표시·상태·복구 동작 모두 비어 있음', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: false } } }, async h => {
    const row = makeMessage('m', source); h.messages.push(row);
    const watch = createRenderWatch({ changed() {} });
    try {
      await rpc(h, 'rebuild.prepare', ['chat']); await h.render(row);
      const views = h.sent.filter(m => m.type === 'rebuild_view');
      expect(views.length).toBeGreaterThan(0);
      for (const event of views) {
        watch.receive(event.view, event.reason);
        expect(watch.label('chat', 'm')).toBe('');
        expect(event.view.status).toBe('');
        expect(event.view.actions).toEqual([]);
      }
      expect(h.calls).toHaveLength(0); expect(h.updates).toHaveLength(0);
    } finally { watch.clear(); }
  });
});

test('fix5-3 다시 켬과 동시에 제출한 화면 값을 저장', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    const old = structuredClone(h.store());
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: { ...old.defaults, myLanguage: '일본어' } }]);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: false, settings: old.defaults }]);
    await rpc(h, 'storage.patch', [{}]);
    const before = h.settingsWrites.length;
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: { ...old.defaults, autoTranslate: true, batchChars: 4321 }, rebuildRepairs: 0 }]);
    const saved: any = h.settingsFiles.get(SETTINGS_FILE);
    expect(saved.lv.chats.chat.autoTranslate).toBe(true);
    expect(saved.lv.chats.chat.batchChars).toBe(4321);
    expect(saved.lv.chats.chat.myLanguage).toBe(old.defaults.myLanguage);
    expect(saved.lv.rebuildRepairs).toBe(0);
    expect(h.store()).toEqual(old);
    expect(h.settingsWrites.slice(before).every(p => p === SETTINGS_FILE)).toBe(true);
  });
});

test('fix5-5 같은 메시지 동시 재번역·지우기는 조회 대기부터 차단, 다른 메시지는 허용', async () => {
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const rows = new Map(['m', 'other'].map(id => [id, { id, chatId: 'chat', content: source, metadata: {} }]));
  let reads = 0, calls = 0;
  const service = new TranslationHost({
    async readById(_chat, id) { reads++; if (id === 'm') await gate; return rows.get(id)!; },
    async writeRecordKey(_chat, id, key, value) { rows.get(id)!.metadata = { [key]: value }; },
    async complete(req) { calls++; return reply(req, '새'); },
  });
  const first = service.action('chat', 'm', 'retranslate', settings);
  const second = service.action('chat', 'm', 'clear', settings);
  const observed = second.then(() => 'allowed', () => 'blocked');
  await service.action('chat', 'other', 'retranslate', settings);
  release(); await first;
  expect(await observed).toBe('blocked'); expect(reads).toBe(4); expect(calls).toBe(2);
});

test('fix5-7 OFF에서 시작한 옛 설정 읽기가 ON 전환 뒤 끝나도 옛 파일 쓰기 0회', async () => {
  await withHost({ store: { rebuildTrial: false, defaults: { glossary: 'Tree = 나무' } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    const get = h.api.userStorage.getJson;
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    let delay = true;
    h.api.userStorage.getJson = async (path: string) => {
      if (path === 'tt-config.json' && delay) { delay = false; entered(); await gate; }
      return get(path);
    };
    const reading = rpc(h, 'storage.get', []); await started;
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: oldLv.defaults }]);
    release(); await reading;
    await new Promise(r => setTimeout(r, 20));
    expect(h.ttConfig()).toEqual(oldTt); expect(h.store()).toEqual(oldLv);
    expect(h.settingsWrites.filter(p => p !== SETTINGS_FILE)).toEqual([]);
  });
});

test('fix5-7 지연된 옛 폼 저장도 ON 전환 뒤에는 새 파일에만 반영', async () => {
  await withHost({ store: { rebuildTrial: false }, ttConfig: { config: { paragraph: { viewMode: 'translated' } } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    const get = h.api.userStorage.getJson;
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; }), started = new Promise<void>(r => { entered = r; });
    let delay = true;
    h.api.userStorage.getJson = async (path: string) => {
      if (path === 'tt-config.json' && delay) { delay = false; entered(); await gate; }
      return get(path);
    };
    const patching = rpc(h, 'storage.patch', [{ config: { paragraph: { viewMode: 'both' } } }]); await started;
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: oldLv.defaults }]);
    release(); await patching; await new Promise(r => setTimeout(r, 20));
    expect(h.ttConfig()).toEqual(oldTt); expect(h.store()).toEqual(oldLv);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).config.paragraph.viewMode).toBe('both');
    expect(h.settingsWrites.filter(p => p !== SETTINGS_FILE)).toEqual([]);
  });
});

test('fix5-3 새 파일 없는 첫 켬 저장도 자동 번역·보충·표시 값을 함께 반영', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const old = structuredClone(h.store());
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: { ...old.defaults, autoTranslate: true }, rebuildRepairs: 0 }]);
    await rpc(h, 'storage.patch', [{ config: { paragraph: { viewMode: 'both' } } }]);
    const saved: any = h.settingsFiles.get(SETTINGS_FILE);
    expect(saved.lv.chats.chat.autoTranslate).toBe(true); expect(saved.lv.rebuildRepairs).toBe(0);
    expect(saved.config.paragraph.viewMode).toBe('both'); expect(h.store()).toEqual(old);
    expect(h.settingsWrites.every(p => p === SETTINGS_FILE)).toBe(true);
  });
});

test('fix5-1 실제 저장·render·방 재진입도 이전 번역 3개 경고, 다시 시도 뒤에만 완료', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 0 } }, async h => {
    const row = makeMessage('m', source); h.messages.push(row);
    let run = 0;
    h.setComplete(async req => { const result = reply(req, run === 0 ? '이전' : '새', run++ === 1 ? 2 : undefined); return { content: result.text, finish_reason: 'stop' }; });
    const watch = createRenderWatch({ changed() {} });
    try {
      await rpc(h, 'rebuild.action', ['chat', 'm', 'primary']);
      await rpc(h, 'rebuild.action', ['chat', 'm', 'retranslate']);
      await rpc(h, 'rebuild.prepare', ['chat']);
      await h.render(row);
      const partial = h.sent.findLast(e => e.type === 'rebuild_view').view;
      watch.receive(partial);
      expect(watch.label('chat', 'm')).toBe('3개 문단은 이전 번역 그대로 · 다시 시도');
      expect(partial.content.match(/이전 한국어/g)).toHaveLength(3);
      await rpc(h, 'rebuild.action', ['chat', 'm', 'continue']); await h.render(row);
      watch.receive(h.sent.findLast(e => e.type === 'rebuild_view').view);
      expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)');
      expect(JSON.parse(h.calls[2]!.messages[1].content).units).toHaveLength(3);
    } finally { watch.clear(); }
  });
});

test('fix5-7 ON 상태의 옛 묶음 저장 입구도 옛 파일에 쓰지 않음', async () => {
  const bundle = { id: 'set', name: '세트', glossary: '', freeContext: '', incomingVoicePrompt: '이전 대사' };
  await withHost({ store: { rebuildTrial: true, userBundles: [bundle], chats: { chat: { voiceFrom: 'set' } } },
    ttConfig: { config: { chats: { chat: { incomingVoicePrompt: '이전 대사' } } } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    await h.send({ type: 'save_bundle', bundle: { ...bundle, incomingVoicePrompt: '새 대사' } });
    expect(h.ttConfig()).toEqual(oldTt); expect(h.store()).toEqual(oldLv);
    expect(h.settingsWrites.every(p => p === SETTINGS_FILE)).toBe(true);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).guides.sets.find((s: any) => s.id === 'set').voice).toBe('새 대사');
  });
});
