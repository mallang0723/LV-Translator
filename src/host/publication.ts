import { reusable, type RecordV1 } from '../core/engine';
import type { Plan } from '../core/units';
import { buildPubFromTt, blockKey, type TtRecord } from '../adapter/pub';
/** Pure LV-TX projection. Publishing/peer policy remains owned by the existing adapter. */
export function buildPubFromRecord(plan: Plan, record: RecordV1, language: string) {
  const saved = reusable(plan, record);
  const projection: TtRecord = { v: 1, map: {}, edited: {}, view: '', at: record.at ?? 0 };
  for (const unit of plan.units) {
    const outcome = saved.outcomes[unit.id];
    if (unit.kind !== 'text' || outcome?.state !== 'translated') continue;
    const key = blockKey(unit.source.replace(/<[^>]*>/g, ''));
    projection.map[key] = outcome.text.replace(/<[^>]*>/g, '');
    if (outcome.edited) projection.edited[key] = 1;
    projection.at = Math.max(projection.at, outcome.at ?? 0);
  }
  return buildPubFromTt(plan.source, projection, language, new Set(), projection.at);
}
