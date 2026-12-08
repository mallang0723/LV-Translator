import { expect, test } from 'bun:test';
import { TranslationHost, type HostPort, type View } from '../../src/host/service';
import { renderProcessor } from '../../src/host/spindle';
import { RECORD_KEY, recordsFrom, type Message } from '../../src/host/records';

async function fixture(source: string, omitFirst = false) {
  const message: Message = { id: 'm', chatId: 'c', content: source, metadata: {} };
  let calls = 0;
  const port: HostPort = {
    readById: async () => structuredClone(message),
    writeRecordKey: async (_c, _m, key, value) => { message.metadata[key] = structuredClone(value); },
    complete: async req => { calls++; return { text: JSON.stringify(req.units.filter((_u, i) => !omitFirst || i !== 0).map((u, i) => ({ id: u.id, text: `번역${i + 1}` }))) }; },
  };
  const service = new TranslationHost(port), settings = { targetLanguage: '한국어', repairAttempts: 0 };
  const saved = await service.run('c', 'm', settings, 'translation', undefined, undefined, '');
  const views: View[] = [];
  const process = renderProcessor(service, { settings: async () => settings, enabled: async () => true,
    mode: () => 'translation', present: view => { views.push(view); }, notify: () => {} });
  return { message, saved, views, calls: () => calls, render: (content: string) => process({ origin: 'render', chatId: 'c', messageId: 'm', content, isUser: false, userId: '' }) };
}

test('fix2-1a 앞 보호 블록이 빠진 render에도 남은 단위 전부 합성', async () => {
  const f = await fixture('<think>Private.</think>\nFirst.\n\nSecond.');
  expect((await f.render('First.\n\nSecond.'))?.content).toBe('번역1\n\n번역2');
  expect(f.views.at(-1)?.assessment.complete).toBe(true);
  expect(f.views.at(-1)?.status).toBe('번역 완료');
});
test('fix2-1b 끝 공백과 개행이 빠진 render에도 전부 합성', async () => {
  const f = await fixture('First.\n\nSecond.  \n');
  expect((await f.render('First.\n\nSecond.'))?.content).toBe('번역1\n\n번역2');
  expect(f.views.at(-1)?.status).toBe('번역 완료');
});
test('fix2-1c 임의 중간 줄 삭제는 찾은 단위만 합성하고 방에 누락·재시도 표시', async () => {
  const source = '<think>Private.</think>\nFirst.\n\nRemoved.\n\nLast. \n';
  const f = await fixture(source);
  expect((await f.render('First.\n\nLast.'))?.content).toBe('번역1\n\n번역3');
  expect(f.views.at(-1)?.assessment.complete).toBe(false);
  expect(f.views.at(-1)?.status).toBe('1개 문단 표시 안 됨');
  expect(f.views.at(-1)?.actions).toHaveLength(1);
  expect(recordsFrom(f.message).entries[0]?.record.source).toBe(source);
  expect(Object.keys(recordsFrom(f.message).entries[0]!.identity)).toEqual(['hash']);
  expect(f.message.content).toBe(source);
  expect(f.calls()).toBe(1);
  expect(f.message.metadata[RECORD_KEY]).toBeDefined();
});
test('fix2-1d 반복 문단은 미번역 첫 등장도 소비하여 두 번째 번역을 첫 위치에 붙이지 않음', async () => {
  const f = await fixture('<think>Private.</think>\nRepeat.\n\nMiddle.\n\nRepeat.', true);
  expect((await f.render('Repeat.\n\nMiddle.\n\nRepeat.'))?.content).toBe('Repeat.\n\n번역1\n\n번역2');
  expect(f.views.at(-1)?.status).toBe('1개 문단 미번역');
});
test('fix2-1e 반복 문단의 서로 다른 번역은 등장 순서를 유지', async () => {
  const f = await fixture('Repeat.\n\nMiddle.\n\nRepeat.\n');
  expect((await f.render('Repeat.\n\nMiddle.\n\nRepeat.'))?.content).toBe('번역1\n\n번역2\n\n번역3');
});
test('fix2-1f 저장과 실제 render를 구분하며 매 render의 누락 상태를 새로 평가', async () => {
  const f = await fixture('First.\n\nSecond.\n');
  expect(f.saved.rendered).toBe(false);
  await f.render('First.');
  expect(f.views.at(-1)?.rendered).toBe(true);
  expect(f.views.at(-1)?.assessment.complete).toBe(false);
  expect((await f.render('First.\n\nSecond.'))?.content).toBe('번역1\n\n번역2');
  expect(f.views.at(-1)?.assessment.complete).toBe(true);
  expect(f.views.at(-1)?.actions).toHaveLength(0);
  expect(f.calls()).toBe(1);
});
