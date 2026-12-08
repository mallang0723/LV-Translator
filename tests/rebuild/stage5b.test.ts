import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { blockKey } from '../../src/adapter/keys';
import { PEER_ID } from '../../src/adapter/contract';
import { RECORD_KEY } from '../../src/host/records';
import fixture from '../fixtures/translator-contract.json';

const opts = { store: { rebuildTrial: true, rebuildTail: 3, rebuildRepairs: 1 }, caps: { 'chat-lean-messages-v1': 1 } };
async function rpc(h: any, op: string, args: unknown[], id = op) {
  await h.send({ type: 'emu', id, op, args }); await settle();
  return h.sent.findLast((m: any) => m.type === 'emu_result' && m.id === id);
}
const complete = async (req: any) => ({ finish_reason: 'stop', content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '옮긴 문장입니다.' }))) });
test('5b 일괄: 현재 방 설정 tail, 승계 완료 제외, 부분만 보충, 옛 키 불변', async () => {
  await withHost(opts, async h => {
    const old = { 0: { v: 1, map: { [blockKey('First.')]: '첫 문장.' }, edited: {}, at: 1 } };
    h.messages.push(makeMessage('outside', 'Outside.'), { ...makeMessage('inherited', 'First.'), metadata: { st_translator_tt: old } },
      { ...makeMessage('partial', 'First.\n\nSecond.'), metadata: { st_translator_tt: old } }, makeMessage('fresh', 'Third.'));
    h.setComplete(complete);
    const r = await rpc(h, 'rebuild.bulk', ['chat', []]);
    expect(r?.ok).toBe(true); expect(r.data).toMatchObject({ done: 2, partial: 0, failed: 0 });
    expect(h.calls).toHaveLength(2); expect(h.readOptions).toEqual([{ tail: 3 }]);
    expect(h.messages[0]!.metadata).toBeUndefined();
    expect(h.messages[1]!.metadata!.st_translator_tt).toEqual(old);
    expect(h.messages[2]!.metadata!.st_translator_tt).toEqual(old);
    expect(JSON.stringify(h.calls)).not.toContain('First.');
  });
});
test('5b 생성 중 및 OFF 일괄 진입은 조회·쓰기·요청 없음', async () => {
  for (const enabled of [true, false]) await withHost({ ...opts, store: { ...opts.store, rebuildTrial: enabled } }, async h => {
    if (enabled) h.event('GENERATION_STARTED', { chatId: 'chat', generationId: 'g', generationType: 'normal' });
    expect((await rpc(h, 'rebuild.bulk', ['chat', []]))?.ok).toBe(false);
    expect(h.readOptions).toHaveLength(0); expect(h.calls).toHaveLength(0); expect(h.updates).toHaveLength(0);
  });
});
test('5b 새 번역 저장·손수정 공개본 = OFF 계약 공개본, 옛 entries 보존', async () => {
  await withHost(opts, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const old = { v: 1, entries: { preserved: { original: true } } };
    const m = { ...makeMessage('m', fixture.content), metadata: { st_translator: old } }; h.messages.push(m);
    h.setComplete(async req => ({ finish_reason: 'stop', content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any, i: number) => ({ id: u.id, text: i ? '한국어(He sighed.)' : '등불은 꺼져 있었다.' }))) }));
    expect((await rpc(h, 'rebuild.run', ['chat', 'm']))?.ok).toBe(true);
    const editor = (await rpc(h, 'rebuild.compare', ['chat', 'm'])).data;
    await rpc(h, 'rebuild.edit', ['chat', 'm', editor.token, {}, { ai: { [editor.rows[0].id]: '임시 번역.' } }]);
    const next = (await rpc(h, 'rebuild.compare', ['chat', 'm'])).data;
    await rpc(h, 'rebuild.edit', ['chat', 'm', next.token, { [next.rows[0].id]: '등불은 꺼져 있었다.' }]);
    const own = (m.metadata as any).st_translator;
    expect(own.pub).toBeDefined(); expect({ ...own.pub, at: fixture.pub.at }).toEqual(fixture.pub);
    expect(own.entries).toEqual(old.entries); expect((m.metadata as any).st_translator_tt).toBeUndefined();
    const published = JSON.stringify(own.pub);
    await rpc(h, 'rebuild.action', ['chat', 'm', 'clear']);
    expect(JSON.stringify((m.metadata as any).st_translator.pub)).toBe(published);
  });
});
test('5b 짝 없는 옛 대사 승계 실패 문구, 새 미번역과 구분', async () => {
  await withHost(opts, async h => {
    const source = '"Hello *Soft*.';
    h.messages.push({ ...makeMessage('m', source), metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey('"Hello Soft.')]: '<x1>안녕 <x2>부드럽게</x2>.</x1>' }, edited: {}, at: 1 } } } });
    await h.render(h.messages[0]!); await settle();
    const view = h.sent.filter(m => m.type === 'rebuild_view').at(-1)?.view;
    expect(view.status).toBe('1개 문단은 옛 번역을 이어받지 못함');
    expect(h.calls).toHaveLength(0); expect((h.messages[0]!.metadata![RECORD_KEY] as any).entries).toHaveLength(1);
  });
});

test('5b 중지: 받은 문단 저장, 대기·다음 메시지 및 자동 보충 요청 없음', async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { batchChars: 7 } } }, async h => {
    h.messages.push(makeMessage('m', 'First.\n\nSecond.'), makeMessage('later', 'Third.'));
    let started!: () => void; const waiting = new Promise<void>(resolve => { started = resolve; });
    h.setComplete(async req => {
      if (h.calls.length === 1) return complete(req);
      started(); return new Promise(() => {});
    });
    const run = rpc(h, 'rebuild.bulk', ['chat', []], 'run'); await waiting;
    expect((await rpc(h, 'rebuild.bulk', ['chat', []], 'duplicate'))?.ok).toBe(false);
    expect((await rpc(h, 'rebuild.bulk.cancel', ['chat']))?.ok).toBe(true);
    await run;
    expect(h.sent.findLast(m => m.id === 'run')?.data.stopped).toBe(true);
    expect(h.calls).toHaveLength(2);
    const record = (h.messages[0]!.metadata![RECORD_KEY] as any).entries[0].record;
    expect(Object.values(record.outcomes).filter((o: any) => o.state === 'translated')).toHaveLength(1);
    expect(h.messages[1]!.metadata).toBeUndefined();
    h.setComplete(complete);
    expect((await rpc(h, 'rebuild.bulk', ['chat', []], 'resume')).data.done).toBe(2);
    expect(h.calls).toHaveLength(4);
  });
});
test('5b Pocket: 스위치 ON의 같은 범위·원문 카드만 요청, 본문 완료 카드 미완도 대상', async () => {
  for (const enabled of [true, false]) await withHost({ ...opts, store: { ...opts.store, translateCards: enabled } }, async h => {
    const m = makeMessage('m', 'First.'); h.messages.push(m); h.setComplete(complete);
    await rpc(h, 'rebuild.run', ['chat', 'm']); const before = h.calls.length;
    const cards = [{ id: 'm', source: 'First.', cards: [['Card sentence.']] }, { id: 'outside', source: 'Outside.', cards: [['Not allowed.']] }];
    const r = await rpc(h, 'rebuild.bulk', ['chat', cards]); expect(r?.ok).toBe(true);
    expect(h.calls.length - before).toBe(enabled ? 1 : 0);
    await rpc(h, 'rebuild.bulk', ['chat', cards], 'again'); expect(h.calls.length - before).toBe(enabled ? 1 : 0);
    const wrong = [{ id: 'm', source: 'Changed.', cards: [['Wrong source.']] }];
    await rpc(h, 'rebuild.bulk', ['chat', wrong], 'wrong'); expect(h.calls.length - before).toBe(enabled ? 1 : 0);
  });
});
test('5b 일괄 사용자·숨김·시스템: 사용자 옛 승계도 재요청하지 않음', async () => {
  await withHost({ ...opts, store: { ...opts.store, rebuildTail: 6 } }, async h => {
    h.messages.push({ ...makeMessage('old-user', 'First.', 'user'), metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey('First.')]: '첫 문장.' }, edited: {}, at: 1 } } } },
      makeMessage('new-user', 'Second.', 'user'), makeMessage('system', 'System.', 'system'),
      { ...makeMessage('hidden', 'Hidden.'), extra: { hiddenFromUser: true } });
    h.setComplete(complete); const r = await rpc(h, 'rebuild.bulk', ['chat', []]);
    expect(r?.ok).toBe(true); expect(h.calls).toHaveLength(1); expect(r.data.done).toBe(1);
  });
});
test('5b 공개: peer 부재 시 새 기록만, 스와이프 변경은 현재 공개본 갱신', async () => {
  for (const peer of [false, true]) await withHost(opts, async h => {
    if (peer) h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const m = makeMessage('m', 'First.'); m.swipes.push('Second.'); h.messages.push(m); h.setComplete(complete);
    await rpc(h, 'rebuild.run', ['chat', 'm']);
    expect(!!(m.metadata as any).st_translator?.pub).toBe(peer);
    const published = JSON.stringify((m.metadata as any).st_translator?.pub);
    m.swipe_id = 1; m.content = 'Second.';
    h.event('MESSAGE_SWIPED', { chatId: 'chat', message: structuredClone(m) }); await settle();
    expect(JSON.stringify((m.metadata as any).st_translator?.pub)).toBe(published);
    await rpc(h, 'rebuild.run', ['chat', 'm'], 'second');
    if (peer) expect((m.metadata as any).st_translator.pub.h).not.toBe(fixture.pub.h);
    m.swipe_id = 0; m.content = 'First.';
    h.event('MESSAGE_SWIPED', { chatId: 'chat', message: structuredClone(m) }); await settle();
    if (peer) expect((m.metadata as any).st_translator.pub.text).toBe('옮긴 문장입니다.');
  });
});
test('5b HTML 한 문단의 여러 코어 단위도 동일한 LV-TX 문단으로 공개', async () => {
  const { buildPubFromRecord } = await import('../../src/host/publication');
  const { buildPubFromTt } = await import('../../src/adapter/pub');
  const { planSource } = await import('../../src/core/units');
  const { newRecord } = await import('../../src/core/engine');
  const source = '<p>First.</p><p>Second.</p>\n\n<think>private thought</think>';
  const plan = planSource(source), record = newRecord(plan, 's');
  for (const unit of plan.units) if (unit.kind === 'text') record.outcomes[unit.id] = { state: 'translated', text: unit.source === 'First.' ? '첫째.' : '둘째.', edited: true };
  const old = { v: 1, map: { [blockKey('First.Second.')]: '첫째.둘째.' }, edited: { [blockKey('First.Second.')]: 1 }, view: '', at: 3 };
  const kept = new Set(['think']);
  expect(buildPubFromRecord(plan, record, '한국어', kept, 3)).toEqual(buildPubFromTt(source, old, '한국어', kept, 3));
});

test('5b 앞 메시지 번역 중 뒤 원문 편집은 조회 당시 원문으로 되돌리지 않음', async () => {
  await withHost(opts, async h => {
    const later = makeMessage('later', 'Old source.'); h.messages.push(makeMessage('first', 'First.'), later);
    h.setComplete(async req => {
      later.content = 'New source.'; later.swipes = [later.content];
      h.event('MESSAGE_EDITED', { chatId: 'chat', message: structuredClone(later) }); await settle();
      return complete(req);
    });
    await rpc(h, 'rebuild.bulk', ['chat', []]);
    expect(h.calls).toHaveLength(1); expect(later.content).toBe('New source.');
    expect(later.metadata?.[RECORD_KEY]).toBeUndefined();
  });
});
test('5b 실제 ON/OFF 저장 경로의 같은 메시지 공개본·단어장 비교', async () => {
  const publications: unknown[] = [], glossaries: unknown[] = [];
  for (const enabled of [false, true]) await withHost({ ...opts, store: { ...opts.store, rebuildTrial: enabled },
    caps: { ...opts.caps, 'chat-conditional-metadata-v1': 1 }, ttConfig: { config: { defaults: { glossary: 'Term = 용어' } } } }, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const m = makeMessage('m', 'First.\n\nSecond.'); h.messages.push(m);
    if (enabled) { h.setComplete(complete); await rpc(h, 'rebuild.run', ['chat', 'm']); }
    else await rpc(h, 'patchExtra', ['chat', 'm', { paraTranslate: { v: 1, map: { [blockKey('First.')]: '옮긴 문장입니다.', [blockKey('Second.')]: '옮긴 문장입니다.' }, edited: {}, view: '', at: 1 } }]);
    const pub = (m.metadata as any)?.st_translator?.pub;
    expect(pub).toBeDefined(); publications.push({ ...pub, at: 0 });
    await h.send({ type: 'hint', chatId: 'chat', open: true }); await settle();
    const glossary = (h.chatMetadata.value as any).st_translator?.glossary;
    expect(glossary).toBeDefined(); glossaries.push({ ...glossary, at: 0 });
  });
  expect(publications[1]).toEqual(publications[0]); expect(glossaries[1]).toEqual(glossaries[0]);
});

test('5b 일괄 보충은 저장한 재시도 횟수와 기존 완전성 판정을 그대로 사용', async () => {
  for (const repairs of [0, 2]) await withHost({ ...opts, store: { ...opts.store, rebuildRepairs: repairs } }, async h => {
    h.messages.push(makeMessage('m', 'First.\n\nSecond.'));
    h.setComplete(async req => {
      const units = JSON.parse(req.messages[1].content).units;
      const chosen = h.calls.length === 1 ? units.slice(0, 1) : h.calls.length === 3 ? units : [];
      return { finish_reason: 'stop', content: JSON.stringify(chosen.map((u: any) => ({ id: u.id, text: '옮긴 문장입니다.' }))) };
    });
    const r = await rpc(h, 'rebuild.bulk', ['chat', []]);
    expect(h.calls).toHaveLength(repairs + 1); expect(r.data.done).toBe(repairs ? 1 : 0); expect(r.data.partial).toBe(repairs ? 0 : 1);
  });
});
test('5b Pocket 일괄 중지: 앞 카드 저장, 대기 카드·다음 메시지 요청 중단', async () => {
  await withHost({ ...opts, store: { ...opts.store, translateCards: true } }, async h => {
    h.messages.push(makeMessage('m', 'First.'), makeMessage('next', 'Second.')); h.setComplete(complete);
    await rpc(h, 'rebuild.run', ['chat', 'm']);
    let started!: () => void; const waiting = new Promise<void>(resolve => { started = resolve; });
    h.setComplete(async req => {
      if (h.calls.length === 2) return complete(req);
      started(); return new Promise(() => {});
    });
    const run = rpc(h, 'rebuild.bulk', ['chat', [{ id: 'm', source: 'First.', cards: [['Card one.'], ['Card two.']] }]], 'cards');
    await waiting; await rpc(h, 'rebuild.bulk.cancel', ['chat']); await run; await settle();
    expect(h.calls).toHaveLength(3);
    const entry = (h.messages[0]!.metadata![RECORD_KEY] as any).entries[0];
    expect(Object.values(entry.cards)).toEqual(['옮긴 문장입니다.']); expect(entry.cancelled).toBe(true);
    expect(h.messages[1]!.metadata).toBeUndefined();
    expect(h.sent.findLast(m => m.id === 'cards')?.data.stopped).toBe(true);
    expect(h.sent.findLast(m => m.id === 'cards')?.data).toMatchObject({ cancelled: 1, failed: 0, partial: 0, done: 0, processed: 1 });
  });
});
