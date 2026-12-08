import { translate, type Settings, type RecordV1, type EngineDeps } from '../core/engine';
import { planSource } from '../core/units';
import { compose } from './display';
/** A draft is returned only if every unit is accounted for; this path writes no message records. */
export async function translateInput(source: string, settings: Settings, deps: EngineDeps, resume?: RecordV1): Promise<string> {
  const result = await translate(source, { ...settings, direction: 'outgoing' }, deps, resume);
  const view = compose(planSource(source, settings.rules), result.record, 'translation');
  if (deps.signal?.aborted) throw new Error('번역을 취소했습니다.');
  if (!view.assessment.complete) throw new Error(`${view.status} · 원문을 유지했습니다.`);
  return view.content;
}
export function draftStillCurrent(before: { room: string; source: string; enabled: boolean }, current: { room: string | null; source: string; enabled: boolean; connected: boolean }) {
  return current.connected && current.room === before.room && current.source === before.source && current.enabled === before.enabled;
}
