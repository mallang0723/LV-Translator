import { cancellable } from './cancel';
import { buildRequest, type PromptOptions, type Request } from './prompt';
import { planSource, splitUnit, restoreSeals, type Plan, type Unit } from './units';
import type { Rule } from './rules';

// Existing 1.10.0 translateItems performs one missing-unit repair pass (no arbitrary cap).
export const DEFAULT_REPAIR_ATTEMPTS = 1;
export const DEFAULT_BATCH_CHARS = 6000;
export const SETTINGS_FIELDS = Object.freeze({
  repairAttempts: { label: '자동 보충 재시도 횟수', default: DEFAULT_REPAIR_ATTEMPTS, min: 0 },
  batchChars: { label: '한 번에 번역할 글자수', default: DEFAULT_BATCH_CHARS, min: 0 },
});
export interface Settings extends PromptOptions { rules?: readonly Rule[]; batchChars?: number; repairAttempts?: number }
export type Outcome = { state: 'translated'; text: string; edited?: boolean; at?: number; migrated?: '0.4' | '0.5'; refreshPending?: boolean } | { state: 'original'; reason: string } |
  { state: 'pending' | 'failed'; error?: 'reply' | 'request' | 'limit' | 'cancelled' };
export interface RecordV1 { version: 1; source: string; signature: string; outcomes: Record<string, Outcome>; at?: number; rules?: Rule[]; properNames?: readonly string[]; targetLanguage?: string }
export interface Completion { text: string; finishReason?: unknown; aborted?: boolean }
export interface EngineDeps {
  /** A card is one atomic request; incomplete output is resumed by the user. */
  singleRequest?: boolean;
  /** Explicit user-requested replacement; failed requests retain every old successful outcome. */
  retranslate?: boolean;
  onlyIds?: readonly string[];
  complete(request: Request, signal?: AbortSignal): Promise<Completion>;
  signal?: AbortSignal;
  onProgress?(record: RecordV1): Promise<void> | void;
}
export interface Assessment {
  complete: boolean; translated: number; intentional: number; missing: number; total: number;
  label: string; pendingIds: string[]; retained?: number;
}
export function settingsSignature(settings: Settings): string {
  // Operational retry/batch choices do not invalidate successful translation units.
  const { batchChars: _batch, repairAttempts: _retry, previous: _previous, customPresets: _custom, ...semantic } = settings;
  const text = JSON.stringify(semantic);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}
export function newRecord(plan: Plan, signature: string): RecordV1 {
  return { version: 1, source: plan.source, signature, rules: plan.rules.map(r => ({ ...r })), outcomes: Object.fromEntries(plan.units.map(u => [u.id,
    u.kind === 'original' ? { state: 'original', reason: u.reason! } : { state: 'pending' }])) };
}
/** Reject new executable/structural markup; source syntax is restored only from the sealed ledger. */
export function safeTranslation(text: unknown, source = ''): text is string {
  if (typeof text !== 'string' || !text.trim()) return false;
  const syntax = (s: string): string[] => s.match(/<\/?[a-z][^>]*>|<\/?[a-z!]|\{\{|!\[|```|~~~/gi) ?? [];
  const available = syntax(source);
  for (const token of syntax(text)) {
    const index = available.indexOf(token);
    if (index < 0) return false;
    available.splice(index, 1);
  }
  return true;
}
const normalizedText = (text: string) => text.replace(/\s+/g, ' ').trim();
// Same visible-letter and target-script policy as pinned vendor 1.10.0:
// personal-extension/extension.js: langScript, scriptRatio, SEAL_RE,
// stripMarks, visibleText, suspicious (1939–1971, 2280, 2857–2866).
function langScript(lang: string): RegExp | null {
  const l = String(lang || '').toLowerCase();
  if (/korean|한국|조선/.test(l)) return /[가-힣]/g;
  if (/japan|日本|일본/.test(l)) return /[぀-ヿ]/g;
  if (/chinese|中文|중국/.test(l)) return /[一-鿿]/g;
  if (/russian|러시아|рус/.test(l)) return /[Ѐ-ӿ]/g;
  if (/thai|태국/.test(l)) return /[฀-๿]/g;
  if (/arabic|아랍/.test(l)) return /[؀-ۿ]/g;
  return null;
}
const REPLY_SEALS = /\{\{[\s\S]*?\}\}|`[^`\n]+`|<\/?(?!x\d+>)[a-zA-Z][^<>]*>|!\[[^\]]*\]\([^)]*\)|https?:\/\/[^\s<>()"]+/g;
const visibleReply = (text: string) => text.replace(REPLY_SEALS, ' ').replace(/<\/?x\d+>/g, '').replace(/⟪\d+⟫/g, '');
export function suspiciousReply(source: string, reply: string, language: string): boolean {
  if (!reply.trim()) return true;
  const src = visibleReply(source), out = visibleReply(reply), script = langScript(language);
  const letters = (text: string) => (text.match(/\p{L}/gu) ?? []).length;
  if (letters(src) < 12 || !script) return false;
  const ratio = (text: string) => letters(text) ? (text.match(script) ?? []).length / letters(text) : 0;
  return ratio(out) < 0.2 && ratio(src) < 0.2;
}
export function reusable(plan: Plan, record?: RecordV1 | null): RecordV1 {
  const next = newRecord(plan, record?.signature ?? '');
  next.properNames = record?.properNames;
  next.targetLanguage = record?.targetLanguage;
  if (!record || record.version !== 1) return next;
  const bySource = new Map<string, Outcome[]>();
  for (const [id, outcome] of Object.entries(record.outcomes)) {
    const span = /^u(\d+):(\d+)$/.exec(id);
    if (!span) continue;
    const source = record.source.slice(Number(span[1]), Number(span[2]));
    const rows = bySource.get(source) ?? []; rows.push(outcome); bySource.set(source, rows);
  }
  for (const unit of plan.units) {
    if (unit.kind !== 'text') continue;
    const outcome = bySource.get(unit.source)?.shift();
    if (outcome?.state === 'translated' && safeTranslation(outcome.text, unit.source)) next.outcomes[unit.id] = { ...outcome };
  }
  return next;
}
export function savedPlan(plan: Plan, record?: RecordV1 | null): Plan {
  return record?.source === plan.source && record.rules ? planSource(plan.source, record.rules) : plan;
}
export function assess(plan: Plan, record?: RecordV1 | null, _signature?: string): Assessment {
  plan = savedPlan(plan, record);
  const saved = reusable(plan, record);
  let translated = 0, intentional = 0, retained = 0;
  const pendingIds: string[] = [];
  for (const unit of plan.units) {
    const outcome = saved.outcomes[unit.id];
    if (unit.kind === 'original' && unit.reason?.includes('unclosed:')) pendingIds.push(unit.id);
    else if (unit.kind === 'original') intentional++;
    else if (outcome?.state === 'translated' && safeTranslation(outcome.text, unit.source) &&
      (outcome.edited || normalizedText(outcome.text) !== normalizedText(unit.source) || !suspiciousReply(unit.source, outcome.text, record?.targetLanguage ?? '한국어'))) {
      translated++;
      if (outcome.refreshPending) { retained++; pendingIds.push(unit.id); }
    }
    else pendingIds.push(unit.id);
  }
  return { complete: pendingIds.length === 0, translated, intentional, missing: pendingIds.length,
    total: plan.units.length, ...(retained ? { retained } : {}), label: pendingIds.length ?
      [pendingIds.length > retained ? `${pendingIds.length - retained}개 문단 미번역` : '', retained ? `${retained}개 문단은 이전 번역 그대로` : ''].filter(Boolean).join(' · ') : '번역 완료', pendingIds };
}
export function batches(units: readonly Unit[], limit: number): Unit[][] {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('한 번에 번역할 글자수를 확인해 주세요.');
  const groups: Unit[][] = [];
  let group: Unit[] = [], length = 0;
  for (const unit of units) {
    // A single atomic unit may exceed the target; it is never silently truncated.
    if (group.length && limit > 0 && length + unit.source.length > limit) { groups.push(group); group = []; length = 0; }
    group.push(unit); length += unit.source.length;
  }
  if (group.length) groups.push(group);
  return groups;
}
function replies(text: string, expected: readonly Unit[], language: string): Map<string, string> {
  let rows: unknown;
  const candidates = [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)];
  for (const candidate of candidates) {
    try { const value = JSON.parse(candidate); if (Array.isArray(value) || Array.isArray(value?.translations)) { rows = value; break; } } catch { /* Try the outer envelope. */ }
  }
  if (rows && !Array.isArray(rows) && typeof rows === 'object') rows = (rows as { translations?: unknown }).translations;
  if (!Array.isArray(rows)) return new Map();
  const result = new Map<string, string>();
  let lastIndex = -1;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || typeof row.text !== 'string') return new Map();
    const index = expected.findIndex(u => u.id === row.id);
    // Unknown, repeated, or reordered ids invalidate the entire batch.
    if (index <= lastIndex) return new Map();
    lastIndex = index;
    const unit = expected[index]!;
    const restored = restoreSeals(unit, row.text);
    if (restored !== undefined && safeTranslation(restored, unit.source) &&
      !suspiciousReply(unit.source, restored, language)) result.set(row.id, restored);
  }
  return result;
}
export async function translate(source: string, settings: Settings, deps: EngineDeps, resume?: RecordV1): Promise<{ plan: Plan; record: RecordV1; assessment: Assessment }> {
  const attempts = deps.singleRequest ? 0 : settings.repairAttempts ?? DEFAULT_REPAIR_ATTEMPTS;
  const limit = deps.singleRequest ? 0 : settings.batchChars ?? DEFAULT_BATCH_CHARS;
  if (!Number.isSafeInteger(attempts) || attempts < 0) throw new Error('자동 보충 재시도 횟수를 확인해 주세요.');
  batches([], limit);
  const plan = savedPlan(planSource(source, settings.rules), resume), signature = settingsSignature(settings);
  const record = reusable(plan, resume);
  record.signature = signature;
  record.targetLanguage = settings.targetLanguage;
  record.properNames = [...new Set([...(resume?.properNames ?? []), ...(settings.properNames ?? []), ...(settings.persona ? [settings.persona] : [])])];
  if (deps.retranslate) for (const unit of plan.units) {
    const outcome = record.outcomes[unit.id];
    if (outcome?.state === 'translated' && (!deps.onlyIds || deps.onlyIds.includes(unit.id))) outcome.refreshPending = true;
  }
  const save = () => deps.onProgress?.(structuredClone(record));
  await save();
  const replacements = new Set(deps.retranslate ? plan.units.filter(u => u.kind === 'text').map(u => u.id) : []);
  for (let pass = 0; pass <= attempts; pass++) {
    const missing = new Set([...assess(plan, record).pendingIds, ...replacements]);
    const todo = plan.units.filter(u => u.kind === 'text' && missing.has(u.id) && (!deps.onlyIds || deps.onlyIds.includes(u.id)));
    if (!todo.length || deps.signal?.aborted) break;
    // Repair without previous context, one missing unit at a time, as the blocked-unit fallback does.
    const groups = pass === 0 ? batches(todo, limit) : todo.map(u => [u]);
    for (const group of groups) {
      if (deps.signal?.aborted) break;
      let error: 'reply' | 'request' | 'limit' | 'cancelled' = 'reply';
      const requestGroup = async (units: Unit[]): Promise<Map<string, string>> => {
        const parts = units.flatMap(u => splitUnit(u, limit));
        if (parts.length !== units.length) {
          const values = new Map<string, string>();
          for (const batch of batches(parts, limit)) for (const [id, text] of await requestGroup(batch)) values.set(id, text);
          const joined = new Map<string, string>();
          for (const unit of units) {
            const children = parts.filter(p => p.start >= unit.start && p.end <= unit.end);
            if (children.every(p => values.has(p.id))) joined.set(unit.id, children.map(p => values.get(p.id)!.trim() + (/\s*$/.exec(p.source)?.[0] ?? '')).join('').trim());
          }
          return joined;
        }
        if (deps.signal?.aborted) { error = 'cancelled'; return new Map(); }
        try {
          const reply = await cancellable(() => deps.complete(buildRequest(units, pass ? { ...settings, previous: [] } : settings), deps.signal), deps.signal);
          if (deps.signal?.aborted || reply.aborted) { error = 'cancelled'; return new Map(); }
          if (typeof reply.finishReason === 'string' && /length|max_tokens|max_output/i.test(reply.finishReason)) {
            error = 'limit';
            if (deps.singleRequest) return new Map();
            const smaller = units.flatMap(u => splitUnit(u, Math.max(1, Math.floor(u.source.length / 2))));
            if (units.length > 1 || smaller.length > units.length) {
              const values = new Map<string, string>();
              for (const child of smaller) for (const [id, text] of await requestGroup([child])) values.set(id, text);
              const joined = new Map<string, string>();
              for (const unit of units) {
                const children = smaller.filter(p => p.start >= unit.start && p.end <= unit.end);
                if (children.every(p => values.has(p.id))) joined.set(unit.id, children.map(p => values.get(p.id)!.trim() + (/\s*$/.exec(p.source)?.[0] ?? '')).join('').trim());
              }
              return joined;
            }
            return new Map();
          }
          if (typeof reply.finishReason === 'string' && /safety|blocked/i.test(reply.finishReason)) { error = 'limit'; return new Map(); }
          const prefix = settings.prefill ?? '';
          const parsed = replies(reply.text, units, settings.targetLanguage);
          return parsed.size ? parsed : replies(prefix + reply.text, units, settings.targetLanguage);
        } catch { error = deps.signal?.aborted ? 'cancelled' : 'request'; return new Map(); }
      };
      const result = await requestGroup(group);
      for (const unit of group) {
        if (result.has(unit.id)) {
          record.outcomes[unit.id] = { state: 'translated', text: result.get(unit.id)!, at: Date.now() };
          replacements.delete(unit.id);
        } else if (record.outcomes[unit.id]?.state !== 'translated') record.outcomes[unit.id] = { state: 'failed', error };
      }
      await save();
      if ((error as string) === 'cancelled') return { plan, record, assessment: assess(plan, record) };
    }
  }
  return { plan, record, assessment: assess(plan, record) };
}
