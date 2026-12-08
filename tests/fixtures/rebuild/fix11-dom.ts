import { expect } from 'bun:test';
import { originalUUIDPlugin } from '../../../scripts/patches.mjs';
import { withHost, makeMessage, settle } from '../../helpers/fake-host';
import { SETTINGS_FILE } from '../../../src/host/settings';

export const until = async (fn: () => unknown) => { for (let i = 0; i < 500; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('화면 대기 시간 초과'); };
let counter = 0;
export async function rpc(h: any, op: string, args: any[]) {
  const id = `fix11-${++counter}`; await h.send({ type: 'emu', id, op, args });
  await until(() => h.sent.some((r: any) => r.type === 'emu_result' && r.id === id));
  const r = h.sent.find((r: any) => r.type === 'emu_result' && r.id === id);
  if (!r.ok) throw new Error(r.error); return r.data;
}
const seed = { glossary: 'Tree = 나무', incomingVoicePrompt: '[Guard]\n기존 말투', incomingVoiceEnabled: true, freeContext: '기존 세계관', freeContextEnabled: true, autoCollectEnabled: true, autoCollectEvery: 1 };
export async function scenario(on: boolean, run: (w: any, h: any, api: any) => Promise<void>, denied = '', automatic = false, overrides = {}) {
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
    try { await until(() => w.document.querySelector('.tpg-form')?._presets); await settle(); if (on) await until(() => w.document.querySelector('[data-rebuild-guide="glossary"]')?.value === ((overrides as any).glossary ?? seed.glossary)); await run(w, h, api); }
    finally { await settle(); api.stop(); w.close(); await settle(); }
  });
}
export const guides = (h: any, on: boolean) => on ? (h.settingsFiles.get(SETTINGS_FILE) as any)?.guides.rooms.chat?.original : (() => { const s = h.ttConfig().config.chats.chat; return { glossary: s.glossary, voice: s.incomingVoicePrompt, context: s.freeContext }; })();
