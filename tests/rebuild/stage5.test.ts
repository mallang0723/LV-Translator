import { expect, test } from 'bun:test';
import { TranslationHost, type HostPort } from '../../src/host/service';
import { RECORD_KEY, recordsFrom, type Message } from '../../src/host/records';
import type { Settings } from '../../src/core/engine';
import { fixture } from './fix4-dom.fixture';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { readFileSync } from 'node:fs';
const settings: Settings = { targetLanguage: '한국어', batchChars: 0, repairAttempts: 0 };
const source = '<p>First <b>word</b>.</p>\r\n\r\n<think>Keep every byte.</think>\r\n\r\nSecond paragraph.';
function setup(content = source) {
  const message: Message = { id: 'm', chatId: 'c', content, swipes: [content, 'Other swipe.'], swipeIndex: 0, swipeDates: [1, 2], metadata: { keep: { yes: true } } };
  let writes = 0;
  const port: HostPort = {
    readById: async () => structuredClone(message),
    writeRecordKey: async (_c, _m, key, value) => { writes++; message.metadata[key] = structuredClone(value); },
    complete: async req => ({ text: JSON.stringify(req.units.map(u => ({ id: u.id, text: `한국어로 옮겨진 문장입니다 ${u.text}` }))) }),
    ...{ writeSource: async (_c: string, _m: string, expected: Message, next: Message) => {
      if (JSON.stringify([message.content, message.swipes, message.swipeIndex]) !== JSON.stringify([expected.content, expected.swipes, expected.swipeIndex])) throw new Error('원문이 바뀌었습니다.');
      writes++; Object.assign(message, structuredClone(next)); return structuredClone(message);
    } },
  };
  return { message, port, service: new TranslationHost(port), writes: () => writes };
}

test('stage5 문단 클릭은 새 동작 없음, 대조 단추는 활성 연결', () => {
  const f = fixture(); let calls = 0;
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, eligible: () => true, status: () => '', run: async () => '',
    view: () => ({ attempted: true, assessment: { complete: false } }) as any, action: async () => { calls++; } } });
  try {
    const compare = f.doc.querySelector('[data-rebuild-action="compare"]')!;
    expect(compare.disabled).toBe(false);
    expect(f.body.handlers.has('click')).toBe(false);
    expect(calls).toBe(0);
    expect(readFileSync('src/frontend.ts', 'utf8')).toContain('openRebuildCompare');
  } finally { bridge.destroy(); f.restore(); }
});
test('stage5 대조는 의도적 원문을 읽기 전용으로 포함, 미리보기 저장 전 쓰기 없음, AI와 손수정 구분', async () => {
  const f = setup(); await f.service.run('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings);
  expect(editor.rows.some((r: any) => r.readOnly && r.source.includes('<think>'))).toBe(true);
  const row = editor.rows.find((r: any) => !r.readOnly)!;
  const before = f.writes(); const preview = await f.service.preview('c', 'm', editor.token, [row.id], settings);
  expect(f.writes()).toBe(before);
  const ai = preview.rows.find(r => r.id === row.id)!;
  await (f.service.edit as any)('c', 'm', editor.token, {}, settings, 'translation', undefined, { ai: { [row.id]: ai.text } });
  expect(recordsFrom(f.message).entries[0]!.record.outcomes[row.id]).toMatchObject({ state: 'translated', edited: false });
});
test('stage5 원문 수정은 해당 글자만, 태그·think·다른 문단·다른 스와이프 보존 및 위치 재귀속', async () => {
  const f = setup(); await f.service.run('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings), row = editor.rows.find(r => r.source.includes('First'))!;
  f.port.complete = async req => ({ text: JSON.stringify(req.units.map(u => ({ id: u.id, text: u.text.replace('First', 'Revised first') }))) });
  const before = structuredClone(f.message);
  await (f.service.edit as any)('c', 'm', editor.token, { [row.id]: '손수 고친 <b>문장</b>입니다.' }, settings, 'translation', undefined, { syncSource: true });
  expect(f.message.content).toBe(before.content.replace('First', 'Revised first'));
  expect(f.message.swipes).toEqual([f.message.content, before.swipes![1]!]);
  expect(f.message.metadata.keep).toEqual(before.metadata.keep);
  const after = await f.service.compare('c', 'm', settings);
  expect(after.rows.find(r => r.source.includes('Revised'))).toMatchObject({ text: '손수 고친 <b>문장</b>입니다.', edited: true });
  expect(after.rows.find(r => r.source === 'Second paragraph.')?.text).toBe(editor.rows.find(r => r.source === 'Second paragraph.')?.text);
});
for (const kind of ['stale', 'swipe', 'markup', 'boundary', 'request', 'write'] as const) test(`stage5 원문 수정 실패 ${kind}: 원문·기록 불변`, async () => {
  const f = setup(); await f.service.run('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings), row = editor.rows.find(r => r.source.includes('First'))!;
  f.port.complete = async req => {
    if (kind === 'request') throw new Error('실패');
    if (kind === 'stale') f.message.content += ' external';
    if (kind === 'swipe') { f.message.swipeIndex = 1; f.message.content = f.message.swipes![1]!; }
    return { text: JSON.stringify(req.units.map(u => ({ id: u.id, text: kind === 'markup' ? '<script>bad</script>' : kind === 'boundary' ? 'New\n\nparagraph' : u.text.replace('First', 'Revised') }))) };
  };
  if (kind === 'write') (f.port as any).writeSource = async () => { throw new Error('저장 실패'); };
  const before = structuredClone(f.message);
  await expect((f.service.edit as any)('c', 'm', editor.token, { [row.id]: '고친 <b>문장</b>입니다.' }, settings, 'translation', undefined, { syncSource: true })).rejects.toThrow();
  expect(f.message.metadata).toEqual(before.metadata); expect(f.message.swipes).toEqual(before.swipes);
  if (!['stale', 'swipe'].includes(kind)) expect(f.message.content).toBe(before.content);
});
test('stage5 개별 취소: 받은 문단 보존, 지연 응답 무시, 재시도 없음, 수동 이어가기 가능', async () => {
  const f = setup('First paragraph.\n\nSecond paragraph.'); let count = 0, started!: () => void, finish!: (value: any) => void;
  const waiting = new Promise<void>(r => started = r);
  const normal = f.port.complete;
  f.port.complete = async (req, signal) => { count++; if (count === 1) return normal(req, signal); started(); return new Promise(r => finish = r); };
  const task = f.service.run('c', 'm', { ...settings, batchChars: 20, repairAttempts: 3 });
  await waiting;
  await (f.service as any).cancel('c', 'm', settings);
  const view = await task;
  expect(view.translating).toBe(false); expect(view.assessment.missing).toBe(1); expect(view.assessment.translated).toBe(1);
  const saved = structuredClone(f.message.metadata);
  finish({ text: 'late' }); await Promise.resolve(); expect(f.message.metadata).toEqual(saved); expect(count).toBe(2);
  f.port.complete = normal;
  expect((await f.service.action('c', 'm', 'continue', settings)).assessment.complete).toBe(true);
});
test('stage5 진행 상태의 취소 단추는 활성, 다른 단추는 잠김', () => {
  const f = fixture(); const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => '번역 중…', run: async () => '', action: async () => {}, view: () => ({ attempted: true, translating: true, assessment: { complete: false } }) as any } });
  try { expect(f.doc.querySelector('[data-rebuild-cancel]')?.disabled).toBe(false); expect(f.doc.querySelector('[data-rebuild-action="compare"]')?.disabled).toBe(true); }
  finally { bridge.destroy(); f.restore(); }
});
test('stage5 Pocket 취소: 먼저 받은 카드 보존, 현재·나머지 카드 요청 중지', async () => {
  const f = setup('Body paragraph.'); await f.service.run('c', 'm', settings);
  let count = 0, started!: () => void, late!: (value: any) => void;
  const waiting = new Promise<void>(r => started = r), normal = f.port.complete;
  f.port.complete = async (req, signal) => { count++; if (count === 1) return normal(req, signal); started(); return new Promise(r => late = r); };
  const task = f.service.runCards('c', 'm', f.message.content, [['First card.'], ['Second card.'], ['Third card.']], settings, 'translation', async () => true);
  await waiting; await f.service.cancel('c', 'm', settings); await task;
  const saved = structuredClone(recordsFrom(f.message));
  expect(Object.values(saved.entries[0]!.cards ?? {})).toHaveLength(1); expect(count).toBe(2);
  expect(saved.entries[0]?.cancelled).toBe(true);
  late({ text: 'late' }); await Promise.resolve(); expect(recordsFrom(f.message)).toEqual(saved);
});
test('stage5 취소 기록은 재시작 뒤 자동 생성·복귀 보충을 억제한다', async () => {
  const { attachRuntime } = await import('../../src/host/spindle');
  const f = setup(); await f.service.run('c', 'm', settings); await f.service.cancel('c', 'm', settings);
  let calls = 0; f.port.complete = async () => { calls++; return { text: '[]' }; };
  const service = new TranslationHost(f.port); await service.read('c', 'm', settings);
  const runtime = attachRuntime({ on: () => () => {}, registerMessageContentProcessor() {} } as any, service, {
    settings: async () => settings, enabled: async () => true, automatic: async () => true, mode: () => 'translation', present() {}, notify() {},
  });
  try {
    await runtime.catchUp('c', 'm', f.message.content);
    await runtime.ended({ chatId: 'c', messageId: 'm', generationId: 'new-event', content: f.message.content } as any);
    expect(calls).toBe(0);
  } finally { runtime(); }
});
test('stage5 동일 원문 중복 문단: 두 곳 손수정해도 각 위치에 귀속하고 다른 스와이프 기록 유지', async () => {
  const f = setup('Same paragraph.\n\nSame paragraph.'); await f.service.run('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings), rows = editor.rows.filter(r => !r.readOnly);
  let i = 0; f.port.complete = async req => ({ text: JSON.stringify(req.units.map(u => ({ id: u.id, text: `Revised paragraph ${++i}.` }))) });
  await f.service.edit('c', 'm', editor.token, { [rows[0]!.id]: '첫째 고침', [rows[1]!.id]: '둘째 고침' }, settings, 'translation', undefined, { syncSource: true });
  const after = await f.service.compare('c', 'm', settings);
  expect(after.rows.filter(r => !r.readOnly).map(r => [r.source, r.text])).toEqual([['Revised paragraph 1.', '첫째 고침'], ['Revised paragraph 2.', '둘째 고침']]);
});
test('stage5 원문 동기화 없이 저장·AI 미리보기만 동기화 체크: 원문 쓰기 0회', async () => {
  const f = setup(); await f.service.run('c', 'm', settings); let sourceWrites = 0;
  f.port.writeSource = async () => { sourceWrites++; throw new Error('호출 금지'); };
  const editor = await f.service.compare('c', 'm', settings), row = editor.rows.find(r => !r.readOnly)!;
  await f.service.edit('c', 'm', editor.token, { [row.id]: '수정한 <b>문장</b>' }, settings, 'translation');
  await f.service.edit('c', 'm', editor.token, {}, settings, 'translation', undefined, { ai: { [row.id]: 'AI <b>문장</b>' }, syncSource: true });
  expect(f.message.content).toBe(source); expect(sourceWrites).toBe(0);
});
test('stage5 영어 원문 미리 계산 중 창 취소: 응답을 기다리지 않고 원문·기록 그대로', async () => {
  const f = setup(); await f.service.run('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings), row = editor.rows.find(r => !r.readOnly)!;
  let started!: () => void, late!: (v: any) => void;
  const wait = new Promise<void>(r => started = r), abort = new AbortController();
  f.port.complete = async () => { started(); return new Promise(r => late = r); };
  const before = structuredClone(f.message);
  const saving = f.service.edit('c', 'm', editor.token, { [row.id]: '고친 문장' }, settings, 'translation', undefined, { syncSource: true, signal: abort.signal });
  const rejected = saving.then(() => null, error => error);
  await wait; abort.abort(); expect((await rejected)?.message).toContain('취소');
  late({ text: 'late' }); await Promise.resolve(); expect(f.message).toEqual(before);
});
test('stage5 취소 뒤 손수정 저장과 늦게 시작한 Pocket 요청도 자동 취소 상태를 유지', async () => {
  const f = setup('First paragraph.\n\nSecond paragraph.');
  f.port.complete = async req => ({ text: JSON.stringify(req.units.slice(0, 1).map(u => ({ id: u.id, text: '받은 번역입니다.' }))) });
  await f.service.run('c', 'm', settings); await f.service.cancel('c', 'm', settings);
  const editor = await f.service.compare('c', 'm', settings), row = editor.rows.find(r => !r.readOnly)!;
  await f.service.edit('c', 'm', editor.token, { [row.id]: '직접 수정했습니다.' }, settings, 'translation');
  expect(recordsFrom(f.message).entries[0]?.cancelled).toBe(true);
  let calls = 0; f.port.complete = async () => { calls++; return { text: '[]' }; };
  await f.service.runCards('c', 'm', f.message.content, [['Late card.']], settings, 'translation', async () => true);
  expect(calls).toBe(0);
});
