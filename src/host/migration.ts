import { rawSourceHash } from '../shared';
import { hashText } from '../adapter/keys';
import { splitParagraphs } from '../translate/paragraphs';
import { assess, newRecord, safeTranslation, type RecordV1, type Settings } from '../core/engine';
import { planSource } from '../core/units';
import { identify, readRecord, type Identity, type Message } from './records';

export type MigrationKind = 'inherited' | 'partial' | 'preserved' | 'conflict' | 'none';
export interface MigrationResult { kind: MigrationKind; reasons: string[]; record?: RecordV1 }
export interface MigrationMark { identity: Identity; stamp: string; kind: MigrationKind; reasons: string[] }
export const MIGRATION_LABELS = { inherited: '승계', partial: '부분 승계', preserved: '옛 형식 보존', conflict: '충돌', none: '옛 기록 없음' };
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const result = (kind: MigrationKind, reason: string): MigrationResult => ({ kind, reasons: [reason] });
export function hasLegacy(message: Message): boolean {
  const tt = message.metadata.st_translator_tt, st = message.metadata.st_translator;
  return (object(tt) && Object.keys(tt).some(k => /^\d+$/.test(k))) ||
    (object(st) && object(st.entries) && Object.keys(st.entries).length > 0);
}
/** Only legacy inputs and unit rules affect this receipt; a new record does not invalidate it. */
export function migrationStamp(message: Message, settings: Settings): string {
  return rawSourceHash(JSON.stringify([message.content, identify(message), message.swipeIndex,
    message.metadata.st_translator_tt, object(message.metadata.st_translator) ? message.metadata.st_translator.entries : null,
    planSource('', settings.rules).rules]));
}
/** Read-only, conservative conversion. Never use pub or normalized paragraph keys as source evidence. */
export function migrateLegacy(message: Message, settings: Settings): MigrationResult {
  const tt = message.metadata.st_translator_tt, st = message.metadata.st_translator;
  const hasTt = object(tt) && Object.keys(tt).some(k => /^\d+$/.test(k));
  const entries = object(st) && object(st.entries) ? st.entries : {};
  if (!hasTt && !Object.keys(entries).length) return result('none', '옛 번역 원본 기록이 없습니다. 공개본은 이전 원본이 아닙니다.');
  const identity = identify(message);
  if (!identity || (message.swipes?.length && message.swipes[message.swipeIndex ?? 0] !== message.content)) return result('preserved', '현재 스와이프 원문을 확정할 수 없습니다.');
  try {
    if (readRecord(message, identity)) return result('conflict', '현재 스와이프에 적용되는 새 기록을 우선합니다.');
  } catch { return result('conflict', '새 기록 형식을 확인할 수 없어 덮어쓰지 않습니다.'); }
  // TT stores neither full source nor an unnormalized full-source digest. Even a complete
  // key match cannot distinguish prose/format edits or an old swipe shifted by deletion.
  if (hasTt) return result('preserved', '0.5.x 기록은 정규화 문단 키만 있어 원문 일치와 스와이프 귀속을 증명할 수 없습니다.');
  if (!object(st) || st.v !== 1) return result('preserved', '알 수 없는 옛 기록 버전입니다.');
  // 0.4.x stores FNV-1a + source length. Require the unnormalized full-source key;
  // illustration-normalized keys and newline/whitespace fallbacks are not accepted.
  const old = entries[rawSourceHash(message.content)];
  if (!object(old)) return result('preserved', '원문 전체 해시·길이가 다릅니다. 개행·편집·삽화 변경을 추측해서 맞추지 않습니다.');
  if (old.unit !== 'paragraph' || !['done', 'partial'].includes(old.status) ||
    !Array.isArray(old.parts) || !old.parts.every((s: unknown) => typeof s === 'string') ||
    !Array.isArray(old.pieces) || old.pieces.length || !Number.isSafeInteger(old.total) || old.total < 1 ||
    !Number.isInteger(old.truncatedPart) || old.truncatedPart < -1 || old.truncatedPart >= old.total || old.parts.length > old.total) {
    return result('preserved', '통째 번역·실패·보호 조각 또는 알 수 없는 기록 구조는 자동 승계하지 않습니다.');
  }
  const paragraphs = splitParagraphs(message.content), plan = planSource(message.content, settings.rules);
  if (paragraphs.length !== old.total) return result('preserved', '옛 문단 수와 현재 원문 문단 수가 다릅니다.');
  const record = newRecord(plan, `legacy-v04:${hashText(JSON.stringify(old))}`);
  if (typeof old.updatedAt === 'number' && Number.isFinite(old.updatedAt)) record.at = old.updatedAt;
  let cursor = 0;
  for (const [index, source] of paragraphs.entries()) {
    // Locate sequentially, then require exactly one whole new text unit. No count-only mapping.
    const start = message.content.indexOf(source, cursor); if (start < 0) break;
    cursor = start + source.length;
    const unit = plan.units.find(u => u.kind === 'text' && u.start === start && u.end === cursor && !u.seals?.length);
    const text = old.parts[index];
    if (!unit || index === old.truncatedPart || !safeTranslation(text, source) || /⟦|⟪\d+⟫|<\/?x\d+>/i.test(text)) continue;
    record.outcomes[unit.id] = { state: 'translated', text,
      ...(Array.isArray(old.edited) && old.edited.includes(index) ? { edited: true } : {}),
      ...(record.at !== undefined ? { at: record.at } : {}) };
  }
  const assessment = assess(plan, record);
  // An echoed/empty unit must remain pending even if some other unit can be adopted.
  for (const id of assessment.pendingIds) if (record.outcomes[id]?.state === 'translated') record.outcomes[id] = { state: 'pending' };
  if (!assessment.translated) return result('preserved', '확실하게 대응하는 번역 문단이 없습니다.');
  return { kind: assessment.complete ? 'inherited' : 'partial', record,
    reasons: [`원문 전체 해시·길이와 정확한 문단 범위를 대조했습니다. ${assessment.translated}개 승계, ${assessment.missing}개 미번역.`] };
}
export interface MigrationReport {
  counts: Record<Exclude<MigrationKind, 'none'>, number>;
  rows: Array<{ messageId: string; swipeIndex: number; kind: MigrationKind; reasons: string[] }>;
}
/** This port only exposes a bounded fresh read. No cache preparation, writes or model calls. */
export async function auditLegacy(port: { recent(chat: string, uid?: string): Promise<Message[]> }, chat: string, settings: Settings, uid?: string): Promise<MigrationReport> {
  const report: MigrationReport = { counts: { inherited: 0, partial: 0, preserved: 0, conflict: 0 }, rows: [] };
  for (const message of await port.recent(chat, uid)) {
    const value = migrateLegacy(message, settings);
    if (value.kind !== 'none') report.counts[value.kind]++;
    report.rows.push({ messageId: message.id, swipeIndex: message.swipeIndex ?? 0, kind: value.kind, reasons: value.reasons });
  }
  return report;
}
