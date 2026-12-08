import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const source = readFileSync('src/vendor/tt-1.10.0/personal-extension/extension.js', 'utf8');
const start = source.indexOf('const MARINARA_TRANSLATION_REFERENCE_PROMPTS =');
const end = source.indexOf('// Game display-only', start);
const text = source.slice(start, end).trim();
const output = '// Extracted verbatim reference strings/renderers from the pinned 1.10.0 source.\n// @ts-nocheck\n' + text + '\nexport { MARINARA_TRANSLATION_REFERENCE_PROMPTS as REFERENCE, MARINARA_TRANSLATION_REFERENCE_RENDERERS as RENDER };\n';
writeFileSync('src/core/references.ts', output);
writeFileSync('tests/fixtures/rebuild/reference-hash.json', JSON.stringify({ sha256: createHash('sha256').update(text).digest('hex') }) + '\n');
