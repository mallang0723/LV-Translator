import { expect, test } from 'bun:test';
import { settle } from '../helpers/fake-host';
import { SETTINGS_FILE } from '../../src/host/settings';
import { until, rpc, scenario, guides } from '../fixtures/rebuild/fix11-dom';

const visible = (w: any, node: any): boolean => !!node && (!node.parentElement || visible(w, node.parentElement)) && w.getComputedStyle(node).display !== 'none';

test('fix12 실제 원본 CSS: ON 지침 입력 한 벌, OFF 행·추가 단추 유지', async () => {
  for (const on of [false, true]) await scenario(on, async (w, _h, api) => {
    const q = (s: string) => w.document.querySelector(s);
    // jsdom gives [hidden] precedence over author CSS unlike browsers. Explicitly
    // project the pinned .tpg-pairs display:grid rule to exercise that collision.
    for (const node of q('.tpg-form').querySelectorAll('.tpg-pairs')) node.style.display = 'grid';
    q('.tpg-form').append(w.document.createTextNode('')); await settle();
    for (const kind of ['glossary', 'voice']) {
      expect(visible(w, q(`[data-tpg-pairs="${kind}"]`))).toBe(!on);
      expect(visible(w, q(`[data-tpg-add-row="${kind}"]`))).toBe(!on);
    }
    for (const selector of ['[data-tpg-scan="glossary"]', '[data-tpg-scan="speech"]', '[data-tpg-world]', '[data-tpg-lore]', '[name="lv:asDefault"]']) expect(visible(w, q(selector))).toBe(true);
    if (on) {
      for (const key of ['glossary', 'voice', 'context']) expect(visible(w, q(`[data-rebuild-guide="${key}"]`))).toBe(true);
      // Disposing the ON adapter restores the pre-existing display declarations.
      api.stopRebuild();
      for (const kind of ['glossary', 'voice']) {
        expect(q(`[data-tpg-pairs="${kind}"]`).hidden).toBe(false);
        expect(q(`[data-tpg-pairs="${kind}"]`).style.display).toBe('');
        expect(visible(w, q(`[data-tpg-pairs="${kind}"]`))).toBe(true);
      }
    }
  });
});

test('fix12 새 입력 세 칸 저장 → 스캔 병합 → 화면 재진입에도 지침 보존', async () => {
  await scenario(true, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    const input = { glossary: 'Tree = 나무\nLamp = 등불', voice: '[Guard]\n직접 입력한 말투', context: '직접 입력한 세계관' };
    for (const [key, value] of Object.entries(input)) {
      const field = q(`[data-rebuild-guide="${key}"]`); field.value = value;
      field.dispatchEvent(new w.Event('input', { bubbles: true }));
    }
    q('.tpg-form').requestSubmit(); await until(() => q('[data-tpg-status]')?.dataset.kind === 'success');
    expect(guides(h, true)).toMatchObject(input);
    q('[data-tpg-scan="glossary"]').click(); await until(() => q('[data-yes]')); q('[data-yes]').click();
    await until(() => guides(h, true).glossary.includes('Castle = 성채'));
    await until(() => q('[data-tpg-status]')?.dataset.kind === 'success');
    q('.tpg-form').closest('[data-translation-presets-glossary]').remove();
    await until(() => q('[data-rebuild-guide="glossary"]')?.value.includes('Castle = 성채'));
    for (const [key, value] of Object.entries(input)) expect(q(`[data-rebuild-guide="${key}"]`).value).toContain(value);
    expect(h.settingsWrites.every((p: string) => p === SETTINGS_FILE)).toBe(true);
  });
});

test('fix12 OFF 빈 대사 지침 필수 검사는 그대로 유지', async () => {
  await scenario(false, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    q('.tpg-form').requestSubmit(); await until(() => q('[data-tpg-status]')?.dataset.kind === 'error');
    expect(q('[data-tpg-status]').textContent).toBe('대사 지침에 항목을 하나 이상 입력하세요.');
    expect(h.ttConfig().config.chats?.chat).toBeUndefined();
    expect(h.settingsFiles.has(SETTINGS_FILE)).toBe(false);
  }, '', false, { incomingVoicePrompt: '', incomingVoiceEnabled: true });
});

test('fix12 지침 저장 뒤 나머지 설정 저장 거절: 오류 유지·성공 표시 없음', async () => {
  await scenario(true, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    const write = h.api.userStorage.setJson; let refused = false;
    h.api.userStorage.setJson = async (path: string, value: any, options: any) => {
      if (value.config?.chats?.chat?.contextMessageCount === 7) { refused = true; throw new Error('시험 설정 저장 거절'); }
      return write(path, value, options);
    };
    q('[name="contextMessageCount"]').value = '7';
    q('.tpg-form').requestSubmit(); await until(() => q('[data-tpg-status]')?.dataset.kind === 'error');
    expect(refused).toBe(true);
    expect(q('[data-tpg-status]').textContent).toBe('설정을 저장하지 못했습니다.');
    expect(q('[data-tpg-status]').textContent).not.toContain('저장했습니다');
    expect(q('.tpg-form').hasAttribute('data-rebuild-guides-saved')).toBe(false);
    expect(q('.tpg-save').disabled).toBe(false);
    expect(h.settingsWrites.every((p: string) => p === SETTINGS_FILE)).toBe(true);
  }, '', false, { incomingVoicePrompt: '', incomingVoiceEnabled: true });
});

for (const scan of [false, true]) test(`fix12 빈 대사 토글 ON + ${scan ? '단어장 선택창' : '직접 입력'} 저장: 새 저장소와 성공 표시 일치`, async () => {
  await scenario(true, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    if (scan) {
      q('[data-tpg-scan="glossary"]').click(); await until(() => q('[data-yes]')); q('[data-yes]').click();
    } else {
      q('[data-rebuild-guide="glossary"]').value = 'Castle = 성채';
      q('[data-rebuild-guide="glossary"]').dispatchEvent(new w.Event('input', { bubbles: true }));
      q('.tpg-form').requestSubmit();
    }
    await until(() => ['success', 'error'].includes(q('[data-tpg-status]')?.dataset.kind));
    expect(guides(h, true).glossary).toContain('Castle = 성채');
    expect(guides(h, true).voice).toBe('');
    expect(guides(h, true).incomingVoiceEnabled).toBe(true);
    expect(q('[data-tpg-status]').textContent).toBe('저장했습니다.');
    expect(q('.tpg-save').disabled).toBe(false);
    expect(h.settingsWrites.every((p: string) => p === SETTINGS_FILE)).toBe(true);
    await rpc(h, 'rebuild.action', ['chat', 'm', 'retranslate']);
    expect(h.calls.at(-1).messages.map((m: any) => m.content).join('\n')).toContain('"Castle" → "성채"');
    expect(h.counts.fullReads).toBe(0);
  }, '', false, { incomingVoicePrompt: '', incomingVoiceEnabled: true });
});

test('fix12 선택한 로어의 제목·본문: OFF와 ON 실제 번역 요청 구간 동일', async () => {
  const entries = [
    { id: 'named', comment: '  Lamp Guild  ', key: ['Ignored'], content: '  등불 길드의 세계관  ' },
    { id: 'keyed', comment: ' ', key: ['', ' Tidegate '], content: '수문 자료' },
    { id: 'untitled', comment: '', key: [], content: '제목 없는 자료' },
    { id: 'empty', comment: '빈 항목', key: [], content: '  ' },
    { id: 'unselected', comment: '미선택', key: [], content: '미선택 본문' },
  ];
  const selection = ['named', 'keyed', 'untitled', 'empty', 'deleted'].map(id => ({ book: 'book', id }));
  const expected = '### Lamp Guild\n등불 길드의 세계관\n\n### Tidegate\n수문 자료\n\n### (제목 없음)\n제목 없는 자료';
  for (const on of [false, true]) await scenario(on, async (_w, h, api) => {
    const reads: string[] = [];
    h.api.world_books.entries = {
      list: async () => ({ data: entries }),
      get: async (id: string) => { reads.push(id); return entries.find(e => e.id === id) ?? null; },
    };
    if (on) await rpc(h, 'rebuild.action', ['chat', 'm', 'retranslate']);
    else { api.driver.started({ chatId: 'chat' }); await until(() => api.hasStream()); api.driver.ended({ chatId: 'chat', messageId: 'm', content: h.messages[0].content }); }
    await until(() => h.calls.length > 0);
    const body = h.calls[0].messages.map((m: any) => m.content).join('\n');
    expect(body).toContain(expected);
    expect(body).not.toContain('미선택 본문'); expect(body).not.toContain('### 빈 항목');
    if (on) expect(reads).toEqual(selection.map(e => e.id));
    expect(h.counts.fullReads).toBe(0);
  }, '', true, { loreEntries: selection, autoCollectEnabled: false });
});

for (const [permission, label] of [['characters', '캐릭터'], ['personas', '페르소나'], ['world_books', '월드북']]) test(`fix12 ${permission}만 거절: 빠진 권한 이름과 모델 요청 0`, async () => {
  await scenario(true, async (w, h) => {
    w.document.querySelector('[data-tpg-world]').click(); await until(() => w.document.querySelector('.ptx-toast'));
    expect(w.document.querySelector('.ptx-toast').textContent).toContain(`${label} 권한이 꺼져 있어`);
    expect(h.calls).toHaveLength(0);
  }, permission);
});
