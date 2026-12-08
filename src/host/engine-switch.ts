import { RENDER_WAIT_MS } from './render-watch';
interface Timer { set(run: () => void, ms: number): unknown; clear(id: unknown): void }
/** Switch invalidation is separate from ordinary room snapshots/save watches. */
export function createEngineSwitchWatch(options: {
  prepare(chat: string): Promise<unknown>;
  invalidate?: (vars: string[]) => void;
  notify(text: string): void;
  timer?: Timer;
}) {
  const timer = options.timer ?? { set: (run, ms) => setTimeout(run, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>) };
  let epoch = 0, pending: { armed: boolean; enabled: boolean; chat: string; ids: Set<string>; timer?: unknown } | undefined;
  const clear = () => { epoch++; if (pending?.timer !== undefined) timer.clear(pending.timer); pending = undefined; };
  return {
    clear,
    rendered(chat: string, id: string) {
      if (!pending?.armed || !pending.enabled || pending.chat !== chat) return;
      pending.ids.delete(id);
      if (!pending.ids.size) clear();
    },
    async change(enabled: boolean, chat: string, ids: string[]) {
      clear(); const current = epoch;
      if (!enabled) {
        // The typed display API has no acknowledgement for the legacy renderer.
        // Invalidation returning (or throwing) cannot prove a refresh is needed.
        try { options.invalidate?.(['*']); } catch { /* No unverified notice. */ }
        return;
      }
      const fallback = () => { if (current === epoch) { clear(); options.notify('새로고침하면 새 번역 엔진이 적용됩니다'); } };
      pending = { armed: false, enabled, chat, ids: new Set(ids) };
      if (ids.length) pending.timer = timer.set(fallback, RENDER_WAIT_MS);
      try { if (enabled) await options.prepare(chat); }
      catch { fallback(); return; }
      if (current !== epoch || !pending) return;
      if (pending.timer !== undefined) timer.clear(pending.timer);
      pending.armed = true;
      // Arm before invalidating: hosts may process the visible messages immediately.
      if (ids.length) pending.timer = timer.set(fallback, RENDER_WAIT_MS);
      try {
        if (!options.invalidate) { fallback(); return; }
        options.invalidate(['*']);
      } catch { fallback(); }
    },
  };
}
