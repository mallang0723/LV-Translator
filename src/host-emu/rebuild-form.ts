import { roomFields, type GuideStore, type Guides } from '../core/guides';
import type { EngineSettings } from '../host/settings';
import { parseRules } from '../core/rules';
import { newId } from '../uuid';
import { MIGRATION_LABELS, type MigrationReport } from '../host/migration';

export function paintGuideFields(form: HTMLElement, store: GuideStore, room: string) {
  const values = roomFields(store, room).values;
  for (const key of ['glossary', 'context', 'voice'] as const) {
    const input = form.querySelector<HTMLTextAreaElement>(`[data-rebuild-guide="${key}"]`);
    if (input) input.value = values[key];
  }
  // The preserved scan/lore UI and its save handler read these same projected values.
  for (const [field, key] of [['glossary', 'glossary'], ['freeContext', 'context'], ['incomingVoicePrompt', 'voice']] as const) {
    const input = form.querySelector<HTMLTextAreaElement>(`[name="${field}"]`);
    if (input) input.value = values[key];
  }
  for (const key of ['freeContextEnabled', 'incomingVoiceEnabled'] as const) {
    const input = form.querySelector<HTMLInputElement>(`[name="${key}"]`);
    if (input) input.checked = values[key] !== false;
    const block = form.querySelector<HTMLElement>(key === 'incomingVoiceEnabled' ? '[data-tpg-incoming-voice]' : '[data-tpg-free-context]');
    if (block) block.hidden = values[key] === false;
  }
  form.dispatchEvent?.(new Event('change'));
}
export interface RebuildFormHost {
  enabled(): boolean;
  room(): string;
  call(op: string, args: unknown[]): Promise<EngineSettings>;
  audit?(room: string): Promise<MigrationReport>;
  edit(set: { id: string; name: string; glossary: string; context: string; voice: string }, save: (set: any) => Promise<void>): void;
  confirmDelete(name: string): Promise<boolean>;
}
/** Augments the preserved settings form; deferred scan/lore controls remain reachable. */
export function mountRebuildForm(root: HTMLElement, host: RebuildFormHost) {
  const states = new WeakMap<HTMLFormElement, { room: string; value?: EngineSettings; dirty: boolean; loading: boolean; request: number; projected?: Record<string, string> }>();
  let stopped = false;
  const hidden = new Map<HTMLElement, { hidden: boolean; display: string }>();
  const conceal = (node: HTMLElement | null) => {
    if (!node) return;
    if (!hidden.has(node)) hidden.set(node, { hidden: node.hidden, display: node.style.display });
    node.hidden = true;
    // The original's grid/block utilities override the browser's [hidden] rule.
    node.style.display = 'none';
  };
  const restore = () => { for (const [node, was] of hidden) { node.hidden = was.hidden; node.style.display = was.display; } hidden.clear(); };
  const fields = (form: HTMLFormElement): Guides => ({
    glossary: form.querySelector<HTMLTextAreaElement>('[data-rebuild-guide="glossary"]')!.value,
    context: form.querySelector<HTMLTextAreaElement>('[data-rebuild-guide="context"]')!.value,
    voice: form.querySelector<HTMLTextAreaElement>('[data-rebuild-guide="voice"]')!.value,
    freeContextEnabled: (form.elements.namedItem('freeContextEnabled') as HTMLInputElement)?.checked,
    incomingVoiceEnabled: (form.elements.namedItem('incomingVoiceEnabled') as HTMLInputElement)?.checked,
  });
  const legacyFields = [['glossary', 'glossary'], ['freeContext', 'context'], ['incomingVoicePrompt', 'voice']] as const;
  // Scanner selections assign .value and submit without firing input. Compare against
  // our last projection so only the scanner's changed fields replace the visible draft.
  function syncLegacy(form: HTMLFormElement, acceptScan = false) {
    const state = states.get(form)!;
    for (const [name, key] of legacyFields) {
      const old = form.querySelector<HTMLTextAreaElement>(`[name="${name}"]`);
      const visible = form.querySelector<HTMLTextAreaElement>(`[data-rebuild-guide="${key}"]`);
      if (!old || !visible) continue;
      if (acceptScan && state.projected && old.value !== state.projected[key]) visible.value = old.value;
      old.value = visible.value;
      (state.projected ??= {})[key] = old.value;
    }
  }
  const draft = (form: HTMLFormElement) => JSON.stringify([fields(form), form.querySelector<HTMLTextAreaElement>('[data-rebuild-rules]')?.value]);
  function paint(form: HTMLFormElement, value: EngineSettings, room: string, preserve = false) {
    const state = states.get(form);
    if (!state) return;
    if (state.room !== room || host.room() !== room || !host.enabled() || stopped) return;
    state.value = value;
    if (!preserve) { paintGuideFields(form, value.guides, room); syncLegacy(form); }
    const select = form.querySelector<HTMLSelectElement>('[data-rebuild-sets]')!;
    const selected = select.value;
    select.replaceChildren(new Option('없음', ''), ...value.guides.sets.map(s => new Option(s.name, s.id)));
    select.value = preserve ? selected : value.guides.rooms[room]?.setId ?? '';
    if (!preserve) form.querySelector<HTMLTextAreaElement>('[data-rebuild-rules]')!.value = value.rules[room] ?? value.rules[''] ?? '';
    const choice = form.querySelector<HTMLSelectElement>('[data-rebuild-choice]')!;
    choice.replaceChildren(...roomFields(value.guides, room).choices.map(c => new Option(c === 'original' ? '원래 값' : '적용값', c)));
    choice.value = value.guides.rooms[room]?.selected ?? 'original';
    if (!preserve) state.dirty = false;
  }
  async function request(form: HTMLFormElement, op: string, args: unknown[]) {
    const state = states.get(form)!, room = state.room, request = ++state.request, before = draft(form);
    const status = form.querySelector<HTMLElement>('[data-rebuild-note]')!;
    try {
      const value = await host.call(op, [room, ...args]);
      if (states.get(form) === state && state.request === request && state.room === room && host.room() === room && host.enabled() && !stopped) { paint(form, value, room, op.endsWith('.set') || op.endsWith('.delete') || before !== draft(form)); status.textContent = '저장했습니다.'; }
      return true;
    } catch { status.textContent = '설정을 저장하지 못했습니다. 입력값을 확인해 주세요.'; return false; }
  }
  function scan() {
    if (stopped) return;
    if (!host.enabled()) {
      restore();
      for (const form of Array.from(root.querySelectorAll<HTMLFormElement>('form.tpg-form'))) {
        form.querySelector<HTMLElement>('[data-rebuild-settings]')?.remove(); states.delete(form);
      }
      return;
    }
    for (const form of Array.from(root.querySelectorAll<HTMLFormElement>('form.tpg-form'))) {
      if (!form.querySelector('[data-lv-sections]')) continue;
      for (const selector of ['[data-lv-section="exclude"]', '[data-tpg-pairs="glossary"]', '[data-tpg-add-row="glossary"]',
        '[data-tpg-pairs="voice"]', '[data-tpg-add-row="voice"]', '[name="freeContext"]', '[name="freeContextNote"]', '[name="paraKeepTags"]', '[name="paraRowConnectionId"]',
        '[data-tpg-note-save]', '[data-tpg-note-load]', '[data-tpg-note-delete]', '[data-tpg-upgrade]', '[data-tpg-remove-legacy]', '[data-tpg-upgrade-choice]']) conceal(form.querySelector<HTMLElement>(selector));
      const bundle = form.querySelector<HTMLElement>('[data-lv-section="bundle"]');
      for (const child of Array.from(bundle?.children ?? [])) if (!child.matches('[data-lv-switch="asDefault"]')) conceal(child as HTMLElement);
      for (const name of ['paraKeepTags', 'paraRowConnectionId']) conceal(form.querySelector<HTMLElement>(`[name="${name}"]`)?.parentElement ?? null);
      if (!states.has(form)) {
        states.set(form, { room: host.room(), dirty: false, loading: false, request: 0 });
        const section = document.createElement('section'); section.className = 'tpg-group'; section.setAttribute('data-rebuild-settings', '');
        section.innerHTML = `<h5>지침 세트</h5><label>이 방의 묶음<select data-rebuild-sets></select></label>
          <div><button type="button" data-rebuild-load>불러오기</button> <button type="button" data-rebuild-new>새 묶음 만들기</button> <button type="button" data-rebuild-edit>묶음 편집</button> <button type="button" data-rebuild-delete>삭제</button></div>
          <label>방 지침 선택<select data-rebuild-choice></select></label>
          <p>불러오기 전에 입력한 원래 값과 세트의 적용값을 모두 보존합니다. 아래 칸에 현재 선택한 내용이 표시됩니다.</p>
          <label>단어장<textarea rows="3" data-rebuild-guide="glossary"></textarea></label>
          <label>기타 지침<textarea rows="3" data-rebuild-guide="context"></textarea></label>
          <label>대사 지침<textarea rows="3" data-rebuild-guide="voice"></textarea></label>
          <h5>번역하지 않을 부분</h5><label>제외 규칙 (한 줄에 하나)<textarea rows="6" data-rebuild-rules></textarea></label>
          <p>html (항상 적용), code, thinking, decoration, macro, illustration, paired-dialogue, &lt;태그&gt;, /정규식/, 시작 ... 끝</p>
          <p role="status" data-rebuild-note></p>
          <h5>새 번역 엔진 · 옛 기록</h5>
          <p>현재 방의 최근 메시지만 저장된 조회 개수 설정으로 점검합니다. 기록을 쓰지 않습니다.</p>
          <button type="button" data-rebuild-audit>옛 번역 기록 점검</button>
          <div role="status" data-rebuild-audit-report></div>`;
        const auditButton = section.querySelector<HTMLButtonElement>('[data-rebuild-audit]')!;
        auditButton.addEventListener('click', async () => {
          if (!host.audit || !host.enabled() || auditButton.disabled) return;
          const room = host.room(), output = section.querySelector<HTMLElement>('[data-rebuild-audit-report]')!;
          if (!room) { output.textContent = '현재 방을 선택해 주세요.'; return; }
          auditButton.disabled = true; output.textContent = '점검 중…';
          try {
            const report = await host.audit(room);
            if (stopped || !host.enabled() || host.room() !== room) return;
            output.replaceChildren();
            const summary = document.createElement('p');
            summary.textContent = `승계 ${report.counts.inherited} / 부분 ${report.counts.partial} / 보존 ${report.counts.preserved} / 이어받음 완료 ${report.counts.migrated} / 이어받음(미번역 남음) ${report.counts.migratedPartial} / 새 기록 있음 ${report.counts.existing} / 충돌 ${report.counts.conflict} / 이어받음(0.5 문단 키) ${report.counts.paragraph05}`;
            output.append(summary);
            const list = document.createElement('ol');
            for (const row of report.rows) {
              const item = document.createElement('li');
              const label = row.kind === 'migrated' && row.missing ? `이어받음(${row.missing}개 문단 미번역)` : MIGRATION_LABELS[row.kind];
              item.textContent = `${row.messageId} · 스와이프 ${row.swipeIndex + 1}: ${label} — ${row.reasons.join(' ')}`;
              list.append(item);
            }
            output.append(list);
            if (!report.rows.length) output.append(document.createTextNode('조회 범위에 메시지가 없습니다.'));
          } catch { if (host.room() === room && host.enabled()) output.textContent = '옛 기록을 점검하지 못했습니다. 다시 눌러 주세요.'; }
          finally { auditButton.disabled = false; }
        });
        for (const input of Array.from(section.querySelectorAll<HTMLElement>('textarea, select'))) Object.assign(input.style, { display: 'block', width: '100%', boxSizing: 'border-box' });
        form.querySelector('.tpg-savebar')!.before(section);
        section.addEventListener('input', () => { states.get(form)!.dirty = true; syncLegacy(form); });
        section.querySelector('[data-rebuild-load]')!.addEventListener('click', () => {
          const id = section.querySelector<HTMLSelectElement>('[data-rebuild-sets]')!.value;
          if (id) void request(form, 'rebuild.settings.load', [id, fields(form)]);
        });
        section.querySelector('[data-rebuild-choice]')!.addEventListener('change', () => { void request(form, 'rebuild.settings.choose', [section.querySelector<HTMLSelectElement>('[data-rebuild-choice]')!.value, fields(form)]); });
        const edit = (existing: boolean) => {
          const value = states.get(form)!.value;
          const set = existing ? value?.guides.sets.find(s => s.id === section.querySelector<HTMLSelectElement>('[data-rebuild-sets]')!.value) : { id: newId(), name: '', ...fields(form) };
          if (set) host.edit(set, async result => { if (!(await request(form, 'rebuild.settings.set', [result]))) throw new Error('설정을 저장하지 못했습니다.'); });
        };
        section.querySelector('[data-rebuild-new]')!.addEventListener('click', () => edit(false));
        section.querySelector('[data-rebuild-edit]')!.addEventListener('click', () => edit(true));
        section.querySelector('[data-rebuild-delete]')!.addEventListener('click', async () => {
          const set = states.get(form)!.value?.guides.sets.find(s => s.id === section.querySelector<HTMLSelectElement>('[data-rebuild-sets]')!.value);
          if (set && await host.confirmDelete(set.name)) await request(form, 'rebuild.settings.delete', [set.id]);
        });
      }
      const state = states.get(form)!;
      if (state.room !== host.room()) { state.room = host.room(); state.value = undefined; state.dirty = false; form.querySelector('[data-rebuild-audit-report]')!.textContent = ''; }
      if (!state.value && !state.loading) {
        state.loading = true; const room = state.room, request = ++state.request, before = draft(form);
        void host.call('rebuild.settings.get', [room]).then(v => { if (states.get(form) === state && state.room === room && host.room() === room && state.request === request && host.enabled() && !stopped) paint(form, v, room, before !== draft(form)); })
          .catch(() => { const note = form.querySelector('[data-rebuild-note]'); if (note) note.textContent = '설정을 읽지 못했습니다.'; })
          .finally(() => { state.loading = false; if (state.room !== room) scan(); });
      }
    }
  }
  const observer = new MutationObserver(scan); observer.observe(root, { childList: true, subtree: true });
  return {
    refresh: scan,
    changed() {
      for (const form of Array.from(root.querySelectorAll<HTMLFormElement>('form.tpg-form'))) {
        const state = states.get(form);
        if (state && !state.dirty) state.value = undefined;
      }
      scan();
    },
    async save() {
      const form = root.querySelector<HTMLFormElement>('form.tpg-form');
      if (!form || !host.enabled()) return;
      if (!states.get(form)?.value) throw new Error('설정을 읽는 중입니다. 잠시 뒤 다시 저장해 주세요.');
      syncLegacy(form, true);
      const rule = form.querySelector<HTMLTextAreaElement>('[data-rebuild-rules]')!.value;
      parseRules(rule);
      const state = states.get(form)!, room = state.room, request = ++state.request, before = draft(form);
      const value = await host.call('rebuild.settings.save', [room, fields(form), rule]);
      if (states.get(form) === state && state.request === request) paint(form, value, room, before !== draft(form));
    },
    stop() { stopped = true; observer.disconnect(); restore(); },
  };
}
