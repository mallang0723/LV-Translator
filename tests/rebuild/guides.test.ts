import { expect, test } from 'bun:test';
import { loadSet, roomFields, chooseGuides, editGuides, type GuideStore } from '../../src/core/guides';
import { GuideRepository, GUIDE_FILE } from '../../src/host/guides';
import { effectiveGuides } from '../../src/bundles';
import { DEFAULT_SETTINGS } from '../../src/shared';

const original = { glossary: 'River = 강', context: '방의 기타 지침', voice: '방의 대사 지침' };
const applied = { glossary: 'Forest = 숲', context: '불러온 기타 지침', voice: '불러온 대사 지침' };
const merged = { glossary: applied.glossary + '\n' + original.glossary, context: applied.context + '\n\n' + original.context, voice: applied.voice + '\n\n' + original.voice };
function fixture(): GuideStore {
  return { version: 1, sets: [{ id: 'set-a', name: '지침 세트', ...applied }], rooms: { room: { original, selected: 'original' } } };
}

test('회귀: 세트를 불러오면 방 지침 입력값에 실제 내용이 보이고 원래 값도 남는다', () => {
  const store = fixture();
  const loaded = loadSet(store, 'room', 'set-a');
  expect(roomFields(loaded, 'room').values).toEqual(merged);
  expect(roomFields(loaded, 'room').choices).toEqual(['original', 'applied']);
  expect(loaded.rooms.room!.original).toEqual(original);
  expect(store).toEqual(fixture());
  expect(roomFields(JSON.parse(JSON.stringify(loaded)), 'room').values).toEqual(merged);
  expect(roomFields(chooseGuides(loaded, 'room', 'original'), 'room').values).toEqual(original);
});

test('재불러오기와 편집은 이전 원래 값 및 적용값을 보존하고 두 저장소를 만들지 않는다', () => {
  let store = loadSet(fixture(), 'room', 'set-a');
  store = editGuides(store, 'room', { ...applied, voice: '수정한 대사 지침' });
  store = loadSet(store, 'room', 'set-a');
  expect(store.rooms.room!.history?.[0]?.voice).toBe('수정한 대사 지침');
  expect(store.rooms.room!.original).toEqual(original);
  expect(() => loadSet(store, 'room', 'missing')).toThrow();
});

test('구조적 재현: 옛 묶음의 유효 지침과 빈 방 필드가 서로 달라지는 사례', () => {
  const room = { ...DEFAULT_SETTINGS, bundleId: 'set-a', glossary: '', freeContext: '', incomingVoicePrompt: '' };
  const effective = effectiveGuides({ userBundles: [{ id: 'set-a', name: '지침 세트', glossary: applied.glossary, freeContext: applied.context, incomingVoicePrompt: applied.voice }] }, room);
  expect(effective.freeContext).toBe(applied.context);
  expect(room.freeContext).toBe('');
  const store = fixture();
  store.rooms.room!.original = { glossary: '', context: '', voice: '' };
  expect(roomFields(loadSet(store, 'room', 'set-a'), 'room').values).toEqual(applied);
});

test('지침 저장 파일은 하나: 저장·재시작 뒤 같은 방 입력값, 원래값 선택과 직접 수정', async () => {
  let saved: unknown = fixture();
  const paths: string[] = [];
  const storage = { getJson: async (path: string) => { paths.push(path); return structuredClone(saved); },
    setJson: async (path: string, value: unknown) => { paths.push(path); saved = JSON.parse(JSON.stringify(value)); } };
  const repo = new GuideRepository(storage);
  await repo.load('room', 'set-a');
  const next = new GuideRepository(storage);
  expect((await next.fields('room')).values).toEqual(merged);
  await next.choose('room', 'original');
  expect((await next.fields('room')).values).toEqual(original);
  await next.edit('room', { ...original, context: '직접 수정' });
  expect((await next.fields('room')).values.context).toBe('직접 수정');
  expect(new Set(paths)).toEqual(new Set([GUIDE_FILE]));
});

test('지침 저장 실패 및 알 수 없는 형식을 빈 저장소로 덮지 않는다', async () => {
  let writes = 0;
  const repo = new GuideRepository({ getJson: async () => ({ version: 7 }), setJson: async () => { writes++; } });
  await expect(repo.load('room', 'set-a')).rejects.toThrow('형식');
  expect(writes).toBe(0);
});
