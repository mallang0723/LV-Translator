import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { withHost, makeMessage } from '../helpers/fake-host';

test('3-6 스위치 이름·기본 꺼짐·기존 경로 진입점 보존', async () => {
  expect(readFileSync('src/host-emu/lv-form.ts', 'utf8').includes('새 번역 엔진 사용(시험용)')).toBe(true);
  await withHost({}, async h => {
    h.messages.push(makeMessage('m', 'A source paragraph.'));
    for (const op of ['rebuild.input', 'rebuild.action', 'rebuild.settings.get']) {
      await h.send({ type: 'emu', id: op, op, args: ['chat', op === 'rebuild.input' ? '입력문' : 'm'] });
      expect(h.sent.find(m => m.id === op)?.ok).toBe(false);
    }
    expect(h.calls).toHaveLength(0); expect(h.updates).toHaveLength(0); expect(h.settingsWrites).toHaveLength(0);
  });
});
