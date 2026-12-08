import { expect, test } from 'bun:test';
import { withHost, settle } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';
import { mountLvForm, type LvState } from '../../src/host-emu/lv-form';
import { formFixture } from './fix7-form.fixture';
const rpc = async (h: any, args: unknown[]) => { const id = String(h.sent.length); await h.send({ type: 'emu', id, op: 'lv.save', args }); expect(h.sent.findLast((m: any) => m.id === id)?.ok).toBe(true); };
for (const room of ['chat', 'other', '']) for (const explicit of [false, true]) test(`stage5 자동·연결 켬→끔→켬 ${room || '기본'} ${explicit ? '명시 수정' : '보존'}`, async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const oldLv = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    await rpc(h, [{ chatId: room, rebuildTrial: true, settings: { ...oldLv.defaults, autoTranslate: true }, connectionId: 'new-link' }]);
    await rpc(h, [{ chatId: room, rebuildTrial: false, settings: { ...oldLv.defaults, autoTranslate: false }, connectionId: '' }]);
    const f = formFixture();
    const state = (): LvState => { const m = h.sent.findLast(m => m.type === 'state'); return { ready: true, chatKey: room, hasChat: !!room,
      values: { ...m.store.defaults, connectionId: '', rebuildTrial: false, voice: { from: '', backupSaved: false, backupPrompt: '', backupEnabled: false } },
      trialFields: m.trialFields, connections: [['', '자동'], ['new-link', '새 연결']], connectionNote: { text: '', kind: '' }, linkNote: '', bundles: [] }; };
    const form = mountLvForm(f.doc.body as any, { state, editBundle() {}, deleteBundle() {}, async save(v) { await rpc(h, [{ ...v, chatId: room, settings: { ...oldLv.defaults, autoTranslate: v.autoTranslate } }]); } });
    const q = (name: string): any => f.form.querySelector(`[name="lv:${name}"]`);
    const change = (name: string) => f.form.handlers.get('change')({ target: q(name) });
    try {
      expect(q('autoTranslate').checked).toBe(false); expect(q('connectionId').value).toBe('');
      q('rebuildTrial').checked = true; change('rebuildTrial');
      expect(q('autoTranslate').checked).toBe(true); expect(q('connectionId').value).toBe('new-link');
      if (explicit) { q('autoTranslate').checked = false; change('autoTranslate'); q('connectionId').value = ''; change('connectionId'); }
      q('rebuildTrial').checked = false; change('rebuildTrial'); q('rebuildTrial').checked = true; change('rebuildTrial');
      f.form.requestSubmit(); await settle();
      const saved: any = h.settingsFiles.get(SETTINGS_FILE);
      expect((room ? saved.lv.chats[room] : saved.lv.defaults).autoTranslate).toBe(!explicit);
      expect((room ? saved.lv.chats[room] : saved.lv.defaults).connectionId).toBe(explicit ? '' : 'new-link');
      expect(h.store()).toEqual(oldLv); expect(h.ttConfig()).toEqual(oldTt);
    } finally { form.stop(); f.close(); }
  });
});
