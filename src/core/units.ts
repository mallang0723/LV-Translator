import { replaceIllustrations } from '../illustrations';
import { DEFAULT_RULES, type Rule } from './rules';

export interface Unit {
  id: string;
  start: number;
  end: number;
  source: string;
  kind: 'text' | 'original';
  reason?: string;
  seals?: Array<{ marker: string; source: string }>;
  requestText?: string;
}
export interface Plan { version: 1; source: string; rules: Rule[]; units: Unit[]; warnings: string[] }
interface Span { start: number; end: number; reason: string }
interface Token extends Span { name?: string; closing?: boolean; selfClosing?: boolean; unclosed?: boolean }
const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const THINK = new Set(['think', 'thinking', 'thought', 'reasoning', 'analysis']);
// Quoted attributes can contain angle brackets. Opaque code/comments cannot contribute tags.
const TOKEN = /<!--[\s\S]*?-->|<!--|^[ \t]*(?:>[ \t]*)*(?:`{3,}[^`\r\n]*|~{3,}[^~\r\n]*)(?:\r\n|\n|\r|$)|(`+)(?!`)[^\r\n]*?[^`\r\n]\1(?!`)|\{\{[^\r\n]*?\}\}|<\/?([a-z][\w:.-]*)(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\s*\/?>/gim;

function tokens(source: string, excludeThinking: boolean): Token[] {
  const out: Token[] = [];
  const re = new RegExp(TOKEN);
  for (let m; (m = re.exec(source));) {
    const raw = m[0], start = m.index;
    let end = re.lastIndex, reason = 'html', unclosed = false;
    if (/^[ \t]*(?:>[ \t]*)*(?:`{3,}[^`\r\n]*|~{3,}[^~\r\n]*)(?:\r?\n|\r|$)$/.test(raw)) {
      const fence = raw.replace(/^[ \t]*(?:>[ \t]*)*/, '').match(/^(`{3,}|~{3,})/)![0];
      const close = new RegExp(`^[ \t]*(?:>[ \t]*)*${fence[0]}{${fence.length},}[ \\t]*(?:\\r?\\n|\\r|$)`, 'gm');
      close.lastIndex = end;
      const found = close.exec(source);
      end = found ? close.lastIndex : end;
      unclosed = !found;
      reason = unclosed ? 'unclosed:code' : 'code';
    } else if (raw.startsWith('`')) reason = 'code';
    else if (raw.startsWith('{{')) reason = 'macro';
    else if (raw.startsWith('<!--')) reason = raw.endsWith('-->') ? 'comment' : 'unclosed:comment';
    let name = reason === 'html' ? m[2]?.toLowerCase() : undefined;
    if (name && !raw.startsWith('</') && !raw.endsWith('/>') &&
      ((excludeThinking && THINK.has(name)) || name === 'script' || name === 'style')) {
      // The contents of an opaque block must not open an exclusion outside that block.
      const boundary = new RegExp(`<(/?)${name}\\b[^>]*>`, 'gi');
      boundary.lastIndex = end;
      let depth = 1;
      for (let next; (next = boundary.exec(source));) {
        if (next[1]) depth--; else if (!next[0].endsWith('/>')) depth++;
        if (!depth) break;
      }
      end = depth ? end : boundary.lastIndex;
      reason = depth ? `unclosed:${name}` : `opaque:${name}`;
      name = undefined;
    }
    out.push({ start, end, reason, name, unclosed, closing: raw.startsWith('</'), selfClosing: raw.endsWith('/>') || VOID.has(name ?? '') });
    re.lastIndex = end;
  }
  return out;
}
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (span.start >= span.end) continue;
    const previous = out.at(-1);
    if (previous && span.start < previous.end) {
      previous.end = Math.max(previous.end, span.end);
      if (!previous.reason.split('+').includes(span.reason)) previous.reason += `+${span.reason}`;
    } else out.push({ ...span });
  }
  return out;
}

/** The sole source-to-unit boundary. No trimming, newline normalization, DOM, or host calls. */
export function planSource(source: string, rules: readonly Rule[] = DEFAULT_RULES): Plan {
  const lexical = tokens(source, rules.some(r => r.kind === 'thinking')), spans: Span[] = [], warnings: string[] = [];
  const enabled = (kind: Rule['kind']) => rules.some(r => r.kind === kind);
  const excluded = new Set(rules.flatMap(r => r.kind === 'tag' ? [r.name.toLowerCase()] : []));
  if (enabled('thinking')) for (const name of THINK) excluded.add(name);
  // Executable payloads and syntax never become translated markup.
  for (const name of ['script', 'style', 'pre', 'code']) if (name === 'script' || name === 'style' || enabled('code')) excluded.add(name);
  const ends = new Map<number, number>(), stacks = new Map<string, Token[]>();
  for (const token of lexical) {
    if (!token.name || token.selfClosing) continue;
    const stack = stacks.get(token.name) ?? [];
    if (token.closing) {
      const open = stack.pop();
      if (open) ends.set(open.start, token.end);
    } else stack.push(token);
    stacks.set(token.name, stack);
  }
  for (const token of lexical) {
    const decoration = enabled('decoration') && /\baria-hidden\s*=\s*(?:"true"|'true'|true)(?=\s|>)/i.test(source.slice(token.start, token.end));
    if (token.name && !token.closing && !token.selfClosing && (excluded.has(token.name) || decoration)) {
      const end = ends.get(token.start);
      if (end !== undefined) spans.push({ start: token.start, end, reason: `tag:${token.name}` });
      else if (THINK.has(token.name) || token.name === 'script' || token.name === 'style') {
        spans.push({ start: token.start, end: token.end, reason: `unclosed:${token.name}` });
        warnings.push(`닫히지 않은 ${token.name} 블록을 표식만 보존했습니다. 원문의 닫힘을 확인해 주세요. 뒤 본문은 번역 대상으로 남겼습니다.`);
      } else warnings.push(`닫히지 않은 ${token.name} 태그 뒤의 본문은 번역 대상으로 남겼습니다.`);
    }
    if (token.reason.startsWith('unclosed:') || (token.unclosed && enabled('code'))) warnings.push('닫히지 않은 보호 블록을 표식만 보존했습니다. 원문의 닫힘을 확인해 주세요. 뒤 본문은 번역 대상으로 남겼습니다.');
    if (token.reason === 'html' || token.reason === 'comment' || /^(?:opaque|unclosed):/.test(token.reason) || enabled(token.reason as Rule['kind'])) spans.push(token);
    else if (token.reason === 'code') {
      const raw = source.slice(token.start, token.end);
      const opening = /^[ \t]*(?:>[ \t]*)*(?:`{3,}|~{3,})[^\r\n]*(?:\r\n|\n|\r|$)/.exec(raw);
      if (opening) {
        spans.push({ start: token.start, end: token.start + opening[0].length, reason: 'code-syntax' });
        const closing = /(?:\r?\n|\r)( {0,3}(?:`{3,}|~{3,})[ \t]*(?:\r?\n|\r)?)$/.exec(raw);
        if (closing) spans.push({ start: token.end - closing[1]!.length, end: token.end, reason: 'code-syntax' });
      } else {
        const delimiter = /^`+/.exec(raw)![0].length;
        spans.push({ start: token.start, end: token.start + delimiter, reason: 'code-syntax' },
          { start: token.end - delimiter, end: token.end, reason: 'code-syntax' });
      }
    }
  }
  if (enabled('illustration')) {
    let cursor = 0;
    replaceIllustrations(source, piece => {
      const start = source.indexOf(piece, cursor);
      cursor = start + piece.length;
      spans.push({ start, end: cursor, reason: 'illustration' });
      return piece;
    });
  }
  for (const rule of rules) {
    if (rule.kind === 'regex') {
      let re: RegExp;
      try { re = new RegExp(rule.source, rule.flags.replace(/[gy]/g, '') + 'g'); }
      catch { throw new Error('제외 규칙의 정규식을 확인해 주세요.'); }
      for (const m of source.matchAll(re)) if (m[0]) spans.push({ start: m.index, end: m.index + m[0].length, reason: 'regex' });
    } else if (rule.kind === 'range') {
      if (!rule.start || !rule.end) throw new Error('제외 규칙의 시작과 끝을 입력해 주세요.');
      let cursor = 0;
      while (cursor < source.length) {
        const start = source.indexOf(rule.start, cursor);
        if (start < 0) break;
        const close = source.indexOf(rule.end, start + rule.start.length);
        if (close < 0) { warnings.push('끝을 찾지 못한 제외 규칙은 본문을 삼키지 않습니다.'); break; }
        cursor = close + rule.end.length;
        spans.push({ start, end: cursor, reason: 'range' });
      }
    }
  }
  const units: Unit[] = [];
  function add(start: number, end: number, kind: Unit['kind'], reason?: string) {
    if (end > start) units.push({ id: `u${start}:${end}`, start, end, source: source.slice(start, end), kind, ...(reason ? { reason } : {}) });
  }
  function textUnits(start: number, end: number) {
    const raw = source.slice(start, end);
    const breaks = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:(?:\r\n|\n|\r(?!\n))[ \t]*)+/g;
    let at = start;
    const piece = (a: number, b: number) => {
      const text = source.slice(a, b);
      const lead = /^\s*/.exec(text)![0].length;
      const trail = /\s*$/.exec(text)![0].length;
      if (lead === text.length) { add(a, b, 'original', 'whitespace'); return; }
      add(a, a + lead, 'original', 'whitespace');
      const body = text.slice(lead, text.length - trail);
      const decor = enabled('decoration') && !/[\p{L}\p{N}]/u.test(body);
      const paired = enabled('paired-dialogue') && body.split(/\r?\n/).every(line => /^(?:[^|\n]+\|\s*)?["“「].+["”」]\s*\([^)]*[가-힣][^)]*\)\s*$/.test(line));
      add(a + lead, b - trail, decor || paired ? 'original' : 'text', decor ? 'decoration' : paired ? 'paired-dialogue' : undefined);
      add(b - trail, b, 'original', 'whitespace');
    };
    for (const m of raw.matchAll(breaks)) {
      const pos = start + m.index;
      piece(at, pos);
      add(pos, pos + m[0].length, 'original', 'whitespace');
      at = pos + m[0].length;
    }
    piece(at, end);
  }
  const inlineNames = new Set('a abbr b bdi bdo cite del em font i ins kbd mark q ruby rp rt s samp small span strong sub sup time u var'.split(' '));
  const inline: Span[] = [];
  const blocks: Span[] = [];
  for (const span of merge(spans)) {
    const raw = source.slice(span.start, span.end);
    const name = /^<\/?([a-z][\w:.-]*)/i.exec(raw)?.[1]?.toLowerCase();
    const isInline = !/[\r\n]/.test(raw) && (span.reason === 'macro' ||
      // Triple-backtick fences, including one-line fences, are original blocks
      // like translate/protect.ts protectCode; only inline code stays sealed in a text unit.
      (span.reason === 'code' && /^`{1,2}[^`]/.test(raw) && !span.reason.startsWith('unclosed')) ||
      (span.reason === 'html' && name && inlineNames.has(name)));
    (isInline ? inline : blocks).push(span);
  }
  let cursor = 0;
  for (const span of blocks) {
    textUnits(cursor, span.start);
    add(span.start, span.end, 'original', span.reason);
    cursor = span.end;
  }
  textUnits(cursor, source.length);
  for (const unit of units) {
    if (unit.kind !== 'text') continue;
    const held = inline.filter(s => s.start >= unit.start && s.end <= unit.end);
    if (!held.length) continue;
    let at = unit.start, text = '';
    unit.seals = held.map((span, i) => {
      let marker = `⟦seal:${i}⟧`;
      while (source.includes(marker)) marker = `⟦${marker}⟧`;
      text += source.slice(at, span.start) + marker; at = span.end;
      return { marker, source: source.slice(span.start, span.end) };
    });
    unit.requestText = text + source.slice(at, unit.end);
  }
  return { version: 1, source, rules: rules.map(r => ({ ...r })), units, warnings: [...new Set(warnings)] };
}

/** Exact source spans are the seal: protected units never travel through the model. */
export function rejoin(plan: Plan): string { return plan.units.map(u => u.source).join(''); }

/** Split only at sentence/newline boundaries outside seals; offsets still refer to the source. */
export function splitUnit(unit: Unit, limit: number): Unit[] {
  if (limit <= 0 || unit.source.length <= limit) return [unit];
  let points = [...unit.source.matchAll(/(?:[.!?。！？]["'”’)]*[ \t]+|\r?\n)/g)]
    .map(m => m.index + m[0].length).filter(n => n < unit.source.length);
  if (!points.length) points = [...unit.source.matchAll(/\s+/g)].map(m => m.index + m[0].length).filter(n => n < unit.source.length);
  // A boundary inside an inline seal would break restoration.
  const safe = points.filter(n => {
    let at = 0;
    for (const seal of unit.seals ?? []) {
      const start = unit.source.indexOf(seal.source, at); at = start + seal.source.length;
      if (start < n && n < at) return false;
    }
    return true;
  });
  if (!safe.length) return [unit];
  const cuts = [0];
  while (unit.source.length - cuts.at(-1)! > limit) {
    const at = cuts.at(-1)!;
    const before = safe.filter(n => n > at && n - at <= limit);
    const next = before.at(-1) ?? safe.find(n => n > at);
    if (next === undefined) break;
    cuts.push(next);
  }
  cuts.push(unit.source.length);
  return cuts.slice(0, -1).map((start, i) => {
    const end = cuts[i + 1]!, source = unit.source.slice(start, end);
    const seals = (unit.seals ?? []).filter(s => source.includes(s.source));
    let requestText = source;
    for (const seal of seals) requestText = requestText.replace(seal.source, seal.marker);
    return { ...unit, start: unit.start + start, end: unit.start + end,
      id: `u${unit.start + start}:${unit.start + end}`, source, seals, requestText };
  });
}

export function restoreSeals(unit: Unit, text: string): string | undefined {
  const markers = text.match(/⟦+seal:\d+⟧+/g) ?? [];
  if (markers.length !== (unit.seals?.length ?? 0)) return undefined;
  for (const seal of unit.seals ?? []) {
    if (text.split(seal.marker).length !== 2) return undefined;
    text = text.replace(seal.marker, seal.source);
  }
  return text;
}
