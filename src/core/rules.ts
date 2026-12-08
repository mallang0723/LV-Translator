/** One serializable list and one textarea grammar for all protection/exclusion rules. */
export type Rule =
  | { kind: 'tag'; name: string }
  | { kind: 'regex'; source: string; flags: string }
  | { kind: 'range'; start: string; end: string }
  | { kind: 'html' | 'code' | 'thinking' | 'decoration' | 'macro' | 'illustration' | 'paired-dialogue' };
export const DEFAULT_RULES: readonly Rule[] = [
  { kind: 'html' }, { kind: 'code' }, { kind: 'thinking' }, { kind: 'decoration' },
  { kind: 'macro' }, { kind: 'illustration' },
];
export const HTML_PROTECTION_LABEL = 'html (항상 적용)';
const builtins = new Set(['html', 'code', 'thinking', 'decoration', 'macro', 'illustration', 'paired-dialogue']);
export function parseRules(input: string): Rule[] {
  return input.split(/\r?\n/).flatMap((raw, index): Rule[] => {
    const line = raw.trim();
    if (!line) return [];
    if (line === HTML_PROTECTION_LABEL) return [{ kind: 'html' }];
    if (builtins.has(line)) return [{ kind: line } as Rule];
    const tag = /^<([a-z][\w:.-]*)>$/i.exec(line);
    if (tag) return [{ kind: 'tag', name: tag[1]!.toLowerCase() }];
    const regex = /^\/(.*)\/([a-z]*)$/.exec(line);
    if (regex) {
      try {
        const re = new RegExp(regex[1]!, regex[2]);
        if (re.sticky) throw new Error();
        return [{ kind: 'regex', source: re.source, flags: re.flags }];
      } catch { throw new Error(`${index + 1}번째 제외 규칙의 정규식을 확인해 주세요.`); }
    }
    const range = /^(.*?)\s+\.\.\.\s+(.*?)$/.exec(line);
    if (range?.[1] && range[2]) return [{ kind: 'range', start: range[1], end: range[2] }];
    throw new Error(`${index + 1}번째 제외 규칙을 확인해 주세요.`);
  });
}
export function formatRules(rules: readonly Rule[]): string {
  return rules.map(r => r.kind === 'tag' ? `<${r.name}>` : r.kind === 'regex' ? `/${r.source}/${r.flags}` :
    r.kind === 'range' ? `${r.start} ... ${r.end}` : r.kind === 'html' ? HTML_PROTECTION_LABEL : r.kind).join('\n');
}
