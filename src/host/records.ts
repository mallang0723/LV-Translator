import type { RecordV1 } from '../core/engine';
import { hashText } from '../adapter/keys';
export const RECORD_KEY = 'lv_translator_v060';
export interface Message {
  id: string; chatId: string; content: string; isUser?: boolean; role?: string; hidden?: boolean;
  swipes?: string[]; swipeIndex?: number; swipeDates?: number[];
  metadata: Record<string, unknown>;
}
export interface Identity { hash: string; date?: number }
export interface Saved { identity: Identity; record: RecordV1; view?: 'original'; cancelled?: boolean; cards?: Record<string, string> }
export interface Records { version: 1; entries: Saved[]; migrations?: import('./migration').MigrationMark[] }
/** Identical text/date swipes share a record. Source bytes are kept only in the record. */
export function identify(message: Message, index = message.swipeIndex ?? 0): Identity | null {
  const source = (message.swipes?.length ? message.swipes : [message.content])[index];
  if (source === undefined) return null;
  const date = message.swipeDates?.[index];
  return { hash: hashText(source), ...(typeof date === 'number' && Number.isFinite(date) ? { date } : {}) };
}
export function sameIdentity(a: Identity, b: Identity): boolean { return a.hash === b.hash && a.date === b.date; }
export function stillExists(message: Message, identity: Identity, source?: string): boolean {
  const swipes = message.swipes?.length ? message.swipes : [message.content];
  return swipes.some((text, i) => { const current = identify(message, i); return current !== null && sameIdentity(current, identity) && (source === undefined || source === text); });
}
export function recordsFrom(message: Message): Records {
  const value = message.metadata[RECORD_KEY] as Records | undefined;
  if (!value) return { version: 1, entries: [] };
  if (value.version !== 1 || !Array.isArray(value.entries) || value.entries.some(e =>
    !e?.identity || !e.record || e.record.version !== 1 || typeof e.record.source !== 'string' ||
    typeof e.record.signature !== 'string' || !e.record.outcomes || typeof e.record.outcomes !== 'object') ||
    (value.migrations !== undefined && (!Array.isArray(value.migrations) || value.migrations.some(m =>
      !m?.identity || typeof m.identity.hash !== 'string' || typeof m.stamp !== 'string' ||
      !['inherited', 'partial', 'preserved', 'conflict', 'migrated', 'existing', 'none'].includes(m.kind) || !Array.isArray(m.reasons) || m.reasons.some(r => typeof r !== 'string'))))) {
    throw new Error('번역 기록 형식을 확인해 주세요. 기존 기록은 보존했습니다.');
  }
  const copy = structuredClone(value);
  for (const entry of copy.entries) {
    const old = entry.identity as Identity & { source?: string };
    if (typeof old.source === 'string' && old.source !== entry.record.source) throw new Error('번역 원문을 확인해 주세요.');
    entry.identity = { hash: old.hash ?? hashText(entry.record.source), ...(old.date !== undefined ? { date: old.date } : {}) };
    if (entry.identity.hash !== hashText(entry.record.source)) throw new Error('번역 원문을 확인해 주세요.');
  }
  return copy;
}
export function readRecord(message: Message, identity: Identity): RecordV1 | undefined {
  const entries = recordsFrom(message).entries;
  const exact = entries.find(e => sameIdentity(e.identity, identity) && e.record.source === message.content);
  if (exact) return exact.record;
  // Reuse unchanged paragraphs only from an edited/deleted source, never a different live swipe.
  const old = entries.filter(e => !stillExists(message, e.identity, e.record.source) && e.identity.date === identity.date);
  return old.length === 1 ? old[0]!.record : undefined;
}
export function upsertRecord(message: Message, identity: Identity, record: RecordV1): Records {
  if (!stillExists(message, identity, record.source)) throw new Error('원문 또는 스와이프가 바뀌어 번역 기록을 저장하지 않았습니다.');
  const records = recordsFrom(message);
  records.entries = records.entries.filter(e => stillExists(message, e.identity, e.record.source));
  const entry = { identity: { ...identity }, record: structuredClone(record) };
  const index = records.entries.findIndex(e => sameIdentity(e.identity, identity) && e.record.source === record.source);
  if (index < 0) records.entries.push(entry); else records.entries[index] = { ...entry, cards: records.entries[index]!.cards };
  return records;
}
