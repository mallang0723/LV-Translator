import { expect, test } from 'bun:test';
function clock() {
  const jobs = new Map<number, () => void>(); let seq = 0;
  return { set(fn: () => void) { jobs.set(++seq, fn); return seq; }, clear(id: unknown) { jobs.delete(id as number); },
    tick() { for (const [id, fn] of [...jobs]) { jobs.delete(id); fn(); } } };
}
for (const path of ['render', 'partial-render', 'noop', 'missing', 'throw', 'off']) test(`4c 엔진 전환: ${path}`, async () => {
  const { createEngineSwitchWatch } = await import('../../src/host/engine-switch');
  const timer = clock(), order: string[] = [], notices: string[] = [];
  const watch = createEngineSwitchWatch({ timer, prepare: async () => { order.push('prepare'); }, notify: text => notices.push(text),
    invalidate: path === 'missing' ? undefined : vars => {
      expect(vars).toEqual(['*']); order.push('invalidate');
      if (path === 'throw') throw Error('unsupported');
      if (path === 'render' || path === 'partial-render') watch.rendered('chat', 'a');
      if (path === 'render') watch.rendered('chat', 'b');
    } });
  await watch.change(path !== 'off', 'chat', ['a', 'b']);
  expect(order).toEqual(path === 'off' ? ['invalidate'] : path === 'missing' ? ['prepare'] : ['prepare', 'invalidate']);
  timer.tick();
  expect(notices).toEqual(path === 'render' || path === 'off' ? [] : ['새로고침하면 새 번역 엔진이 적용됩니다']);
  watch.clear(); timer.tick(); expect(order.filter(s => s === 'invalidate').length).toBeLessThanOrEqual(1);
});
test('4c 방 이동·빠른 켬/끔 전환이면 늦은 준비 결과 폐기', async () => {
  const { createEngineSwitchWatch } = await import('../../src/host/engine-switch');
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const timer = clock(), calls: string[] = [];
  const watch = createEngineSwitchWatch({ timer, prepare: () => gate, invalidate: () => { calls.push('invalidate'); }, notify: s => calls.push(s) });
  const on = watch.change(true, 'chat', ['a']); await watch.change(false, 'chat', ['a']);
  release(); await on; expect(calls).toEqual(['invalidate']); watch.clear(); timer.tick(); expect(calls).toEqual(['invalidate']);
});

test('4c 준비 응답이 멈추면 새로고침 안내, 뒤늦은 응답으로 무효화하지 않음', async () => {
  const { createEngineSwitchWatch } = await import('../../src/host/engine-switch');
  const timer = clock(), calls: string[] = []; let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const watch = createEngineSwitchWatch({ timer, prepare: () => gate, invalidate: () => { calls.push('invalidate'); }, notify: s => calls.push(s) });
  const pending = watch.change(true, 'chat', ['a']); timer.tick();
  const before = [...calls]; release(); await pending;
  expect(before).toEqual(['새로고침하면 새 번역 엔진이 적용됩니다']); expect(calls).toEqual(before);
});

for (const path of ['missing', 'throw', 'noop']) test(`4d 끔 확인 수단이 없으면 안내하지 않음: ${path}`, async () => {
  const { createEngineSwitchWatch } = await import('../../src/host/engine-switch');
  const timer = clock(), calls: string[] = [];
  const watch = createEngineSwitchWatch({ timer, prepare: async () => { calls.push('prepare'); }, notify: s => calls.push(s),
    invalidate: path === 'missing' ? undefined : () => { if (path === 'throw') throw Error('unsupported'); } });
  await watch.change(false, 'chat', ['a']); timer.tick(); expect(calls).toEqual([]);
});
