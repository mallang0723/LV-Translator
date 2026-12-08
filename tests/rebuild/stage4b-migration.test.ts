import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { blockKey } from '../../src/adapter/keys';
import { reconcileTt } from '../../src/adapter/swipe-repair';
import { assess, type Settings } from '../../src/core/engine';
import { planSource } from '../../src/core/units';
import { compose } from '../../src/host/display';
import { migrateLegacy, migrationStamp, auditLegacy } from '../../src/host/migration';
import { identify, RECORD_KEY, type Message } from '../../src/host/records';
import { TranslationHost, type HostPort, type View } from '../../src/host/service';
import { renderProcessor } from '../../src/host/spindle';
import { rawSourceHash } from '../../src/shared';

const settings: Settings = { targetLanguage: '한국어', repairAttempts: 0 };
const vendor = readFileSync(new URL('../../src/vendor/tt-1.10.0/personal-extension/extension.js', import.meta.url), 'utf8');
const extract = (name: string) => {
  const start = vendor.indexOf(`  function ${name}(`);
  expect(start).toBeGreaterThan(0);
  return vendor.slice(start, vendor.indexOf('\n  }\n', start) + 5);
};
const vendorKey: typeof blockKey = new Function(`${['hashText', 'normalizeForKey', 'blockKey'].map(extract).join('\n')}\nreturn blockKey;`)();
const ttRecord = (pairs: Array<[string, string]> = [['First.', '첫째.'], ['Second.', '둘째.']]) => ({
  v: 1, map: Object.fromEntries(pairs.map(([s, t]) => [vendorKey(s), t])), edited: {}, view: '', at: 123,
});
function message(content = 'First.\n\nSecond.', record = ttRecord()): Message {
  return { id: 'message', chatId: 'room', content, swipes: [content], swipeIndex: 0,
    metadata: { st_translator_tt: { 0: record }, st_translator: { v: 1, entries: {}, pub: { text: '옛 공개본' } } } };
}
const slots = (m: Message): any => m.metadata.st_translator_tt;
const check = (m: Message, translated: number, missing: number) => {
  const before = JSON.stringify(m), result = migrateLegacy(m, settings);
  expect(JSON.stringify(m)).toBe(before);
  expect(result.record).toBeDefined();
  const plan = planSource(m.content), a = assess(plan, result.record), view = compose(plan, result.record, 'translation');
  expect(a.translated).toBe(translated); expect(a.missing).toBe(missing);
  expect(a.total).toBe(a.translated + a.intentional + a.missing);
  expect(view.assessment).toEqual(a); expect(a.complete).toBe(missing === 0);
  expect(result.kind).toBe(missing ? 'partial' : 'inherited');
  if (missing) { expect(view.status).toContain(`${missing}개 문단 미번역`); expect(view.actions).toEqual([{ id: 'continue', label: '이어서 번역' }]); }
  for (const outcome of Object.values(result.record!.outcomes)) if (outcome.state === 'translated') expect(outcome).toMatchObject({ migrated: '0.5', at: 123 });
  return { ...result, view };
};

test('4b vendor에서 직접 추출한 blockKey와 입력 표의 UTF-8 바이트 동일', () => {
  for (const value of [null, undefined, '', 0, 'First.', '**First.**', '> _quoted_ # text ~ `code`',
    '“”„‟«»＂‘’‚‛', '  space\t\n\r\n\u00a0\u3000end ', '한글 ㅎㅏㄴ글 日本語 😀', '\ud800\u0000',
    '<details><summary>Title</summary>Body</details>', '{{macro}} https://example.invalid', 'a\r\nb']) {
    expect(Buffer.from(blockKey(value))).toEqual(Buffer.from(vendorKey(value)));
  }
});
test('4b 완전 일치: 전체 이어받음과 완료', () => {
  expect(check(message(), 2, 0).view.content).toBe('첫째.\n\n둘째.');
});
test('4b 편집한 문단만 미번역', () => {
  expect(check(message('Changed.\n\nSecond.'), 1, 1).view.content).toBe('Changed.\n\n둘째.');
});
test('4b HTML 섬·details의 경계 불일치만 미번역, 코드와 생각 블록은 기존 보호 규칙', () => {
  const source = 'First.\n\n<div data-lumiverse-html-island>Island <b>bold</b></div>\n\n<details><summary>Title <i>text</i></summary>Body <em>text</em></details>\n\n```js\ncode()\n```\n\n<think>Thought.</think>\n\nSecond.';
  const old = ttRecord([['First.', '첫째.'], ['Island bold', '섬'], ['Title text', '제목'], ['Body text', '본문'], ['Second.', '둘째.']]);
  const result = check(message(source, old), 2, 3);
  expect(result.view.content).toContain('Island <b>bold</b>');
  expect(result.view.content).toContain('```js\ncode()\n```');
  expect(result.view.content).toContain('<think>Thought.</think>');
});
test('4b 같은 문단 반복과 정규화 충돌은 옛 판처럼 모두 같은 번역', () => {
  expect(check(message('First.\n\n**First.**\n\nFirst.'), 3, 0).view.content).toBe('첫째.\n\n첫째.\n\n첫째.');
});
test('4b edited는 vendor normalizeRecord처럼 값이 아니라 키 존재로 이어받음', () => {
  const m = message(); slots(m)[0].edited = { [vendorKey('First.')]: 0 };
  expect(check(m, 2, 0).record!.outcomes['u0:6']).toEqual({ state: 'translated', text: '첫째.', edited: true, at: 123, migrated: '0.5' });
});
test('4b 키가 하나도 안 맞아도 원문을 완료로 표시하지 않고 이어서 번역', () => {
  check(message('Changed.\n\nNew.'), 0, 2);
});
test('4b 스와이프 번호 불일치, 이동 근거 없음은 보존', () => {
  const m = message(); m.metadata.st_translator_tt = { 1: ttRecord([['Unrelated.', '다른 번역']]) };
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
});
test('4b 현재 스와이프만 사용하며 다른 살아 있는 스와이프 기록을 섞지 않음', () => {
  const m = message('Second.'); m.swipes = ['First.', 'Second.']; m.swipeIndex = 1;
  m.metadata.st_translator_tt = { 0: ttRecord([['First.', '첫째.']]) };
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
  slots(m)[1] = ttRecord([['Second.', '둘째.']]); check(m, 1, 0);
});
test('4b 삭제로 밀린 일반 텍스트는 기존 reconcileTt와 같은 읽기 전용 보정', () => {
  const m = message('First.'); m.swipes = ['First.', 'Second.'];
  m.metadata.st_translator_tt = { 0: ttRecord([['Deleted.', '삭제된 번역']]), 1: ttRecord([['First.', '첫째.']]), 2: ttRecord([['Second.', '둘째.']]) };
  const repaired = reconcileTt(slots(m), m.swipes)!;
  expect(check(m, 1, 0).view.content).toBe((repaired[0] as any).map[vendorKey('First.')]);
});
test('4b 같은 원문 스와이프가 둘이라 이동 대상이 모호하면 보존', () => {
  const m = message('First.'); m.swipes = ['First.', 'First.']; m.metadata.st_translator_tt = { 2: ttRecord([['First.', '첫째.']]) };
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
});
test('4b HTML 삭제 보정은 옛 제외 태그 설정을 확정할 수 없으면 보존', () => {
  const m = message('<div>First.</div>'); m.metadata.st_translator_tt = { 1: ttRecord([['First.', '첫째.']]) };
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
});
test('4b 빈칸·원문 메아리·실행 HTML·복원 불명 서식 표식은 미번역', () => {
  for (const text of ['', 'The first sentence has enough letters.', '<script>bad()</script>', '<x1>첫째.</x1>', '첫째.⟪1⟫', '⟦1⟧']) {
    check(message('The first sentence has enough letters.\n\nSecond.', ttRecord([['The first sentence has enough letters.', text], ['Second.', '둘째.']])), 1, 1);
  }
});
test('4b 새 기록 충돌 우선, TT가 있으면 더 오래된 0.4로 덮지 않음', () => {
  const m = message(), record = migrateLegacy(m, settings).record;
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }] };
  expect(migrateLegacy(m, settings).kind).toBe('migrated');
  m.metadata[RECORD_KEY] = { version: 99 };
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
  delete m.metadata[RECORD_KEY];
  (m.metadata.st_translator as any).entries[rawSourceHash(m.content)] = { parts: ['오래된 첫째.', '오래된 둘째.'],
    pieces: [], unit: 'paragraph', total: 2, truncatedPart: -1, status: 'done', updatedAt: 1 };
  slots(m)[0] = ttRecord([['Second.', '둘째.']]);
  expect(check(m, 1, 1).view.content).toBe('First.\n\n둘째.');
});
test('4b dry-run에 이어받음(0.5 문단 키) 메시지 수 추가, 부분도 포함, 쓰기 0', async () => {
  const rows = [message(), message('Changed.\n\nSecond.'), message('New.')], before = JSON.stringify(rows);
  const report = await auditLegacy({ recent: async () => rows }, 'room', settings);
  expect(report.counts).toEqual({ inherited: 1, partial: 2, preserved: 0, conflict: 0, migrated: 0, migratedPartial: 0, existing: 0, paragraph05: 2 });
  expect(JSON.stringify(rows)).toBe(before);
});
test('4b 0.5 판정 stamp는 스와이프 보정 입력을 포함', () => {
  const m = message(), before = migrationStamp(m, settings); m.swipes!.push('Other.');
  expect(migrationStamp(m, settings)).not.toBe(before);
});

test('4b v13 보존 표시를 재판정해 저장·render·재시작·이어서 번역, 옛 키 쓰기 0', async () => {
  const m = message('Changed.\n\nSecond.'), before = JSON.stringify(m.metadata);
  const oldStamp = rawSourceHash(JSON.stringify([m.content, identify(m), m.swipeIndex, m.metadata.st_translator_tt,
    (m.metadata.st_translator as any).entries, planSource('', settings.rules).rules]));
  m.metadata[RECORD_KEY] = { version: 1, entries: [], migrations: [{ identity: identify(m), stamp: oldStamp, kind: 'preserved', reasons: ['0.5 보존'] }] };
  const writes: string[] = [], views: View[] = [], requests: string[] = [];
  const port: HostPort = { readById: async () => structuredClone(m),
    writeRecordKey: async (_chat, _id, key, value) => { writes.push(key); m.metadata[key] = structuredClone(value); },
    complete: async request => { requests.push(...request.units.map(u => u.text)); return { text: JSON.stringify(request.units.map(u => ({ id: u.id, text: '바뀐 문단.' }))) }; } };
  const service = new TranslationHost(port); service.observe(m, '');
  const options = { enabled: async () => true, settings: async () => settings, mode: () => 'translation' as const, present: (v: View) => views.push(v), notify() {} };
  const ctx = { origin: 'render' as const, chatId: 'room', messageId: 'message', userId: '', isUser: false, content: m.content };
  await renderProcessor(service, options)(ctx);
  expect(writes).toEqual([RECORD_KEY]); expect(requests).toEqual([]);
  expect(views.at(-1)?.assessment.missing).toBe(1);
  const restarted = new TranslationHost(port); restarted.observe(m, '');
  await renderProcessor(restarted, options)(ctx); expect(writes).toHaveLength(1);
  const final = await restarted.continue('room', 'message', settings, 'translation', undefined, '');
  expect(final.assessment.complete).toBe(true); expect(requests).toEqual(['Changed.']);
  expect((m.metadata[RECORD_KEY] as any).entries[0].record.outcomes['u10:17'].migrated).toBe('0.5');
  const { [RECORD_KEY]: _new, ...old } = m.metadata; expect(JSON.stringify(old)).toBe(before);
  await restarted.action('room', 'message', 'clear', settings, 'translation', '');
  const count = writes.length; await renderProcessor(restarted, options)(ctx); expect(writes).toHaveLength(count);
});
