import { expect, test } from 'bun:test';
import { scenario, until, rpc } from '../fixtures/rebuild/fix11-dom';
import { SETTINGS_FILE } from '../../src/host/settings';

test('v2 실제 폼: 기본 끔 안내 없음, 켬→끔 저장 직후 안내, 다음 켬에서 숨김', async () => {
  await scenario(false, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    const note = () => q('[data-lv-restart-note]');
    expect(note()?.hidden).toBe(true);
    const toggle = async (enabled: boolean) => {
      const switcher = q('[name="lv:rebuildTrial"]'); switcher.checked = enabled;
      switcher.dispatchEvent(new w.Event('change', { bubbles: true }));
      q('.tpg-form').requestSubmit();
      await until(() => q('[data-tpg-status]')?.dataset.kind === 'success');
    };
    await toggle(true); expect(note().hidden).toBe(true);
    const before = structuredClone(h.ttConfig());
    await toggle(false);
    expect(note().hidden).toBe(false);
    expect(note().textContent).toContain('스트리밍 표시까지 완전히 원래대로 돌리려면 확장을 다시 시작하세요');
    expect(note().previousElementSibling.getAttribute('data-lv-switch')).toBe('rebuildTrial');
    expect(h.ttConfig()).toEqual(before);
    await toggle(true); expect(note().hidden).toBe(true);
  });
});

test('v2 끔 전환 저장 실패에는 재시작 안내·폼 출처를 남기지 않음', async () => {
  await scenario(true, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    const set = h.api.userStorage.setJson;
    h.api.userStorage.setJson = async (path: string, value: any, options: any) => {
      if (path === SETTINGS_FILE && value.enabled === false) throw new Error('전환 저장 실패');
      return set(path, value, options);
    };
    q('[name="lv:rebuildTrial"]').checked = false;
    q('[name="lv:rebuildTrial"]').dispatchEvent(new w.Event('change', { bubbles: true }));
    q('.tpg-form').requestSubmit();
    await until(() => q('[data-tpg-status]')?.dataset.kind === 'error');
    expect(q('[data-lv-restart-note]').hidden).toBe(true);
    expect(q('.tpg-form').hasAttribute('data-lv-switching-off')).toBe(false);
    expect((h.settingsFiles.get(SETTINGS_FILE) as any).enabled).toBe(true);
  });
});

test('v2 실제 원작 폼 검증으로 패치 생략 후 다음 설정 편집은 저장', async () => {
  await scenario(true, async (w, h) => {
    const q = (s: string) => w.document.querySelector(s);
    const switcher = q('[name="lv:rebuildTrial"]'); switcher.checked = false;
    switcher.dispatchEvent(new w.Event('change', { bubbles: true }));
    q('.tpg-form').requestSubmit();
    await until(() => q('[data-tpg-status]')?.dataset.kind === 'error');
    expect(q('[data-tpg-status]').textContent).toContain('대사 지침에 항목');
    expect(q('.tpg-form').hasAttribute('data-lv-switching-off')).toBe(false);
    q('[name="incomingVoiceEnabled"]').checked = false;
    q('[name="freeContext"]').value = '다음 사용자 편집';
    q('.tpg-form').requestSubmit();
    await until(() => q('[data-tpg-status]')?.dataset.kind === 'success');
    expect(h.ttConfig().config.chats.chat.freeContext).toBe('다음 사용자 편집');
    await rpc(h, 'storage.patch', [{ automaticTranslationRecovery: { kept: true } }]);
    expect(h.ttConfig().automaticTranslationRecovery).toEqual({ kept: true });
  }, '', false, { incomingVoicePrompt: '', incomingVoiceEnabled: true });
});
