import { expect, test } from 'bun:test';
import { TranslationHost, type HostPort } from '../../src/host/service';
import { RECORD_KEY, type Message } from '../../src/host/records';
import { hashText } from '../../src/adapter/keys';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';
const settings = { targetLanguage: 'Korean', repairAttempts: 0 };
const text = 'A paper lantern hangs above the desk.';
function memory() {
  const message: Message = { id: 'm', chatId: 'room', content: 'A quiet room.', swipes: ['A quiet room.', 'Another room.'], swipeDates: [10, 20], swipeIndex: 0,
    metadata: { st_translator_tt: { untouched: 'old' }, st_translator: { untouched: 'older' }, other: { keep: true } } };
  let calls = 0;
  const port: HostPort = {
    readById: async () => structuredClone(message),
    writeRecordKey: async (_c, _id, key, value) => { message.metadata[key] = structuredClone(value); },
    complete: async r => { calls++; return { text: JSON.stringify(r.units.map(u => ({ id: u.id, text: '책상 위에 종이등이 달려 있습니다.' }))) }; },
  };
  const service = new TranslationHost(port);
  return { message, port, service, get calls() { return calls; } };
}
test('카드 사전은 새 기록 안 스와이프별 저장·재시작 복원, 옛 기록 불변', async () => {
  const f = memory(), before = structuredClone(f.message.metadata);
  await f.service.run('room', 'm', settings);
  const view = await f.service.runCards('room', 'm', f.message.content, [[text]], settings, 'translation', async () => true);
  expect(view.cards?.[hashText(text)]).toContain('종이등');
  const { [RECORD_KEY]: saved, ...old } = f.message.metadata;
  expect(old).toEqual(before); expect((saved as any).entries[0].cards[hashText(text)]).toContain('종이등');
  expect((await new TranslationHost(f.port).read('room', 'm', settings)).cards).toEqual(view.cards);
  f.message.content = f.message.swipes![1]!; f.message.swipeIndex = 1;
  expect((await f.service.read('room', 'm', settings)).cards).toBeUndefined();
  f.message.content = f.message.swipes![0]!; f.message.swipeIndex = 0;
  const count = f.calls;
  await f.service.runCards('room', 'm', f.message.content, [[text]], settings, 'translation', async () => true);
  expect(f.calls).toBe(count);
  await f.service.run('room', 'm', settings);
  expect((await f.service.read('room', 'm', settings)).cards).toEqual(view.cards);
  expect((await f.service.action('room', 'm', 'primary', settings)).original).toBe(true);
  expect((await f.service.action('room', 'm', 'primary', settings)).original).toBe(false);
});

test('요청 중 스와이프 변경·설정 끔·새 생성은 카드 저장 차단', async () => {
  for (const change of ['swipe', 'disabled', 'generation']) {
    const f = memory(); let allowed = true;
    await f.service.run('room', 'm', settings);
    f.port.complete = async r => {
      if (change === 'swipe') { f.message.content = f.message.swipes![1]!; f.message.swipeIndex = 1; f.service.observe(f.message); }
      else allowed = false;
      return { text: JSON.stringify(r.units.map(u => ({ id: u.id, text: '책상 위에 종이등이 달려 있습니다.' }))) };
    };
    await f.service.runCards('room', 'm', 'A quiet room.', [[text]], settings, 'translation', async () => allowed);
    expect((f.message.metadata[RECORD_KEY] as any).entries.every((e: any) => !e.cards)).toBe(true);
  }
});

test('동시 탭의 같은 카드 요청은 직렬화·사전 재사용', async () => {
  const f = memory(); await f.service.run('room', 'm', settings); const before = f.calls;
  const run = () => f.service.runCards('room', 'm', f.message.content, [[text]], settings, 'translation', async () => true);
  await Promise.all([run(), run()]); expect(f.calls - before).toBe(1);
});

const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = String(h.sent.length); await h.send({ type: 'emu', id, op, args });
  return h.sent.findLast((r: any) => r.id === id && r.type === 'emu_result');
};
for (const [engine, cards] of [[false, true], [true, false], [false, false]]) test(`백엔드 게이트 engine=${engine} cards=${cards}: 요청 0`, async () => {
  await withHost({ store: { rebuildTrial: engine, translateCards: cards } }, async h => {
    h.messages.push(makeMessage('m', 'A quiet room.'));
    expect((await rpc(h, 'rebuild.cards', ['chat', 'm', 'A quiet room.', [[text]]])).ok).toBe(false);
    expect(h.calls).toHaveLength(0);
  });
});

test('스위치 저장·재개방·생성 중 차단·종료 후 본문과 카드 저장', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const old = structuredClone(h.store()), oldTt = structuredClone(h.ttConfig());
    expect((await rpc(h, 'lv.save', [{ rebuildTrial: true, translateCards: true, settings: old.defaults }])).ok).toBe(true);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).lv.translateCards).toBe(true);
    expect(h.sent.findLast(m => m.type === 'state').store.translateCards).toBe(true);
    expect(h.store()).toEqual(old); expect(h.ttConfig()).toEqual(oldTt);
    const message = makeMessage('m', 'A quiet room.'); h.messages.push(message);
    h.setComplete(async input => {
      const units = JSON.parse(input.messages.find((m: any) => m.role === 'user').content).units;
      return { content: JSON.stringify(units.map((u: any) => ({ id: u.id, text: '방 안에는 작은 종이등이 있습니다.' }))), finish_reason: 'stop' };
    });
    h.event('GENERATION_STARTED', { generationId: 'g', chatId: 'chat', targetMessageId: 'm', generationType: 'normal' }); await settle();
    expect((await rpc(h, 'rebuild.cards', ['chat', 'm', message.content, [[text]]])).ok).toBe(false);
    expect(h.calls).toHaveLength(0);
    await h.emit({ generationId: 'g', messageId: 'm', content: message.content, generationType: 'normal' });
    expect((await rpc(h, 'rebuild.action', ['chat', 'm', 'primary'])).ok).toBe(true);
    expect((await rpc(h, 'rebuild.cards', ['chat', 'm', message.content, [[text], ['The little bell is silver.']]])).ok).toBe(true);
    expect(h.calls).toHaveLength(3);
    expect(Object.keys((message.metadata![RECORD_KEY] as any).entries[0].cards)).toHaveLength(2);
    expect(h.readOptions.every((o: any) => Number.isInteger(o?.tail) && o!.tail! > 0)).toBe(true);
  });
});
