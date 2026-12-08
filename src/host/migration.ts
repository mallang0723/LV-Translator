import { rawSourceHash } from '../shared';
import { blockKey, hashText } from '../adapter/keys';
import { reconcileTt } from '../adapter/swipe-repair';
import { legacyInline, restoreLegacyInline, splitLegacyCodeParagraph } from './legacy-inline';
import { splitParagraphs } from '../translate/paragraphs';
import { assess, newRecord, safeTranslation, type RecordV1, type Settings } from '../core/engine';
import { planSource } from '../core/units';
import { identify, readRecord, RECORD_KEY, type Identity, type Message } from './records';

export type MigrationKind = 'inherited' | 'partial' | 'preserved' | 'conflict' | 'migrated' | 'existing' | 'none';
export interface MigrationResult { kind: MigrationKind; reasons: string[]; record?: RecordV1; supplemented?: boolean }
export interface MigrationMark { identity: Identity; stamp: string; kind: MigrationKind; reasons: string[] }
export const MIGRATION_LABELS = { inherited: '승계', partial: '부분 승계', preserved: '옛 형식 보존', conflict: '충돌', existing: '새 기록 있음(충돌 없음)', migrated: '이어받음 완료(새 기록 있음, 출처: 옛 기록)', none: '옛 기록 없음' };
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const result = (kind: MigrationKind, reason: string): MigrationResult => ({ kind, reasons: [reason] });
export function hasLegacy(message: Message): boolean {
  const tt = message.metadata.st_translator_tt, st = message.metadata.st_translator;
  return (object(tt) && Object.keys(tt).some(k => /^\d+$/.test(k))) ||
    (object(st) && object(st.entries) && Object.keys(st.entries).length > 0);
}
/** Only legacy inputs and unit rules affect this receipt; a new record does not invalidate it. */
export function migrationStamp(message: Message, settings: Settings): string {
  const inputs = [message.content, identify(message), message.swipeIndex,
    message.metadata.st_translator_tt, object(message.metadata.st_translator) ? message.metadata.st_translator.entries : null,
    planSource('', settings.rules).rules];
  // Revisit v13's blanket TT preservation, without invalidating 0.4 receipts or clear marks.
  if (object(message.metadata.st_translator_tt)) inputs.push('0.5-block-key-v1', message.swipes);
  return rawSourceHash(JSON.stringify(inputs));
}
/** TT keys identify display paragraphs, not full-source equality. All old inputs stay read-only. */
function migrateTt(message: Message, settings: Settings, tt: Record<string, any>): MigrationResult {
  const swipe = message.swipeIndex ?? 0;
  if (!Number.isSafeInteger(swipe) || swipe < 0) return result('preserved', '현재 스와이프 번호를 확인할 수 없습니다.');
  let aligned = tt;
  let repaired = false;
  const swipes = message.swipes;
  if (swipes?.length) {
    // For plain text the legacy kept-tag setting cannot affect contentUnits. Use the
    // actual old pure repair function, never a guessed index shift or a legacy write.
    if (swipes.every(s => typeof s === 'string' && !/<[^>]*>/.test(s))) {
      const next = reconcileTt(tt, swipes);
      if (next) { aligned = next; repaired = true; }
    }
    if (Object.keys(aligned).some(k => /^\d+$/.test(k) && (!/^(0|[1-9]\d*)$/.test(k) || Number(k) >= swipes.length))) {
      return result('preserved', '스와이프 삭제 뒤 번호 보정을 확정할 수 없습니다. 옛 기록은 보존했습니다.');
    }
  }
  const old = aligned[String(swipe)];
  if (!object(old)) return result('preserved', '현재 스와이프 번호에 맞는 0.5.x 기록이 없습니다.');
  if (old.v !== 1 || !object(old.map)) return result('preserved', '알 수 없는 0.5.x 기록 구조입니다.');
  const plan = planSource(message.content, settings.rules);
  const record = newRecord(plan, `legacy-v05:${hashText(JSON.stringify(old))}`);
  if (typeof old.at === 'number' && Number.isFinite(old.at)) record.at = old.at;
  record.targetLanguage = settings.targetLanguage;
  for (const unit of plan.units) {
    if (unit.kind !== 'text') continue;
    const ledger = legacyInline(unit.source);
    const visibleKey = ledger && blockKey(ledger.visible);
    const key = visibleKey && Object.hasOwn(old.map, visibleKey) ? visibleKey : blockKey(unit.source);
    if (!Object.hasOwn(old.map, key)) continue;
    const raw = old.map[key];
    const marked = typeof raw === 'string' && /<\/?x|[⟪⟫]/i.test(raw);
    if (marked && key !== visibleKey) continue;
    const text = marked ? ledger && restoreLegacyInline(ledger, raw) : raw;
    if (!safeTranslation(text, unit.source) || /⟦|⟪\d+⟫|<\/?x\d+>/i.test(text) ||
      unit.seals?.some(seal => !text.includes(seal.source))) continue;
    record.outcomes[unit.id] = { state: 'translated', text, migrated: '0.5',
      ...(object(old.edited) && Object.hasOwn(old.edited, key) ? { edited: true } : {}),
      ...(record.at !== undefined ? { at: record.at } : {}) };
  }
  // HTML <code> is protected as its own unit by the existing planner. Restore
  // the old paragraph first, then split only at exact preserved code atoms.
  let cursor = 0;
  for (const source of splitParagraphs(message.content)) {
    const start = message.content.indexOf(source, cursor); if (start < 0) continue;
    cursor = start + source.length;
    const units = plan.units.filter(u => u.start >= start && u.end <= cursor);
    if (!units.some(u => u.reason === 'tag:code+html') || units.map(u => u.source).join('') !== source) continue;
    const ledger = legacyInline(source); if (!ledger) continue;
    const key = blockKey(ledger.visible), raw = old.map[key];
    if (typeof raw !== 'string') continue;
    const restored = restoreLegacyInline(ledger, raw);
    if (!restored || !safeTranslation(restored, source)) continue;
    const parts = splitLegacyCodeParagraph(units, restored);
    if (!parts || [...parts].some(([id, text]) => {
      const unit = units.find(u => u.id === id)!;
      return !safeTranslation(text, unit.source) || unit.seals?.some(seal => !text.includes(seal.source));
    })) continue;
    for (const [id, text] of parts) if (record.outcomes[id]?.state === 'pending') record.outcomes[id] = {
      state: 'translated', text, migrated: '0.5',
      ...(object(old.edited) && Object.hasOwn(old.edited, key) ? { edited: true } : {}),
      ...(record.at !== undefined ? { at: record.at } : {}),
    };
  }
  const assessment = assess(plan, record);
  for (const id of assessment.pendingIds) if (record.outcomes[id]?.state === 'translated') record.outcomes[id] = { state: 'pending' };
  return { kind: assessment.complete ? 'inherited' : 'partial', record,
    reasons: [`0.5 문단 키로 ${assessment.translated}개 이어받음, ${assessment.missing}개 미번역. 원문 전체 일치를 뜻하지 않습니다.`,
      ...(repaired ? ['옛 스와이프 보정 함수를 읽기 전용으로 적용했습니다.'] : [])] };
}
/** Read-only conversion. Never use pub as source evidence; 0.4 still requires full-source identity. */
export function migrateLegacy(message: Message, settings: Settings): MigrationResult {
  const tt = message.metadata.st_translator_tt, st = message.metadata.st_translator;
  const hasTt = object(tt) && Object.keys(tt).some(k => /^\d+$/.test(k));
  const entries = object(st) && object(st.entries) ? st.entries : {};
  if (!hasTt && !Object.keys(entries).length) return result('none', '옛 번역 원본 기록이 없습니다. 공개본은 이전 원본이 아닙니다.');
  const identity = identify(message);
  if (!identity || (message.swipes?.length && message.swipes[message.swipeIndex ?? 0] !== message.content)) return result('preserved', '현재 스와이프 원문을 확정할 수 없습니다.');
  try {
    const existing = readRecord(message, identity);
    if (existing) {
      const translated = Object.values(existing.outcomes).filter(o => o.state === 'translated');
      if (translated.length ? translated.every(o => o.migrated) : existing.signature.startsWith('legacy-v0')) {
        // v14 may already have adopted plain units while leaving wrappers pending.
        // Fill only those pending slots, never an independent/edited translation.
        let added = 0;
        if (hasTt && existing.source === message.content && existing.signature.startsWith('legacy-v05:')) {
          const candidate = migrateTt(message, settings, tt).record;
          for (const [id, outcome] of Object.entries(candidate?.outcomes ?? {})) {
            if (existing.outcomes[id]?.state === 'pending' && outcome.state === 'translated') {
              existing.outcomes[id] = outcome; added++;
            }
          }
        }
        const a = assess(planSource(message.content, settings.rules), existing);
        return { kind: 'migrated', record: existing, ...(added ? { supplemented: true } : {}),
          reasons: [`새 기록의 출처가 옛 기록입니다. ${a.translated}개 이어받음, ${a.missing}개 미번역.`,
            ...(added ? [`이전 판에서 미번역으로 남긴 ${added}개 문단을 추가로 복원할 수 있습니다.`] : [])] };
      }
      const old = migrateLegacy({ ...message, metadata: { ...message.metadata, [RECORD_KEY]: undefined } }, settings).record;
      let compared = 0;
      for (const [id, outcome] of Object.entries(existing.outcomes)) {
        const previous = old?.outcomes[id];
        if (outcome.state !== 'translated' || previous?.state !== 'translated') continue;
        compared++;
        if (outcome.text !== previous.text) return result('conflict', '옛 번역과 다른 내용으로 별도로 만든 새 기록을 우선합니다.');
      }
      if (translated.some(o => o.migrated)) return { kind: 'migrated', record: existing,
        reasons: ['옛 기록에서 이어받은 문단과 새로 보충한 문단이 함께 있습니다. 대응하는 번역 사이에 내용 충돌은 없습니다.'] };
      return result('existing', compared ? '대응하는 옛 번역과 새 번역의 내용이 같습니다. 출처 표시는 없어 이어받음 완료로 세지 않습니다.' :
        '비교할 수 있는 옛 번역 문단이 없어 충돌로 단정하지 않습니다. 새 기록을 유지합니다.');
    }
  } catch { return result('preserved', '새 기록 형식을 확인할 수 없어 덮어쓰지 않습니다.'); }
  if (hasTt) return migrateTt(message, settings, tt);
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
    record.outcomes[unit.id] = { state: 'translated', text, migrated: '0.4',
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
  /** paragraph05 is a subset of inherited + partial + migrated + migratedPartial. */
  counts: Record<Exclude<MigrationKind, 'none'> | 'migratedPartial' | 'paragraph05', number>;
  rows: Array<{ messageId: string; swipeIndex: number; kind: MigrationKind; reasons: string[]; missing?: number }>;
}
/** This port only exposes a bounded fresh read. No cache preparation, writes or model calls. */
export async function auditLegacy(port: { recent(chat: string, uid?: string): Promise<Message[]> }, chat: string, settings: Settings, uid?: string): Promise<MigrationReport> {
  const report: MigrationReport = { counts: { inherited: 0, partial: 0, preserved: 0, conflict: 0, migrated: 0, migratedPartial: 0, existing: 0, paragraph05: 0 }, rows: [] };
  for (const message of await port.recent(chat, uid)) {
    const value = migrateLegacy(message, settings);
    // Audit the stored record, not a candidate that has not been saved yet.
    const stored = value.kind === 'migrated' && readRecord(message, identify(message)!);
    const assessment = stored ? assess(planSource(message.content, settings.rules), stored) : undefined;
    const missing = assessment?.missing;
    if (value.kind !== 'none') report.counts[value.kind === 'migrated' && missing ? 'migratedPartial' : value.kind]++;
    if (value.record && Object.values(value.record.outcomes).some(o => o.state === 'translated' && o.migrated === '0.5')) report.counts.paragraph05++;
    const reasons = assessment ? [`현재 저장된 기록: ${assessment.translated}개 번역, ${assessment.missing}개 미번역.`,
      ...(value.supplemented ? ['다음 표시에서 추가 복원할 수 있는 문단이 있습니다. 점검은 저장하지 않습니다.'] : [])] : value.reasons;
    report.rows.push({ messageId: message.id, swipeIndex: message.swipeIndex ?? 0, kind: value.kind, reasons,
      ...(missing !== undefined ? { missing } : {}) });
  }
  return report;
}

/** Distinguish a missing legacy translation from a paragraph that was never translated. */
export function legacyMissing(message: Message, settings: Settings, pending: string[]): number {
  const tt = message.metadata.st_translator_tt;
  const old = object(tt) && tt[String(message.swipeIndex ?? 0)];
  if (!object(old) || !object(old.map)) return 0;
  const keys = new Set(Object.keys(old.map).filter(key => typeof old.map[key] === 'string' && old.map[key].trim()));
  return planSource(message.content, settings.rules).units.filter(unit => {
    if (!pending.includes(unit.id) || unit.kind !== 'text') return false;
    const ledger = legacyInline(unit.source);
    return keys.has(blockKey(unit.source)) || !!ledger && keys.has(blockKey(ledger.visible));
  }).length;
}
