import { expect, test } from 'bun:test';
import { openRebuildCompare } from '../../src/host-emu/rebuild-compare';
import { formFixture } from './fix7-form.fixture';
import type { Editor } from '../../src/host/service';
const editor: Editor = { token: 'token', rows: [
  { id: 'u0:5', source: 'First', text: '첫 번역', edited: false },
  { id: 'u7:13', source: 'Second', text: '둘째 번역', edited: true },
  { id: 'u13:40', source: '<think>keep</think>', text: '', edited: false, readOnly: true },
] };
function setup() {
  const f = formFixture();
  const calls: Array<{ op: string; args: any[] }> = []; let saved = 0;
  const call = async (op: string, args: any[]) => { calls.push({ op, args });
    if (op === 'rebuild.compare') return editor;
    if (op === 'rebuild.preview') return { ...editor, rows: editor.rows.map(r => ({ ...r, text: 'AI 미리보기', previewed: args[3].includes(r.id), edited: false })) };
    return { content: 'saved' };
  };
  return { ...f, calls, call, saved: () => saved, port: { call: call as any, current: () => true, saved: () => saved++ } };
}
test('stage5 대조 창 문구·배치·기본 체크·원문 읽기 전용·행 미리보기 후 손수정만 수정 배지', async () => {
  const f = setup(); try {
    await openRebuildCompare(f.doc as any, 'c', 'm', f.port);
    const dialog: any = f.doc.querySelector('[data-rebuild-compare]');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.querySelector('strong').textContent).toBe('대조·수정');
    expect(dialog.querySelector('small').textContent).toBe('원문과 번역을 문단별로 비교하고 고칩니다.');
    expect(dialog.querySelector('[data-sync-src]').checked).toBe(true);
    dialog.querySelector('[data-sync-src]').checked = false;
    const inputs = dialog.querySelectorAll('textarea'); expect(inputs).toHaveLength(3); expect(inputs[2].readOnly).toBe(true);
    expect(dialog.querySelectorAll('[data-row]')).toHaveLength(2);
    await dialog.querySelector('[data-row]').handlers.get('click')(); await new Promise(r => setTimeout(r, 0));
    expect(inputs[0].value).toBe('AI 미리보기'); expect(inputs[1].value).toBe('둘째 번역');
    expect(f.calls.filter(c => c.op === 'rebuild.edit')).toHaveLength(0);
    inputs[1].value = '직접 바꾼 문단'; inputs[1].handlers.get('input')();
    await dialog.querySelector('[data-save]').handlers.get('click')();
    const save = f.calls.find(c => c.op === 'rebuild.edit')!;
    expect(save.args[3]).toEqual({ 'u7:13': '직접 바꾼 문단' }); expect(save.args[4]).toEqual({ ai: { 'u0:5': 'AI 미리보기' }, syncSource: false });
    expect(f.saved()).toBe(1); expect(dialog.isConnected).toBe(false);
  } finally { f.close(); }
});
test('stage5 전체 미리보기 후 취소하면 기록 저장 0회', async () => {
  const f = setup(); try {
    await openRebuildCompare(f.doc as any, 'c', 'm', f.port);
    const dialog: any = f.doc.querySelector('[data-rebuild-compare]');
    await dialog.querySelector('[data-all]').handlers.get('click')(); await new Promise(r => setTimeout(r, 0));
    expect(f.calls.find(c => c.op === 'rebuild.preview')?.args[3]).toEqual(['u0:5', 'u7:13']);
    dialog.querySelector('[data-cancel]').handlers.get('click')();
    expect(f.calls.filter(c => c.op === 'rebuild.edit')).toHaveLength(0); expect(dialog.isConnected).toBe(false);
  } finally { f.close(); }
});
test('stage5 미리보기 진행 중 닫으면 취소 신호·지연 응답 폐기', async () => {
  const f = setup(); let finish!: (v: any) => void, signal: AbortSignal | undefined;
  try {
    await openRebuildCompare(f.doc as any, 'c', 'm', { ...f.port, call: (async (op: string, args: any[], s?: AbortSignal) => {
      if (op !== 'rebuild.preview') return f.call(op, args); signal = s; return new Promise(r => finish = r);
    }) as any });
    const dialog: any = f.doc.querySelector('[data-rebuild-compare]');
    dialog.querySelector('[data-all]').handlers.get('click')();
    dialog.querySelector('[data-cancel]').handlers.get('click')(); expect(signal?.aborted).toBe(true);
    finish(editor); await Promise.resolve(); expect(f.saved()).toBe(0); expect(dialog.isConnected).toBe(false);
  } finally { f.close(); }
});
