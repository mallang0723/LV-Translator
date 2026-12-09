import { expect, test } from 'bun:test';
import { withHost } from '../helpers/fake-host';
import { SETTINGS_FILE, SettingsRepository } from '../../src/host/settings';
const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = String(h.sent.length); await h.send({ type: 'emu', id, op, args });
  return h.sent.findLast((r: any) => r.id === id && r.type === 'emu_result');
};
test('3-3 ON 설정·옛 화면 저장은 새 파일만, OFF 전환은 옛 값 복원', async () => {
  await withHost({ store: { rebuildTrial: true }, ttConfig: { config: { defaults: { freeContext: '기존 지침' } } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    const first = await rpc(h, 'rebuild.settings.get', ['chat']); expect(first.ok).toBe(true);
    await rpc(h, 'rebuild.settings.save', ['chat', { glossary: 'Tree = 나무', context: '새 지침', voice: '' }, 'html (항상 적용)\ncode\n<status>']);
    const saved = h.settingsFiles.get(SETTINGS_FILE) as any;
    expect(saved.guides.rooms.chat.original.context).toBe('새 지침');
    const projection = await rpc(h, 'storage.get', []);
    expect(projection.data.config.chats.chat.freeContext).toBe('새 지침');
    projection.data.config.paragraph.viewMode = 'both';
    await rpc(h, 'storage.patch', [projection.data]);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).config.paragraph.viewMode).toBe('both');
    expect(h.store()).toEqual(oldLv); expect(h.ttConfig()).toEqual(oldTt);
    expect(new Set(h.settingsWrites)).toEqual(new Set([SETTINGS_FILE]));
    await rpc(h, 'lv.save', [{ chatId: 'chat', settings: oldLv.defaults, rebuildTrial: false }]);
    const off = await rpc(h, 'storage.patch', [projection.data, { source: 'original-form', switchingOff: true }]);
    expect(off.data.config.defaults.freeContext).toBe('기존 지침');
    expect(h.ttConfig()).toEqual(oldTt); expect(h.store()).toEqual(oldLv);
    expect(h.sent.findLast(m => m.type === 'state').store.rebuildTrial).toBe(false);
  });
});
test('3-3 기본 OFF·한 파일·알 수 없는 저장형식 보존·보충 기본 1회', async () => {
  let saved: unknown = null; let writes = 0;
  const repo = new SettingsRepository({ getJson: async p => p === SETTINGS_FILE ? saved : null,
    setJson: async (_p, v) => { writes++; saved = v; } });
  expect((await repo.read()).enabled).toBe(false);
  expect((await repo.read()).lv.rebuildRepairs).toBe(1);
  saved = { version: 9 };
  await expect(repo.editGuide('room', { glossary: '', context: '', voice: '' })).rejects.toThrow('형식');
  expect(writes).toBe(0);
});

test('3-3 새 지침 적용 뒤 옛 화면의 변경 없는 스냅샷이 덮어쓰지 않는다', async () => {
  const files: Record<string, any> = { 'tt-config.json': { config: { defaults: { freeContext: '기존' } } } };
  const repo = new SettingsRepository({ getJson: async p => structuredClone(files[p] ?? null), setJson: async (p, v) => { files[p] = structuredClone(v); } });
  const { legacyProjection } = await import('../../src/host/settings');
  const baseline = legacyProjection(await repo.read());
  await repo.editGuide('', { glossary: '', context: '새 지침', voice: '' });
  await repo.patchLegacy(baseline, baseline);
  expect((await repo.read()).guides.rooms['']!.original.context).toBe('새 지침');
});

test('3-6 OFF→ON 재진입에서 제출한 언어 반영·별도 프리셋·표시 방식 보존', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    const legacy = structuredClone(h.store());
    await rpc(h, 'storage.get', []);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: { ...legacy.defaults, myLanguage: '일본어' } }]);
    const projection = (await rpc(h, 'storage.get', [])).data;
    projection.config.paragraph.viewMode = 'both';
    projection.config.chats = { chat: { ...projection.config.defaults, incomingPresetId: 'special' } };
    projection.config.presets = [{ id: 'special', name: '사용자 지침', prompt: '새 지침', replace: true }];
    await rpc(h, 'storage.patch', [projection]);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: false, settings: legacy.defaults }]);
    const off = (await rpc(h, 'storage.patch', [projection, { source: 'original-form', switchingOff: true }])).data;
    await rpc(h, 'storage.get', []);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: legacy.defaults }]);
    await rpc(h, 'storage.patch', [off]);
    const saved = h.settingsFiles.get(SETTINGS_FILE) as any;
    expect(saved.lv.chats.chat.myLanguage).toBe(legacy.defaults.myLanguage);
    expect(saved.config.paragraph.viewMode).toBe('both');
    expect(saved.config.chats.chat.incomingPresetId).toBe('special');
    expect(saved.config.presets[0].id).toBe('special');
  });
});

test('0.5.14 펼침 선택을 새 설정에 승계하고 켬/끔 왕복·옛 파일 불변 유지', async () => {
  await withHost({ store: { paraNoExpand: true } }, async h => {
    // Complete the legacy path's one-time settings migration before switching.
    await rpc(h, 'storage.get', []);
    h.settingsWrites.length = 0;
    const legacyTt = structuredClone(h.ttConfig());
    const legacy = structuredClone(h.store());
    await rpc(h, 'lv.save', [{ rebuildTrial: true, paraNoExpand: true, settings: legacy.defaults }]);
    expect((await rpc(h, 'storage.get', [])).data.lvParaNoExpand).toBe(true);
    await rpc(h, 'lv.save', [{ rebuildTrial: true, paraNoExpand: false, settings: legacy.defaults }]);
    expect((await rpc(h, 'storage.get', [])).data.lvParaNoExpand).toBe(false);
    await rpc(h, 'lv.save', [{ rebuildTrial: false, paraNoExpand: false, settings: legacy.defaults }]);
    expect((await rpc(h, 'storage.get', [])).data.lvParaNoExpand).toBe(true);
    await rpc(h, 'lv.save', [{ rebuildTrial: true, paraNoExpand: true, settings: legacy.defaults }]);
    expect((await rpc(h, 'storage.get', [])).data.lvParaNoExpand).toBe(false);
    expect(h.store()).toEqual(legacy);
    expect(h.ttConfig()).toEqual(legacyTt);
    expect(new Set(h.settingsWrites)).toEqual(new Set([SETTINGS_FILE]));
  });
});

test('새 엔진의 두 번역만 방식은 같은 표시, 함께 보기는 원문 포함', async () => {
  const { makeMessage } = await import('../helpers/fake-host');
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 0 } }, async h => {
    const message = makeMessage('m', 'The lamp was burning.'); h.messages.push(message);
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '등불이 타고 있었다.' }))), finish_reason: 'stop' }));
    await rpc(h, 'rebuild.run', ['chat', 'm']);
    const shown: string[] = [];
    for (const locked of [false, true]) {
      await rpc(h, 'lv.save', [{ rebuildTrial: true, paraNoExpand: locked, settings: h.store().defaults }]);
      shown.push((await h.render(message))!.content);
    }
    expect(shown).toEqual(['등불이 타고 있었다.', '등불이 타고 있었다.']);
    const cfg = (await rpc(h, 'storage.get', [])).data; cfg.config.paragraph.viewMode = 'both';
    await rpc(h, 'storage.patch', [cfg]);
    const together = (await h.render(message))!.content;
    expect(together).toContain('The lamp was burning.'); expect(together).toContain('등불이 타고 있었다.');
    expect(h.calls).toHaveLength(1);
  });
});
