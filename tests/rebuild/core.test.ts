import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { planSource, rejoin } from '../../src/core/units';
import { parseRules, formatRules, DEFAULT_RULES } from '../../src/core/rules';
import { assess, translate, newRecord, batches, DEFAULT_REPAIR_ATTEMPTS, settingsSignature, type Settings } from '../../src/core/engine';
import { buildRequest, PRESETS, type Request } from '../../src/core/prompt';
import { compose } from '../../src/host/display';
import hashes from '../fixtures/rebuild/preset-hashes.json';
const settings: Settings = { targetLanguage: '한국어', repairAttempts: 0 };
export const longSource = readFileSync(new URL('../fixtures/rebuild/long-source.txt', import.meta.url), 'utf8');
export const fixtureRules = [...DEFAULT_RULES, ...parseRules('<keep>\n<unclosed>\nBEGIN_EXCLUDE ... END_EXCLUDE\npaired-dialogue')];
// Echo source for span assertions, with enough target-language text for vendor response validation.
export const model = async (request: Request) => ({ text: JSON.stringify(request.units.map(u => ({ id: u.id, text: `번역 ${u.text.replaceAll('The', '그')}${' 옮겨진 문장입니다.'.repeat(Math.ceil(u.text.length / 30))}` }))) });

test('DOM 없이 긴 고정 자료의 모든 UTF-8 바이트와 단위 위치를 재결합한다', () => {
  expect(typeof document).toBe('undefined');
  const plan = planSource(longSource, fixtureRules);
  expect(Buffer.from(rejoin(plan))).toEqual(Buffer.from(longSource));
  let cursor = 0;
  for (const unit of plan.units) {
    expect(unit.start).toBe(cursor);
    expect(unit.source).toBe(longSource.slice(unit.start, unit.end));
    cursor = unit.end;
  }
  expect(cursor).toBe(longSource.length);
  expect(new Set(plan.units.map(u => u.id)).size).toBe(plan.units.length);
  expect(plan.units.filter(u => u.kind === 'text').length).toBeGreaterThan(80);
});

for (const source of ['', '\r\n \t\n', 'One.\r\n\r\nTwo.\r', 'A\n\nA\n\nA', '🙂 e\u0301 \ud800\r\nEnd.', '<details>one\n\ntwo</details>']) {
  test(`원문 동일성 ${JSON.stringify(source)}`, () => expect(rejoin(planSource(source))).toBe(source));
}
test('닫히지 않은 제외 태그와 생각 안의 잘못된 태그가 뒤의 본문을 삼키지 않는다', () => {
  const plan = planSource('<think><keep>secret<keep></think>\n\nVisible.\n\n<keep>\n\nTail.', fixtureRules);
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.', 'Tail.']);
  expect(plan.warnings.length).toBeGreaterThan(0);
});
test('생각 속 태그가 생각 밖 닫는 태그와 연결되어 본문을 제외하지 않는다', () => {
  const plan = planSource('<think><keep>secret</think>Visible.</keep>\n\nTail.', fixtureRules);
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.', 'Tail.']);
});
test('aria-hidden 장식 글자는 의도적 원문이며 보이는 카드 본문은 번역한다', () => {
  const plan = planSource('<div aria-hidden="true">DECORATION</div><div>Visible.</div>');
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.']);
});
test('중첩 태그, 속성 안의 >, 코드 속 가짜 닫는 태그는 제외 범위를 깨지 않는다', () => {
  const source = '<keep title="a > b">a<keep>b</keep>\n```\n</keep>\n```\nc</keep>\n\nVisible.';
  const plan = planSource(source, fixtureRules);
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.']);
  expect(rejoin(plan)).toBe(source);
});
test('코드 펜스 길이와 닫히지 않은 코드도 봉인한다', () => {
  const source = '````html\n```\ntext\n````\n\nVisible.\n\n~~~\nUnclosed';
  const plan = planSource(source);
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.', 'Unclosed']);
});
test('단일 규칙 입력의 정규식·시작끝·태그·내장 규칙을 왕복하고 오류는 조용히 무시하지 않는다', () => {
  const rules = parseRules('html\ncode\nthinking\nmacro\nillustration\ndecoration\n<status>\n/SECRET[^\\n]*/i\nSTART ... END');
  expect(parseRules(formatRules(rules))).toEqual(rules);
  expect(() => parseRules('/[/')).toThrow();
  expect(() => parseRules('unknown-rule')).toThrow();
  expect(planSource('START a\n\nb END\n\nSecret text\n\nVisible.', rules).units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.']);
});
test('겹친 제외 규칙과 빈 정규식도 원문 손실 또는 무한 반복을 만들지 않는다', () => {
  const source = 'abcdef\n\nVisible.';
  const plan = planSource(source, parseRules('/abcd/\n/cdef/\n/(?:)/g'));
  expect(rejoin(plan)).toBe(source);
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible.']);
});
test('코드 보호를 끄면 펜스 문법은 보존하고 내용만 번역 대상으로 만든다', () => {
  const source = '```text\nCode text.\n```\n\nAfter.';
  const plan = planSource(source, DEFAULT_RULES.filter(r => r.kind !== 'code'));
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Code text.', 'After.']);
  expect(rejoin(plan)).toBe(source);
});
test('생각 제외를 끄면 내용도 번역하고 태그는 보호한다', () => {
  const plan = planSource('<think>Visible thought.</think>', DEFAULT_RULES.filter(r => r.kind !== 'thinking'));
  expect(plan.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['Visible thought.']);
});

test('긴 고정 자료: 원문 단위 수 = 번역 + 의도적 원문, 마지막 단위까지 완료', async () => {
  const result = await translate(longSource, { ...settings, rules: fixtureRules, batchChars: 1200 }, { complete: model });
  expect(result.assessment.complete).toBe(true);
  expect(result.assessment.total).toBe(result.assessment.translated + result.assessment.intentional);
  expect(result.assessment.missing).toBe(0);
  const view = compose(result.plan, result.record, 'translation');
  expect(view.content).toContain('번역 The final'.replace('The', '그'));
  for (const unit of result.plan.units.filter(u => u.kind === 'original')) expect(view.content).toContain(unit.source);
});
for (const mutation of ['omit', 'reorder', 'merge', 'duplicate', 'unknown', 'empty', 'broken-json', 'markup'] as const) {
  test(`모의 모델 ${mutation}: 완료로 오판하지 않는다`, async () => {
    const result = await translate('One.\n\nTwo.\n\nThree.', settings, { complete: async request => {
      const rows = request.units.map(u => ({ id: u.id, text: `번역 ${u.text}` }));
      if (mutation === 'omit') rows.splice(1, 1);
      if (mutation === 'reorder') rows.reverse();
      if (mutation === 'merge') rows.splice(0, rows.length, { id: rows[0]!.id, text: '첫째 둘째 셋째' });
      if (mutation === 'duplicate') rows.push(rows[0]!);
      if (mutation === 'unknown') rows.push({ id: 'unknown', text: '알 수 없음' });
      if (mutation === 'empty') rows[1]!.text = '';
      if (mutation === 'markup') rows[1]!.text = '<script>bad</script>';
      return { text: mutation === 'broken-json' ? '[{' : JSON.stringify(rows) };
    } });
    expect(result.assessment.complete).toBe(false);
    expect(result.assessment.missing).toBeGreaterThan(0);
    const view = compose(result.plan, result.record, 'translation');
    expect(view.status).toMatch(/^\d+개 문단 미번역$/);
    expect(view.actions[0]?.label).toBe('이어서 번역');
  });
}
test('기본 보충 1회: 성공 단위는 다시 요청하지 않고 빠진 단위만 요청한다', async () => {
  const calls: string[][] = [];
  const result = await translate('One.\n\nTwo.', { targetLanguage: '한국어' }, { complete: async request => {
    calls.push(request.units.map(u => u.text));
    return model(calls.length === 1 ? { ...request, units: request.units.slice(0, 1) } : request);
  } });
  expect(DEFAULT_REPAIR_ATTEMPTS).toBe(1);
  expect(calls).toEqual([['One.', 'Two.'], ['Two.']]);
  expect(result.assessment.complete).toBe(true);
});
test('재시도 횟수 설정은 0 및 2를 그대로 적용하며 임의 상한을 두지 않는다', async () => {
  for (const attempts of [0, 2, 7]) {
    let calls = 0;
    await translate('One.', { ...settings, repairAttempts: attempts }, { complete: async () => { calls++; return { text: '[]' }; } });
    expect(calls).toBe(attempts + 1);
  }
});
test('모델 차단·잘림은 빈칸을 완료로 저장하지 않고 후속 단위 진행을 보존한다', async () => {
  let calls = 0;
  const result = await translate('One.\n\nTwo.', { ...settings, batchChars: 4 }, { complete: async request => {
    calls++;
    return calls === 1 ? { ...(await model(request)), finishReason: 'length' } : model(request);
  } });
  expect(result.assessment.translated).toBe(1);
  expect(result.assessment.missing).toBe(1);
});
test('일부 실패 후 이어서 번역은 성공 단위 보존, 설정 변경에도 성공 단위 보존', async () => {
  const failed = await translate('One.\n\nTwo.', settings, { complete: async req => model({ ...req, units: req.units.slice(0, 1) }) });
  const calls: string[] = [];
  const deps = { complete: async (req: Request) => { calls.push(...req.units.map(u => u.text)); return model(req); } };
  expect((await translate('One.\n\nTwo.', settings, deps, failed.record)).assessment.complete).toBe(true);
  expect(calls).toEqual(['Two.']);
  calls.length = 0;
  await translate('One.\n\nTwo.', { ...settings, targetLanguage: '일본어' }, deps, failed.record);
  expect(calls).toEqual(['Two.']);
  calls.length = 0;
  await translate('New.\n\nTwo.', settings, deps, failed.record);
  expect(calls).toEqual(['New.', 'Two.']);
});
test('위조된 의도적 원문과 상태 표시는 완전성 판정을 우회하지 못한다', () => {
  const plan = planSource('Untranslated.'), record = newRecord(plan, '');
  record.outcomes[plan.units[0]!.id] = { state: 'original', reason: 'fake' };
  expect(assess(plan, record).missing).toBe(1);
});
test('취소 및 오류 문자열은 비밀값을 기록하지 않는다', async () => {
  const signal = new AbortController();
  const result = await translate('One.\n\nTwo.', settings, { signal: signal.signal, complete: async () => {
    signal.abort(); throw new Error('credential-fixture-value');
  } });
  expect(result.assessment.complete).toBe(false);
  expect(JSON.stringify(result.record)).not.toContain('credential-fixture-value');
});
test('단일 분할 설정: 0은 제한 없음, 긴 원자 단위는 자르지 않는다', () => {
  const units = planSource('12345\n\n67890\n\nabcdefghijk').units.filter(u => u.kind === 'text');
  expect(batches(units, 0)).toHaveLength(1);
  expect(batches(units, 10).map(g => g.map(u => u.source))).toEqual([['12345', '67890'], ['abcdefghijk']]);
  expect(() => batches(units, -1)).toThrow();
});
test('프리셋 19개 본문은 1.10.0 SHA-256에 고정되며 v2를 기본 포함한다', () => {
  expect(PRESETS).toHaveLength(19);
  for (const preset of PRESETS) expect(createHash('sha256').update(preset.prompt).digest('hex')).toBe(hashes.prompts[preset.id as keyof typeof hashes.prompts]);
  expect(PRESETS.filter(p => p.id.endsWith('-v2'))).toHaveLength(4);
});
test('프롬프트는 지침·페르소나·문맥·프리필을 잘라내지 않고 한 번만 조립한다', () => {
  const context = '상세 지침 '.repeat(3000);
  const guides = { glossary: 'Term = 용어', voice: '차분한 말투', context };
  const units = planSource('Term text.').units;
  const options = { targetLanguage: '한국어', guides, persona: '독자 역할', previous: [{ role: 'assistant', content: 'Previous.' }], prefill: '[' };
  const req = buildRequest(units, options);
  expect(req.messages[0]!.content).toContain(context.trim());
  expect(req.messages[0]!.content).toContain('"Term" → "용어"');
  expect(req.messages[0]!.content).toContain('차분한 말투');
  expect(req.messages[0]!.content).not.toContain('독자 역할');
  expect(JSON.parse(req.messages[1]!.content).previousContext).toEqual(options.previous);
  expect(req.messages.at(-1)).toEqual({ role: 'assistant', content: '[' });
  expect(settingsSignature(options)).toBe(settingsSignature({ ...options, batchChars: 100, repairAttempts: 9 }));
});

test('CRLF 한 번은 빈 줄이 아니며 LF와 동일한 문단 경계를 사용한다', () => {
  const a = planSource('First line.\r\nSecond line.\r\n\r\nNext paragraph.');
  expect(a.units.filter(u => u.kind === 'text').map(u => u.source)).toEqual(['First line.\r\nSecond line.', 'Next paragraph.']);
});
test('프리필을 제외하고 돌려주는 응답도 동일한 단위 검증을 통과한다', async () => {
  const result = await translate('One.', { ...settings, prefill: '[' }, { complete: async request => ({ text: (await model(request)).text.slice(1) }) });
  expect(result.assessment.complete).toBe(true);
});
test('닫히지 않은 보호 블록의 의도적 원문 이유와 경고를 표시 모델에 전달한다', async () => {
  const result = await translate('Visible.\n\n<think>Unclosed thought.', settings, { complete: model });
  const display = compose(result.plan, result.record, 'translation');
  expect(display.warnings.length).toBeGreaterThan(0);
  expect(display.content).toContain('<think>번역 Unclosed thought.');
  expect(Object.values(result.record.outcomes).some(o => o.state === 'original' && o.reason === 'unclosed:think')).toBe(true);
});
