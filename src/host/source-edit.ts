import { cancellable } from '../core/cancel';
import { newRecord, safeTranslation, type Completion, type RecordV1 } from '../core/engine';
import { planSource, restoreSeals } from '../core/units';
import type { Request } from '../core/prompt';
import { identify, recordsFrom, sameIdentity, stillExists, RECORD_KEY, type Message } from './records';

/** Prepare everything before the sole content write. Offsets refer to the captured source. */
export async function rewriteSource(message: Message, record: RecordV1, edits: Record<string, string>, previous: RecordV1 | undefined,
  complete: (request: Request) => Promise<Completion>, signal?: AbortSignal): Promise<Message> {
  const plan = planSource(message.content, record.rules), replacements = new Map<string, string>();
  for (const [id, corrected] of Object.entries(edits)) {
    const unit = plan.units.find(u => u.id === id);
    if (!unit || unit.kind !== 'text') throw new Error('고칠 원문 문단을 확인해 주세요.');
    const old = previous?.outcomes[id];
    const text = unit.requestText ?? unit.source;
    const reply = await cancellable(() => complete({ units: [{ id, text }], messages: [
      { role: 'system', content: 'Revise the original English paragraph to match the corrected Korean translation. Change only the meaning, facts, names, numbers, actors or tone changed by the correction. Preserve every other word and formatting. Preserve each seal marker exactly once, in order. Do not add paragraph breaks. Return JSON only: [{"id":"the supplied id","text":"revised English"}].' },
      { role: 'user', content: JSON.stringify({ id, originalEnglish: text, previousKorean: old?.state === 'translated' ? old.text : '', correctedKorean: corrected }) },
    ] }), signal);
    if (reply.aborted || (typeof reply.finishReason === 'string' && /length|max_tokens|max_output|safety|blocked/i.test(reply.finishReason))) throw new Error('영어 원문 수정을 완료하지 못했습니다. 원문을 유지했습니다.');
    let rows: any;
    try { rows = JSON.parse(reply.text); } catch { throw new Error('영어 원문 응답 형식을 확인해 주세요. 원문을 유지했습니다.'); }
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== id || typeof rows[0]?.text !== 'string') throw new Error('영어 원문 응답 형식을 확인해 주세요.');
    const raw = rows[0].text.trim();
    const markers = raw.match(/⟦+seal:\d+⟧+/g) ?? [];
    if (JSON.stringify(markers) !== JSON.stringify((unit.seals ?? []).map(s => s.marker))) throw new Error('보호 구문이 바뀌어 원문을 유지했습니다.');
    const revised = restoreSeals(unit, raw);
    if (!revised || !safeTranslation(revised, unit.source)) throw new Error('영어 원문의 보호 구문을 확인해 주세요.');
    replacements.set(id, revised);
  }
  const content = plan.units.map(u => replacements.get(u.id) ?? u.source).join('');
  const nextPlan = planSource(content, plan.rules);
  // A structural change cannot move an existing translation to a different unit.
  if (nextPlan.units.length !== plan.units.length || nextPlan.units.some((u, i) => {
    const before = plan.units[i]!;
    return u.kind !== before.kind || u.reason !== before.reason || u.source !== (replacements.get(before.id) ?? before.source);
  })) throw new Error('문단 경계나 보호 구문이 바뀌어 원문을 유지했습니다.');
  const nextRecord = { ...record, ...newRecord(nextPlan, record.signature), targetLanguage: record.targetLanguage, properNames: record.properNames };
  nextPlan.units.forEach((u, i) => { const outcome = record.outcomes[plan.units[i]!.id]; if (outcome) nextRecord.outcomes[u.id] = structuredClone(outcome); });
  const next = structuredClone(message); next.content = content;
  if (next.swipes?.length) next.swipes[next.swipeIndex ?? 0] = content;
  const identity = identify(next), oldIdentity = identify(message);
  if (!identity || !oldIdentity) throw new Error('현재 스와이프를 찾지 못했습니다.');
  const records = recordsFrom(message);
  records.entries = records.entries.filter(e => stillExists(next, e.identity, e.record.source) && !sameIdentity(e.identity, identity));
  const old = recordsFrom(message).entries.find(e => sameIdentity(e.identity, oldIdentity));
  records.entries.push({ identity, record: nextRecord, ...(old?.cards ? { cards: old.cards } : {}), ...(old?.cancelled ? { cancelled: true } : {}) });
  next.metadata[RECORD_KEY] = records;
  return next;
}
