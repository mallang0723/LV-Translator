import type { Settings } from '../core/engine';
import { hashText } from '../adapter/keys';
import type { Message } from './records';
import type { TranslationHost } from './service';
import type { DisplayMode } from './display';

export interface BulkCards { id: string; source: string; cards: string[][] }
export interface BulkFailure { position: number; stage: 'settings' | 'read' | 'migration' | 'body' | 'cards'; reasons: string[] }
export interface BulkProgress { total: number; processed: number; done: number; partial: number; failed: number; skipped: number; cancelled: number; stopped: boolean; failures?: BulkFailure[] }
// Only known local messages are classified; remote error text may contain private data.
function exceptionReason(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (['저장 중 메시지가 바뀌었습니다.', '이전 판정 뒤 원문이나 번역 기록이 바뀌어 저장하지 않았습니다.',
    '메시지가 바뀌어 저장하지 않았습니다.', '원문 또는 스와이프가 바뀌어 번역 기록을 저장하지 않았습니다.',
    '생성된 원문이 바뀌어 자동 번역을 시작하지 않았습니다.'].includes(message)) return 'changed';
  if (['저장할 메시지를 찾지 못했습니다.', '메시지를 찾지 못했습니다.', '메시지를 찾지 못했습니다. 설정의 끝 메시지 조회 개수를 늘려 주세요.', '현재 스와이프를 찾지 못했습니다.'].includes(message)) return 'missing-message';
  return 'exception';
}
interface Options {
  service: TranslationHost;
  recent(chat: string, uid?: string): Promise<Message[]>;
  allowed(chat: string, uid?: string): Promise<boolean>;
  settings(chat: string, id: string, uid?: string): Promise<Settings>;
  mode(chat: string, uid?: string): Promise<DisplayMode>;
  cardsEnabled(uid?: string): Promise<boolean>;
  progress(value: BulkProgress, uid: string | undefined, chat: string): void;
}
/** Explicit-click jobs only. The port owns the configured tail and source identity checks. */
export class BulkTranslation {
  private active = new Map<string, AbortController>();
  constructor(private options: Options) {}
  cancel(chat: string, uid?: string) { this.active.get(JSON.stringify([uid, chat]))?.abort(); }
  cancelUser(uid?: string) { for (const [key, abort] of this.active) if (JSON.parse(key)[0] === (uid ?? null)) abort.abort(); }
  async run(chat: string, cards: BulkCards[], uid?: string): Promise<BulkProgress> {
    const key = JSON.stringify([uid, chat]);
    if (this.active.has(key)) throw new Error('이미 일괄 번역 중입니다.');
    const abort = new AbortController(); this.active.set(key, abort);
    const o = this.options, progress: BulkProgress = { total: 0, processed: 0, done: 0, partial: 0, failed: 0, skipped: 0, cancelled: 0, stopped: false };
    const allowed = async () => !abort.signal.aborted && await o.allowed(chat, uid);
    try {
      if (!(await allowed())) throw new Error('생성 종료 뒤 새 엔진 설정을 확인해 주세요.');
      const rows = await o.recent(chat, uid), mode = await o.mode(chat, uid);
      for (const row of rows) o.service.observe(row, uid);
      progress.total = rows.length; o.progress({ ...progress }, uid, chat);
      for (const row of rows) {
        if (!(await allowed())) { progress.stopped = true; break; }
        if (row.chatId !== chat || !row.content.trim() || row.hidden || row.role && !['user', 'assistant', 'narrator'].includes(row.role)) {
          progress.skipped++; progress.processed++; continue;
        }
        let stage: BulkFailure['stage'] = 'settings';
        const diagnose = (reasons: string[]) => {
          progress.failures = [...(progress.failures ?? []), { position: progress.processed + 1, stage, reasons }];
        };
        try {
          const settings = await o.settings(chat, row.id, uid);
          stage = 'read';
          if ((await o.service.read(chat, row.id, settings, mode, uid)).source !== row.content) { progress.skipped++; progress.processed++; continue; }
          stage = 'migration';
          await o.service.migrateForRender(chat, row.id, settings, uid, allowed, true);
          stage = 'read';
          let view = await o.service.read(chat, row.id, settings, mode, uid);
          const batch = cards.find(c => c.id === row.id && c.source === row.content)?.cards ?? [];
          const cardTexts = await o.cardsEnabled(uid) ? batch : [];
          const cardMissing = () => cardTexts.flat().filter(text => view.cards?.[hashText(text)] === undefined).length;
          if (view.original || view.translating || view.assessment.complete && !cardMissing()) progress.skipped++;
          else {
            if (!(await allowed())) { progress.stopped = true; break; }
            stage = 'body';
            if (!view.assessment.complete || view.cancelled) view = await o.service.run(chat, row.id, settings, mode, abort.signal, row.content, uid, false, false, true);
            if (cardMissing() && await allowed()) {
              stage = 'cards';
              view = await o.service.runCards(chat, row.id, row.content, cardTexts, settings, mode,
                async () => await allowed() && await o.cardsEnabled(uid), uid, abort.signal);
            }
            if (abort.signal.aborted && view.source === row.content) view = await o.service.cancel(chat, row.id, settings, mode, uid);
            if (abort.signal.aborted) { progress.cancelled++; progress.stopped = true; }
            else if (view.assessment.complete && !cardMissing()) progress.done++;
            else {
              if (view.assessment.translated || Object.keys(view.cards ?? {}).length) progress.partial++;
              else progress.failed++;
              diagnose([...(view.failureReasons ?? []), ...(cardMissing() ? ['cards-incomplete'] : [])].filter((v, i, all) => all.indexOf(v) === i));
            }
          }
        } catch (error) {
          if (abort.signal.aborted) { progress.cancelled++; progress.stopped = true; }
          else { progress.failed++; diagnose([exceptionReason(error)]); }
        }
        progress.processed++; o.progress({ ...progress }, uid, chat);
      }
      progress.stopped ||= abort.signal.aborted;
      o.progress({ ...progress }, uid, chat); return progress;
    } finally { this.active.delete(key); }
  }
}
