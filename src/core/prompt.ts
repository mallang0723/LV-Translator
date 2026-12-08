import catalog from './presets.json';
import { REFERENCE, RENDER } from './references';
import { EMPTY_GUIDES, type Guides } from './guides';
import type { Unit } from './units';

export interface Preset { id: string; name: string; prompt: string; replace: boolean }
export const PRESETS: readonly Readonly<Preset>[] = Object.freeze(catalog.map(p => Object.freeze(p)));
export interface PromptOptions {
  targetLanguage: string;
  direction?: 'incoming' | 'outgoing';
  lore?: string;
  properNames?: readonly string[];
  presetId?: string;
  customPresets?: readonly Preset[];
  chatPrompt?: string;
  guides?: Guides;
  previous?: readonly { role: string; content: string }[];
  persona?: string;
  prefill?: string;
}
export interface Request {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  units: Array<{ id: string; text: string }>;
}
export function buildRequest(units: readonly Unit[], options: PromptOptions): Request {
  const preset = [...PRESETS, ...(options.customPresets ?? [])].find(p => p.id === (options.presetId ?? 'builtin-inherit'));
  if (!preset) throw new Error('번역 프리셋을 찾지 못했습니다.');
  const guides = options.guides ?? EMPTY_GUIDES;
  const incoming = options.direction !== 'outgoing';
  const voice = incoming && guides.incomingVoiceEnabled !== false && guides.voice.trim() ? RENDER.characterVoice(guides.voice.trim()) : '';
  const source = units.map(u => u.source).join('\n');
  const exact: string[] = [], both: string[] = [];
  for (const line of guides.glossary.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at < 0) continue;
    const left = line.slice(0, at).trim(), right = line.slice(at + 1).trim();
    if (!left || !right) continue;
    const hasLeft = source.includes(left), hasRight = source.includes(right);
    if (!hasLeft && !hasRight) continue;
    if (hasLeft !== hasRight) exact.push(`"${hasLeft ? left : right}" → "${hasLeft ? right : left}"`);
    else both.push(`"${left}" ↔ "${right}"`);
  }
  const vocab = exact.length || both.length ? REFERENCE.glossary.replace(/\s*Translate only \[Text to Translate\]\.?\s*$/u, '') + '\n' + RENDER.glossary(options.targetLanguage, exact, both) : '';
  const vars: Record<string, string> = { targetLanguage: options.targetLanguage, voice, vocab };
  const template = preset.replace ? preset.prompt : options.chatPrompt || preset.prompt;
  let system = template.replace(/\{\{\s*(targetLanguage|voice|vocab)\s*\}\}/gi, (_, key: string) => vars[key] ?? vars[key.toLowerCase()] ?? '');
  if (!/\{\{\s*voice\s*\}\}/i.test(template) && voice) system += `\n\n${voice}`;
  if (!/\{\{\s*vocab\s*\}\}/i.test(template) && vocab) system += `\n\n${vocab}`;
  const live = incoming && ['builtin-korean-style-foreign-dialogue', 'builtin-korean-style-foreign-dialogue-generate', 'builtin-korean-style-keep-model-dialogue'].includes(preset.id);
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (guides.freeContextEnabled !== false) {
    if (live && guides.context.trim()) system += `\n\n# User Translation Style Instructions
Follow these instructions for wording, style and rhythm. They never add facts, events or sentences that the source does not have. Passages inside example tags show style only; never copy their names, events or phrases.

${guides.context.trim()}`;
    const reference = [live ? '' : guides.context.trim(), options.lore?.trim()].filter(Boolean).join('\n\n');
    if (reference) system += '\n\n' + RENDER.freeContext(escape(reference));
  }
  if (live && options.persona) system += `\n\n# User Persona
The user's persona is named "${options.persona}". When she/her/he/him/they or similar refer to the user's persona, use "${options.persona}" or omit naturally; do not use 그/그녀 for them.`;
  system += '\n\nReturn a JSON array of {"id":"original unit id","text":"complete translation"}. Keep every id exactly once in source order. Never merge or omit units. Translate each whole text. Preserve each ⟦seal:n⟧ placeholder exactly once. Do not introduce HTML, macros, images or code fences. The JSON envelope overrides prose-only output rules above; those rules apply to each text value. Previous Context is reference only; translate only the units array.';
  const request: Request = {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: JSON.stringify({ previousContext: options.previous ?? [], units: units.map(u => ({ id: u.id, text: u.requestText ?? u.source })) }) },
    ],
    units: units.map(u => ({ id: u.id, text: u.requestText ?? u.source })),
  };
  if (options.prefill) request.messages.push({ role: 'assistant', content: options.prefill });
  return request;
}
