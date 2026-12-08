import { expect, test } from 'bun:test';
import { withHost } from '../helpers/fake-host';
import { readFileSync } from 'node:fs';

test('3-4 입력 번역: 새 코어·입력 프리셋·통합 보호, 메시지 저장 0회', async () => {
  await withHost({ store: { rebuildTrial: true }, ttConfig: { config: { defaults: { outgoingPresetId: 'draft-preset' }, presets: [{ id: 'draft-preset', name: '입력용', prompt: '입력 전용 {{targetLanguage}}', replace: true }] } } }, async h => {
    h.setComplete(async req => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: `Translated ${u.text}` }))), finish_reason: 'stop' }));
    await h.send({ type: 'emu', id: 'draft', op: 'rebuild.input', args: ['chat', '안녕하세요. {{user}}\n\n```code```'] });
    const result = h.sent.find(m => m.id === 'draft'); expect(result.ok).toBe(true);
    expect(result.data).toContain('Translated'); expect(result.data).toContain('{{user}}'); expect(result.data).toContain('```code```');
    expect(h.calls[0]!.messages[0].content).toContain('입력 전용');
    expect(h.updates).toHaveLength(0); expect(h.readOptions).toHaveLength(0);
  });
});
test('3-4 부분 실패는 결과 교체 거부, 보충 횟수 0 설정 반영', async () => {
  await withHost({ store: { rebuildTrial: true, rebuildRepairs: 0 } }, async h => {
    h.setComplete(async () => ({ content: '[]', finish_reason: 'stop' }));
    await h.send({ type: 'emu', id: 'partial', op: 'rebuild.input', args: ['chat', '첫 문단\n\n둘째 문단'] });
    const result = h.sent.find(m => m.id === 'partial'); expect(result.ok).toBe(false); expect(result.error).toContain('2개 문단 미번역');
    expect(h.calls).toHaveLength(1); expect(h.updates).toHaveLength(0);
  });
});
test('3-4 실제 입력 진입점과 지연 결과의 방·입력값·스위치 검사', () => {
  const source = readFileSync('src/frontend.ts', 'utf8');
  expect(source.includes("'rebuild.input'")).toBe(true);
  expect(source.includes('draftStillCurrent(')).toBe(true);
});

test('3-4 대기 중 입력 수정·방 이동·OFF·분리된 입력칸은 적용하지 않는다', async () => {
  const { draftStillCurrent } = await import('../../src/host/input');
  const before = { room: 'room', source: '초안', enabled: true };
  const current = { ...before, connected: true };
  expect(draftStillCurrent(before, current)).toBe(true);
  for (const change of [{ room: 'next' }, { source: '수정한 초안' }, { enabled: false }, { connected: false }])
    expect(draftStillCurrent(before, { ...current, ...change })).toBe(false);
});
