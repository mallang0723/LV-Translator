import type { SpindleAPI, GenerationEndedPayloadDTO, MessageContentProcessorCtxDTO, MessageContentProcessorResultDTO } from 'lumiverse-spindle-types';
import { resolveConnection, type ConnectionHint } from '../connection';
import type { Settings, Completion } from '../core/engine';
import type { Request } from '../core/prompt';
import type { DisplayMode } from './display';
import { TranslationHost, type HostPort, type View } from './service';
import { type Message, RECORD_KEY } from './records';

export interface BindingOptions {
  readById?: HostPort['readById'];
  writeRecordKey?: HostPort['writeRecordKey'];
  userId?: string;
  publication?(message: Message, uid?: string): Promise<Record<string, unknown>>;
  /** Existing adapter's ordinary tail size; configurable by the trial settings. */
  tail?: number | ((uid?: string) => Promise<number>);
  connectionId?: string;
  paragraphConnectionId?: string;
  connection?(chatId: string, uid?: string): Promise<{ id?: string; hint?: ConnectionHint }>;
  hint?: ConnectionHint;
  notify(message: string): void;
}
/** Supported metadata merge + quiet generation; no invented capability or single-id API. */
export function spindlePort(api: Pick<SpindleAPI, 'chat' | 'generate' | 'connections' | 'host'>, options: BindingOptions): HostPort & { recent(chat: string, uid?: string): Promise<Message[]>; prepare(chat: string, uid?: string): Promise<Message[]>; reset(uid?: string): void; writeLegacy(chat: string, id: string, patch: Record<string, unknown>, uid?: string): Promise<void>; refreshPublication(chat: string, id: string, uid?: string): Promise<void> } {
  if (!/^\d+\.\d+\.\d+/.test(api.host?.lumiverseVersion ?? '')) options.notify('호스트 버전을 확인하지 못했습니다. 사용 가능한 기능으로 시도합니다.');
  const cache = new Map<string, Map<string, Message>>(), loads = new Map<string, Promise<void>>(), queues = new Map<string, Promise<void>>();
  const prepared = new Set<string>(), epochs = new Map<string, number>();
  const key = (chat: string, uid?: string) => JSON.stringify([uid ?? options.userId, chat]);
  const observe = (message: Message, uid?: string) => {
    const k = key(message.chatId, uid), rows = cache.get(k) ?? new Map();
    rows.set(message.id, structuredClone(message)); cache.set(k, rows);
  };
  const enqueue = async (chat: string, id: string, uid: string | undefined, write: () => Promise<void>) => {
    const k = JSON.stringify([uid ?? options.userId, chat, id]);
    const next = (queues.get(k) ?? Promise.resolve()).catch(() => {}).then(write);
    queues.set(k, next);
    try { await next; } finally { if (queues.get(k) === next) queues.delete(k); }
  };
  const port: HostPort = {
    observe,
    peek: (chat, id, uid) => cache.get(key(chat, uid))?.get(id) ?? null,
    forget: (chat, id, uid) => { cache.get(key(chat, uid))?.delete(id); },
    async readById(chat, id, uid) {
      if (options.readById) { const row = await options.readById(chat, id, uid); if (row) observe(row, uid); return row; }
      const k = key(chat, uid);
      if ((!prepared.has(k) && !cache.get(k)?.has(id)) || loads.has(k) || (id && !cache.get(k)?.has(id))) {
        let loading = loads.get(k);
        if (!loading) {
          const epoch = epochs.get(k);
          loading = (async () => {
            const tail = typeof options.tail === 'function' ? await options.tail(uid) : options.tail ?? 20;
            if (!Number.isSafeInteger(tail) || tail < 1) throw new Error('끝 메시지 조회 개수를 확인해 주세요.');
            const read = api.chat.getMessages.bind(api.chat) as (id: string, options: { tail: number }) => Promise<unknown[]>;
            const rows = await read(chat, { tail });
            if (epochs.get(k) !== epoch) return;
            if (!cache.has(k)) cache.set(k, new Map());
            for (const raw of rows.slice(-tail)) { const row = normalizeMessage(raw, chat); if (row && !cache.get(k)!.has(row.id)) observe(row, uid); }
            prepared.add(k);
          })();
          loads.set(k, loading);
        }
        try { await loading; } finally { if (loads.get(k) === loading) loads.delete(k); }
      }
      return port.peek!(chat, id, uid);
    },
    async writeRecordKey(chatId, messageId, recordKey, value, uid, expected) {
      if (options.writeRecordKey) return options.writeRecordKey(chatId, messageId, recordKey, value, uid, expected);
      await enqueue(chatId, messageId, uid, async () => {
        const current = port.peek!(chatId, messageId, uid);
        if (!current) throw new Error('저장할 메시지를 찾지 못했습니다.');
        if (expected) {
          const stamp = (m: Message) => JSON.stringify([m.content, m.swipes, m.swipeIndex, m.swipeDates,
            m.metadata[RECORD_KEY], m.metadata.st_translator, m.metadata.st_translator_tt]);
          if (stamp(current) !== stamp(expected)) throw new Error('이전 판정 뒤 원문이나 번역 기록이 바뀌어 저장하지 않았습니다.');
        }
        const beforePublication = JSON.stringify(current);
        let metadata: Record<string, unknown> = { ...current.metadata, [recordKey]: value };
        if (options.publication) metadata = await options.publication({ ...current, metadata }, uid);
        if (JSON.stringify(port.peek!(chatId, messageId, uid)) !== beforePublication) throw new Error('저장 중 메시지가 바뀌었습니다.');
        await api.chat.updateMessage(chatId, messageId, { metadata });
        observe({ ...(port.peek!(chatId, messageId, uid) ?? current), metadata }, uid);
      });
    },
    async writeSource(chat, id, expected, next, uid, signal) {
      let saved: Message | undefined;
      await enqueue(chat, id, uid, async () => {
        // A fresh supported read is required here; a renderer cache is insufficient.
        const tail = typeof options.tail === 'function' ? await options.tail(uid) : options.tail ?? 20;
        const read = api.chat.getMessages.bind(api.chat) as (chat: string, opts: { tail: number }) => Promise<unknown[]>;
        const rows = await read(chat, { tail });
        const fresh = rows.map(row => normalizeMessage(row, chat)).find(row => row?.id === id);
        const stamp = (m: Message) => JSON.stringify([m.content, m.swipes, m.swipeIndex, m.swipeDates, m.metadata[RECORD_KEY]]);
        if (!fresh || stamp(fresh) !== stamp(expected)) throw new Error('그 사이 메시지 내용이나 번역 기록이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
        const cached = port.peek!(chat, id, uid);
        if (cached && stamp(cached) !== stamp(expected)) throw new Error('그 사이 메시지 내용이 바뀌었습니다.');
        let metadata: Record<string, unknown> = { ...fresh.metadata, [RECORD_KEY]: next.metadata[RECORD_KEY] };
        if (options.publication) metadata = await options.publication({ ...next, metadata }, uid);
        if (signal?.aborted) throw new Error('저장을 취소했습니다.');
        const afterPublication = port.peek!(chat, id, uid);
        if (afterPublication && stamp(afterPublication) !== stamp(expected)) throw new Error('저장 중 메시지가 바뀌었습니다.');
        await api.chat.updateMessage(chat, id, { content: next.content, metadata,
          ...(next.swipes?.length ? { swipes: next.swipes, swipe_id: next.swipeIndex ?? 0 } : {}) });
        saved = { ...fresh, content: next.content, swipes: next.swipes, metadata };
        observe(saved, uid);
      });
      return saved!;
    },
    async complete(request: Request, signal?: AbortSignal, uid?: string, chatId?: string): Promise<Completion> {
      const selected = options.connection && chatId ? await options.connection(chatId, uid) : undefined;
      const connection = await resolveConnection(api, uid ?? options.userId, selected?.id ?? options.paragraphConnectionId ?? options.connectionId, selected?.hint ?? options.hint);
      if (connection.staleId) options.notify('설정에서 고른 연결을 찾지 못해 다른 연결을 사용합니다.');
      try {
        const raw = await api.generate.quiet({ type: 'quiet', messages: request.messages,
          ...(connection.id ? { connection_id: connection.id } : {}), parameters: { temperature: 0.3 }, userId: uid ?? options.userId, signal });
        if (typeof raw === 'string') return { text: raw };
        const reply = raw as { content?: unknown; finish_reason?: unknown; aborted?: boolean } | null;
        return { text: typeof reply?.content === 'string' ? reply.content : '', finishReason: reply?.finish_reason, aborted: reply?.aborted };
      } catch { throw new Error('번역 요청에 실패했습니다. 연결과 요청 한도를 확인해 주세요.'); }
    },
  };
  return Object.assign(port, {
    async refreshPublication(chat: string, id: string, uid?: string) {
      const publication = options.publication;
      if (!publication) return;
      await enqueue(chat, id, uid, async () => {
        const current = port.peek!(chat, id, uid); if (!current) return;
        const stamp = JSON.stringify(current);
        const metadata = await publication(current, uid);
        if (JSON.stringify(port.peek!(chat, id, uid)) !== stamp || JSON.stringify(metadata) === JSON.stringify(current.metadata)) return;
        await api.chat.updateMessage(chat, id, { metadata });
        observe({ ...current, metadata }, uid);
      });
    },
    async recent(chat: string, uid?: string) {
      const tail = typeof options.tail === 'function' ? await options.tail(uid) : options.tail ?? 20;
      if (!Number.isSafeInteger(tail) || tail < 1) throw new Error('끝 메시지 조회 개수를 확인해 주세요.');
      const read = api.chat.getMessages.bind(api.chat) as (chat: string, opts: { tail: number }) => Promise<unknown[]>;
      return (await read(chat, { tail })).slice(-tail).flatMap(raw => { const row = normalizeMessage(raw, chat); return row ? [row] : []; });
    },
    async prepare(chat: string, uid?: string) { await port.readById(chat, '', uid); return [...(cache.get(key(chat, uid))?.values() ?? [])]; },
    reset(uid?: string) {
      for (const k of new Set([...cache.keys(), ...loads.keys(), ...prepared])) if (JSON.parse(k)[0] === (uid ?? options.userId ?? null)) {
        epochs.set(k, (epochs.get(k) ?? 0) + 1); cache.delete(k); loads.delete(k); prepared.delete(k);
      }
    },
    async writeLegacy(chat: string, id: string, patch: Record<string, unknown>, uid?: string) {
      await enqueue(chat, id, uid, async () => {
        const current = port.peek!(chat, id, uid);
        const input = { ...patch };
        if (input.metadata && typeof input.metadata === 'object' && current?.metadata[RECORD_KEY]) {
          input.metadata = { ...input.metadata, [RECORD_KEY]: current.metadata[RECORD_KEY] };
        }
        await api.chat.updateMessage(chat, id, input);
        const latest = port.peek!(chat, id, uid);
        if (latest && input.metadata) observe({ ...latest, metadata: input.metadata as Record<string, unknown> }, uid);
      });
    },
  });
}
export function normalizeMessage(raw: unknown, chatId: string): Message | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, any>;
  if (typeof row.id !== 'string' || typeof row.content !== 'string' || (row.chat_id && row.chat_id !== chatId)) return null;
  return { id: row.id, chatId, content: row.content, role: row.role, hidden: row.extra?.hiddenFromUser === true || row.extra?.commandOnly === true, isUser: row.is_user === true || row.role === 'user',
    swipes: Array.isArray(row.swipes) && row.swipes.every((s: unknown) => typeof s === 'string') ? row.swipes : undefined,
    swipeIndex: Number.isInteger(row.swipe_id) ? row.swipe_id : 0,
    swipeDates: Array.isArray(row.swipe_dates) ? row.swipe_dates : undefined,
    metadata: row.metadata ?? row.extra?.spindle_metadata ?? {} };
}
export interface RuntimeOptions {
  registerProcessor?: boolean;
  prepare?(chatId: string, userId?: string): Promise<unknown>;
  settings(chatId: string, userId?: string): Promise<Settings>;
  requestSettings?(chatId: string, messageId: string, userId?: string): Promise<Settings>;
  enabled(chatId: string, userId?: string): Promise<boolean>;
  eligibleEvent?(event: GenerationEndedPayloadDTO, userId?: string): boolean;
  afterGeneration?(event: GenerationEndedPayloadDTO, userId?: string): void;
  automatic?(chatId: string, userId?: string): Promise<boolean>;
  mode(chatId: string, userId?: string): DisplayMode | Promise<DisplayMode>;
  /** Stage 3 attaches this state and its continuation action to the host message action area. */
  present(view: View): void;
  handledLimit?: number;
  notify(message: string): void;
}
export function renderProcessor(service: TranslationHost, options: RuntimeOptions) {
  return async (ctx: MessageContentProcessorCtxDTO): Promise<MessageContentProcessorResultDTO | void> => {
    // This processor also runs before DB writes. Never persist a translated display as source.
    if (ctx.origin !== 'render' || !ctx.messageId) return;
    if (!(await options.enabled(ctx.chatId, ctx.userId))) return;
    await options.prepare?.(ctx.chatId, ctx.userId);
    const settings = await options.settings(ctx.chatId, ctx.userId);
    try { await service.migrateForRender(ctx.chatId, ctx.messageId, settings, ctx.userId, () => options.enabled(ctx.chatId, ctx.userId)); }
    catch { options.notify('옛 번역 기록을 승계하지 못했습니다. 옛 기록은 보존했으며 다음 표시 때 다시 시도합니다.'); }
    if (!(await options.enabled(ctx.chatId, ctx.userId))) return;
    const view = service.cached(ctx.chatId, ctx.messageId, settings, await options.mode(ctx.chatId, ctx.userId), ctx.userId, ctx.content);
    if (!view) return;
    options.present(view);
    return { content: view.content };
  };
}
/** Renderer and lifecycle share identity checks; automatic work has its own user setting. */
export function attachRuntime(api: Pick<SpindleAPI, 'on' | 'registerMessageContentProcessor'>, service: TranslationHost, options: RuntimeOptions): (() => void) & { process(ctx: MessageContentProcessorCtxDTO): Promise<MessageContentProcessorResultDTO | void>; ended(event: GenerationEndedPayloadDTO, uid?: string): Promise<void>; cancelUser(uid?: string): void; catchUp(chat: string, id: string, source: string, uid?: string): Promise<void> } {
  if (options.handledLimit !== undefined && (!Number.isSafeInteger(options.handledLimit) || options.handledLimit < 1)) throw new Error('생성 중복 기억 개수를 확인해 주세요.');
  let disposed = false;
  const active = new Map<string, AbortController>();
  const handled = new Set<string>();
  const latest = new Map<string, string>();
  const stoppedChats = new Set<string>();
  const generationChats = new Map<string, string>();
  const chatKey = (chat: string, uid?: string) => JSON.stringify([uid, chat]);
  const caughtUp = new Map<string, string>();
  const offStart = api.on('GENERATION_STARTED', (event, uid) => {
    if (event.generationType === 'quiet' || event.generationType === 'impersonate') return;
    const chat = chatKey(event.chatId, uid);
    latest.set(chat, event.generationId); stoppedChats.delete(chat);
    for (const [key, abort] of active) if (generationChats.get(key) === chat) abort.abort();
  });
  const remember = (key: string) => {
    handled.add(key);
    while (handled.size > (options.handledLimit ?? 200)) handled.delete(handled.values().next().value!);
  };
  const processor = renderProcessor(service, options);
  const process = async (ctx: MessageContentProcessorCtxDTO) => { if (!disposed) return processor(ctx); };
  if (options.registerProcessor !== false) api.registerMessageContentProcessor(process);
  const end = async (event: GenerationEndedPayloadDTO, uid?: string) => {
    if (options.eligibleEvent && !options.eligibleEvent(event, uid)) return;
    if (disposed || !event.messageId || event.error || event.generationType === 'impersonate' || event.generationType === 'quiet') return;
    const key = JSON.stringify([uid, event.generationId]), chat = chatKey(event.chatId, uid);
    if (handled.has(key) || stoppedChats.has(chat) || (latest.has(chat) && latest.get(chat) !== event.generationId)) return;
    remember(key);
    const abort = new AbortController();
    active.set(key, abort); generationChats.set(key, chat);
    let collectAfter = false;
    try {
      if (!(await options.enabled(event.chatId, uid)) || (options.automatic && !(await options.automatic(event.chatId, uid))) || disposed) return;
      const settings = await (options.requestSettings ? options.requestSettings(event.chatId, event.messageId, uid) : options.settings(event.chatId, uid));
      if (disposed || abort.signal.aborted || (options.eligibleEvent && !options.eligibleEvent(event, uid))) return;
      if (service.snapshot(event.chatId, event.messageId, settings, await options.mode(event.chatId, uid), uid)?.cancelled) return;
      collectAfter = true;
      const view = await service.run(event.chatId, event.messageId, settings, await options.mode(event.chatId, uid), abort.signal, event.content, uid, false, true);
      if (!disposed) options.present(view);
    } catch { if (!disposed) options.notify('번역을 완료하지 못했습니다. 이어서 번역으로 다시 시도해 주세요.'); }
    finally {
      try {
        if (options.afterGeneration && collectAfter && await options.enabled(event.chatId, uid) &&
            (!options.automatic || await options.automatic(event.chatId, uid)) && !disposed && !abort.signal.aborted &&
            (!options.eligibleEvent || options.eligibleEvent(event, uid))) options.afterGeneration(event, uid);
      } catch { options.notify('NPC 자동 수집을 시작하지 못했습니다.'); }
      finally { active.delete(key); generationChats.delete(key); }
    }
  };
  const offEnd = api.on('GENERATION_ENDED', (event, uid) => { void end(event, uid); });
  const offStop = api.on('GENERATION_STOPPED', (event, uid) => { const key = JSON.stringify([uid, event.generationId]); remember(key); stoppedChats.add(chatKey(event.chatId, uid)); for (const [running, abort] of active) if (generationChats.get(running) === chatKey(event.chatId, uid)) abort.abort(); });
  const offMessages = ['MESSAGE_EDITED', 'MESSAGE_SWIPED', 'SWIPE_EDITED', 'MESSAGE_SENT', 'MESSAGE_DELETED'].map(name =>
    api.on(name as never, (async (event: any, uid?: string) => {
      if (disposed || !(await options.enabled(event.chatId, uid))) return;
      const row = normalizeMessage({ ...event.message, id: event.message?.id ?? event.messageId }, event.chatId);
      if (name !== 'MESSAGE_DELETED' && row) {
        service.observe(row, uid);
        if (event.action === 'deleted') void service.prune(row.chatId, row.id, uid).catch(() => options.notify('삭제된 스와이프 기록을 정리하지 못했습니다.'));
      }
      else if (event.chatId && event.messageId) service.forget(event.chatId, event.messageId, uid);
    }) as never));
  return Object.assign(() => { offMessages.forEach(off => off()); disposed = true; offStart(); offEnd(); offStop(); for (const abort of active.values()) abort.abort(); active.clear(); handled.clear(); }, {
    process,
    ended: end,
    cancelUser: (uid?: string) => { for (const [key, abort] of active) if (JSON.parse(key)[0] === (uid ?? null)) abort.abort(); },
    async catchUp(chat: string, id: string, source: string, uid?: string) {
      const scope = chatKey(chat, uid), key = JSON.stringify([uid, chat, id]);
      if (disposed || stoppedChats.has(scope) || caughtUp.get(key) === source || generationChats.size && [...generationChats.values()].includes(scope)) return;
      if (!(await options.enabled(chat, uid)) || (options.automatic && !(await options.automatic(chat, uid)))) return;
      const settings = await (options.requestSettings ? options.requestSettings(chat, id, uid) : options.settings(chat, uid)), mode = await options.mode(chat, uid);
      const view = service.snapshot(chat, id, settings, mode, uid);
      // Opening recovery waits for render migration; preserved records require a click.
      if (service.awaitingLegacy(chat, id, uid)) return;
      if (view?.cancelled || view?.translating || view?.assessment.complete || view?.original) return;
      caughtUp.set(key, source);
      const abort = new AbortController(); active.set(key, abort); generationChats.set(key, scope);
      try { options.present(await service.run(chat, id, settings, mode, abort.signal, source, uid, false, true)); }
      catch { options.notify('번역을 완료하지 못했습니다. 이어서 번역으로 다시 시도해 주세요.'); }
      finally { active.delete(key); generationChats.delete(key); }
    },
  });
}
