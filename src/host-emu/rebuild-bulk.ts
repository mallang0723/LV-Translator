import type { BulkCards, BulkProgress } from '../host/bulk';
import { classesFrom } from './lv-form';
interface Host {
  enabled(): boolean;
  room(): string;
  cards(): BulkCards[];
  cardsEnabled?(): boolean;
  run(chat: string, cards: BulkCards[]): Promise<BulkProgress>;
  cancel(chat: string): Promise<unknown>;
}
/** Capture the existing entry only while ON; keep progress in the settings flow. */
export function mountBulk(root: HTMLElement, host: Host) {
  let room = '', running = false, disposed = false;
  let box: HTMLElement | undefined, output: HTMLElement | undefined, stop: HTMLButtonElement | undefined;
  const cancel = () => { if (running && room) void host.cancel(room).catch(() => { if (output) output.textContent = '중지 요청을 보내지 못했습니다. 다시 눌러 주세요.'; }); };
  const click = (event: Event) => {
    const button = (event.target as Element)?.closest<HTMLButtonElement>('[data-tpg-bulk]');
    if (!button || !host.enabled()) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (running) return;
    room = host.room();
    const classes = classesFrom(root);
    box?.remove(); box = root.ownerDocument.createElement('div'); box.setAttribute('data-rebuild-bulk', '');
    box.className = 'w-full min-w-0';
    output = root.ownerDocument.createElement('span'); output.setAttribute('role', 'status');
    output.className = classes.help;
    stop = root.ownerDocument.createElement('button'); stop.type = 'button'; stop.textContent = '중지'; stop.setAttribute('data-rebuild-bulk-stop', '');
    stop.className = button.className || classes.button;
    stop.addEventListener('click', cancel); box.append(output, stop);
    if (host.cardsEnabled?.()) {
      const note = root.ownerDocument.createElement('p'); note.className = classes.help; note.textContent = '카드는 현재 화면에 표시된 것만 함께 번역합니다.'; box.append(note);
    }
    button.after(box);
    if (!room) { output.textContent = '현재 방을 선택해 주세요.'; stop.hidden = true; return; }
    running = true; output.textContent = '일괄 번역 준비 중…';
    const current = room;
    void host.run(room, host.cards()).then(value => {
      if (disposed || host.room() !== current || !host.enabled() || !output) return;
      output.textContent = `일괄 번역 ${value.stopped ? '중지' : '완료'}: 성공 ${value.done}개 · 일부 문단 실패 ${value.partial}개 · 실패 ${value.failed}개 · 중지됨 ${value.cancelled}개 · 건너뜀 ${value.skipped}개 · 남음 ${value.total - value.processed}개`;
    }).catch(error => {
      if (!disposed && output && host.room() === current && host.enabled()) output.textContent = error instanceof Error ? error.message : '일괄 번역을 시작하지 못했습니다.';
    }).finally(() => { running = false; if (stop) stop.hidden = true; });
  };
  root.addEventListener('click', click, true);
  return {
    isRunning: () => running,
    progress(chat: string, value: BulkProgress) {
      if (!running || chat !== room || host.room() !== room || !host.enabled() || !output) return;
      output.textContent = `일괄 번역 중… ${value.processed}/${value.total} · 성공 ${value.done}개 · 일부 문단 실패 ${value.partial}개 · 중지됨 ${value.cancelled}개`;
    },
    reset() { cancel(); box?.remove(); },
    stop() { cancel(); disposed = true; root.removeEventListener('click', click, true); box?.remove(); },
  };
}
