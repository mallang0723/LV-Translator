import { assess, reusable, savedPlan, type RecordV1, type Assessment } from '../core/engine';
import type { Plan } from '../core/units';
export type DisplayMode = 'translation' | 'together';
export interface Display {
  content: string; assessment: Assessment;
  status: string;
  warnings: string[];
  actions: Array<{ id: 'continue'; label: '이어서 번역' }>;
}

/** Replace text spans inside the original syntax. No duplicate message body or DOM tree. */
export function compose(plan: Plan, record: RecordV1 | undefined, mode: DisplayMode, signature?: string, renderContent = plan.source): Display {
  const attempted = !!record;
  plan = savedPlan(plan, record);
  record = reusable(plan, record);
  const assessment = assess(plan, record, signature);
  const pending = new Set(assessment.pendingIds);
  let cursor = 0, content = '';
  const undisplayed: string[] = [];
  for (const unit of plan.units) {
    // Whitespace is host-owned spacing, not an anchor for a later paragraph.
    if (!unit.source.trim()) continue;
    const start = renderContent.indexOf(unit.source, cursor);
    const result = record?.outcomes[unit.id];
    const translated = unit.kind === 'text' && result?.state === 'translated' && (!pending.has(unit.id) || result.refreshPending === true);
    if (start < 0) {
      if (translated) undisplayed.push(unit.id);
      continue;
    }
    content += renderContent.slice(cursor, start);
    content += translated ? mode === 'together' ? `${unit.source.replace(/<[^>]*>/g, '')}\n${result.text}` : result.text : unit.source;
    // Untranslated occurrences also reserve their position in repeated text.
    cursor = start + unit.source.length;
  }
  content += renderContent.slice(cursor);
  if (undisplayed.length) {
    const missing = assessment.missing;
    assessment.complete = false;
    assessment.translated -= undisplayed.length;
    assessment.missing += undisplayed.filter(id => !pending.has(id)).length;
    assessment.pendingIds.push(...undisplayed.filter(id => !pending.has(id)));
    assessment.label = `${missing ? `${assessment.label} · ` : ''}${undisplayed.length}개 문단 표시 안 됨`;
  }
  // Kept separate from raw body so an unclosed tag cannot swallow the recovery action.
  return { content, assessment, status: attempted ? assessment.label : '', warnings: [...plan.warnings],
    actions: !attempted || assessment.complete ? [] : [{ id: 'continue', label: '이어서 번역' }] };
}
