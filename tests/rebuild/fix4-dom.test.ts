import { test, expect } from 'bun:test';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { fixture } from './fix4-dom.fixture';

for (const nested of [false, true]) test(`fix4-1/3 가로 flex 카드: 본문 부모·호스트 형제 순서 보존, 상태는 본문 아래 (중첩=${nested})`, () => {
  const f = fixture(nested); let enabled = false;
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => enabled, status: () => '긴 번역 상태 안내', run: async () => '' } });
  try {
    const before = [...f.column.children]; const style = { ...f.body.style };
    enabled = true; bridge.scan();
    const status = f.doc.querySelector('[data-rebuild-status]')!;
    expect(status.parentElement).not.toBe(f.card);
    expect(status.parentElement).toBe(f.body.parentElement);
    expect(f.body.nextElementSibling).toBe(status);
    expect(f.body.parentElement).toBe(f.column);
    expect(f.column.children.filter(n => !n.hasAttribute('data-rebuild-status'))).toEqual(before);
    expect(f.body.style).toEqual(style);
    expect(status.style.width).toBe('100%'); expect(status.style.maxWidth).toBe('100%');
    expect(status.style.whiteSpace).toBe('normal'); expect(status.style.overflowWrap).toBe('anywhere');
    expect(status.style.position).toBeUndefined();
    enabled = false; bridge.scan(); expect(f.column.children).toEqual(before);
    expect(f.doc.querySelectorAll('[data-rebuild-status]')).toHaveLength(0);
  } finally { bridge.destroy(); f.restore(); }
});

test('fix4-2 같은 id 중첩: 스캔 3회 뒤 단추·상태 각 1개, 하나에 상태 갱신', () => {
  const f = fixture(true); let status = '첫 안내';
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => status, run: async () => '' } });
  try {
    for (let i = 0; i < 3; i++) bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(1);
    expect(f.doc.querySelectorAll('[data-rebuild-status]')).toHaveLength(1);
    status = '번역 완료 (시험용)'; bridge.scan();
    expect(f.doc.querySelector('[data-rebuild-status]')!.textContent).toBe(status);
    expect(f.doc.querySelector('[data-rebuild-translate]')!.title).toBe(status);
    // Remove old artifacts even if a previous version or recycled row left them behind.
    f.card.append(f.make('p', 'data-rebuild-status')); f.row.append(f.make('button', 'data-rebuild-translate'));
    bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(1);
    expect(f.doc.querySelectorAll('[data-rebuild-status]')).toHaveLength(1);
  } finally { bridge.destroy(); f.restore(); }
});

test('fix4-2 행 재활용으로 같은 id의 별도 요소에 남은 낡은 단추·상태도 제거', () => {
  const f = fixture(true);
  const duplicate = f.make('div', 'data-message-id', 'm');
  duplicate.append(f.make('button', 'data-rebuild-translate'), f.make('p', 'data-rebuild-status'));
  f.doc.body.append(duplicate);
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, status: () => '최신 상태', run: async () => '' } });
  try {
    for (let i = 0; i < 3; i++) bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(1);
    expect(f.doc.querySelectorAll('[data-rebuild-status]')).toHaveLength(1);
    expect(f.doc.querySelector('[data-rebuild-status]')!.textContent).toBe('최신 상태');
  } finally { bridge.destroy(); f.restore(); }
});

test('fix4-2 시험 대상이 아닌 중첩 메시지의 기존 본문 앵커 유지', () => {
  const f = fixture(true);
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true, eligible: () => false, status: () => '', run: async () => '' } });
  try {
    expect(f.body.classList.contains('mari-message-content')).toBe(true);
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
    expect(f.doc.querySelectorAll('[data-rebuild-status]')).toHaveLength(0);
  } finally { bridge.destroy(); f.restore(); }
});
