import { test, expect } from 'bun:test';
import { createRenderWatch, RENDER_WAIT_MS } from '../../src/host/render-watch';
import type { View } from '../../src/host/service';
import { withHost, makeMessage } from '../helpers/fake-host';

function clock() {
  let now = 0, seq = 0;
  const jobs = new Map<number, { at: number; run(): void }>();
  return {
    set(run: () => void, ms: number) { const id = ++seq; jobs.set(id, { at: now + ms, run }); return id; },
    clear(id: unknown) { jobs.delete(id as number); },
    tick(ms: number) {
      const end = now + ms;
      for (;;) { const next = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break; now = next[1].at; jobs.delete(next[0]); next[1].run(); }
      now = end;
    },
  };
}
const view = (source = '', rendered = true): View => ({ chatId: 'chat', messageId: 'm', source, content: '번역문', rendered,
  assessment: { complete: true, translated: 0, intentional: 0, missing: 0, total: 0, label: '번역 완료', pendingIds: [] },
  status: '번역 완료', warnings: [], actions: [] });

for (const targetMessageId of [undefined, 'm']) test(`fix4-4 생성 중 render 3회 완료 0회, 종료 원문 판정만 허용 (대상=${targetMessageId ?? '새 응답'})`, () => {
  const timer = clock(); let calls = 0; const labels: string[] = [];
  const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
  watch.generationStarted({ generationId: 'g', chatId: 'chat', targetMessageId });
  for (let i = 0; i < 3; i++) { watch.receive(view()); labels.push(watch.label('chat', 'm')); }
  expect(labels.filter(s => s.includes('번역 완료'))).toHaveLength(0);
  timer.tick(RENDER_WAIT_MS * 4); expect(calls).toBe(0);
  watch.generationEnded({ generationId: 'g', chatId: 'chat', messageId: 'm', content: 'Final source.' });
  expect(watch.label('chat', 'm')).not.toContain('번역 완료');
  watch.receive(view()); expect(watch.label('chat', 'm')).not.toContain('번역 완료');
  watch.receive(view('Final source.', false)); expect(watch.label('chat', 'm')).toBe('번역 저장됨 · 표시 확인 중');
  watch.receive(view('Final source.')); expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)');
  timer.tick(RENDER_WAIT_MS * 4); expect(calls).toBe(0); watch.clear();
});

test('fix4-5 저장 기록 3개인 방을 다시 열어도 invalidate 0회', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '이것은 저장된 번역문입니다.' }))), finish_reason: 'stop' }));
    for (let i = 0; i < 3; i++) {
      h.messages.push(makeMessage(`m${i}`, 'This is the original paragraph.'));
      await h.send({ type: 'emu', id: `save${i}`, op: 'rebuild.run', args: ['chat', `m${i}`] });
    }
    const timer = clock(); let calls = 0;
    const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
    const send = h.api.sendToFrontend;
    h.api.sendToFrontend = (payload: any, uid: string) => {
      send(payload, uid);
      if (payload.type === 'rebuild_view') watch.receive(payload.view, payload.reason);
    };
    const writes = h.updates.length;
    for (let i = 0; i < 2; i++) {
      watch.clear();
      await h.send({ type: 'emu', id: `open${i}`, op: 'rebuild.prepare', args: ['chat'] });
      timer.tick(RENDER_WAIT_MS * 4);
    }
    expect(calls).toBe(0); expect(h.updates).toHaveLength(writes);
    watch.clear();
  });
});

test('fix4-4 종료 이벤트 중복·quiet 이벤트가 확정된 완료 상태를 지우지 않음', () => {
  const watch = createRenderWatch({ changed() {} });
  const start = { chatId: 'chat', generationId: 'g', targetMessageId: 'm' };
  const end = { ...start, messageId: 'm', content: 'Final source.' };
  watch.generationStarted(start); watch.generationEnded(end); watch.receive(view('Final source.'));
  watch.generationEnded(end);
  expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)');
  watch.generationStarted({ ...start, generationId: 'quiet', generationType: 'quiet' });
  watch.generationEnded({ ...end, generationId: 'quiet', generationType: 'quiet' });
  expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)'); watch.clear();
});

test('fix4-5 snapshot 뒤 실제 저장은 감시, 감시 중 snapshot은 타이머를 취소하지 않음', () => {
  const timer = clock(); let calls = 0;
  const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
  watch.receive(view('Final source.', false), 'snapshot');
  timer.tick(RENDER_WAIT_MS * 4); expect(calls).toBe(0);
  watch.receive(view('Final source.', false));
  watch.receive(view('Final source.', false), 'snapshot');
  timer.tick(RENDER_WAIT_MS * 4); expect(calls).toBe(1);
  expect(watch.label('chat', 'm')).toBe('번역 저장됨 · 새로고침하면 표시됩니다'); watch.clear();
});
