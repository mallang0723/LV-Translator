import { test, expect } from 'bun:test';
import { withHost, makeMessage } from '../helpers/fake-host';
import type { View } from '../../src/host/service';

function clock() {
  let now = 0, seq = 0;
  const jobs = new Map<number, { at: number; run(): void }>();
  return {
    set(run: () => void, ms: number) { const id = ++seq; jobs.set(id, { at: now + ms, run }); return id; },
    clear(id: unknown) { jobs.delete(id as number); },
    tick(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; jobs.delete(next[0]); next[1].run();
      }
      now = end;
    },
  };
}
for (const mode of ['manual', 'auto'] as const) for (const path of ['normal', 'fallback', 'missing', 'old'] as const) {
  test(`fix3-2 ${mode} ${path}: 저장과 실제 render, 안전망 최대 한 번`, async () => {
    const { createRenderWatch, RENDER_WAIT_MS } = await import('../../src/host/render-watch');
    await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } } }, async h => {
      const timer = clock();
      const invalidations: string[][] = [];
      let paints = 0;
      const renderJobs: Array<() => Promise<void>> = [];
      const queueRender = () => renderJobs.push(async () => {
        expect((await h.render(h.messages[0]!))?.content).toBe('원래 문단의 번역입니다.');
      });
      const flushHost = async () => { for (const render of renderJobs.splice(0)) await render(); };
      const update = h.api.chat.updateMessage;
      h.api.chat.updateMessage = async (...args: any[]) => {
        await update(...args);
        // Emulate the supplied host behavior: metadata edit queues a display render.
        if (path === 'normal') queueRender();
      };
      const watch = createRenderWatch({ timer, changed: () => paints++, invalidate: path === 'old' ? undefined : vars => { invalidations.push(vars); if (path === 'fallback') queueRender(); } });
      const send = h.api.sendToFrontend;
      h.api.sendToFrontend = (payload: any, uid: string) => { send(payload, uid); if (payload.type === 'rebuild_view') watch.receive(payload.view); };
      const message = makeMessage('m', 'This is the original paragraph.');
      h.messages.push(message);
      h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '원래 문단의 번역입니다.' }))), finish_reason: 'stop' }));
      if (mode === 'manual') {
        await h.send({ type: 'emu', id: 'run', op: 'rebuild.run', args: ['chat', 'm'] });
        watch.receive(h.sent.find(m => m.type === 'emu_result' && m.id === 'run').data);
      } else await h.emit({ messageId: 'm', content: message.content });
      const saved = h.sent.findLast(m => m.type === 'rebuild_view').view as View;
      expect(watch.label('chat', 'm')).toBe('번역 저장됨 · 표시 확인 중');
      const writes = h.updates.length;
      await flushHost();
      timer.tick(RENDER_WAIT_MS);
      expect(invalidations).toEqual(path === 'normal' || path === 'old' ? [] : [['*']]);
      await flushHost();
      timer.tick(RENDER_WAIT_MS);
      expect(watch.label('chat', 'm')).toBe(path === 'normal' || path === 'fallback' ? '번역 완료 (시험용)' : '번역 저장됨 · 새로고침하면 표시됩니다');
      // Duplicate RPC/event delivery must neither regress a render nor restart the safety net.
      watch.receive(saved); timer.tick(RENDER_WAIT_MS * 10);
      expect(watch.label('chat', 'm')).toBe(path === 'normal' || path === 'fallback' ? '번역 완료 (시험용)' : '번역 저장됨 · 새로고침하면 표시됩니다');
      expect(invalidations.length).toBe(path === 'normal' || path === 'old' ? 0 : 1);
      expect(h.updates).toHaveLength(writes);
      expect(h.updates.every(p => Object.keys(p).join() === 'metadata')).toBe(true);
      expect(message.content).toBe('This is the original paragraph.');
      expect(paints).toBeGreaterThan(0);
      watch.clear();
    });
  });
}

const completeView = (): View => ({ chatId: 'chat', messageId: 'm', source: 'Original.', content: '번역문.', rendered: false,
  assessment: { complete: true, translated: 1, intentional: 0, missing: 0, total: 1, label: '번역 완료', pendingIds: [] },
  status: '번역 완료', warnings: [], actions: [] });
test('fix3-2 render가 수동 RPC보다 먼저 오면 저장 응답이 완료를 되돌리지 않음', async () => {
  const { createRenderWatch, RENDER_WAIT_MS } = await import('../../src/host/render-watch');
  const timer = clock(); let calls = 0;
  const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
  watch.receive({ ...completeView(), rendered: true }); watch.receive(completeView());
  timer.tick(RENDER_WAIT_MS * 2);
  expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)'); expect(calls).toBe(0);
});
test('fix3-2 실제 render가 일부 표시 실패하면 안전망 대기 대신 누락·이어서 번역 표시', async () => {
  const { createRenderWatch, RENDER_WAIT_MS } = await import('../../src/host/render-watch');
  const timer = clock(); let calls = 0;
  const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
  watch.receive(completeView());
  const partial = completeView(); partial.rendered = true; partial.assessment.complete = false;
  partial.status = '1개 문단 표시 안 됨'; watch.receive(partial);
  timer.tick(RENDER_WAIT_MS * 2);
  expect(watch.label('chat', 'm')).toBe('1개 문단 표시 안 됨 · 이어서 번역'); expect(calls).toBe(0);
});
test('fix3-2 방 이동·OFF·종료 시 대기 취소, 방별 상태 분리', async () => {
  const { createRenderWatch, RENDER_WAIT_MS } = await import('../../src/host/render-watch');
  const timer = clock(); let calls = 0;
  const watch = createRenderWatch({ timer, changed() {}, invalidate() { calls++; } });
  watch.receive(completeView()); expect(watch.label('other', 'm')).toBe('');
  watch.clear(); timer.tick(RENDER_WAIT_MS * 2);
  expect(watch.label('chat', 'm')).toBe(''); expect(calls).toBe(0);
});
