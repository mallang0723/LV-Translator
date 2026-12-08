import { translate, settingsSignature, reusable, savedPlan, safeTranslation, type RecordV1, type Settings, type Completion } from '../core/engine';
import { planSource } from '../core/units';
import type { Request } from '../core/prompt';
import { compose, type DisplayMode, type Display } from './display';
import { identify, sameIdentity, readRecord, upsertRecord, recordsFrom, stillExists, RECORD_KEY, type Message, type Records } from './records';
import { translateCard, type CardDictionary } from './card-translation';
import { rewriteSource } from './source-edit';
import { newRecord } from '../core/engine';
import { legacyMissing, hasLegacy, migrateLegacy, migrationStamp, type MigrationResult } from './migration';

export interface HostPort {
  /** Logical lookup, backed by a bounded tail cache on Spindle. */
  readById(chatId: string, messageId: string, userId?: string): Promise<Message | null>;
  peek?(chatId: string, messageId: string, userId?: string): Message | null;
  observe?(message: Message, userId?: string): void;
  forget?(chatId: string, messageId: string, userId?: string): void;
  writeRecordKey(chatId: string, messageId: string, key: typeof RECORD_KEY, value: Records, userId?: string, expected?: Message): Promise<void>;
  writeSource?(chat: string, id: string, expected: Message, next: Message, uid?: string, signal?: AbortSignal): Promise<Message>;
  complete(request: Request, signal?: AbortSignal, userId?: string, chatId?: string): Promise<Completion>;
}
export interface View extends Display { messageId: string; chatId: string; source: string; userId?: string; rendered?: boolean; attempted?: boolean; translating?: boolean; original?: boolean; revision?: string; cards?: CardDictionary; cardTranslating?: boolean; cancelled?: boolean; legacyPreserved?: boolean; failureReasons?: string[] }
export interface Editor { token: string; rows: Array<{ id: string; source: string; text: string; edited: boolean; readOnly?: boolean; reason?: string; previewed?: boolean }> }
const keyFor = (chat: string, id: string, uid?: string) => JSON.stringify([uid, chat, id]);
export class TranslationHost {
  private cancelled = new Map<string, string>();
  private controllers = new Map<string, Set<AbortController>>();
  private actions = new Set<string>();
  private jobs = new Map<string, Promise<View>>();
  private cardJobs = new Map<string, Promise<View>>();
  private cache = new Map<string, Message>();
  private renders = new Map<string, { stamp: string; view: View }>();
  private migrations = new Map<string, Promise<void>>();
  private migrationChecks = new Map<string, { stamp: string; result: MigrationResult }>();
  constructor(private readonly port: HostPort, private readonly present?: (view: View) => void) {}
  observe(message: Message, uid?: string) {
    this.cache.set(keyFor(message.chatId, message.id, uid), structuredClone(message));
    this.port.observe?.(message, uid);
  }
  forget(chat: string, id: string, uid?: string) {
    this.migrationChecks.delete(keyFor(chat, id, uid));
    this.renders.delete(keyFor(chat, id, uid));
    this.cache.delete(keyFor(chat, id, uid)); this.port.forget?.(chat, id, uid);
  }
  async prune(chat: string, id: string, uid?: string): Promise<void> {
    const message = this.current(chat, id, uid);
    if (!message) return;
    const records = recordsFrom(message);
    const entries = records.entries.filter(e => stillExists(message, e.identity, e.record.source));
    if (entries.length === records.entries.length) return;
    const value = { ...records, entries };
    await this.port.writeRecordKey(chat, id, RECORD_KEY, value, uid);
    const current = this.current(chat, id, uid);
    if (current) this.observe({ ...current, metadata: { ...current.metadata, [RECORD_KEY]: value } }, uid);
  }
  private current(chat: string, id: string, uid?: string) {
    return this.port.peek ? this.port.peek(chat, id, uid) : this.cache.get(keyFor(chat, id, uid));
  }
  awaitingLegacy(chat: string, id: string, uid?: string): boolean {
    const message = this.current(chat, id, uid), identity = message && identify(message);
    return !!message && hasLegacy(message) && (!identity || !readRecord(message, identity));
  }
  /** Enabled render or explicit bulk action; reuses the bounded message cache. */
  async migrateForRender(chat: string, id: string, settings: Settings, uid?: string, enabled: () => Promise<boolean> = async () => true, includeUser = false): Promise<void> {
    const key = keyFor(chat, id, uid);
    const pending = this.migrations.get(key); if (pending) return pending;
    if (this.jobs.has(key) || this.cardJobs.has(key) || this.actions.has(key)) return;
    const task = Promise.resolve().then(async () => {
      const message = this.current(chat, id, uid); if (!message || message.isUser && !includeUser) return;
      const stamp = migrationStamp(message, settings);
      if (this.migrationChecks.get(key)?.stamp === stamp) return;
      const identity = identify(message); if (!identity) return;
      // Already-existing records need no new write, including records of an older schema.
      let records;
      try { records = recordsFrom(message); } catch { return; }
      const mark = records.migrations?.find(m => sameIdentity(m.identity, identity) && m.stamp === stamp);
      // v15 can leave pending dialogue after supplementing other formatting,
      // with a 'migrated' receipt. Recheck existing records, never clear receipts.
      if (mark && !(['partial', 'migrated'].includes(mark.kind) && readRecord(message, identity))) { this.migrationChecks.set(key, { stamp, result: mark }); return; }
      const result = migrateLegacy(message, settings);
      if (result.kind === 'none' || result.kind === 'conflict' || result.kind === 'existing' || (result.kind === 'migrated' && !result.supplemented)) { this.migrationChecks.set(key, { stamp, result }); return; }
      const recordsStamp = JSON.stringify(message.metadata[RECORD_KEY]);
      if (!(await enabled())) return;
      const current = this.current(chat, id, uid);
      if (!current || migrationStamp(current, settings) !== stamp ||
        JSON.stringify(current.metadata[RECORD_KEY]) !== recordsStamp) return;
      const value = result.supplemented ? recordsFrom(current) : result.record ? upsertRecord(current, identity, result.record) : recordsFrom(current);
      if (result.supplemented && result.record) {
        const entry = value.entries.find(e => sameIdentity(e.identity, identity) && e.record.source === current.content);
        if (!entry) return;
        entry.record = result.record;
      }
      value.migrations = [...(value.migrations ?? []).filter(m => stillExists(current, m.identity) && !sameIdentity(m.identity, identity)),
        { identity, stamp, kind: result.kind, reasons: result.reasons }];
      await this.port.writeRecordKey(chat, id, RECORD_KEY, value, uid, structuredClone(current));
      const latest = this.current(chat, id, uid);
      if (latest) this.observe({ ...latest, metadata: { ...latest.metadata, [RECORD_KEY]: value } }, uid);
      this.migrationChecks.set(key, { stamp, result });
    });
    this.migrations.set(key, task);
    try { await task; } finally { if (this.migrations.get(key) === task) this.migrations.delete(key); }
  }
  private async message(chatId: string, messageId: string, uid?: string): Promise<Message> {
    const message = await this.port.readById(chatId, messageId, uid);
    if (!message || message.id !== messageId || message.chatId !== chatId) throw new Error('메시지를 찾지 못했습니다. 설정의 끝 메시지 조회 개수를 늘려 주세요.');
    this.observe(message, uid);
    return message;
  }
  private controller(key: string, parent?: AbortSignal) {
    const abort = new AbortController(), set = this.controllers.get(key) ?? new Set<AbortController>();
    set.add(abort); this.controllers.set(key, set);
    const stop = () => abort.abort();
    if (parent?.aborted) stop(); else parent?.addEventListener('abort', stop, { once: true });
    return { signal: abort.signal, release: () => { parent?.removeEventListener('abort', stop); set.delete(abort); if (!set.size) this.controllers.delete(key); } };
  }
  async cancel(chat: string, id: string, settings: Settings, mode: DisplayMode = 'translation', uid?: string): Promise<View> {
    const key = keyFor(chat, id, uid);
    await this.migrations.get(key);
    const current = this.current(chat, id, uid);
    if (current) this.cancelled.set(key, JSON.stringify([identify(current), current.content]));
    for (const abort of this.controllers.get(key) ?? []) abort.abort();
    await Promise.allSettled([this.jobs.get(key), this.cardJobs.get(key)]);
    const message = await this.message(chat, id, uid), identity = identify(message);
    if (!identity) throw new Error('현재 스와이프를 찾지 못했습니다.');
    const records = upsertRecord(message, identity, readRecord(message, identity) ?? newRecord(planSource(message.content, settings.rules), settingsSignature(settings))), entry = records.entries.find(e => sameIdentity(e.identity, identity));
    if (entry) { entry.cancelled = true; await this.port.writeRecordKey(chat, id, RECORD_KEY, records, uid);
      this.observe({ ...message, metadata: { ...message.metadata, [RECORD_KEY]: records } }, uid); }
    const view = { ...this.view(this.current(chat, id, uid)!, settings, mode, uid), translating: false, cardTranslating: false, cancelled: true };
    this.present?.(view); return view;
  }
  private view(message: Message, settings: Settings, mode: DisplayMode, uid?: string, renderContent?: string): View {
    const identity = identify(message);
    const plan = planSource(message.content, settings.rules);
    const record = identity ? readRecord(message, identity) : undefined;
    const original = !!identity && recordsFrom(message).entries.find(e => sameIdentity(e.identity, identity))?.view === 'original';
    const cards = identity ? recordsFrom(message).entries.find(e => sameIdentity(e.identity, identity) && e.record.source === message.content)?.cards : undefined;
    const display = compose(plan, record, mode, settingsSignature(settings), renderContent);
    const failureReasons = [...new Set(display.assessment.pendingIds.map(id => {
      const outcome = record?.outcomes[id];
      if (outcome?.state === 'failed' || outcome?.state === 'pending') return outcome.error ?? 'incomplete';
      return outcome?.state === 'translated' && outcome.refreshPending ? 'retained' : 'incomplete';
    }))];
    const missed = legacyMissing(message, settings, display.assessment.pendingIds.filter(id => record?.outcomes[id]?.state !== 'translated'));
    if (missed && record) display.status = `${missed}개 문단은 옛 번역을 이어받지 못함${display.assessment.missing > missed ? ` · ${display.assessment.missing - missed}개 문단 미번역` : ''}`;
    const legacyPreserved = !record && this.migrationChecks.get(keyFor(message.chatId, message.id, uid))?.result.kind === 'preserved';
    return { chatId: message.chatId, messageId: message.id, source: message.content, rendered: renderContent !== undefined,
      cancelled: this.cancelled.get(keyFor(message.chatId, message.id, uid)) === JSON.stringify([identity, message.content]) || !!identity && recordsFrom(message).entries.some(e => sameIdentity(e.identity, identity) && e.cancelled),
      attempted: !!record, translating: this.jobs.has(keyFor(message.chatId, message.id, uid)) || this.cardJobs.has(keyFor(message.chatId, message.id, uid)),
      cardTranslating: this.cardJobs.has(keyFor(message.chatId, message.id, uid)), cards,
      ...(uid ? { userId: uid } : {}), ...display, original, revision: JSON.stringify([identity, record?.outcomes, mode, original, cards]),
      ...(failureReasons.length ? { failureReasons } : {}),
      ...(original ? { content: renderContent ?? message.content } : {}),
      ...(legacyPreserved ? { legacyPreserved: true, status: '이전 번역 있음(옛 형식) · 새로 번역을 눌러 주세요.' } : {}) };
  }
  cached(chatId: string, messageId: string, settings: Settings, mode: DisplayMode = 'translation', uid?: string, renderContent?: string): View | undefined {
    const message = this.current(chatId, messageId, uid);
    if (!message) return;
    const view = this.view(message, settings, mode, uid, renderContent);
    if (renderContent !== undefined) this.renders.set(keyFor(chatId, messageId, uid), {
      stamp: this.renderStamp(message, settings, mode), view: structuredClone(view),
    });
    return view;
  }
  private renderStamp(message: Message, settings: Settings, mode: DisplayMode): string {
    return JSON.stringify([identify(message), message.content, message.metadata[RECORD_KEY], settingsSignature(settings), mode]);
  }
  /** Replay only an actual processor result for the identical source, record and display settings. */
  snapshot(chat: string, id: string, settings: Settings, mode: DisplayMode = 'translation', uid?: string): View | undefined {
    const message = this.current(chat, id, uid), receipt = this.renders.get(keyFor(chat, id, uid));
    if (message && receipt?.stamp === this.renderStamp(message, settings, mode)) {
      return { ...structuredClone(receipt.view), translating: this.jobs.has(keyFor(chat, id, uid)) || this.cardJobs.has(keyFor(chat, id, uid)),
        cardTranslating: this.cardJobs.has(keyFor(chat, id, uid)) };
    }
    return this.cached(chat, id, settings, mode, uid);
  }
  async read(chatId: string, messageId: string, settings: Settings, mode: DisplayMode = 'translation', uid?: string): Promise<View> {
    return this.view(await this.message(chatId, messageId, uid), settings, mode, uid);
  }
  run(chatId: string, messageId: string, settings: Settings, mode: DisplayMode = 'translation', signal?: AbortSignal, expectedSource?: string, uid?: string, retranslate = false, automatic = false, includeUser = false): Promise<View> {
    const key = keyFor(chatId, messageId, uid);
    if (!automatic) this.cancelled.delete(key);
    const control = this.controller(key, signal); signal = control.signal;
    const prior = this.jobs.get(key);
    const next = Promise.all([this.migrations.get(key), prior?.catch(() => undefined), this.cardJobs.get(key)?.catch(() => undefined)]).then(async () => {
      const message = await this.message(chatId, messageId, uid), identity = identify(message);
      if (automatic && this.view(message, settings, mode, uid).cancelled) return { ...this.view(message, settings, mode, uid), translating: false };
      if (message.isUser && settings.direction !== 'outgoing' && !includeUser) throw new Error('시험용 응답 번역은 AI 메시지만 처리합니다.');
      // F15 was rejected: delayed generation events still must not translate a different swipe.
      if (expectedSource !== undefined && message.content !== expectedSource) throw new Error('생성된 원문이 바뀌어 자동 번역을 시작하지 않았습니다.');
      if (!identity) throw new Error('현재 스와이프를 찾지 못했습니다.');
      this.present?.({ ...this.view(message, settings, mode, uid), attempted: true, translating: true });
      try { await translate(message.content, settings, {
        complete: (request, abort) => this.port.complete(request, abort, uid, chatId), signal, retranslate,
        onProgress: async record => {
          if (signal?.aborted) return;
          const latest = this.current(chatId, messageId, uid);
          if (!latest) throw new Error('메시지가 바뀌어 저장하지 않았습니다.');
          const value = upsertRecord(latest, identity, record);
          await this.port.writeRecordKey(chatId, messageId, RECORD_KEY, value, uid);
          // Only the new namespace changes; events may have updated unrelated metadata during the write.
          const current = this.current(chatId, messageId, uid);
          if (current) this.observe({ ...current, metadata: { ...current.metadata, [RECORD_KEY]: value } }, uid);
        },
      }, readRecord(message, identity)); }
      finally {
        const latest = this.current(chatId, messageId, uid);
        if (latest) this.present?.({ ...this.view(latest, settings, mode, uid), translating: false });
      }
      const latest = this.current(chatId, messageId, uid);
      if (!latest) throw new Error('메시지를 찾지 못했습니다.');
      return { ...this.view(latest, settings, mode, uid), translating: false };
    });
    this.jobs.set(key, next);
    void next.finally(() => { control.release(); if (this.jobs.get(key) === next) this.jobs.delete(key); }).catch(() => undefined);
    return next;
  }
  continue(chatId: string, messageId: string, settings: Settings, mode: DisplayMode = 'translation', signal?: AbortSignal, uid?: string): Promise<View> {
    return this.run(chatId, messageId, settings, mode, signal, undefined, uid);
  }
  runCards(chat: string, id: string, source: string, cards: string[][], settings: Settings, mode: DisplayMode,
    allowed: () => Promise<boolean>, uid?: string, signal?: AbortSignal): Promise<View> {
    const key = keyFor(chat, id, uid), prior = this.cardJobs.get(key), body = this.jobs.get(key);
    const control = this.controller(key, signal);
    const task = Promise.all([this.migrations.get(key), prior?.catch(() => undefined), body?.catch(() => undefined)]).then(async () => {
      const message = await this.message(chat, id, uid), identity = identify(message);
      if (!identity || message.content !== source || !(await allowed())) throw new Error('카드 번역 조건이 바뀌었습니다.');
      const valid = async () => {
        if (control.signal.aborted || !(await allowed())) return false;
        const current = this.current(chat, id, uid), active = current && identify(current);
        return !!current && !!active && sameIdentity(identity, active) && current.content === source &&
          !recordsFrom(current).entries.some(e => sameIdentity(e.identity, identity) && (e.view || e.cancelled));
      };
      this.present?.({ ...this.view(message, settings, mode, uid), translating: true, cardTranslating: true });
      for (const texts of cards) {
        if (!(await valid())) break;
        const current = this.current(chat, id, uid)!;
        const saved = recordsFrom(current).entries.find(e => sameIdentity(e.identity, identity))?.cards ?? {};
        const dictionary = await translateCard(texts, saved, settings, async (request, signal) => {
          if (!(await valid())) throw new Error('카드 번역 조건이 바뀌었습니다.');
          return this.port.complete(request, signal, uid, chat);
        }, control.signal);
        if (!(await valid())) break;
        const latest = this.current(chat, id, uid)!;
        const record = readRecord(latest, identity) ?? newRecord(planSource(source, settings.rules), settingsSignature(settings));
        const records = upsertRecord(latest, identity, record);
        records.entries.find(e => sameIdentity(e.identity, identity))!.cards = dictionary;
        await this.port.writeRecordKey(chat, id, RECORD_KEY, records, uid);
        const fresh = this.current(chat, id, uid);
        if (fresh) this.observe({ ...fresh, metadata: { ...fresh.metadata, [RECORD_KEY]: records } }, uid);
      }
      return { ...this.view(this.current(chat, id, uid)!, settings, mode, uid), translating: false, cardTranslating: false };
    });
    this.cardJobs.set(key, task);
    void task.finally(() => {
      control.release();
      if (this.cardJobs.get(key) === task) this.cardJobs.delete(key);
      const latest = this.current(chat, id, uid);
      if (latest) this.present?.(this.view(latest, settings, mode, uid));
    }).catch(() => {});
    return task;
  }
  // Ordinary actions and the record editor share the same source identity.
  async action(chat: string, id: string, action: 'primary' | 'continue' | 'retranslate' | 'clear', settings: Settings, mode: DisplayMode = 'translation', uid?: string): Promise<View> {
    const key = keyFor(chat, id, uid);
    await this.migrations.get(key);
    if (this.jobs.has(key) || this.cardJobs.has(key) || this.actions.has(key)) throw new Error('번역 중…');
    this.actions.add(key);
    try {
      const message = await this.message(chat, id, uid), identity = identify(message);
      if (this.jobs.has(key)) throw new Error('번역 중…');
      if (!identity || !this.manageable(message)) throw new Error('번역 기록이 있는 사용자 메시지 또는 AI 메시지를 선택해 주세요.');
      const view = this.view(message, settings, mode, uid), records = recordsFrom(message);
      const record = readRecord(message, identity);
      if (action === 'clear') records.entries = records.entries.filter(e => e.record.source !== record?.source || !sameIdentity(e.identity, identity));
      else if (action === 'primary' && record) {
        const entry = records.entries.find(e => sameIdentity(e.identity, identity));
        if (entry) entry.view = view.original ? undefined : view.assessment.complete ? 'original' : undefined;
      }
      if (action === 'clear' || (action === 'primary' && record)) {
        await this.port.writeRecordKey(chat, id, RECORD_KEY, records, uid);
        const latest = this.current(chat, id, uid);
        if (latest) this.observe({ ...latest, metadata: { ...latest.metadata, [RECORD_KEY]: records } }, uid);
        if (action === 'clear' || view.assessment.complete) return this.view(this.current(chat, id, uid)!, settings, mode, uid);
      }
      this.cancelled.delete(key);
      return await this.run(chat, id, settings, mode, undefined, message.content, uid, action === 'retranslate', false, !!message.isUser && !!record);
    } finally { this.actions.delete(key); }
  }
  private manageable(message: Message): boolean {
    const identity = identify(message);
    return !message.isUser || !!identity && !!readRecord(message, identity);
  }
  private editor(message: Message, settings: Settings, draft?: RecordV1): Editor {
    const identity = identify(message);
    const record = draft ?? (identity ? readRecord(message, identity) : undefined);
    const plan = savedPlan(planSource(message.content, settings.rules), record), saved = reusable(plan, record);
    return { token: JSON.stringify([identity, message.content, message.swipeIndex ?? 0]), rows: plan.units.filter(u => u.reason !== 'whitespace').map(u => {
      const o = saved.outcomes[u.id];
      return { id: u.id, source: u.source, readOnly: u.kind === 'original', reason: u.reason, text: o?.state === 'translated' ? o.text : '', edited: o?.state === 'translated' && o.edited === true };
    }) };
  }
  async compare(chat: string, id: string, settings: Settings, uid?: string): Promise<Editor> {
    const message = await this.message(chat, id, uid);
    if (!this.manageable(message)) throw new Error('번역 기록이 있는 사용자 메시지 또는 AI 메시지를 선택해 주세요.');
    return this.editor(message, settings);
  }
  async preview(chat: string, id: string, token: string, ids: string[], settings: Settings, uid?: string, signal?: AbortSignal): Promise<Editor> {
    const message = await this.message(chat, id, uid), editor = this.editor(message, settings);
    if (!this.manageable(message) || token !== editor.token || ids.some(id => !editor.rows.some(r => r.id === id && !r.readOnly))) throw new Error('그 사이 메시지 내용이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
    const result = await translate(message.content, settings, { retranslate: true, onlyIds: ids, signal,
      complete: (request, signal) => this.port.complete(request, signal, uid, chat),
    }, readRecord(message, identify(message)!));
    const latest = this.current(chat, id, uid);
    if (!latest || this.editor(latest, settings).token !== token) throw new Error('그 사이 메시지 내용이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
    const preview = this.editor(message, settings, result.record);
    for (const row of preview.rows) {
      const outcome = result.record.outcomes[row.id];
      row.previewed = ids.includes(row.id) && outcome?.state === 'translated' && !outcome.refreshPending;
    }
    return preview;
  }
  async edit(chat: string, id: string, token: string, edits: Record<string, string>, settings: Settings, mode: DisplayMode, uid?: string, options: { ai?: Record<string, string>; syncSource?: boolean; signal?: AbortSignal } = {}): Promise<View> {
    const key = keyFor(chat, id, uid);
    await this.migrations.get(key);
    if (this.actions.has(key)) throw new Error('저장 또는 번역 중…');
    this.actions.add(key);
    try { return await this.editUnlocked(chat, id, token, edits, settings, mode, uid, options); }
    finally { this.actions.delete(key); }
  }
  private async editUnlocked(chat: string, id: string, token: string, edits: Record<string, string>, settings: Settings, mode: DisplayMode, uid?: string, options: { ai?: Record<string, string>; syncSource?: boolean; signal?: AbortSignal } = {}): Promise<View> {
    if (this.jobs.has(keyFor(chat, id, uid)) || this.cardJobs.has(keyFor(chat, id, uid))) throw new Error('번역 중…');
    const message = await this.message(chat, id, uid), editor = this.editor(message, settings), identity = identify(message);
    if (!this.manageable(message) || !identity || token !== editor.token) throw new Error('그 사이 메시지 내용이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
    const previous = readRecord(message, identity), plan = savedPlan(planSource(message.content, settings.rules), previous);
    const record = reusable(plan, previous); record.signature = settingsSignature(settings); record.rules = plan.rules;
    for (const [unit, text] of Object.entries({ ...options.ai, ...edits })) {
      const row = editor.rows.find(r => r.id === unit);
      if (!row || row.readOnly || !safeTranslation(text, row.source)) throw new Error('번역문과 보호 구문을 확인해 주세요.');
      if (row.text !== text || options.ai?.[unit] !== undefined) record.outcomes[unit] = { state: 'translated', text, edited: Object.hasOwn(edits, unit), at: Date.now() };
    }
    if (options.syncSource && Object.keys(edits).length) {
      if (!this.port.writeSource) throw new Error('원문 저장 기능을 사용할 수 없습니다.');
      const next = await rewriteSource(message, record, edits, previous, (request) => this.port.complete(request, options.signal, uid, chat), options.signal);
      const saved = await this.port.writeSource(chat, id, message, next, uid, options.signal);
      this.observe(saved, uid);
      return this.view(saved, settings, mode, uid);
    }
    if (options.signal?.aborted) throw new Error('저장을 취소했습니다.');
    const records = upsertRecord(message, identity, record);
    if (recordsFrom(message).entries.some(e => sameIdentity(e.identity, identity) && e.cancelled)) records.entries.find(e => sameIdentity(e.identity, identity))!.cancelled = true;
    await this.port.writeRecordKey(chat, id, RECORD_KEY, records, uid);
    const latest = this.current(chat, id, uid)!;
    this.observe({ ...latest, metadata: { ...latest.metadata, [RECORD_KEY]: records } }, uid);
    return this.view(this.current(chat, id, uid)!, settings, mode, uid);
  }
}
