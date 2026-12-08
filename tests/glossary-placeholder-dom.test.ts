import { expect, test } from 'bun:test';

const original = ['원문 (예: Marinara)', '번역 (예: 마리나라)'];
const localized = ['원문 (예: Lumiverse)', '번역 (예: 루미버스)'];

async function setup() {
  const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
  const build = await Bun.build({
    entrypoints: ['tests/fixtures/glossary-placeholder.ts'],
    target: 'browser',
    format: 'iife',
  });
  expect(build.success).toBe(true);
  const dom = new JSDOM('<!doctype html><body>', { runScripts: 'outside-only' });
  const w = dom.window;
  // Hold every timer: only MutationObserver microtasks may update the new row.
  const timers = new Map<number, number>();
  let nextTimer = 0;
  w.setTimeout = (_callback: unknown, delay: number) => {
    timers.set(++nextTimer, delay);
    return nextTimer;
  };
  w.clearTimeout = (id: number) => timers.delete(id);
  w.eval(await build.outputs[0]!.text());
  const row = w.document.createElement('div');
  row.innerHTML = '<input data-pair="a" placeholder="원문 (예: Marinara)"><input data-pair="b" placeholder="번역 (예: 마리나라)">';
  const inputs = Array.from(row.querySelectorAll('input')) as HTMLInputElement[];
  return { w, row, inputs, timers, placeholders: () => inputs.map((input) => input.placeholder) };
}

for (const insertion of ['row', 'inputs'] as const) {
  test(`glossary examples are localized after the observer microtask: added ${insertion}`, async () => {
    const { w, row, inputs, timers, placeholders } = await setup();
    const bridge = w.startDomBridge();
    try {
      if (insertion === 'row') w.document.body.append(row);
      else w.document.body.append(...inputs);
      expect(placeholders()).toEqual(original);
      await Promise.resolve();
      expect(placeholders()).toEqual(localized);
      expect([...timers.values()]).toEqual([60]);
      bridge.scan();
      expect(placeholders()).toEqual(localized);
      bridge.destroy();
      expect(placeholders()).toEqual(original);
      expect(timers.size).toBe(0);
    } finally {
      bridge.destroy();
      w.close();
    }
  });
}

test('glossary scan still localizes existing fields and preserves other placeholders', async () => {
  const { w, row, placeholders } = await setup();
  const custom = w.document.createElement('input');
  custom.dataset.pair = 'a';
  custom.placeholder = '사용자 예시';
  const unrelated = w.document.createElement('input');
  unrelated.placeholder = original[0];
  w.document.body.append(row, custom, unrelated);
  const bridge = w.startDomBridge();
  try {
    expect(placeholders()).toEqual(localized);
    expect(custom.placeholder).toBe('사용자 예시');
    expect(unrelated.placeholder).toBe(original[0]);
  } finally {
    bridge.destroy();
    w.close();
  }
});
