import { expect, test } from 'bun:test';
import { fixture, Node } from './fix4-dom.fixture';
import { collectPocket, startPocketCards } from '../../src/host/pocket';
import { translateCard } from '../../src/host/card-translation';
import { hashText } from '../../src/adapter/keys';
import { translate } from '../../src/core/engine';
import { compose } from '../../src/host/display';
import { normalizeStore } from '../../src/shared';

function pocket() {
  const f = fixture();
  const anchor = f.make('div', 'data-pocket-inline-anchor', 'activity'); f.body.append(anchor);
  const mount = () => {
    for (const n of [...anchor.children]) n.remove();
    const island = f.make('pocket-inline-ui'), shadow = f.make('shadow-root');
    (island as any).shadowRoot = shadow; anchor.append(island);
    return { island, shadow };
  };
  let { shadow } = mount();
  const add = (cls: string, text: string, parent = shadow, tag = 'span') => {
    const n = f.make(tag); n.className = cls; n.textContent = text; parent.append(n); return n;
  };
  return { ...f, anchor, add, get shadow() { return shadow; }, remount() { shadow = mount().shadow; } };
}
const settings = { targetLanguage: 'Korean', batchChars: 1, repairAttempts: 3 };
const completion = async (r: any) => ({ text: JSON.stringify(r.units.map((u: any) => ({ id: u.id, text: '우체통 옆에 작은 상자를 놓았습니다.' }))) });

test('Pocket 본문 두 모드·접힌 대본만 분류, 음성 컨테이너·이름·UI·속성 제외', () => {
  const f = pocket();
  try {
    const classes = ['pk-notif-text', 'pocket-inline-chat-bubble', 'pocket-inline-transcript-bubble', 'pocket-phone-notification-copy', 'pocket-phone-bubble'];
    const nodes = classes.map((c, i) => f.add(c, `The parcel is beside shelf ${i}.`));
    const voice = f.add('pocket-phone-bubble', '', f.shadow); const transcript = f.add('pk-voice-transcript', '', voice, 'div'); transcript.hidden = true;
    const p = f.add('', 'Please leave the blue envelope inside.', transcript, 'p');
    for (const c of ['pk-notif-sender', 'pk-nav-name', 'pk-notif-meta', 'pk-voice-dur', 'pk-standby-sub', 'pocket-phone-call-status', 'pocket-inline-avatar']) f.add(c, 'Untranslated label');
    const button = f.add('pk-notif-text', 'Open', f.shadow, 'button'); button.setAttribute('aria-label', 'Open');
    nodes[0]!.setAttribute('title', 'Keep this attribute');
    const cards = collectPocket(f.doc as any).cards;
    expect(cards).toHaveLength(1); expect(cards[0]!.texts).toEqual([...nodes, p].map(n => n.textContent));
    expect(button.getAttribute('aria-label')).toBe('Open'); expect(nodes[0]!.title).toBe('');
  } finally { f.restore(); }
});

test('숨김·섬 없는 자리표는 대상과 진단에서 제외, 알 수 없는 섬만 진단', () => {
  const f = pocket();
  try {
    f.add('future-body', 'A kite landed on the roof.');
    expect(collectPocket(f.doc as any).unknown).toBe(true);
    f.anchor.hidden = true;
    expect(collectPocket(f.doc as any)).toMatchObject({ cards: [], unknown: false });
    f.anchor.hidden = false; for (const n of [...f.anchor.children]) n.remove();
    expect(collectPocket(f.doc as any)).toMatchObject({ cards: [], unknown: false });
  } finally { f.restore(); }
});

test('고정 통화 요약은 요청 대상 0', () => {
  const f = pocket(); try { f.add('pk-standby-sub', 'Missed call'); expect(collectPocket(f.doc as any).cards).toHaveLength(0); } finally { f.restore(); }
});

test('카드 한 장은 글자수·자동보충 설정과 무관하게 요청 1건', async () => {
  let calls = 0;
  const texts = ['The parcel arrived before sunrise.', 'There is a ribbon around the box.'];
  const result = await translateCard(texts, {}, settings, async r => { calls++; return completion(r); });
  expect(calls).toBe(1); expect(Object.keys(result)).toHaveLength(2);
  expect(result[hashText(texts[0]!)]).toContain('상자');
});

test('길이 종료·부분 응답은 자동 추가 요청 없이 누락 유지, 이어서 번역은 누락만', async () => {
  let calls = 0;
  const texts = ['The bell rang twice.', 'A paper bird rests nearby.'];
  const limited = await translateCard(texts, {}, settings, async () => { calls++; return { text: '', finishReason: 'length' }; });
  expect(calls).toBe(1); expect(limited).toEqual({});
  const partial = await translateCard(texts, {}, settings, async r => ({ text: JSON.stringify([{ id: r.units[0]!.id, text: '종이 두 번 울렸습니다.' }]) }));
  expect(Object.keys(partial)).toHaveLength(1);
  const done = await translateCard(texts, partial, settings, async r => { expect(r.units).toHaveLength(1); return completion(r); });
  expect(Object.keys(done)).toHaveLength(2);
});

test('카드도 기존 봉인·응답 완전성·지침 사용', async () => {
  const texts = ['Keep the `parcel-code` beside the door.'];
  const result = await translateCard(texts, {}, { ...settings, guides: { glossary: '', voice: '', context: 'Use calm sentences.' } }, async r => {
    expect(r.messages[0]!.content).toContain('Use calm sentences.');
    expect(r.units[0]!.text).toContain('⟦seal:');
    return { text: JSON.stringify([{ id: r.units[0]!.id, text: '문 옆에 두세요.' }]) };
  });
  expect(result).toEqual({});
});

for (const mode of ['translation', 'together'] as const) test(`render ${mode}: 자리표 정확히 하나 보존`, async () => {
  const source = 'A soft light filled the room.\n\n<div class="pocket-inline-anchor" data-pocket-inline-anchor="activity"></div>';
  const result = await translate(source, { targetLanguage: 'Korean' }, { complete: completion });
  const view = compose(result.plan, result.record, mode);
  expect(view.content.match(/data-pocket-inline-anchor=/g)).toHaveLength(1);
  expect(view.content).toContain('<div class="pocket-inline-anchor" data-pocket-inline-anchor="activity"></div>');
});

function controller(f: ReturnType<typeof pocket>) {
  let enabled = true, generating = false, original = false, calls = 0;
  let dictionary: Record<string, string> = {};
  let diagnostic = ''; 
  const observers: any[] = [];
  const old = globalThis.MutationObserver;
  globalThis.MutationObserver = class {
    constructor(public cb: () => void) { observers.push(this); } observe(target: unknown) { (this as any).target = target; } disconnect() {} takeRecords() { return []; }
  } as any;
  const view = () => ({ messageId: 'm', chatId: 'room', status: '', source: 'Body.', attempted: true, original, cards: dictionary, assessment: { complete: true, missing: 0 } }) as any;
  const c = startPocketCards({ document: f.doc as any, enabled: () => enabled, chat: () => 'room', messageId: () => 'm', view: () => view(), generating: () => generating,
    request: async (_chat: string, _id: string, _source: string, cards: string[][]) => {
      for (const texts of cards) { calls++; for (const text of texts) dictionary[hashText(text)] = '작은 우산을 문 옆에 두었습니다.'; }
    }, changed() {}, diagnostic(text: string) { diagnostic = text; } });
  return { c, observers, view, get diagnostic() { return diagnostic; }, get calls() { return calls; }, set enabled(v: boolean) { enabled = v; }, set generating(v: boolean) { generating = v; }, set original(v: boolean) { original = v; }, set dictionary(v: Record<string,string>) { dictionary = v; }, stop() { c.stop(); globalThis.MutationObserver = old; } };
}

test('문서 관찰로 섬 교체·외형 변경·재마운트에 요청 없이 사전 재적용, 원문 왕복', async () => {
  const f = pocket(), text = 'A little umbrella waits by the door.'; const n = f.add('pk-notif-text', text), h = controller(f);
  try {
    await h.c.run('m'); expect(h.calls).toBe(1); expect(n.textContent).toContain('우산');
    h.original = true; h.c.scan(); expect(n.textContent).toBe(text);
    h.original = false; h.c.scan(); expect(n.textContent).toContain('우산');
    f.remount(); const next = f.add('pocket-phone-bubble', text);
    expect(h.observers.some(o => o.target === f.doc.body)).toBe(true);
    h.observers.find(o => o.target === f.doc.body).cb(); await new Promise(r => setTimeout(r, 160));
    expect(next.textContent).toContain('우산'); expect(h.calls).toBe(1);
  } finally { h.stop(); f.restore(); }
});

for (const gate of ['disabled', 'generating'] as const) test(`${gate}: 카드 적용·요청 0`, async () => {
  const f = pocket(), text = 'The umbrella is green.', n = f.add('pk-notif-text', text), h = controller(f);
  try {
    h.dictionary = { [hashText(text)]: '초록 우산입니다.' };
    if (gate === 'disabled') h.enabled = false; else h.generating = true;
    await h.c.run('m'); h.c.scan(); expect(h.calls).toBe(0); expect(n.textContent).toBe(text);
  } finally { h.stop(); f.restore(); }
});

test('부분 실패는 카드 미번역 상태, 구조 불일치는 완료 차단 안 함', () => {
  const f = pocket(), h = controller(f);
  try {
    f.add('pk-notif-text', 'A white feather fell.'); h.c.scan();
    expect(h.c.decorate('m', h.view()).assessment.complete).toBe(false);
    expect(h.c.decorate('m', h.view()).status).toBe('카드 1개 문장 미번역');
    f.remount(); f.add('future-copy', 'A white feather fell.'); h.c.scan();
    expect(h.c.decorate('m', h.view()).assessment.complete).toBe(true);
    expect(h.diagnostic).toBe('Pocket 카드 구조를 인식하지 못했습니다.');
  } finally { h.stop(); f.restore(); }
});

test('카드 설정은 기본 끔', () => { expect((normalizeStore({}) as any).translateCards).toBe(false); });

test('생성 중 반복 섬 교체는 적용 0, 종료 후 한 요청으로 현재 섬에만 적용', async () => {
  const f = pocket(), h = controller(f), text = 'The ceramic cup is still warm.';
  try {
    h.generating = true;
    for (let i = 0; i < 15; i++) {
      f.remount(); const node = f.add('pk-notif-text', text);
      h.c.scan(); await h.c.run('m'); expect(node.textContent).toBe(text);
      expect(node.hasAttribute('data-lv-card-original')).toBe(false);
    }
    expect(h.calls).toBe(0);
    h.generating = false; await h.c.run('m'); expect(h.calls).toBe(1);
    expect(f.shadow.querySelector('.pk-notif-text')!.textContent).toContain('우산');
  } finally { h.stop(); f.restore(); }
});

test('동작 시 섬이 아직 없으면 늦은 마운트에서 한 번, 반복 관찰은 요청 0', async () => {
  const f = pocket(), h = controller(f);
  try {
    for (const node of [...f.anchor.children]) node.remove();
    await h.c.run('m'); expect(h.calls).toBe(0);
    f.remount(); const node = f.add('pk-notif-text', 'The window faces a small garden.');
    const observer = h.observers.find(o => o.target === f.doc.body);
    observer.cb(); observer.cb(); observer.cb(); await new Promise(r => setTimeout(r, 160));
    expect(h.calls).toBe(1); expect(node.textContent).toContain('우산');
    observer.cb(); observer.cb(); await new Promise(r => setTimeout(r, 160)); expect(h.calls).toBe(1);
  } finally { h.stop(); f.restore(); }
});

test('재시작한 관찰자는 기록 사전만 적용하고 새 요청하지 않음', () => {
  const f = pocket(), text = 'The note is under the ceramic bowl.', node = f.add('pk-notif-text', text), h = controller(f);
  try {
    h.dictionary = { [hashText(text)]: '쪽지는 그릇 아래에 있습니다.' }; h.c.scan();
    expect(node.textContent).toBe('쪽지는 그릇 아래에 있습니다.'); expect(h.calls).toBe(0);
    h.enabled = false; f.remount(); const raw = f.add('pk-notif-text', text); h.c.scan();
    expect(raw.textContent).toBe(text); expect(h.calls).toBe(0);
  } finally { h.stop(); f.restore(); }
});

test('한 노드의 여러 문단 중 하나라도 누락이면 노드 사전에 저장하지 않음', async () => {
  const text = 'First, close the wooden gate.\n\nThen, ring the small bell.';
  let count = 0;
  const result = await translateCard([text], {}, settings, async r => {
    count++; expect(r.units).toHaveLength(2);
    return { text: JSON.stringify([{ id: r.units[0]!.id, text: '먼저 나무 문을 닫으세요.' }]) };
  });
  expect(count).toBe(1); expect(result).toEqual({});
});

test('모델 HTML은 삽입하지 않고 기존 봉인 문법만 textContent로 복원', async () => {
  let count = 0;
  const result = await translateCard(['The door is open.'], {}, settings, async r => {
    count++; return { text: JSON.stringify([{ id: r.units[0]!.id, text: '<img src=x onerror=alert(1)>문이 열렸어요.' }]) };
  });
  expect(count).toBe(1); expect(result).toEqual({});
  const valid = await translateCard(['Keep the `parcel-code` near the door.'], {}, settings, async r => {
    const marker = r.units[0]!.text.match(/⟦seal:\d+⟧/)![0];
    return { text: JSON.stringify([{ id: r.units[0]!.id, text: `문 옆에 ${marker}를 두세요.` }]) };
  });
  expect(Object.values(valid)[0]).toContain('`parcel-code`');
});

test('실측 알림 카드는 button 껍데기 안 span 본문: 껍데기·속성·클릭 유지', async () => {
  const f = pocket();
  try {
    const shell = f.add('pocket-inline-artifact pk-notif-card', '', f.shadow, 'button');
    shell.setAttribute('aria-label', 'Open the message'); shell.setAttribute('title', 'Message detail');
    let clicks = 0; shell.handlers.set('click', () => { clicks++; });
    const copy = f.add('pk-notif-text', 'The lantern needs a new wick.', shell);
    const collected = collectPocket(f.doc as any).cards;
    expect(collected).toHaveLength(1); expect(collected[0]!.texts).toEqual([copy.textContent]);
    const h = controller(f);
    try {
      await h.c.run('m'); expect(copy.textContent).toContain('우산');
      expect(shell.children).toEqual([copy]);
      expect(shell.getAttribute('aria-label')).toBe('Open the message'); expect(shell.getAttribute('title')).toBe('Message detail');
      shell.handlers.get('click')!(); expect(clicks).toBe(1);
    } finally { h.stop(); }
  } finally { f.restore(); }
});

test('이미 처리한 자리표는 재생성 뒤 글자가 달라져도 자동 요청하지 않음', async () => {
  const f = pocket(), h = controller(f);
  try {
    f.add('pk-notif-text', 'The red ribbon is on the table.'); await h.c.run('m'); expect(h.calls).toBe(1);
    f.remount(); const changed = f.add('pocket-phone-bubble', 'A longer message appears after the view changes.');
    h.observers.find(o => o.target === f.doc.body).cb(); await new Promise(r => setTimeout(r, 160));
    expect(h.calls).toBe(1); expect(changed.textContent).toContain('longer message');
    expect(h.c.decorate('m', h.view()).assessment.complete).toBe(false);
    await h.c.run('m'); expect(h.calls).toBe(2);
  } finally { h.stop(); f.restore(); }
});

test('자동 번역은 본문 작업 완료에서만 카드 요청, snapshot·카드 완료·자동 끔은 요청 0', async () => {
  const f = pocket(), h = controller(f);
  try {
    f.add('pk-notif-text', 'A warm scarf is folded on the chair.');
    const next = h.view(), body = { ...next, translating: true };
    await h.c.afterView(body, next, false); expect(h.calls).toBe(0);
    await h.c.afterView(body, next, true, true); expect(h.calls).toBe(0);
    await h.c.afterView({ ...body, cardTranslating: true }, next, true); expect(h.calls).toBe(0);
    await h.c.afterView(undefined, next, true); expect(h.calls).toBe(0);
    h.generating = true; await h.c.afterView(body, next, true); expect(h.calls).toBe(0);
    h.generating = false; await h.c.afterView(body, next, true); expect(h.calls).toBe(1);
  } finally { h.stop(); f.restore(); }
});
