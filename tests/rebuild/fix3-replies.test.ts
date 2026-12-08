import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as engine from '../../src/core/engine';
import { compose } from '../../src/host/display';
import { rejoin } from '../../src/core/units';

const settings = { targetLanguage: '한국어', repairAttempts: 0 };
const same = async (request: { units: unknown[] }) => ({ text: JSON.stringify(request.units) });
for (const source of ['```status HP: 30/100```', 'Before.\n\n```status HP: 30/100```\n\nAfter.', 'Before ```status HP: 30/100``` after.']) {
  test(`fix3-3 한 줄 펜스는 의도적 원문이고 요청 제외: ${source}`, async () => {
    const sent: string[] = [];
    const result = await engine.translate(source, settings, { complete: async request => {
      sent.push(...request.units.map(u => u.text));
      return { text: JSON.stringify(request.units.map(u => ({ id: u.id, text: '번역된 문장입니다.' }))) };
    } });
    expect(sent.join(' ')).not.toContain('status');
    expect(result.plan.units.find(u => u.source.includes('status'))?.kind).toBe('original');
    expect(result.assessment.complete).toBe(true);
    expect(compose(result.plan, result.record, 'translation').content).toContain('```status HP: 30/100```');
    expect(rejoin(result.plan)).toBe(source);
  });
}
for (const source of ['Rin', '123456789012345', 'abcdefghijk', 'abcdefghi가나다']) {
  test(`fix3-3 짧은 이름·숫자·목표 언어 동일 응답 허용: ${source}`, async () => {
    const result = await engine.translate(source, settings, { complete: same });
    expect(result.assessment.complete).toBe(true);
    expect(result.assessment.translated).toBe(1);
    expect(engine.assess(result.plan, JSON.parse(JSON.stringify(result.record))).complete).toBe(true);
  });
}
test('fix3-3 12자 영어 동일 응답은 보충 후에도 미번역', async () => {
  let calls = 0;
  const result = await engine.translate('abcdefghijkl', { ...settings, repairAttempts: 1 }, { complete: async request => { calls++; return same(request); } });
  expect(calls).toBe(2); expect(result.assessment.missing).toBe(1); expect(result.assessment.complete).toBe(false);
});

// Execute the pinned vendor functions, without loading its extension or changing it.
const vendor = readFileSync('src/vendor/tt-1.10.0/personal-extension/extension.js', 'utf8');
const fn = (name: string) => vendor.match(new RegExp(`  function ${name}\\([^]*?\\n  \\}`))![0];
const seal = vendor.match(/  const SEAL_RE = [^\n]+/)![0];
const suspicious = new Function(`${seal}\n${['langScript', 'scriptRatio', 'stripMarks', 'visibleText', 'suspicious'].map(fn).join('\n')}\nreturn suspicious;`)() as (src: string, out: string, lang: string) => boolean;
const rows = [
  ['Rin', 'Rin', '한국어'], ['123456789012345', '123456789012345', '한국어'],
  ['abcdefghijk', 'abcdefghijk', '한국어'], ['abcdefghijkl', 'abcdefghijkl', '한국어'],
  ['abcdefghijkl', 'different English reply', '한국어'], ['abcdefghijkl', '충분한 한국어 번역문입니다', '한국어'],
  ['abcdefghijkl', '가가abcdefgh', '한국어'], ['abcdefghijkl', '가abcdefghij', '한국어'],
  ['가가abcdefgh', '가가abcdefgh', '한국어'], ['abcdefghijkl', 'abcdefghijkl', 'English'],
  ['abcdefghijkl', 'abcdefghijkl', 'Korean'], ['abcdefghijkl', 'こんにちはあいうえお', '일본어'],
  ['abcdefghijkl', '一二三四五六七八九十', '中文'], ['abcdefghijkl', 'абвгдежзийкл', 'русский'],
  ['abcdefghijkl', 'ภาษาไทยภาษาไทย', 'thai'], ['abcdefghijkl', 'العربيةالعربية', 'arabic'],
  ['<b>Rin</b> https://example.invalid/longpath', 'Rin', '한국어'],
  ['{{abcdefghijkl}} Rin', 'Rin', '한국어'], ['<x1>abcdefghijk</x1>⟪123⟫', 'abcdefghijk', '한국어'],
  ['A', '  ', '한국어'],
];
for (const [source, reply, language] of rows) test(`fix3-3 vendor 판정 비교 ${JSON.stringify([source, reply, language])}`, () => {
  expect((engine as any).suspiciousReply(source, reply, language)).toBe(suspicious(source!, reply!, language!));
});
