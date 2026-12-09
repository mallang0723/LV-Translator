import { expect, test } from 'bun:test';
import { withHost } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';

const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = String(h.sent.length); await h.send({ type: 'emu', id, op, args });
  const result = h.sent.findLast((r: any) => r.id === id && r.type === 'emu_result');
  expect(result?.ok).toBe(true);
  return result.data;
};

for (const chatId of ['chat', null]) test(`fix6-3 ${chatId ? '방' : '기본'}: 기존 새 파일·끔 기준값과 같아도 한 저장의 화면 값 반영`, async () => {
  await withHost({ store: { rebuildTrial: false, defaults: { autoTranslate: false, connectionId: 'old-connection' } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    const screen = { ...oldLv.defaults };
    await rpc(h, 'lv.save', [{ chatId, rebuildTrial: true, settings: { ...screen, autoTranslate: true,
      connectionId: 'new-connection', myLanguage: 'Japanese', batchChars: 4321 }, rebuildTail: 37, rebuildRepairs: 0 }]);
    await rpc(h, 'lv.save', [{ chatId, rebuildTrial: false, settings: screen }]);
    await rpc(h, 'storage.patch', [{}, { source: 'original-form', switchingOff: true }]);
    const before = h.settingsWrites.length;
    await rpc(h, 'lv.save', [{ chatId, rebuildTrial: true, settings: screen, asDefault: true,
      connectionId: screen.connectionId, rebuildTail: oldLv.rebuildTail, rebuildRepairs: oldLv.rebuildRepairs }]);
    const saved: any = h.settingsFiles.get(SETTINGS_FILE);
    const actual = chatId ? saved.lv.chats[chatId] : saved.lv.defaults;
    expect(actual.autoTranslate).toBe(false);
    expect(actual).toEqual(screen);
    expect(saved.lv.defaults).toEqual(screen);
    expect(saved.lv.rebuildTail).toBe(oldLv.rebuildTail);
    expect(saved.lv.rebuildRepairs).toBe(oldLv.rebuildRepairs);
    const reopened = h.sent.findLast(m => m.type === 'state').store;
    expect(reopened.rebuildTrial).toBe(true);
    expect(chatId ? reopened.chats[chatId] : reopened.defaults).toEqual(screen);
    expect(h.settingsWrites.slice(before)).toEqual([SETTINGS_FILE]);
    expect(h.store()).toEqual(oldLv); expect(h.ttConfig()).toEqual(oldTt);
    expect(h.settingsWrites.every(p => p === SETTINGS_FILE)).toBe(true);
    expect(h.calls).toHaveLength(0);
  });
});

test('fix6-3 보충·조회 개수도 끔 기준값과 같다는 이유로 이전 새 값을 복원하지 않음', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const old = structuredClone(h.store());
    await rpc(h, 'lv.save', [{ rebuildTrial: true, settings: old.defaults, rebuildTail: 37, rebuildRepairs: 0 }]);
    await rpc(h, 'lv.save', [{ rebuildTrial: false }]);
    await rpc(h, 'lv.save', [{ rebuildTrial: true, settings: old.defaults, rebuildTail: old.rebuildTail, rebuildRepairs: old.rebuildRepairs }]);
    const saved: any = h.settingsFiles.get(SETTINGS_FILE);
    expect([saved.lv.rebuildTail, saved.lv.rebuildRepairs]).toEqual([old.rebuildTail, old.rebuildRepairs]);
    expect(h.store()).toEqual(old);
    expect(h.settingsWrites.every(p => p === SETTINGS_FILE)).toBe(true);
  });
});

test('fix6-3 이미 켬에서 저장한 화면 값도 즉시 반영, 첫 복사와 끔 연결은 분리', async () => {
  await withHost({ store: { rebuildTrial: false, defaults: { connectionId: 'old-connection' } } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: oldLv.defaults }]);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).lv.chats.chat.connectionId).toBe('old-connection');
    const screen = { ...oldLv.defaults, autoTranslate: true, connectionId: 'new-connection' };
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: screen, connectionId: screen.connectionId }]);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).lv.chats.chat).toEqual(screen);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: true, settings: { ...screen, autoTranslate: false } }]);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).lv.chats.chat.autoTranslate).toBe(false);
    await rpc(h, 'lv.save', [{ chatId: 'chat', rebuildTrial: false, settings: screen }]);
    await rpc(h, 'storage.patch', [{}, { source: 'original-form', switchingOff: true }]);
    const off = h.sent.findLast(m => m.type === 'state').store;
    expect(off.defaults.connectionId).toBe('old-connection');
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).lv.chats.chat.connectionId).toBe('new-connection');
    expect(h.store()).toEqual(oldLv); expect(h.ttConfig()).toEqual(oldTt);
    expect(h.settingsWrites.every(p => p === SETTINGS_FILE)).toBe(true);
    expect(h.calls).toHaveLength(0);
  });
});
