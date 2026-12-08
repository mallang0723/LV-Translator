import { parseGlossary } from '../translate/glossary';
/** The only persisted guide library; UI fields and prompts read the same selected snapshot. */
export interface Guides { glossary: string; context: string; voice: string; freeContextEnabled?: boolean; incomingVoiceEnabled?: boolean }
export interface GuideSet extends Guides { id: string; name: string }
export interface RoomGuides {
  original: Guides;
  applied?: Guides;
  setId?: string;
  selected: 'original' | 'applied';
  history?: Guides[];
  fields?: Partial<Record<'glossary' | 'context' | 'voice', 'original' | 'applied'>>;
}
export interface GuideStore { version: 1; sets: GuideSet[]; rooms: Record<string, RoomGuides> }
export const EMPTY_GUIDES: Readonly<Guides> = Object.freeze({ glossary: '', context: '', voice: '' });
export function loadSet(store: GuideStore, roomId: string, setId: string): GuideStore {
  const set = store.sets.find(s => s.id === setId);
  if (!set) throw new Error('지침 세트를 찾지 못했습니다.');
  const room = store.rooms[roomId] ?? { original: { ...EMPTY_GUIDES }, selected: 'original' };
  const base = room.original;
  const join = (a: string, b: string) => [...new Set([a, b].filter(s => s.trim()))].join('\n\n');
  const roomTerms = new Set(parseGlossary(base.glossary).map(p => p.left));
  const glossary = !base.glossary.trim() ? set.glossary : !set.glossary.trim() ? base.glossary : [...parseGlossary(set.glossary).filter(p => !roomTerms.has(p.left)), ...parseGlossary(base.glossary)]
    .map(p => `${p.left} = ${p.right}`).join('\n');
  const applied: Guides = { ...base, glossary,
    context: join(set.context, base.context), voice: join(set.voice, base.voice),
    ...(set.freeContextEnabled !== undefined ? { freeContextEnabled: set.freeContextEnabled } : {}),
    ...(set.incomingVoiceEnabled !== undefined ? { incomingVoiceEnabled: set.incomingVoiceEnabled } : {}) };
  return { ...store, rooms: { ...store.rooms, [roomId]: {
    ...room, fields: {}, original: { ...room.original }, applied, setId, selected: 'applied',
    history: [...(room.history ?? []), ...(room.applied ? [{ ...room.applied }] : [])],
  } } };
}
export function chooseGuides(store: GuideStore, roomId: string, selected: RoomGuides['selected']): GuideStore {
  const room = store.rooms[roomId];
  if (!room || (selected === 'applied' && !room.applied)) throw new Error('지침을 찾지 못했습니다.');
  return { ...store, rooms: { ...store.rooms, [roomId]: { ...room, selected, fields: {} } } };
}
export function roomFields(store: GuideStore, roomId: string): { values: Guides; choices: RoomGuides['selected'][] } {
  const room = store.rooms[roomId];
  const values = room?.selected === 'applied' ? room.applied : room?.original;
  const projected = { ...(values ?? EMPTY_GUIDES) };
  for (const field of ['glossary', 'context', 'voice'] as const) {
    const selected = room?.fields?.[field];
    if (selected) projected[field] = room?.[selected]?.[field] ?? projected[field];
  }
  return { values: projected, choices: room?.applied ? ['original', 'applied'] : ['original'] };
}
export function editGuides(store: GuideStore, roomId: string, values: Guides): GuideStore {
  const room = store.rooms[roomId] ?? { original: { ...EMPTY_GUIDES }, selected: 'original' };
  const updated = { ...room, [room.selected]: { ...values } };
  for (const field of ['glossary', 'context', 'voice'] as const) {
    const selected = room.fields?.[field];
    if (selected && room[selected]) updated[selected] = { ...updated[selected]!, [field]: values[field] };
  }
  return { ...store, rooms: { ...store.rooms, [roomId]: updated } };
}

export function saveSet(store: GuideStore, set: GuideSet): GuideStore {
  if (!set.id.trim() || !set.name.trim()) throw new Error('세트 이름을 입력해 주세요.');
  return { ...store, sets: [...store.sets.filter(s => s.id !== set.id), { ...set }] };
}
export function saveRoomSet(store: GuideStore, roomId: string, id: string, name: string): GuideStore {
  return saveSet(store, { id, name, ...roomFields(store, roomId).values });
}
export function deleteSet(store: GuideStore, id: string): GuideStore {
  return { ...store, sets: store.sets.filter(s => s.id !== id) };
}
export function chooseField(store: GuideStore, roomId: string, field: 'glossary' | 'context' | 'voice', selected: 'original' | 'applied'): GuideStore {
  const room = store.rooms[roomId];
  if (!room || !room[selected]) throw new Error('지침을 찾지 못했습니다.');
  return { ...store, rooms: { ...store.rooms, [roomId]: { ...room, fields: { ...room.fields, [field]: selected } } } };
}
