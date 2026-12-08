import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as formModule from '../../src/host-emu/lv-form';

for (const initial of [false, true]) test(`fix3-5 처음 ${initial ? 'ON' : 'OFF'}, 전환·재로드에서 시험 입력칸 숨김과 값 보존`, () => {
  const toggle = { checked: initial }, fields = { hidden: false };
  const inputs = [{ value: '37', disabled: false }, { value: '0', disabled: false }];
  const form = {
    querySelector: (selector: string) => selector === '[data-lv-trial-fields]' ? fields : toggle,
    querySelectorAll: () => inputs,
  };
  for (const enabled of [initial, !initial, initial, false, true]) {
    toggle.checked = enabled;
    (formModule as any).syncTrialFields(form);
    expect(fields.hidden).toBe(!enabled);
    expect(inputs.every(input => input.disabled === !enabled)).toBe(true);
    expect(inputs.map(input => input.value)).toEqual(['37', '0']);
  }
});
test('fix3-5 최초 마크업은 숨김이며 채우기와 스위치 change에 연결', () => {
  const source = readFileSync('src/host-emu/lv-form.ts', 'utf8');
  expect(source).toMatch(/<div[^>]*data-lv-trial-fields[^>]*hidden[^>]*>[\s\S]*?rebuildTail[\s\S]*?rebuildRepairs[\s\S]*?<\/div>/);
  expect(source).toMatch(/\.checked = s.values\[k\] === true;\s*syncTrialFields\(form\)/);
  expect(source).toMatch(/name === 'lv:rebuildTrial'\) syncTrialFields\(form\)/);
});
