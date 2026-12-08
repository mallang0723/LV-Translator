import { expect, test } from 'bun:test';
import { spindlePort } from '../../src/host/spindle';
import { RECORD_KEY, type Message } from '../../src/host/records';
for (const stale of ['none', 'source', 'swipe', 'record', 'other-swipe', 'write'] as const) test(`stage5 원문 포트 ${stale}: 최신 조회 후 content+swipes+metadata 단일 저장`, async () => {
  const expected: Message = { id: 'm', chatId: 'c', content: 'Source.', swipes: ['Other.', 'Source.'], swipeIndex: 1, swipeDates: [1, 2], metadata: { unrelated: 'preserve' } };
  const next = structuredClone(expected); next.content = 'Revised.'; next.swipes![1] = next.content; next.metadata[RECORD_KEY] = { version: 1, entries: [] };
  const fresh = structuredClone(expected); let writes = 0, patch: any;
  if (stale === 'source') fresh.content = 'Changed elsewhere.';
  if (stale === 'swipe') { fresh.swipeIndex = 0; fresh.content = fresh.swipes![0]!; }
  if (stale === 'record') fresh.metadata[RECORD_KEY] = 'changed';
  if (stale === 'other-swipe') fresh.swipes![0] = 'Changed other swipe.';
  fresh.metadata.unrelated = 'newer unrelated';
  const port = spindlePort({ host: { lumiverseVersion: '1.3.0' }, chat: {
    getMessages: async () => [{ ...fresh, swipe_id: fresh.swipeIndex, swipe_dates: fresh.swipeDates }],
    updateMessage: async (_c: string, _id: string, value: any) => { if (stale === 'write') throw new Error('disk failure'); writes++; patch = value; },
  } } as any, { notify() {} });
  port.observe!(expected);
  if (stale === 'none') {
    const saved = await port.writeSource!('c', 'm', expected, next);
    expect(writes).toBe(1); expect(patch).toEqual({ content: 'Revised.', swipes: ['Other.', 'Revised.'], swipe_id: 1, metadata: { unrelated: 'newer unrelated', [RECORD_KEY]: { version: 1, entries: [] } } });
    expect(saved.swipeDates).toEqual([1, 2]); expect(port.peek!('c', 'm')?.content).toBe('Revised.');
  } else {
    await expect(port.writeSource!('c', 'm', expected, next)).rejects.toThrow(); expect(writes).toBe(0); expect(port.peek!('c', 'm')).toEqual(expected);
  }
});
