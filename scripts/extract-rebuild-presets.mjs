// Offline extraction from the existing 1.10.0 snapshot; never executes host or DOM code.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
const root = new URL('../', import.meta.url);
const source = readFileSync(new URL('src/vendor/tt-1.10.0/personal-extension/extension.js', root), 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
function slice(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error('Preset extraction anchor missing');
  return source.slice(start, end);
}
const constants = slice('const MARINARA_TRANSLATION_GENERAL_PROMPTS', '// Game display-only compatibility snapshot');
const catalog = slice('  const { base: BASE_PROMPT', '  const LEGACY_VOICE_INSTRUCTION_START');
const presets = runInNewContext(`${constants}\n${catalog}\n[...BUILTIN_PRESETS, ...V2_PRESETS, ...ADDITIONAL_BUILTIN_PRESETS].map(({id,name,prompt,replace}) => ({id,name,prompt,replace})).sort((a,b) => (BUILTIN_PRESET_ORDER.get(a.id) ?? Infinity) - (BUILTIN_PRESET_ORDER.get(b.id) ?? Infinity))`);
const values = JSON.stringify(presets, null, 2) + '\n';
const hashes = JSON.stringify({ version: '1.10.0', sourceSha256: sha(source), prompts: Object.fromEntries(presets.map(p => [p.id, sha(p.prompt)])) }, null, 2) + '\n';
for (const [path, value] of [['src/core/presets.json', values], ['tests/fixtures/rebuild/preset-hashes.json', hashes]]) {
  const url = new URL(path, root);
  if (process.argv.includes('--check')) {
    if (readFileSync(url, 'utf8') !== value) throw new Error(`Preset bytes changed: ${path}`);
  } else writeFileSync(url, value);
}
console.log(`1.10.0 preset bodies: ${presets.length}, ${process.argv.includes('--check') ? 'verified' : 'extracted'}`);
