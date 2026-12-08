import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { RECORD_KEY } from '../../src/host/records';
const complete = async (req: any) => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '번역된 문장입니다.' }))), finish_reason: 'stop' });

test('3-5 자동 번역 OFF면 요청 0, 수동 단추는 가능', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: false } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('m', 'An ordinary sentence.')); h.setComplete(complete);
    await h.emit({ messageId: 'm', content: h.messages[0]!.content }); expect(h.calls).toHaveLength(0);
    await h.send({ type: 'emu', id: 'manual', op: 'rebuild.action', args: ['chat', 'm', 'primary'] }); expect(h.calls).toHaveLength(1);
  });
});
test('3-5 첫 실행 전 중지 → 늦은 종료·방 복귀 자동 요청 0, 수동 가능', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('m', 'A stopped response.')); h.setComplete(complete);
    h.event('GENERATION_STARTED', { chatId: 'chat', generationId: 'generation', targetMessageId: 'm' });
    h.event('GENERATION_STOPPED', { chatId: 'chat', generationId: 'generation', content: 'A stopped response.' });
    await h.emit({ messageId: 'm', content: 'A stopped response.' });
    await h.send({ type: 'hint', chatId: 'chat', open: true } as any);
    expect(h.calls).toHaveLength(0);
    await h.send({ type: 'emu', id: 'manual', op: 'rebuild.run', args: ['chat', 'm'] }); expect(h.calls).toHaveLength(1);
  });
});
test('3-5 열기·복귀는 최신 응답 하나만 자동 복구하고 반복 호출하지 않는다', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('old', 'Older response.'), makeMessage('latest', 'Latest response.'));
    h.setComplete(complete);
    await h.send({ type: 'hint', chatId: 'chat', open: true } as any); await settle();
    expect(h.calls).toHaveLength(1); expect(h.messages[0]!.metadata?.[RECORD_KEY]).toBeUndefined();
    expect(h.messages[1]!.metadata?.[RECORD_KEY]).toBeDefined();
    await h.send({ type: 'hint', chatId: 'chat', open: true } as any); expect(h.calls).toHaveLength(1);
    expect(h.counts.fullReads).toBe(0);
  });
});
for (const type of ['continue', 'regenerate', 'swipe']) test(`3-5 ${type}: 오래된 종료 원문은 다른 응답에 붙지 않는다`, async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('m', 'Current response.')); h.setComplete(complete);
    await h.emit({ messageId: 'm', content: 'Obsolete response.', generationType: type });
    expect(h.calls).toHaveLength(0); expect(h.updates).toHaveLength(0);
  });
});
test('3-5 보충 횟수만큼 실패 단위만 재시도', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 2, defaults: { autoTranslate: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('m', 'First paragraph.\n\nSecond paragraph.'));
    h.setComplete(async req => { const units = JSON.parse(req.messages[1].content).units;
      return { content: JSON.stringify(h.calls.length === 1 ? [{ id: units[0].id, text: '첫 번째 번역 문장입니다.' }] : []), finish_reason: 'stop' }; });
    await h.emit({ messageId: 'm', content: h.messages[0]!.content });
    expect(h.calls).toHaveLength(3);
    expect(h.calls.slice(1).every(c => JSON.parse(c.messages[1].content).units.length === 1)).toBe(true);
    expect(h.sent.findLast(m => m.type === 'rebuild_view').view.assessment.complete).toBe(false);
  });
});

test('3-5 진행 중 중지한 요청이 뒤늦게 끝나도 번역을 저장하지 않는다', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('m', 'An unfinished response.'));
    let release!: () => void; const gate = new Promise<void>(r => { release = r; });
    h.setComplete(async req => { await gate; return complete(req); });
    await h.emit({ messageId: 'm', content: h.messages[0]!.content });
    h.event('GENERATION_STOPPED', { chatId: 'chat', generationId: 'generation' });
    const writes = h.updates.length; release(); await settle();
    expect(h.updates).toHaveLength(writes);
    const entry = (h.messages[0]!.metadata?.[RECORD_KEY] as any).entries[0];
    expect(Object.values(entry.record.outcomes).some((o: any) => o.state === 'translated')).toBe(false);
  });
});
