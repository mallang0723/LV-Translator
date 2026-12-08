import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { rawSourceHash } from '../../src/shared';
import { RECORD_KEY } from '../../src/host/records';
import { createRenderWatch } from '../../src/host/render-watch';
import { blockKey } from '../../src/adapter/keys';
const source = 'First.\n\nSecond.';
const metadata = () => ({ st_translator: { v: 1, entries: { [rawSourceHash(source)]: {
  parts: ['첫째.', '둘째.'], pieces: [], unit: 'paragraph', total: 2, truncatedPart: -1, status: 'done', updatedAt: 123,
} }, pub: { v: 1, text: '옛 공개본' } } });
const rpc = async (h: any, op: string, args: unknown[]) => {
  const id = `${op}.${h.sent.length}`; await h.send({ type: 'emu', id, op, args }); await settle();
  return h.sent.findLast((m: any) => m.type === 'emu_result' && m.id === id);
};
const tt = (text: string, translation: string) => ({ v: 1, map: { [blockKey(text)]: translation }, edited: { [blockKey(text)]: 1 }, view: '', at: 123 });
test('4b 실제 RPC 점검·render·저장 이벤트: 0.5 출처와 미번역, 옛 키 쓰기 0', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildTail: 1 }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const m = { ...makeMessage('m', source), metadata: { ...metadata(), st_translator_tt: { 0: tt('Second.', '손수정한 둘째.') } } };
    h.messages.push(m); const before = JSON.stringify(m.metadata);
    const report = await rpc(h, 'rebuild.migration.audit', ['chat']);
    expect(report.data.counts).toEqual({ inherited: 0, partial: 1, preserved: 0, conflict: 0, migrated: 0, migratedPartial: 0, existing: 0, paragraph05: 1 });
    expect(h.updates).toHaveLength(0); expect(h.settingsWrites).toHaveLength(0); expect(h.chatMetadata.writes).toHaveLength(0);
    expect(JSON.stringify(m.metadata)).toBe(before);
    await rpc(h, 'rebuild.prepare', ['chat']);
    const rendered = await h.render(m); await settle();
    expect(rendered?.content).toBe('First.\n\n손수정한 둘째.');
    const view = h.sent.findLast(v => v.type === 'rebuild_view')?.view;
    expect(view.assessment.missing).toBe(1); expect(view.actions).toEqual([{ id: 'continue', label: '이어서 번역' }]);
    const { [RECORD_KEY]: saved, ...old } = m.metadata as Record<string, any>;
    expect(saved.entries[0].record.outcomes['u8:15']).toEqual({ state: 'translated', text: '손수정한 둘째.', edited: true, at: 123, migrated: '0.5' });
    expect(JSON.stringify(old)).toBe(before); expect(h.updates).toHaveLength(1);
    expect(h.settingsWrites).toHaveLength(0); expect(h.chatMetadata.writes).toHaveLength(0);
    expect(h.calls).toHaveLength(0); expect(h.counts.fullReads).toBe(0);
    await h.render(m); await settle(); expect(h.updates).toHaveLength(1);
  });
});
test('4b 실제 삭제 이벤트 뒤 보정은 새 키에만 저장, 옛 슬롯·pub 불변', async () => {
  await withHost({ store: { rebuildTrial: true }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const m = { ...makeMessage('m', 'Deleted.'), swipes: ['Deleted.', 'First.', 'Second.'], swipe_id: 0,
      metadata: { ...metadata(), st_translator_tt: { 0: tt('Deleted.', '삭제된 번역'), 1: tt('First.', '첫째.'), 2: tt('Second.', '둘째.') } } };
    h.messages.push(m); const before = JSON.stringify(m.metadata);
    await rpc(h, 'rebuild.prepare', ['chat']);
    m.swipes.splice(0, 1); m.content = 'First.';
    h.event('MESSAGE_SWIPED', { chatId: 'chat', action: 'deleted', swipeId: 0, previousSwipeId: 0,
      message: { ...structuredClone(m), metadata: undefined, extra: { spindle_metadata: structuredClone(m.metadata) } } });
    await settle(); expect(h.updates).toHaveLength(0);
    expect((await h.render(m))?.content).toBe('첫째.'); await settle();
    expect(h.updates).toHaveLength(1);
    const { [RECORD_KEY]: _new, ...old } = m.metadata as Record<string, unknown>;
    expect(JSON.stringify(old)).toBe(before); expect(h.calls).toHaveLength(0); expect(h.counts.fullReads).toBe(0);
  });
});
test('4단계 실제 RPC dry-run: 준비/렌더 없이 tail 설정, 모든 쓰기 0', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildTail: 1 }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    h.messages.push(makeMessage('older', 'Older.'), { ...makeMessage('m', source), metadata: metadata() });
    const before = JSON.stringify(h.messages), report = await rpc(h, 'rebuild.migration.audit', ['chat']);
    expect(report.ok).toBe(true); expect(report.data.counts.inherited).toBe(1); expect(report.data.rows).toHaveLength(1);
    expect(h.readOptions).toEqual([{ tail: 1 }]); expect(h.counts.fullReads).toBe(0);
    expect(h.updates).toHaveLength(0); expect(h.settingsWrites).toHaveLength(0); expect(h.chatMetadata.writes).toHaveLength(0);
    expect(h.calls).toHaveLength(0); expect(JSON.stringify(h.messages)).toBe(before);
    await rpc(h, 'rebuild.migration.audit', ['chat']); expect(h.readOptions).toHaveLength(2);
  });
});
test('4단계 실제 render 저장 이벤트까지 옛 키·pub 불변, 나머지 메시지 미이전', async () => {
  await withHost({ store: { rebuildTrial: true }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const m = { ...makeMessage('m', source), metadata: metadata() }, other = { ...makeMessage('other', source), metadata: metadata() };
    h.messages.push(other, m); const before = JSON.stringify(m.metadata);
    await rpc(h, 'rebuild.prepare', ['chat']); expect(h.updates).toHaveLength(0);
    const rendered = await h.render(m); await settle();
    expect(rendered?.content).toBe('첫째.\n\n둘째.'); expect(h.updates).toHaveLength(1);
    const { [RECORD_KEY]: _new, ...old } = m.metadata as Record<string, unknown>;
    expect(JSON.stringify(old)).toBe(before); expect(other.metadata).toEqual(metadata());
    expect(h.calls).toHaveLength(0); expect(h.readOptions).toEqual([{ tail: 20 }]);
    await h.render(m); await settle(); expect(h.updates).toHaveLength(1);
  });
});
test('4단계 보존 안내가 실제 표시 감시기를 통과함', async () => {
  await withHost({ store: { rebuildTrial: true }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const m = { ...makeMessage('m', source + '\n'), metadata: metadata() }; h.messages.push(m);
    await rpc(h, 'rebuild.prepare', ['chat']); await h.render(m); await settle();
    const view = h.sent.findLast(v => v.type === 'rebuild_view')?.view;
    const watch = createRenderWatch({ changed() {} }); watch.receive(view);
    expect(watch.label('chat', 'm')).toContain('이전 번역 있음(옛 형식)'); watch.clear();
  });
});
test('4단계 OFF audit 거부, 조회·기록·설정·모델 쓰기 없음', async () => {
  await withHost({ store: { rebuildTrial: false } }, async h => {
    const response = await rpc(h, 'rebuild.migration.audit', ['chat']); expect(response.ok).toBe(false);
    expect(h.readOptions).toHaveLength(0); expect(h.updates).toHaveLength(0); expect(h.settingsWrites).toHaveLength(0); expect(h.calls).toHaveLength(0);
  });
});
test('4단계 열기 자동 보충이 render 이전에 옛 기록을 재번역하지 않음', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true, healOffscreen: true } }, caps: { 'chat-lean-messages-v1': 1 } }, async h => {
    const m = { ...makeMessage('m', source), metadata: metadata() }; h.messages.push(m);
    await h.send({ type: 'hint', chatId: 'chat', open: true }); await settle();
    expect(h.calls).toHaveLength(0); expect(h.updates).toHaveLength(0);
    await h.render(m); await settle(); expect(h.calls).toHaveLength(0);
  });
});
