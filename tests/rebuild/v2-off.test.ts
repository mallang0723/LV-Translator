import { expect, test } from 'bun:test';
import { withHost, makeMessage } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';

async function rpc(h: any, op: string, args: unknown[] = []) {
  const id = `v2-${h.sent.length}`;
  await h.send({ type: 'emu', id, op, args });
  return h.sent.findLast((v: any) => v.id === id && v.type === 'emu_result');
}
const save = (h: any, enabled: boolean) => rpc(h, 'lv.save', [{ rebuildTrial: enabled, settings: h.store().defaults }]);

test('v2 꺼진 새 워커 등록 0 → 켬 등록 1 → 끔 통과·안내 → 재시작 등록 0', async () => {
  let files!: Map<string, unknown>;
  await withHost({}, async h => {
    expect(h.counts.processorRegistrations).toBe(0);
    await h.send({ type: 'hello' });
    expect(h.sent.findLast(v => v.type === 'state').processorRestartRequired).toBe(false);
    expect((await save(h, true)).ok).toBe(true);
    expect(h.counts.processorRegistrations).toBe(1);
    await save(h, true); expect(h.counts.processorRegistrations).toBe(1);
    await save(h, false);
    expect(h.sent.findLast(v => v.type === 'state').processorRestartRequired).toBe(true);
    const before = [h.calls.length, h.updates.length];
    expect(await h.render(makeMessage('m', 'Unchanged.'))).toEqual({ content: 'Unchanged.' });
    expect([h.calls.length, h.updates.length]).toEqual(before);
    files = structuredClone(h.settingsFiles);
  });
  await withHost({ settingsFiles: files }, async h => {
    await h.send({ type: 'hello' });
    expect(h.counts.processorRegistrations).toBe(0);
    expect(h.sent.findLast(v => v.type === 'state').processorRestartRequired).toBe(false);
  });
});

test('v2 저장된 켬으로 재시작하면 첫 화면 전에 한 번 등록', async () => {
  let files!: Map<string, unknown>;
  await withHost({}, async h => { await save(h, true); files = structuredClone(h.settingsFiles); });
  await withHost({ settingsFiles: files }, async h => {
    expect(h.counts.processorRegistrations).toBe(1);
    await h.send({ type: 'hello' });
    expect(h.sent.findLast(v => v.type === 'state').store.rebuildTrial).toBe(true);
    expect(h.sent.findLast(v => v.type === 'state').processorRestartRequired).toBe(false);
    expect(h.counts.processorRegistrations).toBe(1);
  });
});

test('v2 새 워커에서 깨진 새 파일이 있어도 끔 유지·등록 0·파일 보존', async () => {
  const broken = { version: 9 };
  await withHost({ settingsFiles: new Map([[SETTINGS_FILE, broken]]) }, async h => {
    await h.send({ type: 'hello' });
    expect(h.sent.findLast(v => v.type === 'state').store.rebuildTrial).toBe(false);
    expect(h.counts.processorRegistrations).toBe(0);
    expect((await rpc(h, 'storage.get')).ok).toBe(true);
    expect((await save(h, false)).ok).toBe(true);
    expect(h.settingsFiles.get(SETTINGS_FILE)).toEqual(broken);
    expect(h.settingsWrites.includes(SETTINGS_FILE)).toBe(false);
  });
});

for (const generationType of ['normal', 'quiet', 'impersonate']) test(`v2 OFF 생성 상태는 0.5.14와 동일: ${generationType}`, async () => {
  await withHost({}, async h => {
    h.event('GENERATION_STARTED', { chatId: 'chat', generationType });
    expect((await rpc(h, 'generateActive', ['chat'])).data).toBe(true);
    h.event('GENERATION_STOPPED', { chatId: 'chat' });
    expect((await rpc(h, 'generateActive', ['chat'])).data).toBe(false);
    h.event('GENERATION_STARTED', { chatId: 'chat', generationType });
    h.event('GENERATION_ENDED', { chatId: 'chat', generationType });
    expect((await rpc(h, 'generateActive', ['chat'])).data).toBe(false);
  });
});

test('v2 끈 직후 다른 기록 패치가 먼저 와도 저장하고 해당 원작 폼 패치만 제외', async () => {
  await withHost({}, async h => {
    await rpc(h, 'storage.get'); const before = structuredClone(h.ttConfig());
    await save(h, true); await save(h, false);
    const recovery = { automaticTranslationRecovery: { saved: 'first' } };
    expect((await rpc(h, 'storage.patch', [recovery])).ok).toBe(true);
    expect(h.ttConfig()).toEqual({ ...before, ...recovery });
    await rpc(h, 'storage.patch', [{ config: { unwanted: true } }, { source: 'original-form', switchingOff: true }]);
    expect(h.ttConfig()).toEqual({ ...before, ...recovery });
    await rpc(h, 'storage.patch', [{ config: { edited: true } }, { source: 'original-form', switchingOff: false }]);
    expect(h.ttConfig().config).toEqual({ edited: true });
  });
});

test('v2 원작 폼 검증 실패로 패치가 오지 않아도 다음 사용자 편집 저장', async () => {
  await withHost({}, async h => {
    await save(h, true); await save(h, false);
    await rpc(h, 'storage.patch', [{ config: { edited: 'next' } }, { source: 'original-form', switchingOff: false }]);
    expect(h.ttConfig().config).toEqual({ edited: 'next' });
  });
});

for (const broken of ['schema', 'json']) test(`v2 끔에서 깨진 새 설정을 보존하고 기존 저장·표시 유지: ${broken}`, async () => {
  await withHost({}, async h => {
    await save(h, true); await save(h, false);
    const raw = { version: 9 }; h.settingsFiles.set(SETTINGS_FILE, raw);
    if (broken === 'json') {
      const get = h.api.userStorage.getJson;
      h.api.userStorage.getJson = async (path: string) => { if (path === SETTINGS_FILE) throw new SyntaxError('invalid JSON'); return get(path); };
    }
    h.settingsWrites.length = 0;
    expect((await rpc(h, 'storage.get')).ok).toBe(true);
    expect((await save(h, false)).ok).toBe(true);
    expect(await h.render(makeMessage('m', 'Original.'))).toEqual({ content: 'Original.' });
    await h.send({ type: 'hello' }); expect(h.errors).toHaveLength(0);
    expect((await save(h, true)).ok).toBe(false);
    expect(h.settingsFiles.get(SETTINGS_FILE)).toEqual(raw);
    expect(h.settingsWrites.includes(SETTINGS_FILE)).toBe(false);
  });
});
