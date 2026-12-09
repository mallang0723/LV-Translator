import { normalizeStore, settingsFor, type Store } from '../shared';
import { EMPTY_GUIDES, roomFields, editGuides, loadSet, chooseGuides, saveSet, deleteSet, type Guides, type GuideStore, type GuideSet } from '../core/guides';
import { DEFAULT_RULES, parseRules, formatRules } from '../core/rules';
import { PRESETS, type Preset } from '../core/prompt';
import type { GuideStorage } from './guides';

export const SETTINGS_FILE = 'rebuild-settings-v1.json';
type Scope = Record<string, any>;
export interface EngineSettings {
  version: 1;
  enabled: boolean;
  lv: Store;
  config: { defaults: Scope; chats: Record<string, Scope>; paragraph: Scope; presets: Preset[] };
  guides: GuideStore;
  rules: Record<string, string>;
}
const scopeKeys = ['outgoingPresetId', 'incomingPresetId', 'outgoingOriginalPrompt', 'incomingOriginalPrompt',
  'loreEntries', 'contextEnabled', 'contextIncludeOriginal', 'contextIncludeTranslation', 'contextIncludeUserInput',
  'contextMessageCount', 'autoCollectEnabled', 'autoCollectEvery'];
const cleanScope = (value: Scope = {}): Scope => Object.fromEntries(scopeKeys.filter(k => value[k] !== undefined).map(k => [k, structuredClone(value[k])]));
const toGuides = (scope: Scope): Guides => ({ glossary: String(scope.glossary ?? ''), context: String(scope.freeContext ?? ''), voice: String(scope.incomingVoicePrompt ?? ''),
  freeContextEnabled: scope.freeContextEnabled === true, incomingVoiceEnabled: scope.incomingVoiceEnabled === true });
const fromGuides = (g: Guides) => ({ glossary: g.glossary, freeContext: g.context, incomingVoicePrompt: g.voice,
  freeContextEnabled: g.freeContextEnabled !== false, incomingVoiceEnabled: g.incomingVoiceEnabled !== false });
const blankLvGuides = (lv: Store) => {
  const next = structuredClone(lv);
  for (const scope of [next.defaults, ...Object.values(next.chats)]) Object.assign(scope, {
    glossary: '', freeContext: '', incomingVoicePrompt: '', bundleId: '', voiceFrom: '', voiceBackupPrompt: '', voiceBackupSaved: false,
  });
  next.userBundles = []; next.notes = [];
  return next;
};
function seed(raw: unknown, file: any): EngineSettings {
  const lv = normalizeStore(raw), cfg = file?.config ?? {};
  let guides: GuideStore = { version: 1, sets: lv.userBundles.map(b => ({ id: b.id, name: b.name,
    glossary: b.glossary, context: b.freeContext, voice: b.incomingVoicePrompt, freeContextEnabled: true, incomingVoiceEnabled: true })), rooms: {} };
  for (const note of [...lv.notes, ...(Array.isArray(cfg.notes) ? cfg.notes : [])]) {
    if (typeof note.id === 'string' && typeof note.name === 'string' && typeof note.text === 'string' && !guides.sets.some(s => s.id === note.id))
      guides.sets.push({ ...EMPTY_GUIDES, id: note.id, name: note.name, context: note.text, freeContextEnabled: true });
  }
  const rules: Record<string, string> = {};
  const rooms = new Set(['', ...Object.keys(lv.chats), ...Object.keys(cfg.chats ?? {})]);
  for (const room of rooms) {
    const own = settingsFor(lv, room || null), scope = { ...own, ...(cfg.defaults ?? {}), ...(cfg.chats?.[room] ?? {}) };
    guides.rooms[room] = { original: toGuides(scope), selected: 'original' };
    if (own.voiceBackupSaved) guides.rooms[room]!.original.voice = own.voiceBackupPrompt;
    if (own.bundleId && guides.sets.some(s => s.id === own.bundleId)) guides = loadSet(guides, room, own.bundleId);
    const tags = String(cfg.paragraph?.keepTags ?? own.excludeTags).split(/[\s,;]+/).map(t => t.replace(/[<>]/g, '')).filter(Boolean);
    rules[room] = formatRules([...DEFAULT_RULES.filter(r => (r.kind !== 'thinking' || lv.excludeThinking) && (r.kind !== 'code' || own.protectCode)),
      ...tags.map(name => ({ kind: 'tag' as const, name })), ...parseRules(own.excludeRules)]);
  }
  return { version: 1, enabled: lv.rebuildTrial === true, lv: blankLvGuides(lv), guides, rules,
    config: { defaults: cleanScope({ ...lv.defaults, ...cfg.defaults }), chats: Object.fromEntries(Object.entries(cfg.chats ?? {}).map(([k, v]) => [k, cleanScope({ ...lv.chats[k], ...(v as Scope) })])),
      paragraph: { viewMode: cfg.paragraph?.viewMode ?? 'tr', prefill: cfg.paragraph?.prefill ?? '' },
      presets: (Array.isArray(cfg.presets) ? cfg.presets : []).filter((p: any) => p && typeof p.id === 'string' && !PRESETS.some(b => b.id === p.id))
        .map((p: any) => ({ id: p.id, name: String(p.name ?? ''), prompt: String(p.prompt ?? ''), replace: p.replace === true })) } };
}
function decode(raw: unknown): EngineSettings {
  const v = raw as EngineSettings;
  if (!v || v.version !== 1 || typeof v.enabled !== 'boolean' || !v.lv || !v.config?.chats || !v.guides?.rooms || !Array.isArray(v.guides.sets) || !v.rules)
    throw new Error('새 번역 설정 형식을 확인해 주세요. 기존 값은 보존했습니다.');
  const validGuide = (g: any) => g && ['glossary', 'context', 'voice'].every(k => typeof g[k] === 'string');
  if (v.guides.sets.some(g => !validGuide(g) || typeof g.id !== 'string' || typeof g.name !== 'string') ||
      Object.values(v.guides.rooms).some(r => !validGuide(r.original) || (r.applied !== undefined && !validGuide(r.applied)) ||
        !['original', 'applied'].includes(r.selected) || (r.selected === 'applied' && !r.applied)))
    throw new Error('지침 세트 저장 형식을 확인해 주세요. 기존 값은 보존했습니다.');
  for (const rule of Object.values(v.rules)) parseRules(rule);
  return structuredClone(v);
}
export function engineScope(value: EngineSettings, room: string) { return { ...value.config.defaults, ...value.config.chats[room] }; }
export function ensureRoom(value: EngineSettings, room: string) {
  if (!value.guides.rooms[room]) value.guides.rooms[room] = { original: { ...roomFields(value.guides, '').values }, selected: 'original' };
  return value;
}
export function legacyProjection(value: EngineSettings) {
  const scope = (id: string, s: Scope) => ({ ...s, ...fromGuides(roomFields(value.guides, id).values) });
  return { config: { ...value.config, presetV2Updated: true, keepLegacyPresets: true, notes: [],
    defaults: scope('', value.config.defaults),
    chats: Object.fromEntries([...new Set([...Object.keys(value.config.chats), ...Object.keys(value.guides.rooms).filter(Boolean)])].map(id => [id, scope(id, engineScope(value, id))])),
    paragraph: { ...value.config.paragraph, keepTags: '', rowConnectionId: '' },
  }, lvParaNoExpand: value.lv.paraNoExpand === true, lvExcludeThinking: false };
}
/** All ON writes, including the switch, use one new file. Legacy inputs are read-only seeds. */
export class SettingsRepository {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly storage: GuideStorage) {}
  async existing(): Promise<EngineSettings | null> {
    const raw = await this.storage.getJson(SETTINGS_FILE).catch(() => { throw new Error('새 번역 설정 파일을 읽지 못했습니다. 기존 값은 보존했습니다.'); });
    return raw == null ? null : decode(raw);
  }
  async read(): Promise<EngineSettings> {
    const saved = await this.existing();
    if (saved) return saved;
    const [lv, tt] = await Promise.all([this.storage.getJson('translator.json'), this.storage.getJson('tt-config.json')]);
    return seed(lv, tt);
  }
  update(change: (value: EngineSettings) => EngineSettings): Promise<EngineSettings> {
    const task = this.queue.catch(() => undefined).then(async () => {
      const value = decode(change(await this.read()));
      await this.storage.setJson(SETTINGS_FILE, value);
      return value;
    });
    this.queue = task; return task;
  }
  loadGuide(room: string, id: string, current?: Guides) { return this.update(v => {
    ensureRoom(v, room);
    if (current) v.guides = editGuides(v.guides, room, current);
    v.guides = loadSet(v.guides, room, id); return v;
  }); }
  chooseGuide(room: string, choice: 'original' | 'applied', current?: Guides) { return this.update(v => { if (current) v.guides = editGuides(v.guides, room, current); v.guides = chooseGuides(v.guides, room, choice); return v; }); }
  editGuide(room: string, guides: Guides) { return this.update(v => { ensureRoom(v, room); v.guides = editGuides(v.guides, room, guides); return v; }); }
  saveGuide(set: GuideSet) { return this.update(v => { v.guides = saveSet(v.guides, set); return v; }); }
  deleteGuide(id: string) { return this.update(v => { v.guides = deleteSet(v.guides, id); return v; }); }
  async patchLegacy(patch: any, baseline?: ReturnType<typeof legacyProjection>) {
    return this.update(v => {
      const cfg = patch?.config;
      if (!cfg) return v;
      for (const [id, scope] of [['', cfg.defaults], ...Object.entries(cfg.chats ?? {})] as [string, Scope][]) {
        if (!scope) continue;
        const old = id ? baseline?.config?.chats?.[id] : baseline?.config?.defaults;
        const changed = !old || JSON.stringify(toGuides(scope)) !== JSON.stringify(toGuides(old));
        if (changed) { ensureRoom(v, id); v.guides = editGuides(v.guides, id, toGuides(scope)); }
        const target = id ? v.config.chats[id] ?? {} : v.config.defaults;
        for (const [key, field] of Object.entries(cleanScope(scope))) {
          if (!old || JSON.stringify(field) !== JSON.stringify((old as Scope)[key])) target[key] = field;
        }
        if (id) v.config.chats[id] = target; else v.config.defaults = target;
      }
      const custom = (presets: any[] = []) => presets.filter(p => !PRESETS.some(b => b.id === p.id)).map(p => ({ id: p.id, name: p.name, prompt: p.prompt, replace: p.replace === true }));
      if (cfg.presets && (!baseline || JSON.stringify(custom(cfg.presets)) !== JSON.stringify(custom(baseline.config?.presets)))) v.config.presets = custom(cfg.presets);
      if (cfg.paragraph) for (const key of ['viewMode', 'prefill']) {
        if (!baseline || cfg.paragraph[key] !== (baseline.config?.paragraph as Scope | undefined)?.[key]) v.config.paragraph[key] = cfg.paragraph[key];
      }
      return v;
    });
  }
}
