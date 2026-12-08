import { translate, type Settings, type Completion } from '../core/engine';
import type { Request } from '../core/prompt';
import { hashText } from '../adapter/keys';

export type CardDictionary = Record<string, string>;
/** Each DOM text is complete only when all of its core units are complete. */
export async function translateCard(texts: string[], saved: CardDictionary, settings: Settings,
  complete: (r: Request, signal?: AbortSignal) => Promise<Completion>, signal?: AbortSignal): Promise<CardDictionary> {
  const dictionary = { ...saved };
  const missing = [...new Set(texts)].filter(text => !Object.hasOwn(dictionary, hashText(text)));
  if (!missing.length || signal?.aborted) return dictionary;
  const spans: Array<{ text: string; start: number; end: number }> = [];
  let source = '';
  for (const text of missing) {
    if (spans.length) source += '\n\n';
    const start = source.length; source += text;
    spans.push({ text, start, end: source.length });
  }
  const result = await translate(source, settings, { complete, signal, singleRequest: true });
  if (signal?.aborted) return dictionary;
  const pending = new Set(result.assessment.pendingIds);
  for (const span of spans) {
    const units = result.plan.units.filter(u => u.end > span.start && u.start < span.end);
    // A malformed cross-node tag must not consume neighbouring text nodes.
    if (units.some(u => pending.has(u.id) || (u.kind === 'text' && (u.start < span.start || u.end > span.end)))) continue;
    let text = '';
    for (const unit of units) {
      const outcome = result.record.outcomes[unit.id];
      text += outcome?.state === 'translated' ? outcome.text : source.slice(Math.max(span.start, unit.start), Math.min(span.end, unit.end));
    }
    dictionary[hashText(span.text)] = text;
  }
  return dictionary;
}
