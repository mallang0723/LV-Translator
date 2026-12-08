import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { blockKey, buildPubFromTt, keptTagNames } from '../../src/adapter/pub';
import { PEER_ID } from '../../src/adapter/contract';
import { RECORD_KEY } from '../../src/host/records';
import { createRenderWatch } from '../../src/host/render-watch';

const opts = { store: { rebuildTrial: true, rebuildTail: 3, rebuildRepairs: 0 }, caps: { 'chat-lean-messages-v1': 1 } };
async function rpc(h: any, op: string, args: unknown[], id = op) {
  await h.send({ type: 'emu', id, op, args }); await settle();
  return h.sent.findLast((m: any) => m.type === 'emu_result' && m.id === id);
}
const complete = async (req: any) => ({ finish_reason: 'stop', content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '옮긴 문장입니다.' }))) });

for (const changed of [false, true]) test(`fix9 옛 기록만 있는 메시지 편집: 내용 변경 ${changed}, 옛 키 바이트 보존`, async () => {
  await withHost(opts, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const record = { v: 1 as const, map: { [blockKey('First.')]: '첫 문장.' }, edited: {}, view: '', at: 1 };
    const m = { ...makeMessage('old', 'First.'), metadata: {
      st_translator_tt: { 0: record }, st_translator: { v: 1, entries: { retained: 'old' }, pub: buildPubFromTt('First.', record, '한국어', new Set(), 1) },
    } };
    h.messages.push(m);
    const before = JSON.stringify(m.metadata);
    if (changed) { m.content = 'Changed.'; m.swipes = [m.content]; }
    h.event('MESSAGE_EDITED', { chatId: 'chat', message: structuredClone(m) }); await settle();
    expect(JSON.stringify(m.metadata)).toBe(before);
    expect(h.updates).toHaveLength(0); expect(h.calls).toHaveLength(0);
    expect((m.metadata as any)[RECORD_KEY]).toBeUndefined();
  });
});

for (const translateMyMessages of [false, true]) test(`fix9 일괄 사용자 메시지는 내 메시지 번역 ${translateMyMessages}에서도 저장한 번역으로 렌더`, async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { translateMyMessages } } }, async h => {
    const m = makeMessage('user', 'English user message.', 'user'); h.messages.push(m); h.setComplete(complete);
    expect((await rpc(h, 'rebuild.bulk', ['chat', []])).data.done).toBe(1);
    expect((await h.render(m))?.content).toContain('옮긴 문장입니다.');
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.messages[0].content).toContain('Korean');
  });
});

test('fix9 사용자 일괄 기록은 새 세션의 함께 보기에서도 재요청 없이 표시', async () => {
  let saved = makeMessage('user', 'English user message.', 'user');
  await withHost(opts, async h => {
    h.messages.push(saved); h.setComplete(complete); await rpc(h, 'rebuild.bulk', ['chat', []]);
    saved = structuredClone(saved);
  });
  await withHost({ ...opts, ttConfig: { config: { paragraph: { viewMode: 'both' } } } }, async h => {
    h.messages.push(saved);
    await rpc(h, 'rebuild.prepare', ['chat']);
    expect(h.sent.findLast(m => m.type === 'rebuild_view' && m.view.messageId === 'user')?.view.attempted).toBe(true);
    expect((await h.render(saved))?.content).toBe('English user message.\n옮긴 문장입니다.');
    expect(h.calls).toHaveLength(0);
  });
});

test('fix9 승계 실패 상태와 이어가기 단추를 합친 문구는 이어서 번역 1회', async () => {
  await withHost(opts, async h => {
    const m = { ...makeMessage('old', '"Hello *Soft*.'), metadata: { st_translator_tt: { 0: { v: 1, map: { [blockKey('"Hello Soft.')]: '<x1>안녕 <x2>부드럽게</x2>.</x1>' }, edited: {}, at: 1 } } } };
    h.messages.push(m); await h.render(m); await settle();
    const view = h.sent.findLast(m => m.type === 'rebuild_view').view;
    expect(view.status).toContain('옛 번역을 이어받지 못함');
    expect([view.status, ...view.actions.map((a: any) => a.label)].join(' · ').match(/이어서 번역/g)).toHaveLength(1);
    const watch = createRenderWatch({ changed() {} });
    try { watch.receive(view); expect(watch.label('chat', 'old').match(/이어서 번역/g)).toHaveLength(1); }
    finally { watch.clear(); }
  });
});

for (const partial of [false, true]) test(`fix9 중지된 메시지는 실패 대신 중지됨 집계: 일부 저장 ${partial}`, async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { batchChars: 7 } } }, async h => {
    h.messages.push(makeMessage('current', 'First.\n\nSecond.'), makeMessage('next', 'Third.'));
    let started!: () => void; const waiting = new Promise<void>(r => { started = r; });
    h.setComplete(async req => {
      if (partial && h.calls.length === 1) return complete(req);
      started(); return new Promise(() => {});
    });
    const run = rpc(h, 'rebuild.bulk', ['chat', []], 'run'); await waiting;
    await rpc(h, 'rebuild.bulk.cancel', ['chat']); const result = (await run).data;
    expect(result).toMatchObject({ total: 2, processed: 1, done: 0, partial: 0, failed: 0, cancelled: 1, stopped: true });
    const entry = (h.messages[0]!.metadata![RECORD_KEY] as any).entries[0];
    expect(Object.values(entry.record.outcomes).filter((o: any) => o.state === 'translated')).toHaveLength(partial ? 1 : 0);
    expect(h.messages[1]!.metadata).toBeUndefined();
  });
});

for (const excludeThinking of [true, false]) test(`fix9 문단 중간 생각 블록 제외 ${excludeThinking}: 요청·합성·공개본`, async () => {
  await withHost({ ...opts, store: { ...opts.store, excludeThinking } }, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const source = 'Before. <think>Private thought.</think> After.\n\nLast.';
    const m = makeMessage('think', source); h.messages.push(m); h.setComplete(complete);
    await rpc(h, 'rebuild.bulk', ['chat', []]);
    const requested = h.calls.flatMap(r => JSON.parse(r.messages[1].content).units.map((u: any) => u.text));
    expect(requested).toEqual(excludeThinking ? ['Before.', 'After.', 'Last.'] : ['Before.', 'Private thought.', 'After.', 'Last.']);
    const rendered = (await h.render(m))!.content;
    expect(rendered.includes('Private thought.')).toBe(excludeThinking);
    const pub = (m.metadata as any).st_translator.pub;
    expect(pub.text.includes('Private thought.')).toBe(excludeThinking);
    expect(Object.keys(pub.paras)).toHaveLength(2);
    expect(Object.keys(pub).sort()).toEqual(['v', 'h', 'lang', 'text', 'paras', 'at'].sort());
    expect(keptTagNames('', excludeThinking).has('think')).toBe(excludeThinking);
  });
});
