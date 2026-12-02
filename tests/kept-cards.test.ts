import { afterAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { KEPT_TAG_PATCHES, patchOriginal } from '../scripts/patches.mjs';
import { content, outside, rendered } from './fixtures/kept-cards';

const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom').catch(() => {
  throw new Error('DOM regression requires local jsdom; set DOM_MODULE to its lib/api.js.');
});
const dom = new JSDOM('<!doctype html><body>', { runScripts: 'outside-only' });
afterAll(() => dom.window.close());
const original = readFileSync(new URL('../src/vendor/tt-1.10.0/personal-extension/extension.js', import.meta.url), 'utf8');
const patched = patchOriginal(original);

// Execute the actual vendor DOM collector, with only settings supplied by the fixture.
function collector(source: string) {
  const normalize = source.slice(source.indexOf('  function normalizeForKey('), source.indexOf('  function blockKey('));
  const paragraphs = source.slice(source.indexOf('  const DIALOGUE_RE ='), source.indexOf('  function serializeUnit('));
  return new dom.window.Function('settings', `${normalize}\n${paragraphs}\nreturn collectUnits;`);
}
const current = collector(patched);
const baseline = collector(original);
function collect(html = rendered, source = content, tags = 'sola_easel, char_matrix', factory = current) {
  const root = dom.window.document.createElement('div') as HTMLElement;
  root.innerHTML = html;
  const units = factory(() => ({ keepTags: tags }))(root, source) as Array<{ nodes: Node[]; text: string }>;
  for (const unit of units) {
    for (const node of unit.nodes) {
      const element = node.nodeType === 1 ? node as Element : node.parentElement;
      expect(element?.closest('[data-ptx-kept]')).toBeNull();
    }
  }
  return { root, texts: units.map((unit) => unit.text) };
}

test('Sola cards exclude all card text while outside HUD labels and prose translate', () => {
  expect(collect().texts).toEqual(outside);
  expect(collect(rendered, content, 'sola_easel, char_matrix', baseline).texts).not.toEqual(outside);
  const { root } = collect();
  for (const selector of ['.sola-card-easel', '.sola-card-matrix']) {
    expect(root.querySelector(selector)?.hasAttribute('data-ptx-kept')).toBe(true);
  }
  expect(root.querySelector('.sola-hud')?.hasAttribute('data-ptx-kept')).toBe(false);
});

test('content alone resolves both reordered cards and leaves their common HUD ancestor open', () => {
  expect(collect(rendered.replaceAll('sola-card-easel', 'display-panel')).texts).toEqual(outside);
});

test('ordered class words resolve rewritten contents without substring matching', () => {
  const source = '<sola_easel>Entirely different source</sola_easel>Outside prose.';
  const html = (token: string) => `<section class="${token}">Rewritten card contents</section><h2>Inserted label</h2><p>Outside prose.</p>`;
  for (const token of ['sola-easel', 'prefix-sola-easel', 'sola-card-easel', 'prefix-sola-wide-card-easel']) {
    expect(collect(html(token), source, 'sola_easel').texts).toEqual(['Inserted label', 'Outside prose.']);
  }
  for (const token of ['solarium-card-easel', 'sola-card-easels', 'easel-card-sola', 'sola card-easel']) {
    expect(collect(html(token), source, 'sola_easel').texts).toEqual(collect(html(token), source, 'sola_easel', baseline).texts);
    expect(collect(html(token), source, 'sola_easel').texts).toEqual(['Outside prose.']);
  }
});

test('a missing card retains exactly the original source-only fallback', () => {
  const html = rendered.replace('Focus rising', 'Unavailable value').replace('Courage steady', 'Unknown value');
  expect(collect(html).texts).toEqual(collect(html, content, 'sola_easel, char_matrix', baseline).texts);
  expect(collect(html).texts).toEqual(['The lantern lights the path.', 'The gate opens quietly.']);
});

test('partial content coverage never resolves the range', () => {
  const source = '<char_matrix>First complete field\nSecond complete field\nMissing field</char_matrix>Outside prose.';
  const html = '<section><p>Second complete field</p><p>First complete field</p></section><h2>Inserted label</h2><p>Outside prose.</p>';
  expect(collect(html, source, 'char_matrix').texts).toEqual(collect(html, source, 'char_matrix', baseline).texts);
  expect(collect(html, source, 'char_matrix').texts).not.toContain('Inserted label');
});

test('content resolution uses sourceKey normalization and the smallest covering element', () => {
  const source = '<char_matrix>**“Quiet”**\n__Steady__</char_matrix>Outside prose.';
  const html = '<article><h2>Inserted label</h2><section><p>State: Steady</p><p>Mood: "Quiet"</p></section><p>Outside prose.</p></article>';
  const { root, texts } = collect(html, source, 'char_matrix');
  expect(texts).toEqual(['Inserted label', 'Outside prose.']);
  expect(root.querySelector('section')?.hasAttribute('data-ptx-kept')).toBe(true);
  expect(root.querySelector('article')?.hasAttribute('data-ptx-kept')).toBe(false);
});

test('root-only coverage and wrappers containing outside prose stay unresolved', () => {
  const source = '<char_matrix>First complete field\nSecond complete field</char_matrix>Outside prose.';
  const split = '<p>Second complete field</p><h2>Inserted label</h2><p>Outside prose.</p><p>First complete field</p>';
  for (const html of [split, `<article>${split}</article>`]) {
    const { root, texts } = collect(html, source, 'char_matrix');
    expect(texts).toEqual(collect(html, source, 'char_matrix', baseline).texts);
    expect(root.hasAttribute('data-ptx-kept')).toBe(false);
    expect(root.querySelector('article')?.hasAttribute('data-ptx-kept') ?? false).toBe(false);
  }
});

test('ambiguous duplicate cards and reused cards cannot disable the fallback', () => {
  const block = '<char_matrix>First complete field\nSecond complete field</char_matrix>';
  const card = '<section><p>Second complete field</p><p>First complete field</p></section>';
  const tail = '<h2>Inserted label</h2><p>Outside prose.</p>';
  for (const [source, html] of [
    [block + 'Outside prose.', card + card + tail],
    [block + block + 'Outside prose.', card + tail],
    [block + block + 'Outside prose.', '<section class="char-matrix"><div class="char-matrix">Rewritten card</div></section>' + tail],
  ]) {
    expect(collect(html, source, 'char_matrix').texts).not.toContain('Inserted label');
  }
});

test('reordered fields require full multiplicity and conservative minimum lengths', () => {
  for (const [inner, fields] of [
    ['Repeated field\nRepeated field\nAnother field', '<p>Another field</p><p>Repeated field</p>'],
    ['10\n20', '<p>20</p><p>10</p>'],
  ]) {
    const source = `<char_matrix>${inner}</char_matrix>Outside prose.`;
    const html = `<section>${fields}</section><h2>Inserted label</h2><p>Outside prose.</p>`;
    expect(collect(html, source, 'char_matrix').texts).not.toContain('Inserted label');
  }
});

test('empty and unfinished ranges fail safely; no exclusions preserve original behavior', () => {
  for (const source of ['<char_matrix></char_matrix>', '<char_matrix>Missing unfinished contents']) {
    expect(collect('<h2>Inserted label</h2>', source, 'char_matrix').texts).toEqual([]);
  }
  expect(collect(rendered, content, '').texts).toEqual(collect(rendered, content, '', baseline).texts);
  expect(collect('<char_matrix>Private block</char_matrix><p>Outside prose.</p>', '<char_matrix>Private block</char_matrix>Outside prose.', 'char_matrix').texts).toEqual(['Outside prose.']);
});

test('the safe mayTranslate fallback remains byte-identical', () => {
  const fallback = (source: string) => source.slice(source.indexOf('    const mayTranslate ='), source.indexOf('    const units = [];', source.indexOf('    const mayTranslate =')));
  expect(fallback(patched)).toBe(fallback(original));
  expect(KEPT_TAG_PATCHES).toHaveLength(1);
});
