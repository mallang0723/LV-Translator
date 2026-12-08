import type { View } from '../host/service';
export type MessageAction = 'primary' | 'compare' | 'retranslate' | 'clear' | 'continue' | 'cancel';
// Reflected properties and textContent can emit mutations even for equal values.
// Compare against the DOM so a host redraw is also repaired on the next scan.
function write<T, K extends keyof T>(node: T, key: K, value: T[K]) {
  if (node[key] !== value) node[key] = value;
}
/** One host-sized action icon; long progress/recovery text belongs below the message. */
export function createTrialAction(body: Element, row: Element, neighbor: HTMLButtonElement | undefined, icon: string, run: () => Promise<string>, actions?: { compareUnavailable?: string; view(): View | undefined; run(action: MessageAction): Promise<void> }) {
  const doc = body.ownerDocument;
  let pending = false, cancelling = false, latestLabel = '';
  const button = doc.createElement('button');
  button.type = 'button'; button.className = neighbor?.className ?? '';
  button.setAttribute('data-rebuild-translate', '');
  const size = neighbor?.getBoundingClientRect();
  Object.assign(button.style, { width: `${size?.width || 28}px`, height: `${size?.height || 28}px`,
    minWidth: '0', padding: '0', flexShrink: '0', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' });
  button.innerHTML = icon;
  const accessible = doc.createElement('span');
  Object.assign(accessible.style, { position: 'absolute', width: '1px', height: '1px', padding: '0', margin: '-1px',
    overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap', border: '0' });
  button.append(accessible);
  const status = doc.createElement('p');
  status.setAttribute('data-rebuild-status', ''); status.setAttribute('role', 'status');
  Object.assign(status.style, { width: '100%', maxWidth: '100%', minWidth: '0', boxSizing: 'border-box',
    overflowWrap: 'anywhere', whiteSpace: 'normal', fontSize: '0.75rem', margin: '0.25rem 0' });
  const cancel = doc.createElement('button'); cancel.type = 'button'; cancel.textContent = '취소'; cancel.setAttribute('data-rebuild-cancel', '');
  const migrate = doc.createElement('button'); migrate.type = 'button'; migrate.textContent = '새로 번역'; migrate.setAttribute('data-rebuild-migrate', '');
  migrate.addEventListener('click', () => { if (!migrate.disabled) button.click(); });
  cancel.addEventListener('click', async () => { if (cancel.disabled) return; cancelling = true; cancel.disabled = true; try { await actions?.run('cancel'); } finally { cancelling = false; paint(latestLabel); } });
  const statusText = actions ? doc.createElement('span') : status;
  if (actions) { cancel.style.marginInlineStart = '0.5rem'; status.append(statusText, cancel, migrate); }
  const bar = actions ? doc.createElement('div') : undefined;
  if (bar) {
    bar.setAttribute('data-rebuild-bar', ''); bar.className = 'ptx-bar'; bar.setAttribute('translate', 'no');
    Object.assign(bar.style, { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%', minWidth: '0' });
    for (const [action, label] of [['compare', '대조·수정'], ['retranslate', '재번역'], ['clear', '지우기'], ['continue', '이어서 번역']] as const) {
      const b = doc.createElement('button'); b.type = 'button';
      const paths = action === 'compare' ? '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>' : action === 'clear' ? '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>' : '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>';
      b.innerHTML = `<svg class="ptx-ico" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
      const text = doc.createElement('span'); text.textContent = label; b.append(text);
      b.setAttribute('data-rebuild-action', action); b.title = label;
      b.addEventListener('click', async () => {
        if (pending || actions?.view()?.translating || b.disabled) return;
        pending = true; paint('번역 중…');
        try { await actions!.run(action); } catch { paint('번역 실패 · 다시 시도'); }
        finally { pending = false; paint(latestLabel); }
      });
      bar.append(b);
    }
    if (actions?.compareUnavailable) {
      const reason = doc.createElement('p');
      reason.setAttribute('data-rebuild-compare-reason', '');
      reason.textContent = actions.compareUnavailable;
      Object.assign(reason.style, { width: '100%', overflowWrap: 'anywhere', fontSize: '0.75rem' });
      bar.append(reason);
    }
    status.after(bar);
  }
  const paint = (label: string) => {
    latestLabel = label;
    const view = actions?.view();
    write(migrate, 'hidden', !view?.legacyPreserved); write(migrate, 'disabled', pending || !!view?.translating);
    const busy = pending || !!view?.translating;
    write(button, 'disabled', busy);
    write(cancel, 'hidden', !view?.translating); write(cancel, 'disabled', cancelling || !view?.translating);
    const title = !actions ? label : busy ? '번역 중…' : view?.original ? '번역 보기' : view?.attempted ? '원문 보기' : '문단 번역';
    write(button, 'title', title);
    if (button.getAttribute('aria-label') !== title) button.setAttribute('aria-label', title);
    write(accessible, 'textContent', title);
    const shown = busy ? '번역 중…' : label;
    write(statusText, 'textContent', shown); write(status, 'hidden', !shown || shown === '번역 (시험용)');
    if (bar) {
      write(bar, 'hidden', !view?.attempted);
      for (const b of Array.from(bar.querySelectorAll<HTMLButtonElement>('button'))) {
        write(b, 'hidden', b.getAttribute('data-rebuild-action') === 'continue' && (!view?.attempted || busy || view.assessment.complete));
        write(b, 'disabled', !view?.attempted || busy || b.hidden || (b.getAttribute('data-rebuild-action') === 'compare' && !!actions?.compareUnavailable));
        if (b.getAttribute('data-rebuild-action') === 'compare' && actions?.compareUnavailable) write(b, 'title', actions.compareUnavailable);
        write(b.style, 'opacity', b.disabled ? '0.45' : '');
        write(b.style, 'cursor', b.disabled ? 'not-allowed' : '');
        if (b.getAttribute('data-rebuild-action') === 'continue') {
          const label = view?.assessment.retained ? '다시 시도' : '이어서 번역';
          write(b.querySelector('span')!, 'textContent', label); write(b, 'title', label);
        }
      }
    }
  };
  button.addEventListener('click', async () => {
    if (pending || actions?.view()?.translating) return;
    pending = true; paint('번역 중…');
    try { paint(await run()); }
    catch { paint('번역 실패 · 다시 시도'); }
    finally { pending = false; paint(latestLabel); }
  });
  row.append(button); body.after(status);
  if (bar) status.after(bar);
  paint('번역 (시험용)');
  return { button, status, bar, cancel: actions ? cancel : undefined, update: (label: string) => { paint(label || (actions ? '' : '번역 (시험용)')); } };
}
