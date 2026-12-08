import { expect, test } from 'bun:test';
import { fixture } from './fix4-dom.fixture';
import { collectPocket, startPocketCards } from '../../src/host/pocket';
import { hashText } from '../../src/adapter/keys';

// Full phone classes from the supplied real-host report, tested independently
// of Scene cards markup. This is a structural fixture, not a live-host run.
for (const kind of ['text', 'group', 'voice', 'call'] as const) test(`fix7 Full phone ${kind}: 본문·대본만 적용, 이름·시각·고정 문구 유지`, () => {
  const f = fixture();
  globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } } as any;
  const anchor = f.make('div', 'data-pocket-inline-anchor', 'phone-card'), island = f.make('pocket-inline-ui'), shadow = f.make('shadow-root');
  (island as any).shadowRoot = shadow; anchor.append(island); f.body.append(anchor);
  const add = (cls: string, text: string, parent = shadow, tag = 'span') => {
    const node = f.make(tag); node.className = cls; node.textContent = text; parent.append(node); return node;
  };
  const fixed = ['pocket-phone-notification-sender', 'pocket-phone-clock', 'pocket-phone-sender',
    'pocket-phone-conversation-title', 'pocket-phone-call-name', 'pocket-phone-status-time',
    'pocket-phone-lock-label', 'pk-notif-open-chip'].map(cls => add(cls, 'Unchanged label'));
  const text = 'A blue envelope is beside the door.';
  const copy = kind === 'text' ? [add('pocket-phone-notification-copy', text)] : kind === 'group'
    ? [0, 1, 2].map(i => add('pocket-phone-bubble', `${text} ${i}`)) : [];
  if (kind === 'voice') {
    const transcript = add('pk-voice-transcript', '', shadow, 'div'); transcript.hidden = true;
    copy.push(add('', text, transcript, 'p'));
  }
  if (kind === 'call') fixed.push(add('pocket-phone-call-status', 'Missed call'));
  const sources = copy.map(n => n.textContent), dictionary = Object.fromEntries(sources.map(s => [hashText(s), '문 옆에 파란 봉투가 있습니다.']));
  let original = false, calls = 0;
  const c = startPocketCards({ document: f.doc as any, enabled: () => true, chat: () => 'room', messageId: () => 'm', generating: () => false,
    view: () => ({ original, attempted: true, cards: dictionary }) as any,
    request: async () => { calls++; }, changed() {}, diagnostic: text => { expect(text).toBe(''); } });
  try {
    const found = collectPocket(f.doc as any);
    expect(found.unknown).toBe(false); expect(found.cards.flatMap(c => c.texts)).toEqual(sources);
    const labels = fixed.map(n => n.textContent);
    c.scan(); expect(copy.map(n => n.textContent)).toEqual(sources.map(() => '문 옆에 파란 봉투가 있습니다.'));
    original = true; c.scan(); expect(copy.map(n => n.textContent)).toEqual(sources);
    expect(fixed.map(n => n.textContent)).toEqual(labels); expect(calls).toBe(0);
  } finally { c.stop(); f.restore(); }
});
