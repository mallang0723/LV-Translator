/** Conservative source ledger for vendor serializeUnit (extension.js:2262).
 * Only syntax with a unique inline tree is accepted. No DOM/host dependency.
 */
const WRAPPERS = new Set('strong b em i u s del ins span font mark a small big sub sup q abbr cite'.split(' '));
interface Wrapper { tag: string; open: string; close: string }
interface Ledger { serialized: string; visible: string; wrappers: Wrapper[]; atoms: string[]; base?: Ledger }
interface Frame { tag: string; delimiter: string; index: number }
export function legacyInline(source: string): Ledger | undefined {
  const wrappers: Wrapper[] = [], atoms: string[] = [], stack: Frame[] = [];
  let serialized = '', visible = '', at = 0;
  const append = (text: string) => { serialized += text; visible += text; };
  const open = (tag: string, before: string, after: string, delimiter: string) => {
    const index = wrappers.push({ tag, open: before, close: after });
    stack.push({ tag, delimiter, index }); serialized += `<x${index}>`;
  };
  const close = () => { serialized += `</x${stack.pop()!.index}>`; };
  while (at < source.length) {
    const rest = source.slice(at), ch = source[at]!;
    // Entity decoding, escapes, autolinks, macros and reference links depend on
    // host renderer configuration. Do not guess their DOM or visible key.
    if (/^(?:&(?:#\w+|\w+);|\\|\{\{|https?:\/\/|!\[)/i.test(rest)) return;
    if (ch === '`') {
      const delimiter = /^`+/.exec(rest)![0];
      const end = source.indexOf(delimiter, at + delimiter.length);
      if (end < 0 || source[end + delimiter.length] === '`') return;
      const raw = source.slice(at, end + delimiter.length), inner = raw.slice(delimiter.length, -delimiter.length);
      if (!inner || /[\r\n`]/.test(inner)) return;
      serialized += `⟪${atoms.push(raw)}⟫`;
      visible += /^ .* $/.test(inner) && /[^ ]/.test(inner) ? inner.slice(1, -1) : inner;
      at += raw.length; continue;
    }
    if (ch === '[') {
      // Balanced labels may contain emphasis/code, but nested links and bracket
      // escapes are intentionally unsupported. Destination spelling stays exact.
      const match = /^\[([^\[\]\r\n]+)\](\([^\s()]+(?:[ \t]+"[^"\r\n]*")?\))/.exec(rest);
      if (!match) return;
      const inner = legacyInline(match[1]!); if (!inner || inner.wrappers.some(w => w.tag === 'a')) return;
      const index = wrappers.push({ tag: 'a', open: '[', close: `]${match[2]}` });
      const offset = wrappers.length, atomOffset = atoms.length;
      serialized += `<x${index}>` + inner.serialized.replace(/<(\/?)x(\d+)>|⟪(\d+)⟫/g, (_m, slash, n, atom) =>
        atom ? `⟪${Number(atom) + atomOffset}⟫` : `<${slash}x${Number(n) + offset}>`) + `</x${index}>`;
      wrappers.push(...inner.wrappers); atoms.push(...inner.atoms); visible += inner.visible;
      at += match[0].length; continue;
    }
    if (ch === '<') {
      const match = /^<(\/?)([a-z][\w-]*)(\s+(?:[^<>"']|"[^"<>]*"|'[^'<>]*')*)?>/i.exec(rest);
      if (!match) return;
      const tag = match[2]!.toLowerCase(), closing = !!match[1];
      if (WRAPPERS.has(tag)) {
        if (closing) {
          if (match[3] || stack.at(-1)?.delimiter !== `html:${tag}`) return;
          wrappers[stack.at(-1)!.index - 1]!.close = match[0]; close();
        } else {
          if (/\/\s*>$/.test(match[0]) || /\btranslate\s*=\s*(?:"no"|'no'|no)(?=\s|>)/i.test(match[0]) ||
            /\bdata-ptx-kept\b|\bptx-(?:pill|bar)\b/.test(match[0])) return;
          // Browser repair of nested anchors changes the tree.
          if (tag === 'a' && stack.some(f => f.tag === 'a')) return;
          open(tag, match[0], '', `html:${tag}`);
        }
        at += match[0].length; continue;
      }
      // These inline atoms have no renderer-dependent children. Their original
      // source is restored whole, never translated as a wrapper.
      if (!closing && ['code', 'kbd', 'samp', 'var'].includes(tag)) {
        const end = new RegExp(`^([\\s\\S]*?)(</${tag}>)`, 'i').exec(rest.slice(match[0].length));
        if (!end || /[<&\r\n]/.test(end[1]!)) return;
        const raw = match[0] + end[0]; serialized += `⟪${atoms.push(raw)}⟫`; visible += end[1]; at += raw.length; continue;
      }
      return;
    }
    if (ch === '*' || ch === '_') {
      let run = new RegExp(`^\\${ch}+`).exec(rest)![0];
      if (run.length > 3) return;
      const before = source[at - 1], after = source[at + run.length];
      // Only unambiguous whitespace/punctuation boundaries. Intraword marks,
      // punctuation-only spans and host-specific emphasis stay pending.
      const word = (s: string | undefined) => !!s && /[\p{L}\p{N}]/u.test(s);
      const left = !!after && !/\s/.test(after) && !word(before);
      const right = !!before && !/\s/.test(before) && !word(after);
      const length = run.length;
      if (right && stack.at(-1)?.delimiter.startsWith(ch)) {
        while (run.length && stack.at(-1)?.delimiter.startsWith(ch)) {
          const delimiter = stack.at(-1)!.delimiter;
          if (delimiter.length > run.length) return;
          run = run.slice(delimiter.length); close();
        }
        if (run.length) return;
      } else if (left && !right) {
        if (run.length === 3) { open('em', ch, ch, ch); open('strong', ch + ch, ch + ch, ch + ch); }
        else open(run.length === 2 ? 'strong' : 'em', run, run, run);
      } else return;
      at += length; continue;
    }
    if (ch === ']' || ch === '>' || ch === '~' || /[⟪⟫⟦⟧]/.test(ch)) return;
    append(ch); at++;
  }
  if (stack.length) return;
  return { serialized, visible, wrappers, atoms };
}
/** Host MessageContent.tsx:142–234 normalizes these quotes, then toggles a
 * dialogue span across inline tags. A strict stack rejects HTML that would
 * require browser repair, and unmatched quotes are deliberately not healed.
 */
export function legacyDialogue(base: Ledger): Ledger | undefined {
  const normalize = (s: string) => s.replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'");
  // Unknown quotes inside non-code atoms can change the host's global toggle.
  // Normalization inside attributes/atoms also needs a separate DOM proof.
  if (base.wrappers.some(w => normalize(w.open) !== w.open || normalize(w.close) !== w.close) ||
    base.atoms.some(a => normalize(a) !== a || (!/^(?:`|<code\b)/i.test(a) && /["&]/.test(a)))) return;
  const wrappers: Wrapper[] = [], stack: Array<{ original?: number; index: number }> = [];
  const feet = /(?<=\d(?:'|&#(?:0*39|x0*27);|&apos;)\d+)/iy;
  let serialized = '', quote: number | undefined;
  for (const part of normalize(base.serialized).split(/(<\/?x\d+>|⟪\d+⟫)/)) {
    const mark = /^<(\/?)x(\d+)>$/.exec(part);
    if (mark) {
      const original = Number(mark[2]);
      if (!mark[1]) {
        const index = wrappers.push(base.wrappers[original - 1]!);
        stack.push({ original, index }); serialized += `<x${index}>`;
      } else {
        if (stack.at(-1)?.original !== original) return;
        serialized += `</x${stack.pop()!.index}>`;
      }
      continue;
    }
    if (/^⟪\d+⟫$/.test(part)) { serialized += part; continue; }
    for (let at = 0; at < part.length; at++) {
      const ch = part[at]!;
      feet.lastIndex = at;
      if (ch !== '"' || feet.test(part)) { serialized += ch; continue; }
      if (quote === undefined) {
        quote = wrappers.push({ tag: 'span', open: '', close: '' });
        stack.push({ index: quote }); serialized += `<x${quote}>"`;
      } else {
        if (stack.at(-1)?.index !== quote) return;
        serialized += `"</x${quote}>`; stack.pop(); quote = undefined;
      }
    }
  }
  if (stack.length || wrappers.length === base.wrappers.length) return;
  return { serialized, visible: normalize(base.visible), wrappers, atoms: base.atoms, base };
}
/** Exact marker trace enforces count, identity, order and parentage together. */
function restoreInline(ledger: Ledger, text: string): string | undefined {
  const marker = /<\/?x\d+>|⟪\d+⟫/g;
  if (JSON.stringify(text.match(marker) ?? []) !== JSON.stringify(ledger.serialized.match(marker) ?? [])) return;
  if (/⟦|⟧/.test(text) || /<\/?x|[⟪⟫]/i.test(text.replace(marker, ''))) return;
  const restored = text.replace(/<(\/?)x(\d+)>|⟪(\d+)⟫/g, (_m, slash, n, atom) => atom
    ? ledger.atoms[Number(atom) - 1]!
    : ledger.wrappers[Number(n) - 1]![slash ? 'close' : 'open']);
  const check = legacyInline(restored);
  const base = ledger.base ?? ledger;
  if (!check || JSON.stringify(check.wrappers) !== JSON.stringify(base.wrappers) ||
    JSON.stringify(check.atoms) !== JSON.stringify(base.atoms) ||
    JSON.stringify(check.serialized.match(marker) ?? []) !== JSON.stringify(base.serialized.match(marker) ?? [])) return;
  return restored;
}

export function restoreLegacyInline(ledger: Ledger, text: string): string | undefined {
  // An enabled dialogue adds wrappers, so its trace cannot equal the disabled
  // trace. Still reject conflicting successful interpretations explicitly.
  const dialogue = legacyDialogue(ledger);
  const results = new Set([restoreInline(ledger, text), dialogue && restoreInline(dialogue, text)]
    .filter((s): s is string => s !== undefined));
  return results.size === 1 ? [...results][0] : undefined;
}

/** An HTML code atom is already an original unit in the core plan. Split only
 * at those exact atoms, keeping the core's whitespace and unit boundaries.
 */
export function splitLegacyCodeParagraph(units: import('../core/units').Unit[], text: string): Map<string, string> | undefined {
  const atoms = units.filter(u => u.kind === 'original' && u.reason !== 'whitespace');
  if (!atoms.length || atoms.some(u => u.reason !== 'tag:code+html' || !/^<code(?:\s|>)/i.test(u.source) || /[\r\n]/.test(u.source))) return;
  for (const raw of new Set(atoms.map(u => u.source))) {
    if (text.split(raw).length - 1 !== atoms.filter(u => u.source === raw).length) return;
  }
  const result = new Map<string, string>();
  let cursor = 0, index = 0;
  const segment = (rows: typeof units, value: string) => {
    const targets = rows.filter(u => u.kind === 'text');
    if (!targets.length) return value === rows.map(u => u.source).join('');
    if (targets.length !== 1) return false;
    const target = targets[0]!, position = rows.indexOf(target);
    const before = rows.slice(0, position).map(u => u.source).join(''), after = rows.slice(position + 1).map(u => u.source).join('');
    if (!value.startsWith(before) || !value.endsWith(after) || value.length < before.length + after.length) return false;
    result.set(target.id, value.slice(before.length, after ? -after.length : undefined));
    return true;
  };
  for (const atom of atoms) {
    const next = text.indexOf(atom.source, cursor), atomIndex = units.indexOf(atom);
    if (next < 0 || !segment(units.slice(index, atomIndex), text.slice(cursor, next))) return;
    cursor = next + atom.source.length; index = atomIndex + 1;
  }
  return segment(units.slice(index), text.slice(cursor)) ? result : undefined;
}
