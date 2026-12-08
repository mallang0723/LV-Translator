import { expect, test } from 'bun:test';
import { fixture, Node } from './fix4-dom.fixture';
import { mountRebuildForm } from '../../src/host-emu/rebuild-form';
import { SettingsRepository, ensureRoom } from '../../src/host/settings';

// Structural DOM adapter: parses generic tags/attributes, never calculates browser layout.
function formFixture() {
  const f = fixture(), doc = f.doc as any;
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const n = create(tag) as any;
    n.value = ''; n.checked = false;
    n.replaceChildren = (...children: Node[]) => { for (const child of [...n.children]) child.remove(); n.append(...children); };
    n.before = (child: Node) => { const parent = n.parentElement; if (parent) { child.remove(); child.parentElement = parent; parent.children.splice(parent.children.indexOf(n), 0, child); } };
    const matches = n.matches.bind(n);
    n.matches = (selector: string) => {
      const combined = /^([\w-]+)\.([\w-]+)$/.exec(selector);
      return combined ? n.tagName === combined[1]!.toUpperCase() && n.classList.contains(combined[2]) : matches(selector);
    };
    n.elements = { namedItem: (name: string) => n.querySelector(`[name="${name}"]`) };
    Object.defineProperty(n, 'innerHTML', { configurable: true, set(html: string) {
      n.replaceChildren(); const stack = [n];
      for (const token of html.match(/<[^>]*>|[^<]+/g) ?? []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        if (!token.startsWith('<')) { stack.at(-1).textContent += token; continue; }
        const name = /^<([\w-]+)/.exec(token)?.[1]; if (!name) continue;
        const child = doc.createElement(name);
        for (const a of token.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
          if (a.index === 1) continue;
          child.setAttribute(a[1], a[2] ?? '');
          if (a[1] === 'class') child.className = a[2] ?? '';
        }
        stack.at(-1).append(child);
        if (!['input', 'br', 'hr'].includes(name)) stack.push(child);
      }
    } });
    return n;
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  Object.defineProperty(globalThis, 'Option', { configurable: true, value: function(text: string, value: string) { const n = doc.createElement('option'); n.textContent = text; n.value = value; return n; } });
  const form = doc.createElement('form'); form.className = 'tpg-form'; doc.body.append(form);
  form.append(f.make('div', 'data-lv-sections'), Object.assign(doc.createElement('div'), { className: 'tpg-savebar' }));
  for (const name of ['glossary', 'freeContext', 'incomingVoicePrompt', 'freeContextEnabled', 'incomingVoiceEnabled']) {
    const n = doc.createElement('textarea'); n.setAttribute('name', name); form.append(n);
  }
  const scan = f.make('button', 'data-tpg-scan', 'glossary'); form.append(scan);
  const voiceGroup = f.make('div', 'data-tpg-incoming-voice'); voiceGroup.hidden = true; form.append(voiceGroup);
  const bundle = f.make('section', 'data-lv-section', 'bundle');
  const asDefault = f.make('div', 'data-lv-switch', 'asDefault'); bundle.append(asDefault); form.append(bundle);
  return { ...f, form, scan, asDefault, close() { if (previous) Object.defineProperty(globalThis, 'Option', previous); else Reflect.deleteProperty(globalThis, 'Option'); f.restore(); } };
}
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('4단계 설정 점검은 클릭 때만 실행하고 수치·사유를 글자로 표시, 방 이동 응답 폐기', async () => {
  const f = formFixture(); let room = 'room', enabled = true, calls = 0, release!: () => void;
  const repo = new SettingsRepository({ getJson: async () => null, setJson: async () => { throw new Error('쓰기 금지'); } });
  let gate = Promise.resolve();
  const form = mountRebuildForm(f.doc.body as any, { enabled: () => enabled, room: () => room, edit() {}, confirmDelete: async () => false,
    call: async () => ensureRoom(await repo.read(), room),
    async audit(chat) { calls++; expect(chat).toBe('room'); await gate; return { counts: { inherited: 1, partial: 2, preserved: 3, conflict: 4, migrated: 5, migratedPartial: 7, existing: 6, paragraph05: 2 },
      rows: [{ messageId: '<img>', swipeIndex: 0, kind: 'migrated', missing: 2, reasons: ['2개 문단 미번역'] }] }; },
  });
  const q = (s: string): any => f.form.querySelector(s);
  try {
    form.refresh(); await tick(); expect(calls).toBe(0);
    await q('[data-rebuild-audit]').handlers.get('click')();
    expect(calls).toBe(1);
    const output = q('[data-rebuild-audit-report]');
    expect(output.querySelector('p').textContent).toBe('승계 1 / 부분 2 / 보존 3 / 이어받음 완료 5 / 이어받음(미번역 남음) 7 / 새 기록 있음 6 / 충돌 4 / 이어받음(0.5 문단 키) 2');
    expect(output.querySelector('li').textContent).toContain('<img> · 스와이프 1: 이어받음(2개 문단 미번역)');
    expect(output.querySelector('img')).toBeNull();
    gate = new Promise<void>(r => { release = r; });
    const pending = q('[data-rebuild-audit]').handlers.get('click')();
    room = 'other'; form.refresh(); release(); await pending; await tick();
    expect(output.textContent).toBe('');
    enabled = false; form.refresh(); expect(q('[data-rebuild-audit]')).toBeNull();
  } finally { form.stop(); f.close(); }
});

test('3-3 실제 설정 바인딩: 불러오기 클릭·입력칸·선택·방 전환·OFF 복원, 스캔 자리 유지', async () => {
  const f = formFixture(); let enabled = true, room = 'room';
  const files: Record<string, any> = {};
  const repo = new SettingsRepository({ getJson: async p => structuredClone(files[p] ?? null), setJson: async (p, v) => { files[p] = structuredClone(v); } });
  await repo.editGuide(room, { glossary: '', context: '원래 기타 지침', voice: '' });
  await repo.saveGuide({ id: 'set', name: '세트', glossary: 'Forest = 숲', context: '세트 기타 지침', voice: '세트 대사 지침', incomingVoiceEnabled: true });
  const form = mountRebuildForm(f.doc.body as any, { enabled: () => enabled, room: () => room, edit() {}, confirmDelete: async () => true,
    async call(op, args) {
      const chat = String(args[0]);
      if (op.endsWith('.get')) return ensureRoom(await repo.read(), chat);
      if (op.endsWith('.load')) return repo.loadGuide(chat, String(args[1]), args[2] as any);
      if (op.endsWith('.choose')) return repo.chooseGuide(chat, args[1] as any, args[2] as any);
      throw new Error('unexpected operation');
    },
  });
  const q = (selector: string): any => f.form.querySelector(selector);
  try {
    form.refresh(); await tick();
    expect(q('[data-rebuild-guide="context"]').value).toBe('원래 기타 지침');
    q('[data-rebuild-sets]').value = 'set';
    await q('[data-rebuild-load]').handlers.get('click')(); await tick();
    expect(q('[data-rebuild-guide="context"]').value).toBe('세트 기타 지침\n\n원래 기타 지침');
    expect(q('[data-rebuild-guide="voice"]').value).toBe('세트 대사 지침');
    expect(q('[data-tpg-incoming-voice]').hidden).toBe(false);
    expect(q('[name="freeContext"]').value).toBe('세트 기타 지침\n\n원래 기타 지침');
    q('[data-rebuild-choice]').value = 'original';
    await q('[data-rebuild-choice]').handlers.get('change')(); await tick();
    expect(q('[data-rebuild-guide="context"]').value).toBe('원래 기타 지침');
    expect(f.scan.hidden).toBe(false); expect(f.asDefault.hidden).toBe(false);
    room = 'other'; form.refresh(); await tick(); expect(q('[data-rebuild-guide="context"]').value).toBe('');
    enabled = false; form.refresh();
    expect(q('[data-rebuild-settings]')).toBeNull(); expect(q('[name="freeContext"]').hidden).toBe(false);
  } finally { form.stop(); f.close(); }
});

test('3-3 지침 읽기 도중 방을 바꿔도 새 방 입력칸을 채운다', async () => {
  const f = formFixture(); let room = 'first';
  const files: Record<string, any> = {};
  const repo = new SettingsRepository({ getJson: async p => files[p] ?? null, setJson: async (p, v) => { files[p] = v; } });
  await repo.editGuide('first', { glossary: '', context: '첫 방', voice: '' });
  await repo.editGuide('second', { glossary: '', context: '둘째 방', voice: '' });
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const reads: string[] = [];
  const form = mountRebuildForm(f.doc.body as any, { enabled: () => true, room: () => room, edit() {}, confirmDelete: async () => true,
    async call(_op, args) { const id = String(args[0]); reads.push(id); if (id === 'first') await gate; return ensureRoom(await repo.read(), id); },
  });
  try {
    form.refresh(); room = 'second'; form.refresh(); release(); await tick(); await tick();
    expect(reads).toEqual(['first', 'second']);
    expect((f.form.querySelector('[data-rebuild-guide="context"]') as any).value).toBe('둘째 방');
  } finally { form.stop(); f.close(); }
});

for (const operation of ['set', 'load', 'save', 'get']) test(`fix5-6 ${operation} 지연 응답은 새로 입력한 방 지침·규칙을 덮지 않음`, async () => {
  const f = formFixture();
  const files: Record<string, any> = {};
  const repo = new SettingsRepository({ getJson: async p => structuredClone(files[p] ?? null), setJson: async (p, v) => { files[p] = structuredClone(v); } });
  await repo.editGuide('room', { glossary: '저장된 단어장', context: '저장된 지침', voice: '' });
  await repo.saveGuide({ id: 'set', name: '세트', glossary: '세트 단어장', context: '세트 지침', voice: '' });
  let release!: () => void, saveSet!: (value: any) => Promise<void>, delay = false;
  const gate = new Promise<void>(r => { release = r; });
  const form = mountRebuildForm(f.doc.body as any, { enabled: () => true, room: () => 'room', confirmDelete: async () => true,
    edit(_set, save) { saveSet = save; },
    async call(op, args) {
      let value;
      if (op.endsWith('.set')) value = await repo.saveGuide(args[1] as any);
      else if (op.endsWith('.load')) value = await repo.loadGuide('room', 'set', args[2] as any);
      else if (op.endsWith('.save')) value = await repo.editGuide('room', args[1] as any);
      else value = ensureRoom(await repo.read(), 'room');
      if (delay) await gate;
      return value;
    },
  });
  const q = (selector: string): any => f.form.querySelector(selector);
  try {
    form.refresh(); await tick(); delay = true;
    let pending: unknown;
    if (operation === 'set') { q('[data-rebuild-new]').handlers.get('click')(); pending = saveSet({ id: 'new', name: '새 세트', glossary: '새 세트 값', context: '', voice: '' }); }
    else if (operation === 'load') { q('[data-rebuild-sets]').value = 'set'; q('[data-rebuild-load]').handlers.get('click')(); }
    else if (operation === 'save') pending = form.save();
    else form.changed();
    q('[data-rebuild-guide="context"]').value = '저장 응답 대기 중 입력';
    q('[data-rebuild-guide="glossary"]').value = '미저장 단어장';
    q('[data-rebuild-rules]').value = '<ooc>';
    q('[data-rebuild-settings]').handlers.get('input')();
    release(); await pending; await tick(); await tick();
    expect(q('[data-rebuild-guide="context"]').value).toBe('저장 응답 대기 중 입력');
    expect(q('[data-rebuild-guide="glossary"]').value).toBe('미저장 단어장');
    expect(q('[data-rebuild-rules]').value).toBe('<ooc>');
    if (operation === 'set') expect(q('[data-rebuild-sets]').children.some((n: any) => n.value === 'new')).toBe(true);
  } finally { release(); form.stop(); f.close(); }
});

test('fix5-6 새 세트 저장은 이미 있던 미저장 방 입력도 보존', async () => {
  const f = formFixture(); const files: Record<string, any> = {};
  const repo = new SettingsRepository({ getJson: async p => files[p] ?? null, setJson: async (p, v) => { files[p] = v; } });
  let save!: (value: any) => Promise<void>;
  const form = mountRebuildForm(f.doc.body as any, { enabled: () => true, room: () => 'room', confirmDelete: async () => true,
    edit(_set, callback) { save = callback; },
    async call(op, args) { return op.endsWith('.set') ? repo.saveGuide(args[1] as any) : ensureRoom(await repo.read(), 'room'); },
  });
  const q = (selector: string): any => f.form.querySelector(selector);
  try {
    form.refresh(); await tick();
    q('[data-rebuild-guide="context"]').value = '아직 저장 안 한 방 지침';
    q('[data-rebuild-settings]').handlers.get('input')();
    q('[data-rebuild-new]').handlers.get('click')();
    await save({ id: 'new', name: '새 묶음', glossary: '', context: '세트 값', voice: '' });
    expect(q('[data-rebuild-guide="context"]').value).toBe('아직 저장 안 한 방 지침');
  } finally { form.stop(); f.close(); }
});
