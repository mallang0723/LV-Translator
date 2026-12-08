import { expect, test } from 'bun:test';
import { SettingsRepository, SETTINGS_FILE } from '../../src/host/settings';
import { paintGuideFields } from '../../src/host-emu/rebuild-form';
import { fixture } from './fix4-dom.fixture';

// Written before the new settings/UI binding: a loaded set must reach visible room inputs.
test('3-3 최우선: 지침 세트 불러오기 → 보이는 방 입력칸 → 재시작 → 원래값 선택', async () => {
  const files: Record<string, any> = {
    'translator.json': { userBundles: [{ id: 'set', name: '지침 세트', glossary: 'Forest = 숲', freeContext: '세트 기타 지침', incomingVoicePrompt: '세트 대사 지침' }] },
    'tt-config.json': { config: { chats: { room: { glossary: 'River = 강', freeContext: '방 기타 지침', incomingVoicePrompt: '방 대사 지침' } } } },
  };
  const before = structuredClone(files), writes: string[] = [];
  const storage = { getJson: async (p: string) => structuredClone(files[p] ?? null), setJson: async (p: string, v: unknown) => { writes.push(p); files[p] = structuredClone(v); } };
  const repo = new SettingsRepository(storage);
  const f = fixture();
  try {
    const form = f.make('form'); f.doc.body.append(form);
    for (const field of ['glossary', 'context', 'voice']) form.append(f.make('textarea', 'data-rebuild-guide', field));
    const loaded = await repo.loadGuide('room', 'set');
    paintGuideFields(form as any, loaded.guides, 'room');
    const values = () => form.children.map(n => (n as any).value);
    expect(values()).toEqual(['Forest = 숲\nRiver = 강', '세트 기타 지침\n\n방 기타 지침', '세트 대사 지침\n\n방 대사 지침']);
    expect(form.children.every(n => !n.hidden)).toBe(true);
    paintGuideFields(form as any, (await new SettingsRepository(storage).read()).guides, 'room');
    expect(values()[1]).toBe('세트 기타 지침\n\n방 기타 지침');
    const chosen = await repo.chooseGuide('room', 'original');
    paintGuideFields(form as any, chosen.guides, 'room');
    expect(values()).toEqual(['River = 강', '방 기타 지침', '방 대사 지침']);
    expect(files['translator.json']).toEqual(before['translator.json']);
    expect(files['tt-config.json']).toEqual(before['tt-config.json']);
    expect(new Set(writes)).toEqual(new Set([SETTINGS_FILE]));
  } finally { f.restore(); }
});

test('3-3 빈 방 불러오기는 세트의 공백·개행도 그대로 표시한다', async () => {
  const files: Record<string, unknown> = {};
  const repo = new SettingsRepository({ getJson: async p => files[p] ?? null, setJson: async (p, v) => { files[p] = v; } });
  const set = { id: 'space', name: '공백 보존', glossary: '  Forest=숲\n', context: '\n  기타 지침\n', voice: '\n대사 지침  ' };
  await repo.saveGuide(set);
  const saved = await repo.loadGuide('room', 'space');
  expect(saved.guides.rooms.room!.applied).toMatchObject({ glossary: set.glossary, context: set.context, voice: set.voice });
});
