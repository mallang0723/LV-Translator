import { createSettingsHost, startOriginal } from '../../src/host-emu/boot';
import { mountLvForm } from '../../src/host-emu/lv-form';
import { DEFAULT_SETTINGS } from '../../src/shared';

Object.assign(window, {
  setupParaView(snapshot: any = {}) {
    let saved = { config: { paragraph: { viewMode: 'tr' }, defaults: {}, chats: {} }, paraNoExpand: false, rebuildTrial: false, ...snapshot };
    let failSave = false;
    const patches: any[] = [];
    const requests: any[] = [];
    const messages = ['first', 'second'].map((id) => ({ id, chatId: 'chat', role: 'assistant', content: 'The lamp was burning.', createdAt: new Date().toISOString(), extra: {} }));
    document.body.innerHTML = '<main id="messages"></main><aside id="settings"></aside>';
    for (const msg of messages) {
      const row = document.createElement('div');
      row.dataset.messageId = msg.id;
      row.dataset.component = 'BubbleMessage';
      row.innerHTML = `<div><div data-component="MessageContent"><p>${msg.content}</p></div><span data-spindle-mount="message_footer"></span></div><div data-component="BubbleActions"><button>a</button><button>b</button><button>c</button></div>`;
      document.querySelector('#messages')!.append(row);
    }
    const bridge: any = {
      getChat: async () => ({ id: 'chat', mode: 'roleplay', characterIds: [], metadata: { translationProvider: 'ai', translationConnectionId: 'connection', translationTargetLang: 'ko' } }),
      listMessages: async () => messages,
      getMessage: async (_chat: string, id: string) => messages.find((m) => m.id === id),
      patchExtra: async (_chat: string, id: string, patch: object) => Object.assign(messages.find((m) => m.id === id)!.extra, patch),
      generateRaw: async (req: any) => { requests.push(req); return { content: [...req.messages.find((m: any) => m.role === 'user').content.matchAll(/<segment id="(\d+)">/g)].map((m) => `<segment id="${m[1]}">불이 켜져 있었다.</segment>`).join('\n') }; },
      generateActive: async () => false,
      connections: async () => [{ id: 'connection', name: 'Test', model: 'test' }],
      character: async () => null, persona: async () => null,
      lorebooks: async () => [], lorebookEntries: async () => [],
    };
    const storage = {
      get: async () => ({ ...saved, lvParaNoExpand: saved.paraNoExpand }),
      patch: async (p: any) => { patches.push(p); saved = { ...saved, ...p }; return storage.get(); },
    };
    const settings = document.querySelector<HTMLElement>('#settings')!;
    settings.append(createSettingsHost());
    const original = startOriginal({ bridge, storage, activeChatId: () => 'chat', addStyle: (css) => {
      const style = document.createElement('style'); style.textContent = css; document.head.append(style); return () => style.remove();
    } });
    const form = mountLvForm(settings, {
      state: () => ({ ready: true, chatKey: 'chat', hasChat: true, values: { ...DEFAULT_SETTINGS, excludeThinking: true, rebuildTrial: saved.rebuildTrial, paraNoExpand: saved.paraNoExpand, voice: { from: '', backupSaved: false, backupPrompt: '', backupEnabled: false } }, connections: [['connection', 'Test']], connectionNote: { text: '', kind: '' }, linkNote: '', bundles: [] }),
      save: async (v: any) => { if (failSave) throw new Error('저장 실패'); saved.paraNoExpand = v.paraNoExpand; saved.rebuildTrial = v.rebuildTrial ?? false; },
      editBundle() {}, deleteBundle() {},
    });
    return {
      snapshot: () => JSON.parse(JSON.stringify(saved)), patches, requests,
      failSave: (on: boolean) => { failSave = on; },
      remount: () => { settings.replaceChildren(createSettingsHost()); },
      stop: () => { form.stop(); original.stop(); },
    };
  },
});
