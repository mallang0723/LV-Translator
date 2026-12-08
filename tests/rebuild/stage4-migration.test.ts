import { expect, test } from 'bun:test';
import { rawSourceHash } from '../../src/shared';
import { blockKey } from '../../src/adapter/keys';
import { assess, type Settings } from '../../src/core/engine';
import { planSource } from '../../src/core/units';
import { compose } from '../../src/host/display';
import { identify, RECORD_KEY, type Message } from '../../src/host/records';
import { migrateLegacy, auditLegacy, type MigrationKind } from '../../src/host/migration';
import { TranslationHost, type HostPort, type View } from '../../src/host/service';
import { renderProcessor, spindlePort } from '../../src/host/spindle';

const settings: Settings = { targetLanguage: '한국어', repairAttempts: 0 };
// Actual 0.4.x shape: shared.TranslationRecord / translate.engine.translate.
export function oldMessage(source = 'First.\n\nSecond.', parts = ['첫째.', '둘째.']): Message {
  return { id: 'message', chatId: 'room', content: source, swipes: [source], swipeIndex: 0,
    metadata: { st_translator: { v: 1, entries: { [rawSourceHash(source)]: {
      parts, pieces: [], unit: 'paragraph', total: 2, truncatedPart: -1,
      status: parts.length === 2 ? 'done' : 'partial', updatedAt: 123, edited: [0],
    } }, pub: { v: 1, text: '기억 서재 공개본' } }, unrelated: { keep: true } } };
}
const legacy = (m: Message): any => Object.values((m.metadata.st_translator as any).entries)[0];
function changed(m: Message, content: string) { m.content = content; m.swipes = [content]; return m; }
const cases: Array<[string, () => Message, MigrationKind]> = [
  ['0.4 완전 일치', () => oldMessage(), 'inherited'],
  ['0.4 일부 번역', () => oldMessage(undefined, ['첫째.']), 'partial'],
  ['끝 개행만 바뀜', () => changed(oldMessage(), 'First.\n\nSecond.\n'), 'preserved'],
  ['원문 일부 편집', () => changed(oldMessage(), 'Edited.\n\nSecond.'), 'preserved'],
  ['단위 수 다름', () => { const m = oldMessage(); legacy(m).total = 3; return m; }, 'preserved'],
  ['통째 번역', () => { const m = oldMessage(); legacy(m).unit = 'whole'; return m; }, 'preserved'],
  ['잘린 문단 제외', () => { const m = oldMessage(); legacy(m).truncatedPart = 1; legacy(m).status = 'partial'; return m; }, 'partial'],
  ['보호 조각 대응 불명', () => { const m = oldMessage('<think>Thought.</think>\n\nSecond.', ['⟦0⟧', '둘째.']); legacy(m).pieces = ['<think>Thought.</think>']; return m; }, 'preserved'],
  ['HTML 섬의 안쪽은 추측하지 않음', () => oldMessage('<div data-lumiverse-html-island>First.</div>\n\nSecond.'), 'partial'],
  ['think 원문 유지와 본문 승계', () => oldMessage('<think>Thought.</think>\n\nSecond.'), 'inherited'],
  ['0.5 문단 키로 옛 판과 같은 이어받기', () => ({ ...oldMessage(), metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey('First.')]: '첫째.', [blockKey('Second.')]: '둘째.' }, edited: {}, view: '', at: 123 } } } }), 'inherited'],
  ['스와이프 삭제로 번호 밀림을 읽기 전용 보정', () => ({ ...oldMessage(), metadata: { st_translator_tt: { 1: { v: 1, map: { [blockKey('First.')]: '첫째.' }, edited: {}, view: '', at: 123 } } } }), 'partial'],
];
for (const [name, make, classification] of cases) test(`4단계 분류: ${name}`, () => {
  const m = make(), before = JSON.stringify(m), result = migrateLegacy(m, settings);
  expect(result.kind).toBe(classification); expect(result.reasons.length).toBeGreaterThan(0);
  expect(JSON.stringify(m)).toBe(before);
  if (result.record) {
    const plan = planSource(m.content, settings.rules), a = assess(plan, result.record);
    expect(a.complete).toBe(classification === 'inherited');
    expect(a.total).toBe(a.translated + a.intentional + a.missing);
    const display = compose(plan, result.record, 'translation', '', m.content);
    expect(display.assessment.complete).toBe(a.complete);
    if (a.complete) expect(display.assessment.total).toBe(display.assessment.translated + display.assessment.intentional);
  } else expect(result.kind).toBe('preserved');
});
test('이어받은 새 기록은 출처로 분류, 공개본은 이전 원본으로 사용하지 않음', () => {
  const m = oldMessage(), record = migrateLegacy(m, settings).record!;
  m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record }] };
  expect(migrateLegacy(m, settings).kind).toBe('migrated');
  expect(migrateLegacy({ ...m, metadata: { st_translator: { pub: { text: '공개본' } } } }, settings).kind).toBe('none');
});
for (const [label, text] of [
  ['동일 원문', 'First.\n\nSecond.'], ['끝 개행', 'First.\n\nSecond.\n'],
  ['정규화 충돌', '**First.**\n\nSecond.'], ['일부 편집', 'Edited.\n\nSecond.'],
  ['생각 블록', '<think>Thought.</think>\n\nFirst.'],
  ['HTML 섬', '<div data-lumiverse-html-island>First.</div>'], ['단위 수 변경', 'First.'],
]) test(`0.5.x 복원할 수 없는 서식 표식은 미번역: ${label}`, () => {
  const m = changed(oldMessage(), text!);
  m.metadata = { st_translator_tt: { 0: { v: 1, map: { [blockKey('First.')]: '<x0>첫째.</x0>', [blockKey('Second.')]: '둘째.⟪0⟫' }, edited: {}, view: '', at: 123 } } };
  const result = migrateLegacy(m, settings);
  expect(result.kind).toBe('partial');
  expect(assess(planSource(m.content), result.record).complete).toBe(false);
  expect(assess(planSource(m.content), result.record).translated).toBe(0);
});
test('실패/빈 번역/새 HTML/남은 봉인 표식은 완료로 승계하지 않음', () => {
  for (const text of ['', '<script>bad()</script>', '⟦0⟧', '<x0>번역</x0>']) {
    const result = migrateLegacy(oldMessage(undefined, [text]), settings);
    expect(result.kind).toBe('preserved'); expect(result.record).toBeUndefined();
  }
  const m = oldMessage(); legacy(m).status = 'error';
  expect(migrateLegacy(m, settings).kind).toBe('preserved');
});
function fake(m = oldMessage()) {
  let reads = 0; const writes: string[] = [], views: View[] = [];
  const port: HostPort = { readById: async () => { reads++; return structuredClone(m); },
    writeRecordKey: async (_c, _id, key, value) => { writes.push(key); m.metadata[key] = structuredClone(value); },
    complete: async () => { throw new Error('모델 호출 금지'); } };
  const service = new TranslationHost(port); service.observe(m, '');
  const processor = (enabled = true) => renderProcessor(service, { enabled: async () => enabled, settings: async () => settings,
    mode: () => 'translation', present: v => views.push(v), notify() {} });
  const ctx = { origin: 'render' as const, chatId: 'room', messageId: 'message', userId: '', isUser: false, content: m.content };
  return { m, writes, views, service, port, processor, ctx, reads: () => reads };
}
test('화면 한 건만 승계, 반복/재시작은 재저장 없음, 옛 키 쓰기 0, 모델 호출 0', async () => {
  const f = fake(), before = JSON.stringify(f.m.metadata);
  await Promise.all([f.processor()(f.ctx), f.processor()(f.ctx)]);
  expect(f.views.at(-1)?.assessment.complete).toBe(true);
  expect(f.writes).toEqual([RECORD_KEY]); expect(f.reads()).toBe(0);
  await f.processor()(f.ctx); expect(f.writes).toHaveLength(1);
  const restarted = fake(structuredClone(f.m)); await restarted.processor()(restarted.ctx);
  expect(restarted.writes).toHaveLength(0);
  const { [RECORD_KEY]: _new, ...old } = f.m.metadata;
  expect(JSON.stringify(old)).toBe(before);
});
test('보존 안내·새로 번역 입구, 판정 표시가 재시작/지우기 뒤에도 유지', async () => {
  const f = fake(changed(oldMessage(), 'Changed.'));
  await f.processor()(f.ctx);
  expect(f.views.at(-1)?.status).toContain('이전 번역 있음(옛 형식)');
  expect(f.views.at(-1)?.assessment.complete).toBe(false);
  expect(f.writes).toEqual([RECORD_KEY]);
  const restarted = fake(structuredClone(f.m)); await restarted.processor()(restarted.ctx);
  expect(restarted.writes).toHaveLength(0);
});
test('OFF와 저장 origin에는 이전/조회/쓰기 0', async () => {
  const f = fake();
  expect(await f.processor(false)(f.ctx)).toBeUndefined();
  expect(await f.processor()({ ...f.ctx, origin: 'update' })).toBeUndefined();
  expect(f.reads()).toBe(0); expect(f.writes).toHaveLength(0);
});
test('dry-run은 현재 방 설정 tail만 조회, 어떤 쓰기도 없음, 메시지별 사유와 수치', async () => {
  const rows = cases.map(([, make], i) => ({ ...make(), id: `m${i}` }));
  const before = JSON.stringify(rows), reads: unknown[] = []; let writes = 0;
  const port = spindlePort({ host: { lumiverseVersion: '1.3.0' }, chat: {
    getMessages: async (...args: unknown[]) => { reads.push(args); return rows; }, updateMessage: async () => { writes++; },
  } } as any, { tail: 12, notify() {} });
  const result = await auditLegacy(port, 'room', settings);
  expect(reads).toEqual([['room', { tail: 12 }]]); expect(writes).toBe(0);
  expect(result.rows).toHaveLength(12); expect(result.counts).toEqual({ inherited: 3, partial: 4, preserved: 5, conflict: 0, migrated: 0, migratedPartial: 0, existing: 0, paragraph05: 2 });
  expect(result.rows.every(r => r.reasons.length > 0)).toBe(true);
  expect(JSON.stringify(rows)).toBe(before);
});

test('부분 승계 뒤 이어가기는 미번역만 요청하며 손수정 시각 보존', async () => {
  const f = fake(oldMessage(undefined, ['첫째.'])); await f.processor()(f.ctx);
  const requested: string[] = [];
  f.port.complete = async request => { requested.push(...request.units.map(u => u.text)); return { text: JSON.stringify(request.units.map(u => ({ id: u.id, text: '둘째.' }))) }; };
  const result = await f.service.continue('room', 'message', settings, 'translation', undefined, '');
  expect(requested).toEqual(['Second.']); expect(result.assessment.complete).toBe(true);
  const record = (f.m.metadata[RECORD_KEY] as any).entries[0].record;
  expect(record.outcomes['u0:6']).toMatchObject({ text: '첫째.', edited: true, at: 123 });
  await f.service.action('room', 'message', 'clear', settings, 'translation', '');
  const before = f.writes.length; await f.processor()(f.ctx);
  expect(f.writes).toHaveLength(before); expect(f.views.at(-1)?.attempted).toBe(false);
});
test('승계 저장 실패는 판정 완료로 표시하지 않고 다음 render에서 재시도', async () => {
  const f = fake(), write = f.port.writeRecordKey; let failing = true;
  f.port.writeRecordKey = async (...args) => { if (failing) throw new Error('저장 실패'); await write(...args); };
  await f.processor()(f.ctx); expect(f.writes).toHaveLength(0); expect(f.views.at(-1)?.attempted).toBe(false);
  failing = false; await f.processor()(f.ctx); expect(f.writes).toEqual([RECORD_KEY]);
});
test('판정 중 OFF·원문 변경·새 기록 도착은 저장하지 않는다', async () => {
  for (const change of ['off', 'source', 'record']) {
    const f = fake();
    await f.service.migrateForRender('room', 'message', settings, '', async () => {
      if (change === 'off') return false;
      const m = structuredClone(f.m);
      if (change === 'source') changed(m, 'Changed.');
      else m.metadata[RECORD_KEY] = { version: 1, entries: [{ identity: identify(m), record: migrateLegacy(m, settings).record }] };
      f.service.observe(m, ''); return true;
    });
    expect(f.writes).toHaveLength(0);
  }
});
test('쓰기 큐를 기다리는 동안 새 기록 도착 시 이전 후보가 덮어쓰지 않음', async () => {
  const m = oldMessage(); let writes = 0, release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const port = spindlePort({ host: { lumiverseVersion: '1.3.0' }, chat: { updateMessage: async () => { writes++; if (writes === 1) await gate; } } } as any, { notify() {} });
  port.observe!(m);
  const initial = { version: 1 as const, entries: [] };
  const blocking = port.writeRecordKey('room', 'message', RECORD_KEY, initial);
  const waiting = port.writeRecordKey('room', 'message', RECORD_KEY, initial, undefined, structuredClone(m));
  const rejected = waiting.then(() => '', (error: Error) => error.message);
  release(); await blocking; expect(await rejected).toContain('바뀌어'); expect(writes).toBe(1);
});
