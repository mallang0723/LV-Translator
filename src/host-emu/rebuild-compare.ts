import type { Editor, View } from '../host/service';

// Same per-browser preference and save timing as the original compare window.
const SYNC_SOURCE_PREF = 'translation-presets-glossary-sync-source';
function syncSourcePref(doc: Document): boolean {
  try { return doc.defaultView?.localStorage.getItem(SYNC_SOURCE_PREF) !== '0'; } catch { return true; }
}
function setSyncSourcePref(doc: Document, on: boolean): void {
  try { doc.defaultView?.localStorage.setItem(SYNC_SOURCE_PREF, on ? '1' : '0'); } catch { /* per-browser convenience only */ }
}

export interface ComparePort {
  call<T>(op: string, args: unknown[], signal?: AbortSignal): Promise<T>;
  current(): boolean;
  saved(view: View): void;
}
/** Record rows only. No message DOM is read or cloned. Vendor classes retain the old layout. */
export async function openRebuildCompare(doc: Document, chat: string, id: string, port: ComparePort): Promise<() => void> {
  const editor = await port.call<Editor>('rebuild.compare', [chat, id]);
  if (!port.current()) return () => {};
  // startOriginal installs both vendor CSS and the theme variables scoped to this root.
  const root = doc.createElement('div'); root.className = 'ptx-modal-root';
  const scrim = doc.createElement('div'); scrim.className = 'ptx-scrim';
  const dialog = doc.createElement('div'); dialog.className = 'ptx-modal ptx-compare';
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('data-rebuild-compare', ''); dialog.setAttribute('aria-label', '대조·수정');
  dialog.innerHTML = `<div class="ptx-modal-head"><div class="ptx-modal-title"><strong>대조·수정</strong><small>원문과 번역을 문단별로 비교하고 고칩니다.</small></div><button type="button" class="ptx-icon-btn" data-close title="닫기" aria-label="닫기"><svg class="ptx-ico" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></div>
    <div class="ptx-modal-body"><div class="ptx-cmp-list"></div><p role="status" data-note></p></div>
    <div class="ptx-modal-foot"><button type="button" class="ptx-btn" data-all>전체 다시 번역</button><span class="ptx-spacer"></span><label class="ptx-sync-src" title="직접 고친 번역에 맞춰 영어 원문 문단도 고쳐서 저장합니다."><input type="checkbox" data-sync-src> 영어 원문도 같이 고치기</label><button type="button" class="ptx-btn" data-cancel>취소</button><button type="button" class="ptx-btn is-primary" data-save>저장</button></div>`;
  dialog.querySelector<HTMLInputElement>('[data-sync-src]')!.checked = syncSourcePref(doc);
  const icon = (kind: 'refresh' | 'check') => `<svg class="ptx-ico" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kind === 'check' ? '<path d="M20 6 9 17l-5-5"/>' : '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>'}</svg>`;
  dialog.querySelector('[data-all]')!.innerHTML = icon('refresh') + '전체 다시 번역';
  dialog.querySelector('[data-save]')!.innerHTML = icon('check') + '저장';
  const grow = (input: HTMLTextAreaElement) => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; };
  const inputs = new Map<string, HTMLTextAreaElement>(), badges = new Map<string, HTMLElement>(), ai = new Map<string, string>();
  const note = dialog.querySelector<HTMLElement>('[data-note]')!;
  let busy = false, closed = false, abort: AbortController | undefined;
  const close = () => { if (closed) return; closed = true; abort?.abort(); doc.removeEventListener('keydown', onKeydown); root.remove(); };
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation(); event.preventDefault(); close();
  };
  const valid = () => { if (closed) return false; if (!port.current()) { note.textContent = '방이나 번역 설정이 바뀌었습니다. 창을 닫고 다시 열어 주세요.'; return false; } return true; };
  const setBusy = (value: boolean) => {
    busy = value;
    for (const b of Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-all], [data-row], [data-save]'))) b.disabled = value;
    for (const [key, t] of inputs) t.disabled = value || !!editor.rows.find(r => r.id === key)?.readOnly;
    dialog.querySelector<HTMLInputElement>('[data-sync-src]')!.disabled = value;
  };
  const preview = async (ids: string[]) => {
    if (busy || !valid()) return;
    setBusy(true); note.textContent = '번역 중…'; abort = new AbortController();
    try {
      const draft = await port.call<Editor>('rebuild.preview', [chat, id, editor.token, ids], abort.signal);
      if (!valid()) return;
      let count = 0;
      for (const row of draft.rows) if (row.previewed && ids.includes(row.id)) {
        const input = inputs.get(row.id); if (!input) continue;
        input.value = row.text; grow(input); ai.set(row.id, row.text); badges.get(row.id)!.textContent = ''; count++;
      }
      note.textContent = count === ids.length ? '' : `${ids.length - count}개 문단 미번역 · 다시 시도해 주세요.`;
    } catch (error) { if (!closed) note.textContent = error instanceof Error ? error.message : '번역하지 못했습니다.'; }
    finally { if (!closed) setBusy(false); }
  };
  editor.rows.forEach((row, i) => {
    const root = doc.createElement('div'); root.className = 'ptx-cmp-row';
    root.innerHTML = '<div class="ptx-cmp-src"><span class="ptx-cmp-n"></span><div></div></div><div class="ptx-cmp-dst"><textarea rows="3" placeholder="번역 없음"></textarea><div class="ptx-cmp-tools"><span class="ptx-badge"></span></div></div>';
    root.querySelector('.ptx-cmp-n')!.textContent = String(i + 1);
    root.querySelector('.ptx-cmp-src')!.querySelector('div')!.textContent = row.source;
    const input = root.querySelector('textarea')!;
    input.value = row.readOnly ? row.source : row.text; input.readOnly = !!row.readOnly;
    input.setAttribute('aria-label', `${i + 1}번 문단 ${row.readOnly ? '의도적 원문' : '번역'}`);
    const badge = root.querySelector<HTMLElement>('.ptx-badge')!;
    badge.textContent = row.readOnly ? '의도적 원문 · 읽기 전용' : row.edited ? '직접 고침' : '';
    inputs.set(row.id, input); badges.set(row.id, badge);
    if (!row.readOnly) {
      const button = doc.createElement('button'); button.type = 'button'; button.className = 'ptx-btn is-small';
      button.innerHTML = icon('refresh') + '이 문단 다시 번역'; button.setAttribute('data-row', row.id);
      button.addEventListener('click', () => { void preview([row.id]); }); root.querySelector('.ptx-cmp-tools')!.append(button);
      input.addEventListener('input', () => { grow(input); badge.textContent = ai.get(row.id) === input.value ? '' : input.value !== row.text ? '직접 고침' : row.edited ? '직접 고침' : ''; });
    }
    dialog.querySelector('.ptx-cmp-list')!.append(root);
  });
  dialog.querySelector('[data-close]')!.addEventListener('click', close);
  dialog.querySelector('[data-cancel]')!.addEventListener('click', close);
  scrim.addEventListener('click', close);
  dialog.querySelector('[data-all]')!.addEventListener('click', () => { void preview(editor.rows.filter(r => !r.readOnly).map(r => r.id)); });
  dialog.querySelector('[data-save]')!.addEventListener('click', async () => {
    if (busy || !valid()) return;
    const edits: Record<string, string> = {}, previews: Record<string, string> = {};
    for (const row of editor.rows) {
      if (row.readOnly) continue;
      const text = inputs.get(row.id)!.value;
      if (ai.has(row.id) && ai.get(row.id) === text) previews[row.id] = text;
      else if (text !== row.text) edits[row.id] = text;
    }
    const syncSource = dialog.querySelector<HTMLInputElement>('[data-sync-src]')!.checked;
    setSyncSourcePref(doc, syncSource);
    abort = new AbortController();
    setBusy(true); note.textContent = syncSource ? '영어 원문 고치는 중…' : '저장 중…';
    try {
      const view = await port.call<View>('rebuild.edit', [chat, id, editor.token, edits, { ai: previews, syncSource }], abort.signal);
      if (port.current()) port.saved(view); close();
    } catch (error) { if (!closed) { note.textContent = error instanceof Error ? error.message : '저장하지 못했습니다.'; setBusy(false); } }
  });
  root.append(scrim, dialog); doc.body.append(root); doc.addEventListener('keydown', onKeydown);
  for (const input of inputs.values()) grow(input); return close;
}
