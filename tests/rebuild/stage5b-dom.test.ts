import { expect, test } from 'bun:test';
import { mountBulk } from '../../src/host-emu/rebuild-bulk';
const { JSDOM } = await import(process.env.DOM_MODULE || 'jsdom');
test('5b 같은 일괄 단추: ON 새 경로·진행·중지, OFF vendor 경로', async () => {
  const dom = new JSDOM('<div id="root"><button data-tpg-bulk>번역 안 된 메시지 모두 번역</button></div>');
  const root = dom.window.document.querySelector('#root'), button = root.querySelector('button');
  let enabled = true, old = 0, runs = 0, stops = 0, finish!: (value: any) => void;
  button.addEventListener('click', () => old++);
  const ui = mountBulk(root, { enabled: () => enabled, room: () => 'chat', cards: () => [],
    run: async () => { runs++; return new Promise(resolve => { finish = resolve; }); }, cancel: async () => { stops++; } });
  try {
    button.click(); await Promise.resolve();
    expect(old).toBe(0); expect(runs).toBe(1);
    ui.progress('chat', { total: 3, processed: 1, done: 1, partial: 0, failed: 0, skipped: 0, cancelled: 0, stopped: false });
    expect(root.textContent).toContain('1/3');
    root.querySelector('[data-rebuild-bulk-stop]').click(); await Promise.resolve(); expect(stops).toBe(1);
    finish({ total: 3, processed: 1, done: 1, partial: 0, failed: 0, skipped: 0, cancelled: 0, stopped: true });
    await new Promise(r => setTimeout(r, 0)); expect(root.textContent).toContain('중지');
    enabled = false; button.click(); expect(old).toBe(1); expect(runs).toBe(1);
  } finally { ui.stop(); dom.window.close(); }
});
