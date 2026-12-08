import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { blockKey, buildPubFromTt } from '../../src/adapter/pub';
import { PEER_ID } from '../../src/adapter/contract';
import { RECORD_KEY } from '../../src/host/records';
import { publicationMetadata } from '../../src/host/publication';
import { normalizeMessage } from '../../src/host/spindle';
import { newRecord } from '../../src/core/engine';
import { planSource } from '../../src/core/units';
import { identify } from '../../src/host/records';

const opts = { store: { rebuildTrial: true, rebuildTail: 3, rebuildRepairs: 0 }, caps: { 'chat-lean-messages-v1': 1 } };
async function rpc(h: any, op: string, args: unknown[], id = op) {
  await h.send({ type: 'emu', id, op, args }); await settle();
  return h.sent.findLast((m: any) => m.type === 'emu_result' && m.id === id);
}
const complete = async (req: any) => ({ finish_reason: 'stop', content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '새로 옮긴 문장입니다.' }))) });
function legacy() {
  const source = 'First.\n\n"Hello *Soft*.\n\n"Last *Warm*.';
  const tt = { v: 1 as const, map: { [blockKey('First.')]: '첫 문장.', [blockKey('"Hello Soft.')]: '<x1>안녕 <x2>부드럽게</x2>.</x1>',
    [blockKey('"Last Warm.')]: '<x1>마지막 <x2>따뜻하게</x2>.</x1>' }, edited: {}, view: '', at: 1 };
  const pub = buildPubFromTt(source, tt, '한국어', new Set(), 1)!;
  return { ...makeMessage('old', source), metadata: { st_translator_tt: { 0: tt }, st_translator: { v: 1, entries: { preserved: true }, pub } } };
}
for (const finish of ['continue', 'edit', 'retranslate']) test(`fix10 부분 승계 render·편집·스와이프의 공개본 보존 후 ${finish} 완료 갱신`, async () => {
  await withHost(opts, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const m = legacy(); h.messages.push(m); h.setComplete(complete);
    const old = JSON.stringify(m.metadata.st_translator), tt = JSON.stringify(m.metadata.st_translator_tt);
    await h.render(m); await settle();
    expect(h.sent.findLast(v => v.type === 'rebuild_view').view.assessment).toMatchObject({ translated: 1, missing: 2 });
    expect(JSON.stringify(m.metadata.st_translator)).toBe(old);
    const editor = (await rpc(h, 'rebuild.compare', ['chat', m.id])).data;
    await rpc(h, 'rebuild.edit', ['chat', m.id, editor.token, { [editor.rows[0].id]: '손으로 고친 첫 문장.' }]);
    expect(JSON.stringify(m.metadata.st_translator)).toBe(old);
    for (const event of ['MESSAGE_EDITED', 'SWIPE_EDITED']) {
      h.event(event, { chatId: 'chat', message: structuredClone(m) }); await settle();
      expect(JSON.stringify(m.metadata.st_translator)).toBe(old);
    }
    m.swipes.push('Other.');
    for (const index of [1, 0]) {
      m.swipe_id = index; m.content = m.swipes[index]!;
      h.event('MESSAGE_SWIPED', { chatId: 'chat', message: structuredClone(m) }); await settle();
      await h.render(m); await settle();
      expect(JSON.stringify(m.metadata.st_translator)).toBe(old);
    }
    if (finish === 'edit') {
      const next = (await rpc(h, 'rebuild.compare', ['chat', m.id])).data;
      expect((await rpc(h, 'rebuild.edit', ['chat', m.id, next.token, Object.fromEntries(next.rows.filter((r: any) => !r.readOnly && !r.text).map((r: any) => [r.id, '손으로 완성한 문장.']))])).data.assessment.complete).toBe(true);
    } else expect((await rpc(h, 'rebuild.action', ['chat', m.id, finish])).data.assessment.complete).toBe(true);
    expect(JSON.stringify(m.metadata.st_translator)).not.toBe(old);
    expect(m.metadata.st_translator.pub.text).not.toContain('Last');
    expect(JSON.stringify(m.metadata.st_translator_tt)).toBe(tt);
    expect(m.metadata.st_translator.entries).toEqual({ preserved: true });
    expect(h.counts.fullReads).toBe(0);
  });
});

test('fix10 원문 편집으로 단위가 늘어나도 완료 전 공개본 바이트 보존', async () => {
  await withHost(opts, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const m = legacy(); h.messages.push(m); h.setComplete(complete);
    const before = JSON.stringify(m.metadata.st_translator);
    await h.render(m); await settle();
    m.content += '\n\nAdded paragraph.'; m.swipes = [m.content];
    h.event('MESSAGE_EDITED', { chatId: 'chat', message: structuredClone(m) }); await settle();
    await h.render(m); await settle();
    expect(JSON.stringify(m.metadata.st_translator)).toBe(before);
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'continue'])).data.assessment.complete).toBe(true);
    expect(JSON.stringify(m.metadata.st_translator)).not.toBe(before);
    expect(m.metadata.st_translator.pub.text).not.toContain('Added paragraph.');
  });
});

for (const kind of ['retained', 'unclosed', 'excluded']) test(`fix10 공개 교체는 완전성 판정 사용: ${kind}`, () => {
  const m = normalizeMessage(makeMessage('m', kind === 'retained' ? 'First.\n\nSecond.' : `First.\n\n<think>private${kind === 'excluded' ? '</think>' : ''}`), 'chat')!;
  const plan = planSource(m.content), record = newRecord(plan, 'test');
  for (const unit of plan.units) if (unit.kind === 'text') record.outcomes[unit.id] = { state: 'translated', text: '완성한 문장.', ...(kind === 'retained' ? { refreshPending: true } : {}) };
  const pub = { v: 1, h: 'old', text: '옛 공개 문장.', lang: 'ko', at: 1 };
  m.metadata = { st_translator: { v: 1, pub }, [RECORD_KEY]: { version: 1, entries: [{ identity: identify(m), record }] } };
  const result = publicationMetadata(m, '한국어', new Set(['think']), 2);
  if (kind === 'excluded') expect(result).not.toBe(m.metadata);
  else expect(result).toBe(m.metadata);
});

test('fix10 본문 응답 뒤 원문 변경은 실패 단계와 변경 사유 보존', async () => {
  await withHost(opts, async h => {
    const m = makeMessage('user', 'English user message.', 'user'); h.messages.push(m);
    h.setComplete(async req => {
      m.content = 'Changed while waiting.'; m.swipes = [m.content];
      h.event('MESSAGE_EDITED', { chatId: 'chat', message: structuredClone(m) }); await settle();
      return complete(req);
    });
    const result = (await rpc(h, 'rebuild.bulk', ['chat', []])).data;
    expect(result.failed).toBe(1);
    expect(result.failures).toEqual([{ position: 1, stage: 'body', reasons: ['changed'] }]);
    expect(m.content).toBe('Changed while waiting.');
  });
});

test('fix10 일부 실패도 응답 검증 사유 보존, 다음 실행에서 남은 단위만 요청', async () => {
  await withHost(opts, async h => {
    h.messages.push(makeMessage('user', 'First.\n\nSecond.', 'user'));
    h.setComplete(async req => ({ finish_reason: 'stop', content: JSON.stringify([{ id: JSON.parse(req.messages[1].content).units[0].id, text: '첫 문장.' }]) }));
    const result = (await rpc(h, 'rebuild.bulk', ['chat', []])).data;
    expect(result).toMatchObject({ partial: 1, failed: 0, failures: [{ position: 1, stage: 'body', reasons: ['reply'] }] });
    h.setComplete(complete);
    expect((await rpc(h, 'rebuild.action', ['chat', 'user', 'continue'])).data.assessment.complete).toBe(true);
    expect(JSON.parse(h.calls.at(-1)!.messages[1].content).units.map((u: any) => u.text)).toEqual(['Second.']);
  });
});

test('fix10 옛 공개본이 없으면 부분 승계 공개 가능', async () => {
  await withHost(opts, async h => {
    h.rpc.peers.set(`${PEER_ID}.contract`, { name: 'lv-tx', v: 1 });
    const m = legacy(); Reflect.deleteProperty(m.metadata.st_translator, 'pub'); h.messages.push(m);
    await h.render(m); await settle();
    expect(m.metadata.st_translator.pub.text).toContain('첫 문장.');
  });
});

for (const translateMyMessages of [false, true]) test(`fix10 사용자 일괄 기록의 대조·미리보기·수정·재번역·지우기: 입력 번역 ${translateMyMessages}`, async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { translateMyMessages } } }, async h => {
    const m = makeMessage('user', 'English user message.', 'user'); h.messages.push(m); h.setComplete(complete);
    expect((await rpc(h, 'rebuild.compare', ['chat', m.id])).ok).toBe(false);
    expect((await rpc(h, 'rebuild.bulk', ['chat', []])).data.done).toBe(1);
    const compared = await rpc(h, 'rebuild.compare', ['chat', m.id]); expect(compared.ok).toBe(true);
    const editor = compared.data;
    expect((await rpc(h, 'rebuild.preview', ['chat', m.id, editor.token, [editor.rows[0].id]])).ok).toBe(true);
    expect((await rpc(h, 'rebuild.edit', ['chat', m.id, editor.token, { [editor.rows[0].id]: '직접 수정한 사용자 문장.' }])).ok).toBe(true);
    expect((await h.render(m))?.content).toBe('직접 수정한 사용자 문장.');
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'primary'])).data.original).toBe(true);
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'primary'])).data.original).toBe(false);
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'retranslate'])).data.assessment.complete).toBe(true);
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'clear'])).data.attempted).toBe(false);
    expect((await rpc(h, 'rebuild.action', ['chat', m.id, 'retranslate'])).ok).toBe(false);
  });
});

for (const reason of ['reply', 'request', 'limit']) test(`fix10 일괄 실패 진행 결과에 ${reason} 사유와 조회 내 순번 표시`, async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { translateMyMessages: true } } }, async h => {
    h.messages.push(makeMessage('user', 'English user message.', 'user'));
    h.setComplete(async () => {
      if (reason === 'request') throw new Error('private remote error');
      return { finish_reason: reason === 'limit' ? 'safety' : 'stop', content: '[]' };
    });
    const result = (await rpc(h, 'rebuild.bulk', ['chat', []])).data;
    expect(result.failed).toBe(1);
    expect(result.failures).toEqual([{ position: 1, stage: 'body', reasons: [reason] }]);
    expect(h.sent.findLast(v => v.type === 'rebuild_bulk_progress').progress.failures).toEqual(result.failures);
    expect(JSON.stringify(result)).not.toContain('private remote error');
    h.setComplete(complete);
    expect((await rpc(h, 'rebuild.bulk', ['chat', []], 'retry')).data).toMatchObject({ done: 1, failed: 0 });
  });
});

test('fix10 같은 방 입력 번역과 마지막 사용자 일괄 번역의 동시 요청은 기록을 공유하지 않음', async () => {
  await withHost({ ...opts, store: { ...opts.store, defaults: { translateMyMessages: true } } }, async h => {
    h.messages.push(...['first', 'second', 'last'].map(id => makeMessage(id, `English ${id} message.`, 'user')));
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(r => { entered = r; }), gate = new Promise<void>(r => { release = r; });
    h.setComplete(async req => {
      if (JSON.parse(req.messages[1].content).units.some((u: any) => u.text === 'English last message.')) { entered(); await gate; }
      return complete(req);
    });
    // h.send waits only for delivery; the result arrives after the controlled gate.
    await h.send({ type: 'emu', id: 'bulk', op: 'rebuild.bulk', args: ['chat', []] }); await waiting;
    try {
      expect((await rpc(h, 'rebuild.input', ['chat', '입력창에 작성한 문장입니다.'])).ok).toBe(true);
    } finally { release(); }
    await settle(); await settle();
    expect(h.sent.findLast(v => v.id === 'bulk').data).toMatchObject({ done: 3, failed: 0 });
    expect(h.calls).toHaveLength(4);
    for (const m of h.messages) expect((m.metadata![RECORD_KEY] as any).entries[0].record.source).toBe(m.content);
  });
});
