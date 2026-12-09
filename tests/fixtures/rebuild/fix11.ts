import { GenerationHub, GenerationDriver } from '../../../src/host-emu/generation';
import { createSettingsHost, startOriginal } from '../../../src/host-emu/boot';
import { mountRebuildForm } from '../../../src/host-emu/rebuild-form';
import { mountLvForm } from '../../../src/host-emu/lv-form';
import { DEFAULT_SETTINGS } from '../../../src/shared';

Object.assign(window, { setupFix11(on: boolean, call: (op: string, args: any[]) => Promise<any>) {
  const root = createSettingsHost(); document.body.append(root);
  let rebuild: ReturnType<typeof mountRebuildForm>;
  let processorRestartRequired = false;
  const bridge: any = Object.fromEntries(['getChat', 'listMessages', 'getMessage', 'patchExtra', 'generateRaw', 'generateActive', 'connections', 'character', 'persona', 'lorebooks', 'lorebookEntries'].map(op => [op, (...args: any[]) => call(op, args)]));
  const hub = new GenerationHub(); bridge.openGeneration = (chat: string) => hub.open(chat);
  const original = startOriginal({ bridge, activeChatId: () => 'chat', addStyle: css => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); return () => style.remove(); },
    beforeScan: () => on ? call('rebuild.scanAccess', ['chat']) : undefined,
    storage: { get: () => call('storage.get', []), patch: async (p, source) => { const v = await call('storage.patch', [p, source]); rebuild?.changed(); return v; } },
  });
  rebuild = mountRebuildForm(root, { enabled: () => on, room: () => 'chat', call, edit() {}, confirmDelete: async () => false });
  const values: any = { ...DEFAULT_SETTINGS, rebuildTrial: on, rebuildTail: 13, rebuildRepairs: 0, excludeThinking: false, translateCards: false, voice: { from: '', backupSaved: false, backupPrompt: '', backupEnabled: false } };
  const lv = mountLvForm(root, {
    state: () => ({ ready: true, chatKey: 'chat', hasChat: true, values, processorRestartRequired, connections: [['connection', '시험']], connectionNote: { text: '', kind: '' }, linkNote: '', bundles: [] }),
    async save(v) { if (on && v.rebuildTrial) await rebuild.save(); await call('lv.save', [{ chatId: 'chat', settings: v, rebuildTrial: v.rebuildTrial }]); processorRestartRequired = (on || processorRestartRequired) && !v.rebuildTrial; on = v.rebuildTrial === true; Object.assign(values, v); lv.refresh(); rebuild.refresh(); },
    editBundle() {}, deleteBundle() {},
  });
  const driver = new GenerationDriver(hub, () => original.emu.installedFetch());
  return { driver, stopRebuild: () => rebuild.stop(), hasStream: () => hub.has('chat'), collect: () => original.emu.collect('chat', () => on), stop() { lv.stop(); rebuild.stop(); original.stop(); } };
} });
