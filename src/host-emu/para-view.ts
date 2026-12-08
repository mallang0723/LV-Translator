import type { MarinaraStorage } from './runtime';

export const PARA_NO_EXPAND = 'lv-tr-no-expand';
export const PARA_NO_EXPAND_LABEL = '번역만 (원문 펼치지 않음)';

/** The pinned original registers these two paragraph-only handlers on document.
 * Gate those handlers at the host boundary instead of stopping DOM events: links,
 * regex actions, host message clicks and the original's other controls still run.
 * Keep the same wrapper for removeEventListener, including original shutdown.
 */
export function paragraphViewAdapter(inner: MarinaraStorage, real: Document = document) {
  let enabled = false;
  let stopped = false;
  const wrappers = new Map<EventListener, EventListener>();
  const sync = () => {
    if (!enabled || stopped) return;
    for (const p of Array.from(real.querySelectorAll('.ptx-view .ptx-u[data-k].is-open'))) {
      p.classList.remove('is-open');
      p.setAttribute('aria-expanded', 'false');
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(real, { childList: true, subtree: true });
  const seen = <T extends { config?: unknown } | null>(result: T): T => {
    const r = result as { lvParaNoExpand?: unknown; config?: { paragraph?: { viewMode?: unknown } } } | null;
    enabled = r?.lvParaNoExpand === true && r.config?.paragraph?.viewMode !== 'both';
    sync();
    return result;
  };
  const doc = new Proxy(real, {
    get(target, prop) {
      if (prop === 'addEventListener' || prop === 'removeEventListener') {
        return (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
          if (!listener) return;
          const paragraphHandler = typeof listener === 'function' &&
            ((type === 'click' && listener.name === 'onViewClick') || (type === 'keydown' && listener.name === 'onViewKey'));
          if (paragraphHandler) {
            let wrapped = wrappers.get(listener);
            if (!wrapped && prop === 'addEventListener') {
              wrapped = function (this: Document, event) { if (!enabled || stopped) listener.call(this, event); };
              wrappers.set(listener, wrapped);
            }
            target[prop](type, wrapped ?? listener, options);
          } else target[prop](type, listener, options);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set: (target, prop, value) => Reflect.set(target, prop, value, target),
  });
  return {
    document: doc,
    storage: {
      get: async () => seen(await inner.get()),
      patch: async (p: Record<string, unknown>) => seen(await inner.patch(p)),
    } satisfies MarinaraStorage,
    stop() { stopped = true; observer.disconnect(); wrappers.clear(); },
  };
}
