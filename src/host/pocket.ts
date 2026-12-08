import { hashText } from '../adapter/keys';
import type { View } from './service';

const ANCHOR = '[data-pocket-inline-anchor]';
const COPY = '.pk-notif-text, .pocket-inline-chat-bubble, .pocket-inline-transcript-bubble, .pocket-phone-notification-copy, .pocket-phone-bubble';
const ORIGINAL = 'data-lv-card-original';
const WRITTEN = 'data-lv-card-written';
interface Card { anchor: HTMLElement; root: ShadowRoot; nodes: HTMLElement[]; texts: string[] }
/** Built-in Pocket profile. Only leaf copy nodes; voice controls stay intact. */
export function collectPocket(root: ParentNode): { cards: Card[]; roots: ShadowRoot[]; unknown: boolean } {
  const cards: Card[] = [], roots: ShadowRoot[] = [];
  let unknown = false;
  for (const anchor of Array.from(root.querySelectorAll<HTMLElement>(ANCHOR))) {
    if (anchor.hidden || anchor.closest('[hidden]')) continue;
    const islands = Array.from(anchor.querySelectorAll<HTMLElement>('pocket-inline-ui'));
    for (const island of islands) {
      const shadow = island.shadowRoot;
      if (!shadow) continue;
      roots.push(shadow);
      const candidates = [...Array.from(shadow.querySelectorAll<HTMLElement>(COPY)),
        ...Array.from(shadow.querySelectorAll<HTMLElement>('.pk-voice-transcript')).flatMap(n => Array.from(n.querySelectorAll<HTMLElement>('p')))];
      // Pocket's text notification is itself a button. Its named copy span is
      // still content; never replace the button or its accessibility attributes.
      const nodes = [...new Set(candidates)].filter(n => n.tagName !== 'BUTTON' && n.children.length === 0 && !!n.textContent?.trim());
      if (!nodes.length) {
        // Known call cards contain fixed UI only, so they intentionally have no copy.
        if (!shadow.querySelector('.pk-standby-sub, .pocket-phone-call-status')) unknown = true;
        continue;
      }
      const texts = nodes.map(n => {
        const current = n.textContent ?? '', written = n.getAttribute(WRITTEN);
        return written !== null && current === written ? n.getAttribute(ORIGINAL) ?? current : current;
      });
      cards.push({ anchor, root: shadow, nodes, texts });
    }
  }
  return { cards, roots, unknown };
}
interface Options {
  document: Document;
  enabled(): boolean;
  chat(): string | null;
  messageId(anchor: HTMLElement): string | null;
  view(id: string): View | undefined;
  generating(id: string): boolean;
  request(chat: string, id: string, source: string, cards: string[][]): Promise<void>;
  changed(): void;
  diagnostic(text: string): void;
}
/** Light DOM observation survives complete island replacement. Shadow observers only
 * cover delayed copy and transcript updates; scans never initiate new model work. */
export function startPocketCards(options: Options) {
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
  const shadows = new Map<ShadowRoot, MutationObserver>();
  const missing = new Map<string, number>();
  const running = new Map<string, Promise<void>>();
  // Explicit action/automatic completion authorizes late-mounted cards for that source.
  const intents = new Map<string, { chat: string; source: string; attempted: Set<string>; anchors?: Set<string> }>();
  let queued = false;
  const schedule = () => {
    if (stopped) return;
    if (!queued) {
      queued = true;
      queueMicrotask(() => { queued = false; scan(); });
    }
    if (!intents.size) return;
    if (timer !== undefined) clearTimeout(timer);
    // Only new authorized requests wait for the mount burst to settle. Cached
    // translations are restored in the microtask above without a model request.
    timer = setTimeout(() => { timer = undefined; void drain(); }, 120);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(options.document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-pocket-inline-anchor'] });
  const grouped = () => {
    const found = collectPocket(options.document), groups = new Map<string, Card[]>();
    for (const card of found.cards) {
      const id = options.messageId(card.anchor);
      if (id) { const list = groups.get(id) ?? []; list.push(card); groups.set(id, list); }
    }
    return { ...found, groups };
  };
  function scan() {
    if (stopped) return;
    if (!options.enabled() || !options.chat()) { intents.clear(); missing.clear(); options.diagnostic(''); return; }
    const found = grouped();
    for (const [root, watcher] of shadows) if (!found.roots.includes(root)) { watcher.disconnect(); shadows.delete(root); }
    for (const root of found.roots) if (!shadows.has(root)) {
      const watcher = new MutationObserver(schedule); shadows.set(root, watcher);
      watcher.observe(root, { childList: true, subtree: true, characterData: true });
    }
    const next = new Map<string, number>();
    for (const [id, cards] of found.groups) {
      if (options.generating(id)) continue;
      const view = options.view(id);
      if (!view) continue;
      const intent = intents.get(id);
      if (intent && (intent.chat !== options.chat() || intent.source !== view.source || view.original || view.cancelled || !view.attempted)) intents.delete(id);
      let count = 0;
      for (const card of cards) for (let i = 0; i < card.nodes.length; i++) {
        const node = card.nodes[i]!, source = card.texts[i]!, translated = view.cards?.[hashText(source)];
        if (translated === undefined) count++;
        const text = view.original ? source : translated ?? source;
        if (node.textContent === text) continue;
        node.setAttribute(ORIGINAL, source); node.setAttribute(WRITTEN, text);
        node.textContent = text;
      }
      next.set(id, count);
    }
    // Discard our textContent records, preventing a self-observation loop.
    for (const watcher of shadows.values()) watcher.takeRecords();
    options.diagnostic(found.unknown ? 'Pocket 카드 구조를 인식하지 못했습니다.' : '');
    const changed = JSON.stringify([...missing]) !== JSON.stringify([...next]);
    missing.clear(); for (const [id, count] of next) missing.set(id, count);
    if (changed) options.changed();
  }
  async function drain() {
    if (stopped || !options.enabled()) return;
    const { groups } = grouped();
    const work: Promise<void>[] = [];
    for (const [id, intent] of intents) {
      if (running.has(id)) { work.push(running.get(id)!); continue; }
      const view = options.view(id);
      if (!view || view.cancelled || view.original || view.source !== intent.source || options.chat() !== intent.chat) { intents.delete(id); continue; }
      if (options.generating(id) || view.translating) continue;
      const available = groups.get(id) ?? [];
      if (!intent.anchors && available.length) {
        intent.anchors = new Set(Array.from(options.document.querySelectorAll<HTMLElement>(ANCHOR))
          .filter(a => !a.hidden && !a.closest('[hidden]') && options.messageId(a) === id)
          .map(a => a.getAttribute('data-pocket-inline-anchor') ?? ''));
      }
      const batches = available.filter(card => {
        const key = card.anchor.getAttribute('data-pocket-inline-anchor') ?? '';
        if (intent.attempted.has(key)) return false;
        intent.attempted.add(key);
        return card.texts.some(text => view.cards?.[hashText(text)] === undefined);
      }).map(card => card.texts);
      if (intent.anchors && [...intent.anchors].every(key => intent.attempted.has(key))) intents.delete(id);
      if (!batches.length) continue;
      const task = options.request(intent.chat, id, intent.source, batches).catch(() => {
        // Keep missing copy visible and retryable; never spin on failed requests.
      }).finally(() => { running.delete(id); scan(); });
      running.set(id, task); work.push(task);
    }
    await Promise.all(work);
  }
  async function run(id: string) {
      if (stopped || !options.enabled() || options.generating(id)) return;
      const view = options.view(id), chat = options.chat();
      if (!view || !chat || view.cancelled || view.original) return;
      if (!running.has(id)) intents.set(id, { chat, source: view.source, attempted: new Set() });
      scan();
      await new Promise(resolve => setTimeout(resolve, 120));
      await drain();
  }
  return {
    scan, run, cancel(id: string) { intents.delete(id); },
    async afterView(previous: View | undefined, next: View, automatic: boolean, snapshot = false) {
      if (automatic && !next.cancelled && !snapshot && previous?.translating && !previous.cardTranslating && !next.translating && !next.original) await run(next.messageId);
    },
    decorate(id: string, view: View): View {
      const count = options.enabled() && !options.generating(id) ? missing.get(id) ?? 0 : 0;
      if (!count || !view.attempted || view.original) return view;
      return { ...view, status: `${view.assessment.complete ? '' : view.status + ' · '}카드 ${count}개 문장 미번역`,
        assessment: { ...view.assessment, complete: false, missing: view.assessment.missing + count },
        actions: [{ id: 'continue', label: '이어서 번역' }] };
    },
    reset() { intents.clear(); missing.clear(); for (const watcher of shadows.values()) watcher.disconnect(); shadows.clear(); },
    stop() { stopped = true; if (timer !== undefined) clearTimeout(timer); observer.disconnect(); for (const watcher of shadows.values()) watcher.disconnect(); shadows.clear(); intents.clear(); },
  };
}
