import { expect, test } from 'bun:test';
import { withHost, settle } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';
import { mountLvForm, type LvState } from '../../src/host-emu/lv-form';
import { formFixture } from './fix7-form.fixture';

const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = String(h.sent.length); await h.send({ type: 'emu', id, op, args });
  const result = h.sent.findLast((r: any) => r.id === id && r.type === 'emu_result');
  expect(result?.ok).toBe(true); return result.data;
};

for (const room of ['chat', null]) for (const edit of [false, true]) test(`fix7 폼→저장→재열기 ${room ? '방' : '기본'} ${edit ? '명시 변경' : '보관값'}: 켬 전용 세 항목`, async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    await rpc(h, 'lv.save', [{ chatId: room, rebuildTrial: true, settings: oldLv.defaults,
      translateCards: true, rebuildTail: 37, rebuildRepairs: 0 }]);
    await rpc(h, 'lv.save', [{ chatId: room, rebuildTrial: false }]);
    const f = formFixture(); let saves = 0;
    const state = (): LvState => {
      const msg = h.sent.findLast(m => m.type === 'state'), s = msg.store.defaults;
      return { ready: true, chatKey: room ?? '', hasChat: !!room,
        values: { ...s, rebuildTrial: msg.store.rebuildTrial, translateCards: msg.store.translateCards,
          rebuildTail: msg.store.rebuildTail, rebuildRepairs: msg.store.rebuildRepairs,
          excludeThinking: msg.store.excludeThinking, voice: { from: '', backupSaved: false, backupPrompt: '', backupEnabled: false } },
        ...{ trialFields: msg.trialFields }, connections: [['', '자동']], connectionNote: { text: '', kind: '' }, linkNote: '', bundles: [] };
    };
    const form = mountLvForm(f.doc.body as any, { state, editBundle() {}, deleteBundle() {}, async save(v) {
      saves++;
      await rpc(h, 'lv.save', [{ chatId: room, ...v, settings: { ...oldLv.defaults, autoTranslate: v.autoTranslate } }]);
    } });
    const q = (name: string): any => f.form.querySelector(`[name="lv:${name}"]`);
    const change = (name: string) => f.form.handlers.get('change')({ target: q(name) });
    const shown = () => [q('translateCards').checked, Number(q('rebuildTail').value), Number(q('rebuildRepairs').value)];
    try {
      const fields = f.form.querySelector('[data-lv-trial-fields]');
      expect(fields.querySelectorAll('input').map((n: any) => n.name).sort()).toEqual(['lv:rebuildRepairs', 'lv:rebuildTail', 'lv:translateCards']);
      expect(fields.hidden).toBe(true);
      q('rebuildTrial').checked = true; change('rebuildTrial');
      expect(fields.hidden).toBe(false);
      expect(fields.querySelectorAll('input').every((n: any) => !n.disabled)).toBe(true);
      const before = shown();
      if (edit) {
        q('translateCards').checked = false; change('translateCards');
        q('rebuildTail').value = '20'; change('rebuildTail');
        q('rebuildRepairs').value = '1'; change('rebuildRepairs');
      }
      // Background state refresh and an unsaved OFF/ON round trip must not reset edits.
      form.refresh();
      q('rebuildTrial').checked = false; change('rebuildTrial');
      q('rebuildTrial').checked = true; change('rebuildTrial');
      const submitted = shown(), writes = h.settingsWrites.length;
      f.form.requestSubmit(); await settle();
      form.refresh();
      const saved: any = h.settingsFiles.get(SETTINGS_FILE);
      const persisted = [saved.lv.translateCards, saved.lv.rebuildTail, saved.lv.rebuildRepairs];
      console.log('fix7 설정', { before, submitted, persisted, reopened: shown(), saves });
      expect(before).toEqual([true, 37, 0]);
      expect(submitted).toEqual(edit ? [false, 20, 1] : [true, 37, 0]);
      expect(persisted).toEqual(submitted); expect(shown()).toEqual(submitted);
      expect(saves).toBe(1); expect(h.settingsWrites.slice(writes)).toEqual([SETTINGS_FILE]);
      expect(h.store()).toEqual(oldLv); expect(h.ttConfig()).toEqual(oldTt); expect(h.calls).toHaveLength(0);
    } finally { form.stop(); f.close(); }
  });
});

test('fix7 끔 상태 그대로 저장하면 숨긴 새 설정이 옛 저장소에 섞이지 않음', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const old = structuredClone(h.store());
    await rpc(h, 'lv.save', [{ rebuildTrial: true, settings: old.defaults,
      translateCards: true, rebuildTail: 37, rebuildRepairs: 0 }]);
    await rpc(h, 'lv.save', [{ rebuildTrial: false }]);
    const saved = structuredClone(h.settingsFiles.get(SETTINGS_FILE));
    const msg = h.sent.findLast(m => m.type === 'state'), f = formFixture();
    const form = mountLvForm(f.doc.body as any, { state: () => ({ ready: true, chatKey: '', hasChat: false,
      values: { ...old.defaults, ...Object.fromEntries(['rebuildTrial', 'translateCards', 'rebuildTail', 'rebuildRepairs', 'excludeThinking'].map(k => [k, (old as any)[k]])),
        voice: { from: '', backupSaved: false, backupPrompt: '', backupEnabled: false } },
      ...{ trialFields: msg.trialFields }, connections: [['', '자동']], connectionNote: { text: '', kind: '' }, linkNote: '', bundles: [] }),
      editBundle() {}, deleteBundle() {}, async save(v) { await rpc(h, 'lv.save', [{ ...v, settings: old.defaults }]); } });
    try {
      f.form.requestSubmit(); await settle();
      expect(h.store()).toEqual(old);
      expect(h.settingsFiles.get(SETTINGS_FILE)).toEqual(saved);
    } finally { form.stop(); f.close(); }
  });
});
