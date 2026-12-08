import { expect, test } from 'bun:test';
import { withHost, settle } from '../helpers/fake-host';
test('stage5 입력 취소: 지연 공급자와 즉시 분리, 부분 기록으로 이어가기, 메시지 쓰기 없음', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 3, defaults: { batchChars: 8 } } }, async h => {
    let started!: () => void, late!: (value: any) => void;
    const waiting = new Promise<void>(r => started = r);
    const answer = (req: any) => ({ finish_reason: 'stop', content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: 'Translated paragraph.' }))) });
    let requests = 0;
    h.setComplete(async req => { if (++requests === 1) return answer(req); started(); return new Promise(r => late = r); });
    const task = h.send({ type: 'emu', id: 'input-cancel', op: 'rebuild.input', args: ['chat', '첫째 문단입니다\n\n둘째 문단입니다'] });
    await waiting; await h.send({ type: 'emu_cancel', id: 'input-cancel' }); await task;
    expect(h.sent.find(m => m.id === 'input-cancel')?.ok).toBe(false);
    expect(h.sent.findLast(m => m.type === 'rebuild_input_progress')?.missing).toBe(1);
    late({ content: 'late' }); await settle(); expect(requests).toBe(2);
    h.setComplete(async req => { requests++; return answer(req); });
    await h.send({ type: 'emu', id: 'input-resume', op: 'rebuild.input', args: ['chat', '첫째 문단입니다\n\n둘째 문단입니다'] });
    expect(h.sent.find(m => m.id === 'input-resume')?.ok).toBe(true);
    expect(requests).toBe(3); expect(h.updates).toHaveLength(0);
  });
});
