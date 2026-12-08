import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { colorizeDialogue, normalizeQuotes, normalizeQuotesInHTML } from '../helpers/host-dialogue';
import { blockKey } from '../../src/adapter/keys';
import { auditLegacy, migrateLegacy } from '../../src/host/migration';
import { identify, RECORD_KEY, type Message } from '../../src/host/records';
import { planSource } from '../../src/core/units';
import { compose } from '../../src/host/display';
import { legacyDialogue, legacyInline } from '../../src/host/legacy-inline';
import { withHost, makeMessage, settle } from '../helpers/fake-host';

const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
const vendor = readFileSync('src/vendor/tt-1.10.0/personal-extension/extension.js', 'utf8');
const start = vendor.indexOf('  function serializeUnit(');
const serialize = new Function(`${vendor.match(/  const WRAPPER_TAGS = .*;/)![0]}\n${vendor.slice(start, vendor.indexOf('\n  }\n', start) + 5)}\nreturn serializeUnit;`)();
const settings = { targetLanguage: '한국어' };
function oldRecord(source: string, html: string, enabled = true) {
  const normalized = normalizeQuotesInHTML(normalizeQuotes(`<p>${html}</p>`));
  const dom = new JSDOM(enabled ? colorizeDialogue(normalized) : normalized);
  try {
    const p = dom.window.document.querySelector('p'), old = serialize([...p.childNodes]);
    // Substitute only words in the vendor's actual serialized record.
    const text = old.src.replace(/Hello/g, '안녕').replace(/Soft/g, '부드럽게').replace(/Bold/g, '굵게').replace(/Outside/g, '밖에서');
    const message: Message = { id: 'm', chatId: 'chat', content: source, swipes: [source], swipeIndex: 0,
      metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey(p.textContent)]: text }, edited: {}, at: 123 } } } };
    return { message, text, serialized: old.src, dialogue: !!p.querySelector('.host-dialogue'),
      tags: old.wrappers.map((n: Element) => n.tagName.toLowerCase()) };
  } finally { dom.window.close(); }
}
const cases: Array<[string, string, string, string, boolean?]> = [
  ['따옴표만', '"Hello."', '"Hello."', '"안녕."'],
  ['안 기울임', '"Hello *Soft*."', '"Hello <em>Soft</em>."', '"안녕 *부드럽게*."'],
  ['안 굵게 중첩', '"Hello **Bold *Soft***."', '"Hello <strong>Bold <em>Soft</em></strong>."', '"안녕 **굵게 *부드럽게***."'],
  ['밖 기울임', '*Outside* "Hello."', '<em>Outside</em> "Hello."', '*밖에서* "안녕."'],
  ['여러 대사', '"Hello." *Outside* "Soft."', '"Hello." <em>Outside</em> "Soft."', '"안녕." *밖에서* "부드럽게."'],
  ['둥근 따옴표', '“Hello *Soft*.”', '“Hello <em>Soft</em>.”', '"안녕 *부드럽게*."'],
  ['유럽식 따옴표', '«Hello.»', '«Hello.»', '"안녕."'],
  ['일본식 괄호', '「Hello *Soft*」', '「Hello <em>Soft</em>」', '「안녕 *부드럽게*」'],
  ['작은 따옴표', '‘Hello *Soft*’', '‘Hello <em>Soft</em>’', "'안녕 *부드럽게*'"],
  ['강조 꺼짐', '"Hello *Soft*."', '"Hello <em>Soft</em>."', '"안녕 *부드럽게*."', false],
  ['둥근 따옴표 강조 꺼짐', '“Hello *Soft*.”', '“Hello <em>Soft</em>.”', '"안녕 *부드럽게*."', false],
  ['서식 안 대사', '*"Hello."*', '<em>"Hello."</em>', '*"안녕."*'],
  ['피트 인치', 'Hello 5\'10" "Soft."', 'Hello 5\'10" "Soft."', '안녕 5\'10" "부드럽게."'],
  ['대사 안 코드', '"Hello `x()` *Soft*."', '"Hello <code>x()</code> <em>Soft</em>."', '"안녕 `x()` *부드럽게*."'],
  ['코드 안 따옴표 제외', '"Hello `say("x")` *Soft*."', '"Hello <code>say("x")</code> <em>Soft</em>."', '"안녕 `say("x")` *부드럽게*."'],
  ['대사와 HTML 코드', '"Hello <code>x()</code> Soft."', '"Hello <code>x()</code> Soft."', '"안녕 <code>x()</code> 부드럽게."'],
  ['중첩처럼 쓴 따옴표는 순차 두 구간', '"Hello "Soft" Hello"', '"Hello "Soft" Hello"', '"안녕 "부드럽게" 안녕"'],
  ['대사 안 링크', '"Hello [*Soft*](https://example.invalid)."', '"Hello <a href="https://example.invalid"><em>Soft</em></a>."', '"안녕 [*부드럽게*](https://example.invalid)."'],
];
for (const [name, source, html, expected, enabled] of cases) test(`4d 호스트 DOM → vendor 기록 → 복원: ${name}`, () => {
  const old = oldRecord(source, html, enabled), { message } = old, before = JSON.stringify(message);
  const base = legacyInline(source)!, ledger = old.dialogue ? legacyDialogue(base)! : base;
  expect(ledger.wrappers.map(w => w.tag)).toEqual(old.tags);
  expect(normalizeQuotes(ledger.serialized)).toBe(old.serialized);
  const view = compose(planSource(source), migrateLegacy(message, settings).record, 'translation');
  expect(view.assessment.missing).toBe(0); expect(view.content).toBe(expected);
  expect(view.content).not.toContain('<span'); expect(JSON.stringify(message)).toBe(before);
});

test('4d v15 보충 후에도 남은 대사는 pending만 복원하고 손수정·지우기 보존', async () => {
  const { TranslationHost } = await import('../../src/host/service');
  const { migrationStamp } = await import('../../src/host/migration');
  const source = 'Hello.\n\n"Hello *Soft*."';
  const m = oldRecord(source, 'Hello.').message;
  const dialogue = oldRecord('"Hello *Soft*."', '"Hello <em>Soft</em>."').message;
  const old = (m.metadata.st_translator_tt as any)[0];
  Object.assign(old.map, (dialogue.metadata.st_translator_tt as any)[0].map);
  old.edited[Object.keys((dialogue.metadata.st_translator_tt as any)[0].map)[0]!] = true;
  const record = migrateLegacy(m, settings).record!;
  const units = planSource(source).units.filter(u => u.kind === 'text');
  record.outcomes[units[0]!.id] = { state: 'translated', text: '직접 고친 문단.', migrated: '0.5', edited: true, at: 99 };
  record.outcomes[units[1]!.id] = { state: 'pending' };
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }],
    migrations: [{ identity: identify(m), stamp: migrationStamp(m, settings), kind: 'migrated', reasons: ['v15 보충 뒤 대사 미번역'] }] };
  const before = JSON.stringify(m.metadata.st_translator_tt);
  const audit = await auditLegacy({ recent: async () => [m] }, 'chat', settings);
  expect(audit.counts).toMatchObject({ migrated: 0, migratedPartial: 1 });
  let writes = 0;
  const port = { readById: async () => m, writeRecordKey: async (_c: string, _i: string, key: string, value: unknown) => {
    writes++; m.metadata[key] = structuredClone(value);
  }, complete: async () => { throw Error('모델 요청 금지'); } };
  const service = new TranslationHost(port); service.observe(m);
  await service.migrateForRender('chat', 'm', settings);
  const saved = (m.metadata[RECORD_KEY] as any).entries[0].record;
  expect(compose(planSource(source), saved, 'translation').assessment.missing).toBe(0);
  expect(saved.outcomes[units[0]!.id]).toEqual(record.outcomes[units[0]!.id]);
  expect(saved.outcomes[units[1]!.id]).toMatchObject({ migrated: '0.5', edited: true, at: 123 });
  expect(writes).toBe(1); expect(JSON.stringify(m.metadata.st_translator_tt)).toBe(before);
  await service.action('chat', 'm', 'clear', settings);
  const after = writes, restarted = new TranslationHost(port); restarted.observe(m);
  await restarted.migrateForRender('chat', 'm', settings); expect(writes).toBe(after);
});
for (const [name, source, html] of [
  ['짝 없는 대사', '"Hello *Soft*.', '"Hello <em>Soft</em>.'],
  ['서식 경계 교차', '*"Hello* Soft."', '<em>"Hello</em> Soft."'],
]) test(`4d 불확실한 호스트 구조는 미번역: ${name}`, () => {
  const { message } = oldRecord(source!, html!);
  expect(compose(planSource(source!), migrateLegacy(message, settings).record, 'translation').assessment.missing).toBe(1);
});
test('4d 번역문 따옴표 표기는 그대로, 중첩·번호 손상은 거부', () => {
  const { message } = oldRecord('"Hello *Soft*."', '"Hello <em>Soft</em>."');
  const map = (message.metadata.st_translator_tt as any)[0].map, key = Object.keys(map)[0]!;
  map[key] = '<x1>「안녕 <x2>부드럽게</x2>。」</x1>';
  expect(compose(planSource(message.content), migrateLegacy(message, settings).record, 'translation').content).toBe('「안녕 *부드럽게*。」');
  for (const value of ['<x1>안녕</x1><x2>부드럽게</x2>', '<x1>안녕 <x2>부드럽게</x1></x2>', '<x1>안녕 <x1>부드럽게</x1></x1>']) {
    map[key] = value;
    expect(compose(planSource(message.content), migrateLegacy(message, settings).record, 'translation').assessment.missing).toBe(1);
  }
});
test('4d 점검 완료와 미번역 잔여를 구분하며 쓰기 없음', async () => {
  const full = oldRecord('Hello.', 'Hello.').message;
  const partial = { ...oldRecord('Hello.\n\nUnknown.', 'Hello.').message, id: 'partial' };
  for (const m of [full, partial]) m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record: migrateLegacy(m, settings).record! }] };
  const before = JSON.stringify([full, partial]);
  const report = await auditLegacy({ recent: async () => [full, partial] }, 'chat', settings);
  expect(report.counts).toMatchObject({ migrated: 1, migratedPartial: 1, paragraph05: 2 });
  expect(report.rows[1]).toMatchObject({ kind: 'migrated', missing: 1 });
  expect(JSON.stringify([full, partial])).toBe(before);
});
test('4d 가짜 호스트 대사 3문단 이어받기, 옛 기록 불변·모델 요청 0', async () => {
  const source = '"Hello."\n\n"Hello *Soft*."\n\nHello.';
  const rows = [oldRecord('"Hello."', '"Hello."'), oldRecord('"Hello *Soft*."', '"Hello <em>Soft</em>."'), oldRecord('Hello.', 'Hello.')];
  await withHost({ store: { rebuildTrial: true, rebuildTail: 1 }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const metadata = { st_translator_tt: { 0: { v: 1, map: Object.assign({}, ...rows.map(r => (r.message.metadata.st_translator_tt as any)[0].map)), edited: {}, at: 123 } } };
    const before = JSON.stringify(metadata);
    h.messages.push({ ...makeMessage('m', source), metadata });
    const result = await h.render(h.messages[0]!); await settle();
    expect(result?.content).toBe('"안녕."\n\n"안녕 *부드럽게*."\n\n안녕.');
    expect(h.calls).toHaveLength(0); expect(h.counts.fullReads).toBe(0);
    const { [RECORD_KEY]: _, ...old } = h.messages[0]!.metadata!;
    expect(JSON.stringify(old)).toBe(before);
  });
});
