import { expect, test } from 'bun:test';
import { withHost, makeMessage } from '../helpers/fake-host';

test('3-3 남김 설정: 문맥·상속 프롬프트·페르소나를 요청에 연결, 렌더는 추가 조회 없음', async () => {
  await withHost({ store: { rebuildTrial: true }, caps: { 'chat-lean-messages-v1': 1 },
    chatMetadata: { translationOutputPrompt: '상속 응답 지침 {{targetLanguage}}' },
    ttConfig: { config: { defaults: { contextEnabled: true, contextMessageCount: 2, contextIncludeOriginal: true, contextIncludeTranslation: false } } } }, async h => {
    h.messages.push(makeMessage('before', 'Earlier context.'), makeMessage('m', 'Current response.'));
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '현재 응답의 번역문입니다.' }))), finish_reason: 'stop' }));
    await h.send({ type: 'emu', id: 'manual', op: 'rebuild.run', args: ['chat', 'm'] });
    const req = h.calls[0]!;
    expect(req.messages[0].content.includes('상속 응답 지침')).toBe(true);
    expect(JSON.parse(req.messages[1].content).previousContext).toEqual([{ role: 'assistant', content: 'Earlier context.' }]);
    const count = h.readOptions.length; await h.render(h.messages[1]!); expect(h.readOptions).toHaveLength(count);
    expect(h.counts.fullReads).toBe(0);
  });
});

test('3-3 라이브 프리셋 페르소나와 기존 로어북 선택은 필요한 항목만 읽는다', async () => {
  await withHost({ store: { rebuildTrial: true }, chatMetadata: { persona_id: 'persona' },
    ttConfig: { config: { defaults: { incomingPresetId: 'builtin-korean-style-foreign-dialogue', freeContextEnabled: true,
      loreEntries: [{ book: 'book', id: 'entry' }] } } } }, async h => {
    const reads: string[] = [];
    h.api.personas = { get: async (id: string) => { reads.push(id); return { name: '여행자' }; } };
    h.api.world_books = { entries: { get: async (id: string) => { reads.push(id); return { content: '선택한 세계관 자료' }; } } };
    h.messages.push(makeMessage('m', 'A paragraph about the traveler.'));
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '여행자에 관한 번역 문장입니다.' }))), finish_reason: 'stop' }));
    await h.send({ type: 'emu', id: 'manual', op: 'rebuild.run', args: ['chat', 'm'] });
    expect(reads).toEqual(['persona', 'entry']);
    expect(h.calls[0]!.messages[0].content.includes('여행자')).toBe(true);
    expect(h.calls[0]!.messages[0].content.includes('선택한 세계관 자료')).toBe(true);
  });
});
