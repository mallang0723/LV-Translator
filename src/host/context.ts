import type { SpindleAPI } from 'lumiverse-spindle-types';
import type { Settings } from '../core/engine';
import { planSource } from '../core/units';
import { compose } from './display';
import { normalizeMessage } from './spindle';
import { identify, readRecord } from './records';
import { engineScope, type EngineSettings } from './settings';
/** Request-only context. The renderer never calls this or fetches a message list. */
export async function requestContext(api: Pick<SpindleAPI, 'chat' | 'chats' | 'personas' | 'world_books'>,
  value: EngineSettings, base: Settings, chat: string, uid?: string, beforeId?: string): Promise<Settings> {
  const scope = engineScope(value, chat), incoming = base.direction !== 'outgoing';
  const result = { ...base };
  const row = await api.chats.get(chat, uid).catch(() => null);
  const metadata = row?.metadata ?? {};
  result.chatPrompt = String(incoming ? metadata.translationOutputPrompt ?? metadata.translationPrompt ?? base.chatPrompt ?? '' : metadata.translationPrompt ?? base.chatPrompt ?? '');
  if (scope.contextEnabled && (incoming || scope.contextIncludeUserInput) && (scope.contextIncludeOriginal !== false || scope.contextIncludeTranslation !== false)) {
    const count = Number(scope.contextMessageCount ?? value.lv.defaults.contextMessageCount);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('이전 대화 개수를 확인해 주세요.');
    const read = api.chat.getMessages.bind(api.chat) as (chat: string, options: { tail: number }) => Promise<unknown[]>;
    const rows = await read(chat, { tail: count + (beforeId ? 1 : 0) });
    const at = beforeId ? rows.findIndex((r: any) => r.id === beforeId) : rows.length;
    const prior = (at < 0 ? [] : rows.slice(0, at)).filter((r: any) => r.extra?.hiddenFromUser !== true).slice(-count);
    result.previous = prior.flatMap(raw => {
      const message = normalizeMessage(raw, chat);
      if (!message) return [];
      const parts: string[] = [];
      if (scope.contextIncludeOriginal !== false) parts.push(message.content);
      if (scope.contextIncludeTranslation !== false) {
        const identity = identify(message), record = identity ? readRecord(message, identity) : undefined;
        if (record) {
          const translated = compose(planSource(message.content, record.rules), record, 'translation');
          if (translated.assessment.complete) parts.push(`[${base.targetLanguage} rendering]\n${translated.content}`);
        } else {
          const legacy = (raw as any).extra?.translation;
          if (typeof legacy === 'string') parts.push(`[${base.targetLanguage} rendering]\n${legacy}`);
        }
      }
      return parts.length ? [{ role: message.isUser ? 'user' : 'assistant', content: parts.join('\n') }] : [];
    });
  }
  if (incoming && ['builtin-korean-style-foreign-dialogue', 'builtin-korean-style-foreign-dialogue-generate', 'builtin-korean-style-keep-model-dialogue'].includes(base.presetId ?? '')) {
    const id = typeof metadata.persona_id === 'string' ? metadata.persona_id : undefined;
    const persona = id ? await api.personas.get(id, uid).catch(() => null) : await api.personas.getActive(uid).catch(() => null);
    if (persona?.name) result.persona = persona.name;
  }
  if (base.guides?.freeContextEnabled !== false && Array.isArray(scope.loreEntries) && scope.loreEntries.length) {
    const entries = await Promise.all(scope.loreEntries.map((entry: { id: string }) => api.world_books.entries.get(entry.id, uid).catch(() => null)));
    result.lore = entries.flatMap(entry => {
      const content = String(entry?.content || '').trim();
      if (!content || !entry) return [];
      // Match the preserved lorebook adapter and the original entryName/loreText.
      const keys = Array.isArray(entry.key) ? entry.key.filter(Boolean) : [];
      const name = String(entry.comment || '').trim() || String(keys[0] || '').trim() || '(제목 없음)';
      return [`### ${name}\n${content}`];
    }).join('\n\n');
  }
  return result;
}
