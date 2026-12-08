import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { RECORD_KEY } from '../../src/host/records';
const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = `${op}.${h.sent.length}`; await h.send({ type: 'emu', id, op, args }); await settle();
  const result = h.sent.findLast((m: any) => m.type === 'emu_result' && m.id === id);
  expect(result?.ok).toBe(true); return result.data;
};
test('stage5 실제 RPC 대조→미리보기→손수정·영어 수정 저장은 현재 스와이프만 단일 갱신', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 0 } }, async h => {
    const source = '<p>First paragraph.</p>\n\n<think>unchanged</think>\n\nLast paragraph.';
    const m = makeMessage('m', source); m.swipes = ['Other swipe.', source]; m.swipe_id = 1; h.messages.push(m);
    h.setComplete(async req => { const body = JSON.parse(req.messages[1].content); return { finish_reason: 'stop', content: JSON.stringify(body.units
      ? body.units.map((u: any) => ({ id: u.id, text: '옮긴 문장입니다.' })) : [{ id: body.id, text: body.originalEnglish.replace('First', 'Revised first') }]) }; });
    await rpc(h, 'rebuild.run', ['chat', 'm']);
    const editor = await rpc(h, 'rebuild.compare', ['chat', 'm']), row = editor.rows.find((r: any) => r.source === 'First paragraph.');
    const before = h.updates.length;
    const preview = await rpc(h, 'rebuild.preview', ['chat', 'm', editor.token, [row.id]]);
    expect(preview.rows.find((r: any) => r.id === row.id).previewed).toBe(true); expect(h.updates).toHaveLength(before);
    const view = await rpc(h, 'rebuild.edit', ['chat', 'm', editor.token, { [row.id]: '손수 고친 문장입니다.' }, { syncSource: true }]);
    expect(h.updates).toHaveLength(before + 1); expect(view.source).toBe(source.replace('First', 'Revised first'));
    expect(h.updates.at(-1)?.swipes).toEqual(['Other swipe.', view.source]); expect(h.updates.at(-1)?.swipe_id).toBe(1);
    expect(m.swipes[0]).toBe('Other swipe.'); expect(m.content).toBe(view.source);
    expect((m.metadata?.[RECORD_KEY] as any).entries[0].record.source).toBe(view.source);
    expect(h.sent.filter(m => m.type === 'rebuild_view').at(-1)?.view.content).toContain('손수 고친 문장입니다.');
  });
});
test('stage5 OFF에서는 새 대조·취소·원문 수정 RPC 거부, 호스트·모델 쓰기 없음', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    for (const op of ['rebuild.compare', 'rebuild.preview', 'rebuild.edit', 'rebuild.cancel']) {
      await h.send({ type: 'emu', id: op, op, args: ['chat', 'm', 'token', {}] });
      expect(h.sent.find(m => m.id === op)?.ok).toBe(false);
    }
    expect(h.updates).toHaveLength(0); expect(h.calls).toHaveLength(0); expect(h.settingsWrites).toHaveLength(0);
  });
});
