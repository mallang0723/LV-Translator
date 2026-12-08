import type { View } from './service';

// Allow 2 seconds for the metadata edit event and host render round trip after the
// final save. Progress saves are batch-driven (no fixed interval); this is a UI
// grace period, not a promise about host timing. Reuse it for the fallback wait.
export const RENDER_WAIT_MS = 2000;
interface Timer { set(run: () => void, ms: number): unknown; clear(id: unknown): void }
interface Entry { view: View; reason: ViewReason; timer?: unknown; expired?: boolean }
export type ViewReason = 'saved' | 'snapshot';
interface Generation { generationId: string; chatId: string; targetMessageId?: string; generationType?: string }
interface GenerationEnd { generationType?: string; generationId: string; chatId: string; messageId?: string; content?: string; error?: string }
export function createRenderWatch(options: { invalidate?: (vars: string[]) => void; changed(): void; timer?: Timer }) {
  const timer = options.timer ?? { set: (run, ms) => setTimeout(run, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>) };
  const entries = new Map<string, Entry>();
  const attempted = new Set<string>();
  const generations = new Map<string, Generation & { known: Map<string, string>; blocked: Set<string> }>();
  const finalSources = new Map<string, string>();
  const endedGenerations = new Set<string>();
  const key = (chat: string, id: string) => JSON.stringify([chat, id]);
  const cancel = (entry: Entry) => { if (entry.timer !== undefined) timer.clear(entry.timer); entry.timer = undefined; };
  const expire = (entry: Entry) => { cancel(entry); entry.expired = true; options.changed(); };
  const drop = (k: string) => { const entry = entries.get(k); if (entry) cancel(entry); entries.delete(k); };
  const generationKey = (event: Generation) => key(event.chatId, event.generationId);
  const isGenerating = (chat: string, id: string, source?: string) => [...generations.values()].some(g =>
    g.chatId === chat && (g.targetMessageId ? g.targetMessageId === id :
      g.blocked.has(id) || !g.known.has(id) || (source !== undefined && g.known.get(id) !== source)));
  const finishGeneration = (event: GenerationEnd) => {
    if (event.generationType === 'quiet' || event.generationType === 'impersonate' || endedGenerations.has(generationKey(event))) return;
    endedGenerations.add(generationKey(event));
    const g = generations.get(generationKey(event));
    generations.delete(generationKey(event));
    for (const id of g?.blocked ?? []) drop(key(event.chatId, id));
    if (event.messageId) {
      const k = key(event.chatId, event.messageId); drop(k);
      if (!event.error && typeof event.content === 'string') finalSources.set(k, event.content);
    }
    options.changed();
  };
  return {
    isGenerating,
    generationStarted(event: Generation) {
      if (event.generationType === 'quiet' || event.generationType === 'impersonate') return;
      const known = new Map([...entries.values()].filter(e => e.view.chatId === event.chatId).map(e => [e.view.messageId, e.view.source]));
      const blocked = new Set<string>();
      if (event.targetMessageId) { blocked.add(event.targetMessageId); drop(key(event.chatId, event.targetMessageId)); }
      generations.set(generationKey(event), { ...event, known, blocked });
      options.changed();
    },
    generationEnded: finishGeneration,
    generationStopped: finishGeneration,
    receive(view: View, reason: ViewReason = 'saved') {
      if (isGenerating(view.chatId, view.messageId, view.source)) {
        for (const g of generations.values()) if (g.chatId === view.chatId) g.blocked.add(view.messageId);
        drop(key(view.chatId, view.messageId)); options.changed(); return;
      }
      const expected = finalSources.get(key(view.chatId, view.messageId));
      if (expected !== undefined && expected !== view.source) return;
      if (expected !== undefined && view.rendered) finalSources.delete(key(view.chatId, view.messageId));
      const k = key(view.chatId, view.messageId), previous = entries.get(k);
      // Opening a room reads old records; it must not arm or reset a save watch.
      if (reason === 'snapshot' && !view.rendered && previous?.view.source === view.source && previous.view.revision === view.revision) return;
      // The same save is sent as both an event and a manual RPC response. A render
      // may arrive first; do not replace its completed display with the save label.
      if (!view.translating && !previous?.view.translating && !view.rendered && previous?.view.source === view.source && previous.view.revision === view.revision &&
        ((previous.view.rendered && previous.view.assessment.complete && view.assessment.complete) ||
         (!previous.view.rendered && previous.reason === reason && JSON.stringify(previous.view) === JSON.stringify(view)))) return;
      if (previous) cancel(previous);
      const entry: Entry = { view, reason }; entries.set(k, entry);
      if (reason !== 'snapshot' && !view.original && !view.translating && view.attempted !== false && !view.rendered && view.assessment.complete) {
        if (attempted.has(k)) entry.expired = true;
        else entry.timer = timer.set(() => {
          entry.timer = undefined;
          attempted.add(k);
          if (!options.invalidate) { expire(entry); return; }
          // Arm before invalidate: a fake or cached host can render synchronously.
          entry.timer = timer.set(() => expire(entry), RENDER_WAIT_MS);
          try { options.invalidate(['*']); } catch { expire(entry); }
        }, RENDER_WAIT_MS);
      }
      options.changed();
    },
    label(chat: string | null, id: string): string {
      if (chat && isGenerating(chat, id)) return '응답 생성 중…';
      const entry = chat ? entries.get(key(chat, id)) : undefined;
      if (!entry) return '';
      const { view } = entry;
      if (view.translating) return '번역 중…';
      if (view.legacyPreserved) return view.status;
      if (view.attempted === false) return '';
      if (view.original) return '';
      return !view.assessment.complete ? `${view.status} · ${view.assessment.retained ? '다시 시도' : '이어서 번역'}` : view.rendered ? '번역 완료 (시험용)' :
        entry.reason === 'snapshot' ? '번역 기록 있음 · 표시 확인 대기' :
        entry.expired ? '번역 저장됨 · 새로고침하면 표시됩니다' : '번역 저장됨 · 표시 확인 중';
    },
    view(chat: string | null, id: string) { return chat ? entries.get(key(chat, id))?.view : undefined; },
    clear() { for (const entry of entries.values()) cancel(entry); entries.clear(); generations.clear(); finalSources.clear(); endedGenerations.clear(); },
  };
}
