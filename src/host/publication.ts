import { assess, reusable, savedPlan, type RecordV1 } from '../core/engine';
import { planSource, type Plan } from '../core/units';
import { identify, recordsFrom, sameIdentity, type Message } from './records';
import { buildPubFromTt, blockKey, contentUnits, type TtRecord } from '../adapter/pub';
/** Pure LV-TX projection. Publishing/peer policy remains owned by the existing adapter. */
export function buildPubFromRecord(plan: Plan, record: RecordV1, language: string, kept: ReadonlySet<string> = new Set(), now?: number) {
  plan = savedPlan(plan, record);
  const saved = reusable(plan, record);
  const projection: TtRecord = { v: 1, map: {}, edited: {}, view: '', at: record.at ?? 0 };
  const boundaries = [0, ...Array.from(plan.source.matchAll(/(?:\r\n|\n|\r)[ \t]*(?:(?:\r\n|\n|\r)[ \t]*)+/g), m => m.index + m[0].length), plan.source.length];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i]!, end = boundaries[i + 1]!;
    const source = plan.source.slice(start, end), paragraphs = contentUnits(source, kept);
    if (paragraphs.length !== 1) continue;
    let text = '', translated = false, edited = false;
    for (const unit of plan.units.filter(u => u.end > start && u.start < end)) {
      const outcome = saved.outcomes[unit.id];
      if (unit.kind === 'text' && outcome?.state === 'translated' && unit.start >= start && unit.end <= end) {
        text += outcome.text; translated = true; edited ||= !!outcome.edited;
        projection.at = Math.max(projection.at, outcome.at ?? 0);
      } else text += plan.source.slice(Math.max(start, unit.start), Math.min(end, unit.end));
    }
    if (!translated) continue;
    const key = blockKey(paragraphs[0]!);
    projection.map[key] = text.replace(/<[^>]*>/g, tag => {
      const name = /^<\/?\s*([a-z][\w:-]*)/i.exec(tag)?.[1]?.toLowerCase();
      return name && kept.has(name) ? tag : '';
    }).trim();
    if (edited) projection.edited[key] = 1;
  }
  return buildPubFromTt(plan.source, projection, language, kept, now ?? projection.at);
}

/** The only legacy namespace changed by ON is the contract's derived pub field. */
export function publicationMetadata(message: Message, language: string, kept: ReadonlySet<string>, now: number) {
  const identity = identify(message);
  const record = identity && recordsFrom(message).entries.find(e => sameIdentity(e.identity, identity) && e.record.source === message.content)?.record;
  const old = message.metadata.st_translator;
  const own = old && typeof old === 'object' && !Array.isArray(old) ? old as Record<string, unknown> : {};
  const have = own.pub;
  if (!record) return message.metadata;
  const plan = planSource(message.content, record.rules);
  // Preserve the last public copy until every required unit is complete, including
  // failed retranslations retaining old text. A first publication may be partial.
  if (have != null && !assess(plan, record).complete) return message.metadata;
  const want = buildPubFromRecord(plan, record, record.targetLanguage ?? language, kept, now);
  if (!want) return message.metadata;
  if (want && have && JSON.stringify({ ...have as object, at: 0 }) === JSON.stringify({ ...want, at: 0 })) return message.metadata;
  const next = { ...own, v: own.v ?? 1, pub: want };
  return { ...message.metadata, st_translator: next };
}
