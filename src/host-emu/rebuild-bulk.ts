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
function diagnostics(value: BulkProgress): string {
  const stages = { settings: '설정 준비', read: '기록 조회', migration: '옛 기록 승계', body: '본문 번역·저장', cards: '카드 번역·저장' };
  const reasons: Record<string, string> = { reply: '응답 검증 실패(JSON·단위 ID·보호 구문·목표 언어 확인)', request: '번역 요청 실패',
    limit: '응답 길이 제한 또는 안전 필터', cancelled: '요청 취소', retained: '재번역 미완료로 이전 번역 유지', incomplete: '완전성 검사 미통과',
    changed: '처리 중 원문 또는 기록 변경', 'missing-message': '메시지 또는 스와이프를 찾지 못함', exception: '처리 예외(원인 미확정)', 'cards-incomplete': '카드 번역 미완료' };
  return (value.failures ?? []).map(f => ` · 조회 범위 ${f.position}번째 (${stages[f.stage]}): ${f.reasons.map(r => reasons[r] ?? '원인 미확정').join(', ')}`).join('');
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
      output.textContent = `일괄 번역 ${value.stopped ? '중지' : '완료'}: 성공 ${value.done}개 · 일부 문단 실패 ${value.partial}개 · 실패 ${value.failed}개 · 중지됨 ${value.cancelled}개 · 건너뜀 ${value.skipped}개 · 남음 ${value.total - value.processed}개${diagnostics(value)}`;
    }).catch(error => {
      if (!disposed && output && host.room() === current && host.enabled()) output.textContent = error instanceof Error ? error.message : '일괄 번역을 시작하지 못했습니다.';
    }).finally(() => { running = false; if (stop) stop.hidden = true; });
  };
  root.addEventListener('click', click, true);
  return {
    isRunning: () => running,
    progress(chat: string, value: BulkProgress) {
      if (!running || chat !== room || host.room() !== room || !host.enabled() || !output) return;
      output.textContent = `일괄 번역 중… ${value.processed}/${value.total} · 성공 ${value.done}개 · 일부 문단 실패 ${value.partial}개 · 실패 ${value.failed}개 · 중지됨 ${value.cancelled}개${diagnostics(value)}`;
    },
    reset() { cancel(); box?.remove(); },
    stop() { cancel(); disposed = true; root.removeEventListener('click', click, true); box?.remove(); },
  };
}
