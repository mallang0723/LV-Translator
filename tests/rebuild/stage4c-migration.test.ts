import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { legacyInline } from '../../src/host/legacy-inline';
import { blockKey } from '../../src/adapter/keys';
import { migrateLegacy, auditLegacy } from '../../src/host/migration';
import { identify, RECORD_KEY, type Message } from '../../src/host/records';
import { compose } from '../../src/host/display';
import { planSource } from '../../src/core/units';
import { withHost, makeMessage, settle } from '../helpers/fake-host';

const settings = { targetLanguage: '한국어' };
const vendor = readFileSync('src/vendor/tt-1.10.0/personal-extension/extension.js', 'utf8');
const extract = (name: string) => { const start = vendor.indexOf(`  function ${name}(`); return vendor.slice(start, vendor.indexOf('\n  }\n', start) + 5); };
const wrappers = vendor.match(/  const WRAPPER_TAGS = .*;/)![0];
const serialize = new Function(`${wrappers}\n${extract('serializeUnit')}\nreturn serializeUnit;`)();
const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
const cases = [
  ['기울임', 'She *walks* away.', 'She <em>walks</em> away.', '그녀는 <x1>걷는다</x1>.', '그녀는 *걷는다*.'],
  ['굵게와 기울임', '**Bold** and *soft*.', '<strong>Bold</strong> and <em>soft</em>.', '<x1>굵게</x1> 그리고 <x2>부드럽게</x2>.', '**굵게** 그리고 *부드럽게*.'],
  ['중첩', '**Bold and *soft***.', '<strong>Bold and <em>soft</em></strong>.', '<x1>굵고 <x2>부드럽게</x2></x1>.', '**굵고 *부드럽게***.'],
  ['같은 서식 반복', '_One_ and _two_.', '<em>One</em> and <em>two</em>.', '<x1>하나</x1> 그리고 <x2>둘</x2>.', '_하나_ 그리고 _둘_.'],
  ['코드 원자', 'Use `x()` now.', 'Use <code>x()</code> now.', '지금 ⟪1⟫ 사용.', '지금 `x()` 사용.'],
  ['링크', 'Open [the page](https://example.invalid "Page").', 'Open <a href="https://example.invalid" title="Page">the page</a>.', '<x1>페이지</x1> 열기.', '[페이지](https://example.invalid "Page") 열기.'],
  ['링크 안 서식', 'Open [*page*](https://example.invalid).', 'Open <a href="https://example.invalid"><em>page</em></a>.', '<x1><x2>페이지</x2></x1> 열기.', '[*페이지*](https://example.invalid) 열기.'],
  ['HTML 표기', 'A <em class="action">step</em> and <strong>word</strong>.', 'A <em class="action">step</em> and <strong>word</strong>.', '<x1>걸음</x1>과 <x2>말</x2>.', '<em class="action">걸음</em>과 <strong>말</strong>.'],
  ['서식 안 원자', '*Use `x()`* and `y()`.', '<em>Use <code>x()</code></em> and <code>y()</code>.', '<x1>⟪1⟫ 사용</x1> 그리고 ⟪2⟫.', '*`x()` 사용* 그리고 `y()`.'],
];
function message(source: string, visible: string, translation: string): Message {
  return { id: 'm', chatId: 'chat', content: source, swipes: [source], swipeIndex: 0,
    metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey(visible)]: translation }, edited: {}, at: 123 } } } };
}
for (const [name, source, html, translation, expected] of cases as string[][]) test(`4c vendor 실제 DOM 직렬화와 복원: ${name}`, () => {
  const dom = new JSDOM(`<p>${html}</p>`), p = dom.window.document.querySelector('p');
  try {
    const original = serialize([...p.childNodes]);
    const ledger = legacyInline(source!)!;
    expect(ledger.serialized).toBe(original.src);
    expect(ledger.wrappers.map(w => w.tag)).toEqual(original.wrappers.map((n: Element) => n.tagName.toLowerCase()));
    expect(ledger.atoms).toHaveLength(original.atoms.length);
    const marks = (s: string) => s.match(/<\/?x\d+>|⟪\d+⟫/g) ?? [];
    expect(marks(original.src)).toEqual(marks(translation!));
    const m = message(source!, p.textContent, translation!), before = JSON.stringify(m);
    const result = migrateLegacy(m, settings), view = compose(planSource(source!), result.record, 'translation');
    expect(view.assessment.missing).toBe(0); expect(view.content).toBe(expected!);
    expect(JSON.stringify(m)).toBe(before);
  } finally { dom.window.close(); }
});
for (const [name, source, visible, translation] of [
  ['서식 부족', '*One* and *two*.', 'One and two.', '<x1>하나</x1> 둘.'],
  ['서식 초과', '*One*.', 'One.', '<x1>하나</x1><x2>둘</x2>.'],
  ['중첩 다름', '**One *two***.', 'One two.', '<x1>하나</x1><x2>둘</x2>.'],
  ['교차 닫힘', '**One *two***.', 'One two.', '<x1>하나<x2>둘</x1></x2>.'],
  ['번호 중복', '*One* and *two*.', 'One and two.', '<x1>하나</x1><x1>둘</x1>.'],
  ['원자 누락', 'Use `x()` and `y()`.', 'Use x() and y().', '사용 ⟪1⟫.'],
  ['원자 중복', 'Use `x()`.', 'Use x().', '사용 ⟪1⟫⟪1⟫.'],
  ['원자 순서 변경', 'Use `x()` and `y()`.', 'Use x() and y().', '사용 ⟪2⟫⟪1⟫.'],
  ['해제 안 된 SEAL', '*One*.', 'One.', '<x1>하나 ⟦1⟧</x1>.'],
  ['모호한 원문', '*One.', 'One.', '<x1>하나</x1>.'],
]) test(`4c 대응 불확실하면 미번역: ${name}`, () => {
  const m = message(source!, visible!, translation!), result = migrateLegacy(m, settings);
  expect(compose(planSource(source!), result.record, 'translation').assessment.missing).toBe(1);
});
test('4c 출처 있는 새 기록은 이어받음 완료, 독립 번역은 충돌, 점검 쓰기 0', async () => {
  const m = message('First.', 'First.', '첫째.'), record = migrateLegacy(m, settings).record!;
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }] };
  const before = JSON.stringify(m);
  expect(migrateLegacy(m, settings).kind).toBe('migrated');
  const report = await auditLegacy({ recent: async () => [m] }, 'chat', settings);
  expect(report.counts).toMatchObject({ migrated: 1, conflict: 0 }); expect(JSON.stringify(m)).toBe(before);
  record.outcomes['u0:6'] = { state: 'translated', text: '따로 만든 번역.' };
  expect(migrateLegacy(m, settings).kind).toBe('conflict');
});
for (const tail of [1, 2, 3]) for (const first of ['render', 'prepare']) test(`4c 조회 ${tail}, ${first} 먼저여도 최근 메시지 이어받음 동일`, async () => {
  await withHost({ store: { rebuildTrial: true, rebuildTail: tail }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    for (let i = 0; i < 4; i++) h.messages.push({ ...makeMessage(`m${i}`, `First ${i}.`), metadata: message(`First ${i}.`, `First ${i}.`, `첫째 ${i}.`).metadata });
    const before = h.messages.map(m => JSON.stringify(m.metadata));
    if (first === 'prepare') await h.send({ type: 'emu', id: 'prepare', op: 'rebuild.prepare', args: ['chat'] });
    const rendered = await Promise.all(h.messages.map(m => h.render(m).catch(() => undefined)));
    await settle();
    expect(h.messages.filter(m => m.metadata?.[RECORD_KEY])).toHaveLength(tail);
    expect(rendered.slice(-tail).every(v => v?.content.startsWith('첫째'))).toBe(true);
    expect(h.readOptions).toEqual([{ tail }]); expect(h.counts.fullReads).toBe(0); expect(h.calls).toHaveLength(0);
    h.messages.forEach((m, i) => { const { [RECORD_KEY]: _, ...old } = m.metadata!; expect(JSON.stringify(old)).toBe(before[i]!); });
  });
});

test('4c v14 부분 이어받음의 미번역 서식만 보충, 손수정·명시적 지우기 보존', async () => {
  const { TranslationHost } = await import('../../src/host/service');
  const { migrationStamp } = await import('../../src/host/migration');
  const source = 'First.\n\nShe *walks* away.';
  const m = message(source, 'First.', '첫째.');
  (m.metadata.st_translator_tt as any)[0].map[blockKey('She walks away.')] = '그녀는 <x1>걷는다</x1>.';
  const record = migrateLegacy(m, settings).record!;
  record.outcomes['u8:25'] = { state: 'pending' };
  record.outcomes['u0:6'] = { state: 'translated', text: '직접 고친 첫째.', migrated: '0.5', edited: true, at: 99 };
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }],
    migrations: [{ identity: identify(m), stamp: migrationStamp(m, settings), kind: 'partial', reasons: ['v14 부분 승계'] }] };
  let writes = 0;
  const service = new TranslationHost({ readById: async () => m,
    writeRecordKey: async (_c, _i, key, value) => { writes++; m.metadata[key] = structuredClone(value); },
    complete: async () => { throw Error('모델 요청 금지'); } });
  service.observe(m);
  await service.migrateForRender('chat', 'm', settings);
  const saved = (m.metadata[RECORD_KEY] as any).entries[0].record;
  expect(compose(planSource(source), saved, 'translation').assessment.missing).toBe(0);
  expect(saved.outcomes['u0:6']).toEqual(record.outcomes['u0:6']); expect(writes).toBe(1);
  await service.migrateForRender('chat', 'm', settings); expect(writes).toBe(1);
  await service.action('chat', 'm', 'clear', settings);
  const afterClear = writes;
  const restarted = new TranslationHost({ readById: async () => m,
    writeRecordKey: async () => { writes++; }, complete: async () => { throw Error('모델 요청 금지'); } });
  restarted.observe(m); await restarted.migrateForRender('chat', 'm', settings); expect(writes).toBe(afterClear);
});

test('4c 출처 없는 독립 새 기록도 옛 번역과 같으면 충돌 아님', () => {
  const m = message('First.', 'First.', '첫째.'), record = migrateLegacy(m, settings).record!;
  record.outcomes['u0:6'] = { state: 'translated', text: '첫째.' };
  record.signature = 'independent';
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }] };
  expect(migrateLegacy(m, settings).kind).toBe('existing');
});
test('4c HTML 원자 내부의 서식은 vendor처럼 따로 번호를 만들지 않음', () => {
  const dom = new JSDOM('<p>A <kbd><em>key</em></kbd> and <em>word</em>.</p>');
  try {
    const p = dom.window.document.querySelector('p'), old = serialize([...p.childNodes]);
    expect(old.src).toBe('A ⟪1⟫ and <x1>word</x1>.');
    // Unknown atom child syntax is deliberately not guessed from its visible key.
    const m = message('A <kbd><em>key</em></kbd> and *word*.', p.textContent, '⟪1⟫과 <x1>말</x1>.');
    expect(compose(planSource(m.content), migrateLegacy(m, settings).record, 'translation').assessment.missing).toBe(1);
  } finally { dom.window.close(); }
});

test('4c tail 조회 중 편집 이벤트가 먼저 와도 전체 준비를 기다린 뒤 렌더', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildTail: 3 }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    for (let i = 0; i < 3; i++) h.messages.push({ ...makeMessage(`m${i}`, `First ${i}.`), metadata: message(`First ${i}.`, `First ${i}.`, `첫째 ${i}.`).metadata });
    let release!: () => void, reading!: () => void;
    const gate = new Promise<void>(r => { release = r; }), started = new Promise<void>(r => { reading = r; });
    const read = h.api.chat.getMessages;
    h.api.chat.getMessages = async (...args: any[]) => { reading(); await gate; return read(...args); };
    const prepare = h.send({ type: 'emu', id: 'prepare', op: 'rebuild.prepare', args: ['chat'] });
    await started;
    h.event('MESSAGE_EDITED', { chatId: 'chat', message: h.messages[2]! }); await settle();
    const renders = h.messages.map(m => h.render(m));
    await settle();
    const earlyWrites = h.updates.length;
    release(); await prepare; await Promise.all(renders); await settle();
    expect(earlyWrites).toBe(0);
    expect(h.messages.filter(m => m.metadata?.[RECORD_KEY])).toHaveLength(3);
    expect(h.readOptions).toEqual([{ tail: 3 }]);
  });
});

test('4c HTML 인라인 code 원자는 기존 보호 단위를 유지하며 앞뒤 문장을 이어받음', () => {
  const source = 'Use <code>x()</code> now.';
  const dom = new JSDOM(`<p>${source}</p>`);
  try {
    const p = dom.window.document.querySelector('p'), serialized = serialize([...p.childNodes]);
    expect(serialized.src).toBe('Use ⟪1⟫ now.');
    const m = message(source, p.textContent, '사용 ⟪1⟫ 지금.'), before = JSON.stringify(m);
    const view = compose(planSource(source), migrateLegacy(m, settings).record, 'translation');
    expect(view.content).toBe('사용 <code>x()</code> 지금.'); expect(view.assessment.missing).toBe(0);
    expect(JSON.stringify(m)).toBe(before);
  } finally { dom.window.close(); }
});

test('4c 번역문 안 새 마크다운으로 서식 구조가 달라져도 미번역', () => {
  const m = message('*Soft*.', 'Soft.', '<x1>**다른 서식**</x1>.');
  const view = compose(planSource(m.content), migrateLegacy(m, settings).record, 'translation');
  expect(view.assessment.missing).toBe(1);
});
test('4c 조회 도중 켬/끔으로 초기화하면 오래된 조회가 새 캐시를 덮지 않음', async () => {
  const { spindlePort } = await import('../../src/host/spindle');
  let release!: (rows: unknown[]) => void;
  const delayed = new Promise<unknown[]>(r => { release = r; }); let reads = 0;
  const api: any = { host: { lumiverseVersion: '1.3.0' }, chat: { getMessages: async (_chat: string, opts: any) => {
    expect(opts).toEqual({ tail: 1 }); return ++reads === 1 ? delayed : [{ id: 'm', content: 'New.', metadata: {} }];
  } } };
  const port = spindlePort(api, { tail: 1, notify() {} });
  const old = port.prepare('chat', 'user'); port.reset('user');
  await port.prepare('chat', 'user'); release([{ id: 'm', content: 'Old.', metadata: {} }]); await old;
  expect(port.peek!('chat', 'm', 'user')?.content).toBe('New.'); expect(reads).toBe(2);
});

test('4c 켬 저장→표시 무효화→3/3 이어받기→점검→끔: 모델 요청·옛 키 변경 0', async () => {
  const { createEngineSwitchWatch } = await import('../../src/host/engine-switch');
  await withHost({ store: { rebuildTrial: false, rebuildTail: 1 }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const source = 'First.\n\nShe *walks* away.\n\n**Bold** and *soft*.';
    const m = { ...makeMessage('m', source), metadata: message(source, 'First.', '첫째.').metadata };
    const map = (m.metadata.st_translator_tt as any)[0].map;
    map[blockKey('She walks away.')] = '그녀는 <x1>걷는다</x1>.';
    map[blockKey('Bold and soft.')] = '<x1>굵게</x1> 그리고 <x2>부드럽게</x2>.';
    h.messages.push(m); const old = JSON.stringify(m.metadata), notices: string[] = [], renders: Promise<any>[] = [];
    expect(await h.render(m)).toBeUndefined(); expect(h.readOptions).toHaveLength(0);
    const rpc = async (op: string, args: unknown[]) => {
      const id = `${op}.${h.sent.length}`; await h.send({ type: 'emu', id, op, args });
      const reply = h.sent.findLast(v => v.type === 'emu_result' && v.id === id); expect(reply.ok).toBe(true); return reply.data;
    };
    const watch = createEngineSwitchWatch({ prepare: () => rpc('rebuild.prepare', ['chat']), notify: s => notices.push(s),
      invalidate: () => { renders.push(h.render(m)); } });
    const send = h.api.sendToFrontend;
    h.api.sendToFrontend = (v: any, uid: string) => { send(v, uid); if (v.type === 'rebuild_view' && v.view.rendered) watch.rendered(v.view.chatId, v.view.messageId); };
    try {
      await rpc('lv.save', [{ chatId: 'chat', rebuildTrial: true, rebuildTail: 1, settings: h.store().defaults }]);
      await watch.change(true, 'chat', ['m']); await Promise.all(renders); await settle();
      expect((await renders[0])?.content).toBe('첫째.\n\n그녀는 *걷는다*.\n\n**굵게** 그리고 *부드럽게*.');
      const saved = (m.metadata[RECORD_KEY] as any).entries[0].record;
      expect(compose(planSource(source), saved, 'translation').assessment).toMatchObject({ translated: 3, missing: 0, complete: true });
      const beforeAudit = JSON.stringify(h.messages), writes = h.updates.length;
      expect((await rpc('rebuild.migration.audit', ['chat'])).counts).toMatchObject({ migrated: 1, conflict: 0 });
      expect(JSON.stringify(h.messages)).toBe(beforeAudit); expect(h.updates).toHaveLength(writes);
      await rpc('lv.save', [{ chatId: 'chat', rebuildTrial: false }]);
      await watch.change(false, 'chat', ['m']); expect(await renders.at(-1)).toEqual({ content: source });
      expect(h.calls).toHaveLength(0); expect(h.counts.fullReads).toBe(0);
      const { [RECORD_KEY]: _, ...legacy } = m.metadata; expect(JSON.stringify(legacy)).toBe(old); expect(notices).toEqual([]);
    } finally { watch.clear(); }
  });
});

test('4c 옛 출처와 새 보충이 섞여도 다른 내용의 충돌이 없으면 이어받음으로 구분', () => {
  const m = message('First.\n\nSecond.', 'First.', '첫째.'), record = migrateLegacy(m, settings).record!;
  record.outcomes['u8:15'] = { state: 'translated', text: '새로 보충한 둘째.' }; record.signature = 'independent';
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }] };
  expect(migrateLegacy(m, settings).kind).toBe('migrated');
  (m.metadata.st_translator_tt as any)[0].map[blockKey('Second.')] = '다른 옛 둘째.';
  expect(migrateLegacy(m, settings).kind).toBe('conflict');
});
