import { type GuideStore, loadSet, chooseGuides, editGuides, roomFields, type Guides, saveSet, saveRoomSet, deleteSet, chooseField, type GuideSet } from '../core/guides';
/** One new file; never reads or rewrites legacy settings files during stages 1–2. */
export const GUIDE_FILE = 'rebuild-guides-v1.json';
export interface GuideStorage {
  getJson(path: string): Promise<unknown>;
  setJson(path: string, value: unknown): Promise<unknown>;
}
const guides = (value: unknown): value is Guides => !!value && typeof value === 'object' &&
  ['glossary', 'context', 'voice'].every(key => typeof (value as Record<string, unknown>)[key] === 'string');
function decode(value: unknown): GuideStore {
  if (value === undefined || value === null) return { version: 1, sets: [], rooms: {} };
  const store = value as GuideStore;
  if (store.version !== 1 || !Array.isArray(store.sets) || !store.rooms || typeof store.rooms !== 'object' ||
    store.sets.some(s => !guides(s) || typeof s.id !== 'string' || typeof s.name !== 'string') ||
    new Set(store.sets.map(s => s.id)).size !== store.sets.length ||
    Object.values(store.rooms).some(r => !r || !guides(r.original) || (r.applied !== undefined && !guides(r.applied)) ||
      !['original', 'applied'].includes(r.selected) || (r.selected === 'applied' && !r.applied) ||
      (r.history !== undefined && (!Array.isArray(r.history) || !r.history.every(guides))))) {
    throw new Error('지침 세트 저장 형식을 확인해 주세요. 기존 값은 보존했습니다.');
  }
  return structuredClone(store);
}
export class GuideRepository {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly storage: GuideStorage) {}
  async read(): Promise<GuideStore> { return decode(await this.storage.getJson(GUIDE_FILE)); }
  async fields(roomId: string) { return roomFields(await this.read(), roomId); }
  update(change: (store: GuideStore) => GuideStore): Promise<GuideStore> {
    const next = this.queue.catch(() => undefined).then(async () => {
      const store = decode(change(await this.read()));
      await this.storage.setJson(GUIDE_FILE, store);
      return store;
    });
    this.queue = next;
    return next;
  }
  save(set: GuideSet) { return this.update(store => saveSet(store, set)); }
  saveRoom(roomId: string, id: string, name: string) { return this.update(store => saveRoomSet(store, roomId, id, name)); }
  delete(id: string) { return this.update(store => deleteSet(store, id)); }
  chooseField(roomId: string, field: 'glossary' | 'context' | 'voice', selected: 'original' | 'applied') { return this.update(store => chooseField(store, roomId, field, selected)); }
  load(roomId: string, setId: string) { return this.update(store => loadSet(store, roomId, setId)); }
  choose(roomId: string, selected: 'original' | 'applied') { return this.update(store => chooseGuides(store, roomId, selected)); }
  edit(roomId: string, value: Guides) { return this.update(store => editGuides(store, roomId, value)); }
}
