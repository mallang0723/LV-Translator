import { expect, test } from 'bun:test';
import { withHost, makeMessage } from '../helpers/fake-host';
import { RECORD_KEY } from '../../src/host/records';

test('3-2 번역→원문→번역 순환, 재번역과 지우기는 새 기록만 변경', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    const row = makeMessage('m', 'This is the original paragraph.');
    row.metadata = { legacy: { untouched: 'old translation' } }; h.messages.push(row);
    let revision = 0;
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: `새 번역문입니다 ${++revision}` }))), finish_reason: 'stop' }));
    const action = async (name: string) => {
      await h.send({ type: 'emu', id: name + revision, op: 'rebuild.action', args: ['chat', 'm', name] });
      expect(h.sent.findLast(m => m.type === 'emu_result')?.ok).toBe(true);
    };
    await action('primary'); expect((await h.render(row))?.content).toBe('새 번역문입니다 1');
    await action('primary'); expect((await h.render(row))?.content).toBe(row.content);
    await action('primary'); expect((await h.render(row))?.content).toBe('새 번역문입니다 1');
    expect(h.calls).toHaveLength(1);
    await action('retranslate'); expect((await h.render(row))?.content).toBe('새 번역문입니다 2');
    await action('clear'); expect((await h.render(row))?.content).toBe(row.content);
    expect((row.metadata?.[RECORD_KEY] as any).entries).toHaveLength(0);
    expect(row.metadata?.legacy).toEqual({ untouched: 'old translation' });
    expect(h.updates.every(p => p.content === undefined)).toBe(true);
  });
});

test('3-2 함께 표시와 부분 실패 이어서 번역', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 0 }, ttConfig: { config: { paragraph: { viewMode: 'both' } } } }, async h => {
    const row = makeMessage('m', 'First original paragraph.\n\nSecond original paragraph.'); h.messages.push(row);
    let n = 0;
    h.setComplete(async req => {
      const units = JSON.parse(req.messages[1].content).units;
      return { content: JSON.stringify((n++ ? units : units.slice(0, 1)).map((u: any) => ({ id: u.id, text: '문단의 한국어 번역입니다.' }))), finish_reason: 'stop' };
    });
    for (const action of ['primary', 'continue']) await h.send({ type: 'emu', id: action, op: 'rebuild.action', args: ['chat', 'm', action] });
    expect(h.calls).toHaveLength(2);
    expect(JSON.parse(h.calls[1]!.messages[1].content).units).toHaveLength(1);
    const rendered = (await h.render(row))?.content;
    expect(rendered).toContain('First original paragraph.');
    expect(rendered).toContain('Second original paragraph.');
    expect(rendered?.match(/문단의 한국어 번역입니다./g)).toHaveLength(2);
  });
});

test('3-2 대조·수정은 미리보기 취소 시 불변, 저장과 직접 고침 배지 유지', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    const row = makeMessage('m', 'This is the original paragraph.'); h.messages.push(row);
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '모델이 번역한 문단입니다.' }))), finish_reason: 'stop' }));
    const invoke = async (op: string, extra: unknown[] = []) => {
      await h.send({ type: 'emu', id: op, op, args: ['chat', 'm', ...extra] });
      const result = h.sent.findLast(m => m.type === 'emu_result' && m.id === op);
      expect(result?.ok).toBe(true); return result?.data;
    };
    const editor = await invoke('rebuild.compare');
    expect(editor.rows).toHaveLength(1);
    const draft = await invoke('rebuild.preview', [editor.token, [editor.rows[0].id]]);
    expect(draft.rows[0].text).toBe('모델이 번역한 문단입니다.');
    expect(h.updates).toHaveLength(0);
    await invoke('rebuild.edit', [editor.token, { [editor.rows[0].id]: '직접 고친 한국어 문단입니다.' }]);
    const saved = await invoke('rebuild.compare');
    expect(saved.rows[0]).toMatchObject({ text: '직접 고친 한국어 문단입니다.', edited: true });
    expect((await h.render(row))?.content).toBe('직접 고친 한국어 문단입니다.');
    row.content = 'Changed original paragraph.'; row.swipes[0] = row.content;
    h.event('MESSAGE_EDITED', { chatId: 'chat', message: row });
    await h.send({ type: 'emu', id: 'stale', op: 'rebuild.edit', args: ['chat', 'm', saved.token, { [saved.rows[0].id]: '오래된 편집' }] });
    expect(h.sent.findLast(m => m.id === 'stale')?.ok).toBe(false);
  });
});
