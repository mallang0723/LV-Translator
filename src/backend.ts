import { checkScanAccess } from './host-emu/scan-access';
import { BulkTranslation, type BulkCards } from './host/bulk';
import { publicationMetadata } from './host/publication';
import { assess, settingsSignature, type RecordV1 } from './core/engine';
import { planSource } from './core/units';
// Backend worker: settings, the host stand-in for the original Translation Tools 1.10.0 (src/host-emu), the memory
// extension's side of the record (LV-TX v1) and the one-time reading of 0.4.0 translations.

declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { spindlePort, attachRuntime, normalizeMessage } from './host/spindle';
import { requestContext } from './host/context';
import { translateInput } from './host/input';
import { SettingsRepository, legacyProjection, engineScope, ensureRoom, type EngineSettings } from './host/settings';
import { roomFields, editGuides } from './core/guides';
import { TranslationHost } from './host/service';
import { parseRules } from './core/rules';
import type { Settings as CoreSettings } from './core/engine';
import { hostCaps } from './adapter/host';
import { appliedMark, deleteMark, deleteSeen, reconcileTt, repairedKeys, shiftAfterDelete } from './adapter/swipe-repair';
import { classifyPeer, glossaryText, handshake, PEER_ID, type PeerState, planGlossary, PROVIDES } from './adapter/contract';
import { buildPubFromTt, keptTagNames } from './adapter/pub';
import { applyRebases, deleteBundle, reapplyBundleVoice, saveBundle, type VoiceRebase } from './bundles';
import { type ConnectionHint, friendlyError, resolveConnection } from './connection';
import { createEmuBridge, type EmuHost, eventMsg, eventRow, resolveSpeakers, TT_KEY, WideReads } from './host-emu/backend-ops';
import { planGlossaryMigration, planScopeMigration } from './adapter/migrate';
import {
  type ConnectionSummary,
  effectiveConnectionId,
  METADATA_KEY,
  normalizeSettings,
  normalizeStore,
  settingsFor,
  type Store,
  type ToBackend,
  type ToFrontend,
} from './shared';

const STORE_PATH = 'translator.json';
const TT_CONFIG_PATH = 'tt-config.json';

type Uid = string | undefined;
const userKey = (uid: Uid) => uid ?? '';

// ---- store ----

const stores = new Map<string, Store>();
const newSettings = new Map<string, SettingsRepository>();
const configBaselines = new Map<string, ReturnType<typeof legacyProjection>>();
let processorRegistered = false;
function settingsRepo(uid: Uid) {
  let repo = newSettings.get(userKey(uid));
  if (!repo) {
    repo = new SettingsRepository({
      getJson: path => spindle.userStorage.getJson(path, { fallback: null, userId: uid }),
      setJson: (path, value) => spindle.userStorage.setJson(path, value, { indent: 2, userId: uid }),
    });
    newSettings.set(userKey(uid), repo);
  }
  return repo;
}


async function loadStore(uid: Uid): Promise<Store> {
  // A damaged trial file must never block the legacy escape path. Enabling
  // still uses the strict repository and reports the error without overwriting it.
  let saved: EngineSettings | null;
  try { saved = await settingsRepo(uid).existing(); }
  catch { return { ...await loadLegacyStore(uid), rebuildTrial: false }; }
  if (saved?.enabled) { ensureContentProcessor(); return { ...saved.lv, rebuildTrial: true }; }
  const legacy = await loadLegacyStore(uid);
  if (!saved && legacy.rebuildTrial) ensureContentProcessor();
  return saved ? { ...legacy, rebuildTrial: false } : legacy;
}
async function loadLegacyStore(uid: Uid): Promise<Store> {
  const cached = stores.get(userKey(uid));
  if (cached) return cached;
  const raw = await spindle.userStorage.getJson<unknown>(STORE_PATH, { fallback: null, userId: uid });
  const store = normalizeStore(raw);
  stores.set(userKey(uid), store);
  return store;
}

async function saveStore(uid: Uid, store: Store): Promise<Store> {
  const clean = normalizeStore(store);
  if (clean.rebuildTrial) {
    await settingsRepo(uid).update(v => { v.lv = clean; v.enabled = true; return v; });
    return clean;
  }
  await spindle.userStorage.setJson(STORE_PATH, clean, { indent: 2, userId: uid });
  stores.set(userKey(uid), clean);
  return clean;
}

function send(payload: ToFrontend, uid: Uid): void {
  spindle.sendToFrontend(payload, uid);
}

async function connections(uid: Uid): Promise<ConnectionSummary[]> {
  try {
    const list = await spindle.connections.list(uid);
    return list.map((c) => ({ id: c.id, name: c.name, model: c.model, provider: c.provider, isDefault: c.is_default === true }));
  } catch {
    return [];
  }
}

async function sendState(uid: Uid): Promise<void> {
  const store = await loadStore(uid);
  // Hidden ON-only fields must not be seeded from OFF defaults on every reopen.
  // Keep the active legacy store intact; this projection is only for the form.
  const trial = (await settingsRepo(uid).existing().catch(() => null))?.lv ?? store;
  const trialFields = { translateCards: trial.translateCards, rebuildTail: trial.rebuildTail, rebuildRepairs: trial.rebuildRepairs, rooms: Object.fromEntries(['', ...Object.keys(trial.chats)].map(room => { const s = settingsFor(trial, room || null); return [room, { autoTranslate: s.autoTranslate, connectionId: s.connectionId }]; })) };
  send({ type: 'state', store, processorRestartRequired: processorRegistered && !store.rebuildTrial, trialFields, connections: await connections(uid), link: await peerState() }, uid);
}

function errorText(e: unknown): string {
  if (e instanceof Error && (e.name === 'AbortError' || /aborted/i.test(e.message))) return '번역을 취소했습니다.';
  return friendlyError(e instanceof Error ? e.message : String(e));
}

// ---- the original's own settings file (its chat scopes, glossary, kept tags) ----

interface TtScope {
  glossary?: string;
  incomingVoicePrompt?: string;
  incomingVoiceEnabled?: boolean;
}
interface TtConfig {
  config?: { defaults?: TtScope; chats?: Record<string, TtScope>; paragraph?: { keepTags?: string } };
}

/** Room 대사 지침 values changed by a bundle edit that an open original form may still hold the old text of (per user, `applyRebases`). */
const voiceRebases = new Map<string, VoiceRebase[]>();

const configCache = new Map<string, { at: number; value: TtConfig }>();

async function readTtConfig(uid: Uid, fresh = false): Promise<TtConfig> {
  if ((await loadStore(uid)).rebuildTrial) return legacyProjection(await settingsRepo(uid).read());
  const cached = configCache.get(userKey(uid));
  if (!fresh && cached && Date.now() - cached.at < 3_000) return cached.value;
  const value = ((await spindle.userStorage.getJson<unknown>(TT_CONFIG_PATH, { fallback: null, userId: uid })) ?? {}) as TtConfig;
  configCache.set(userKey(uid), { at: Date.now(), value });
  return value;
}

// ---- link with the memory extension (LV-TX v1, src/adapter/contract.ts) ----

const SELF_VERSION = '0.6.0-v2';
const PEER_TTL_MS = 20_000;
let peer: { at: number; state: PeerState } = { at: 0, state: 'none' };
let warnedPeerDenied = false;

/** Whether the memory extension is installed and speaks our contract version. A missing peer is simply "none". */
async function peerState(): Promise<PeerState> {
  if (Date.now() - peer.at < PEER_TTL_MS) return peer.state;
  let state: PeerState = 'none';
  try {
    state = classifyPeer(await spindle.rpcPool.read(`${PEER_ID}.contract`));
  } catch (e) {
    state = 'none';
    // A missing endpoint is the normal "not installed"; a permission refusal deserves one line in the log.
    const text = e instanceof Error ? e.message : String(e);
    if (/requires/i.test(text) && !warnedPeerDenied) {
      warnedPeerDenied = true;
      spindle.log.warn(`[translator] memory extension link refused by the host: ${text}`);
    }
  }
  peer = { at: Date.now(), state };
  return state;
}

try {
  // Every real host has the pool; the guard only keeps older test doubles quiet.
  // `requires: []`: any extension may read it. Without a policy the host demands that the reader holds every
  // permission this extension has (shared-rpc-pool.service.ts assertRequesterCanReadEndpoint).
  // 0.5.1: provided again, now from the original's records (`pub`) and the original's chat glossary.
  spindle.rpcPool?.sync('contract', handshake(SELF_VERSION, PROVIDES), { requires: [] });
} catch (e) {
  spindle.log.warn(`[translator] contract handshake not published: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * 0.5.2, once: the glossaries 0.4.0 kept (per chat and the default, with the bundle's words merged as 0.4.0 published them) become the
 * original's own, in `tt-config.json`, before the original first reads that file. translator.json is left as it was. Done before the
 * original loads because its next save would otherwise overwrite what is added here; never replaces a glossary the original already has.
 */
async function migrateGlossary(uid: Uid): Promise<void> {
  if ((await loadStore(uid)).rebuildTrial) return;
  try {
    const file = await readTtConfig(uid, true);
    const store = await loadStore(uid);
    const at = new Date().toISOString();
    // The glossary (0.5.2) and then the other settings with a counterpart in the original (0.5.3, its own marker): both once.
    let next = planGlossaryMigration(file as Record<string, unknown>, store, at);
    const rest = planScopeMigration(next ?? (file as Record<string, unknown>), store, at);
    if (rest) next = rest;
    if (!next || (await loadStore(uid)).rebuildTrial) return;
    await spindle.userStorage.setJson(TT_CONFIG_PATH, next, { indent: 2, userId: uid });
    configCache.set(userKey(uid), { at: Date.now(), value: next as TtConfig });
  } catch (e) {
    spindle.log.warn(`[translator] 0.4.0 glossary not carried over (will retry): ${e instanceof Error ? e.message : String(e)}`);
  }
}

let warnedGlossary = false;
const lastChat = new Map<string, string>();

/** The original's glossary for this chat (its own chat scope, else its defaults), as the original reads it. */
async function chatGlossary(uid: Uid, chatId: string): Promise<string> {
  const cfg = (await readTtConfig(uid, true)).config;
  const scope = cfg?.chats?.[chatId] ?? cfg?.defaults;
  return typeof scope?.glossary === 'string' ? scope.glossary : '';
}

/**
 * Publishes the chat's glossary in chat metadata for the memory extension. Needs the peer, the host's
 * conditional metadata update and the `chats` permission; every missing piece just means "not published".
 */
async function publishGlossary(uid: Uid, chatId: string): Promise<void> {
  try {
    if (!hostCaps(spindle).conditionalMetadata || (await peerState()) !== 'ok') return;
    const text = glossaryText(await chatGlossary(uid, chatId));
    const chats = spindle.chats as unknown as {
      get(id: string, userId?: string): Promise<{ metadata?: Record<string, unknown> } | null>;
      compareAndSetMetadata(id: string, input: { expected_metadata: Record<string, unknown>; metadata: Record<string, unknown> }): Promise<unknown | null>;
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const chat = await chats.get(chatId, uid);
      if (!chat) return;
      const plan = planGlossary(chat.metadata ?? {}, text, Date.now());
      if (!plan) return;
      if (await chats.compareAndSetMetadata(chatId, plan)) return;
    }
  } catch (e) {
    if (!warnedGlossary) {
      warnedGlossary = true;
      spindle.log.warn(`[translator] glossary not published: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// ---- connection hints, generation state ----

/** Connection ids only the frontend can see (active profile, chat pin); remembered per user. */
const hints = new Map<string, { activeId?: string; chats: Map<string, string> }>();

function hintFor(uid: Uid, chatId: string): ConnectionHint {
  const h = hints.get(userKey(uid));
  return { activeId: h?.activeId, chatId: h?.chats.get(chatId) };
}

/** Chats with a generation running: the original asks (`/generate/status`) before it translates a missed reply. */
const generationActive = new Map<string, true>();

const stoppedGenerations = new Set<string>();
const stoppedRooms = new Set<string>();
const newestGeneration = new Map<string, string>();
const pendingCollections = new Map<string, string>();
const generationKey = (uid: Uid, id: string | undefined) => JSON.stringify([uid, id]);
spindle.on('GENERATION_STARTED' as never, ((payload: { chatId?: string; generationId?: string; generationType?: string }, uid?: string) => {
  // 0.5.14 records every generation before the original asks generateActive.
  if (payload?.chatId) generationActive.set(payload.chatId, true);
  if (payload?.generationType === 'quiet' || payload?.generationType === 'impersonate') return;
  if (payload?.chatId) {
    pendingCollections.delete(generationKey(uid, payload.chatId));
    bulkRuntime?.cancel(payload.chatId, uid);
    stoppedRooms.delete(generationKey(uid, payload.chatId));
    if (payload.generationId) newestGeneration.set(generationKey(uid, payload.chatId), payload.generationId);
  }
}) as never);
spindle.on('GENERATION_STOPPED' as never, ((payload: { chatId?: string; generationId?: string }, uid?: string) => {
  if (payload?.chatId) { generationActive.delete(payload.chatId); stoppedRooms.add(generationKey(uid, payload.chatId)); }
  if (payload?.generationId) stoppedGenerations.add(generationKey(uid, payload.generationId));
}) as never);
spindle.on('GENERATION_ENDED' as never, ((payload: { chatId?: string; generationId?: string }, uid?: string) => {
  if (payload?.chatId) {
    generationActive.delete(payload.chatId);
    void loadStore(uid).then(store => { if (store.rebuildTrial && !stoppedGenerations.has(generationKey(uid, payload.generationId)) && !stoppedRooms.has(generationKey(uid, payload.chatId)) && (!newestGeneration.has(generationKey(uid, payload.chatId)) || newestGeneration.get(generationKey(uid, payload.chatId)) === payload.generationId)) return trial().runtime.ended(payload as never, uid); }).catch(() => {});
  }
}) as never);

// ---- `pub` follows the visible swipe (swipe, edit) ----

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

async function projectionFor(uid: Uid, chatId: string) {
  const store = await loadStore(uid);
  const cfg = (await readTtConfig(uid)).config;
  return { publish: (await peerState()) === 'ok', language: settingsFor(store, chatId).myLanguage, kept: keptTagNames(cfg?.paragraph?.keepTags, store.excludeThinking) };
}

/** Brings `pub` in line with the message's current content after a swipe or an edit, when that changes anything. */
async function refreshPub(uid: Uid, chatId: string, raw: { id?: string; content?: string; swipe_id?: number; metadata?: Record<string, unknown>; extra?: Record<string, unknown> }): Promise<void> {
  if ((await loadStore(uid)).rebuildTrial) {
    const message = normalizeMessage(raw, chatId);
    if (message) {
      const { port, service } = trial();
      if (!port.peek?.(chatId, message.id, uid)) service.observe(message, uid);
      await port.refreshPublication(chatId, message.id, uid);
    }
    return;
  }
  if (!raw.id || typeof raw.content !== 'string') return;
  const meta = raw.metadata ?? (isObject(raw.extra?.spindle_metadata) ? (raw.extra!.spindle_metadata as Record<string, unknown>) : undefined);
  const st = isObject(meta?.[METADATA_KEY]) ? (meta![METADATA_KEY] as Record<string, unknown>) : null;
  const tt = isObject(meta?.[TT_KEY]) ? (meta![TT_KEY] as Record<string, unknown>) : null;
  if (!st?.pub && !tt) return;
  const proj = await projectionFor(uid, chatId);
  const swipe = Number.isInteger(raw.swipe_id) ? (raw.swipe_id as number) : 0;
  const want = proj.publish ? buildPubFromTt(raw.content, tt?.[String(swipe)], proj.language, proj.kept, Date.now()) : null;
  const have = isObject(st?.pub) ? (st!.pub as { h?: string }) : null;
  if (!want && !have) return;
  if (want && have?.h === want.h) return;
  const merged = { v: 1, entries: {}, ...(st ?? {}) } as Record<string, unknown>;
  if (want) merged.pub = want;
  else delete merged.pub;
  const patch = hostCaps(spindle).metadataPatch ? { metadata_patch: { [METADATA_KEY]: merged } } : { metadata: { ...(meta ?? {}), [METADATA_KEY]: merged } };
  await legacyUpdate(uid, chatId, raw.id, patch);
}

/**
 * A swipe was deleted: its translation record goes and the higher ones move down (src/adapter/swipe-repair.ts), in one metadata write.
 * An event delivered twice (or late) must not shift again: the deletes already applied are kept in our own metadata key.
 */
async function realignAfterDelete(uid: Uid, chatId: string, raw: Record<string, any>, deleted: unknown): Promise<void> {
  if ((await loadStore(uid)).rebuildTrial) return;
  if (!raw.id || !Number.isInteger(deleted) || !Array.isArray(raw.swipes) || raw.swipes.some((s: unknown) => typeof s !== 'string')) return;
  const mark = deleteMark(deleted as number, raw.swipes);
  // The event's copy of the message is a snapshot: a duplicate carries the same old one. What is stored now decides.
  let current: Record<string, any> | undefined;
  for (const n of [20, 200, 2000]) {
    const rows = (await (spindle.chat.getMessages as unknown as (id: string, o: { tail: number }) => Promise<unknown>)(chatId, { tail: n })) as unknown as Array<Record<string, any>>;
    current = rows.find((m) => m.id === raw.id);
    if (current || rows.length < n) break;
  }
  if (!current) return;
  const msg = eventMsg(current);
  const meta = msg.metadata;
  const tt = isObject(meta?.[TT_KEY]) ? (meta![TT_KEY] as Record<string, unknown>) : null;
  if (!tt || deleteSeen(meta, mark, tt)) return;
  if (!Array.isArray(msg.swipes) || deleteMark(deleted as number, msg.swipes) !== mark) return; // moved on since: a later event, or the repair on read, covers it
  const proj = await projectionFor(uid, chatId);
  const swipes = raw.swipes as string[];
  const shifted = shiftAfterDelete(tt, deleted as number) ?? tt;
  const next = reconcileTt(shifted, swipes, proj.kept) ?? shifted;
  const swipeId = Number.isInteger(msg.swipe_id) ? (msg.swipe_id as number) : 0;
  const changed = repairedKeys(TT_KEY, next, meta, { content: String(msg.content ?? ''), swipeId }, proj, appliedMark(mark, next));
  const patch = hostCaps(spindle).metadataPatch ? { metadata_patch: changed } : { metadata: { ...(meta ?? {}), ...changed } };
  await legacyUpdate(uid, chatId, raw.id, patch);
}

/** Wide reads of old messages (src/host-emu/backend-ops.ts WideReads), shared by the stand-in's calls and kept current from the events below. */
const wideReads = new WideReads();

/**
 * A message changed after the page read it (edit, swipe, new): the page's message cache follows, which is the only way the
 * original (it takes its message list from a cache it expects the app to keep) learns of it. See src/host-emu/message-cache.ts.
 */
async function forwardMessage(uid: Uid, chatId: string, raw: Record<string, any>): Promise<void> {
  if (!raw?.id) return;
  wideReads.update(chatId, eventMsg(raw));
  let character: Awaited<ReturnType<typeof resolveSpeakers>> | null = null;
  try {
    character = await resolveSpeakers(spindle as unknown as EmuHost, uid, chatId);
  } catch {
    // the speaker is a nicety
  }
  const kept = keptTagNames((await readTtConfig(uid)).config?.paragraph?.keepTags, (await loadStore(uid)).excludeThinking);
  send({ type: 'msg_event', chatId, kind: 'upsert', row: eventRow(chatId, raw, character, kept) }, uid);
}

for (const event of ['MESSAGE_EDITED', 'MESSAGE_SWIPED', 'SWIPE_EDITED', 'MESSAGE_SENT'] as const) {
  spindle.on(event as never, ((payload: { chatId?: string; messageId?: string; message?: Parameters<typeof refreshPub>[2] }, userId?: string) => {
    if (!payload?.chatId || !payload.message) return;
    const message = { ...payload.message, id: payload.message.id ?? payload.messageId };
    void forwardMessage(userId, payload.chatId, message as Record<string, any>).catch((e) => spindle.log.warn(`[translator] message event not forwarded: ${errorText(e)}`));
    if (event === 'MESSAGE_SENT') return;
    if (event === 'MESSAGE_SWIPED' && (payload as { action?: string }).action === 'deleted') {
      // Lumiverse renumbered the swipes: the translation records follow (and `pub`, in the same write). refreshPub would read the old numbers.
      void realignAfterDelete(userId, payload.chatId, message, (payload as { swipeId?: number }).swipeId).catch((e) => spindle.log.warn(`[translator] swipe delete not followed: ${errorText(e)}`));
      return;
    }
    void refreshPub(userId, payload.chatId, message).catch((e) => spindle.log.warn(`[translator] pub refresh failed: ${errorText(e)}`));
  }) as never);
}

spindle.on('MESSAGE_DELETED' as never, ((payload: { chatId?: string; messageId?: string; message?: { id?: string } }, userId?: string) => {
  if (!payload?.chatId) return;
  wideReads.drop(payload.chatId);
  const id = payload.messageId ?? payload.message?.id;
  if (id) send({ type: 'msg_event', chatId: payload.chatId, kind: 'delete', messageId: id }, userId);
}) as never);

// ---- host stand-in for the original screens ----

const inputRecords = new Map<string, RecordV1>();
const emuAborts = new Map<string, AbortController>();
/** Generations a page has taken over (Lumiverse sends each event to every open page; one page replays it). */
const leasedGenerations = new Set<string>();
const legacySkipped = new Set<string>();

async function emu(uid: Uid, msg: Extract<ToBackend, { type: 'emu' }>): Promise<void> {
  const reply = (r: { ok: boolean; data?: unknown; error?: string; status?: number }) => send({ type: 'emu_result', id: msg.id, ...r }, uid);
  const rebuildAbort = ['rebuild.input', 'rebuild.preview', 'rebuild.edit'].includes(msg.op) ? new AbortController() : undefined;
  if (rebuildAbort) emuAborts.set(msg.id, rebuildAbort);
  try {
    if (msg.op === 'rebuild.scanAccess') {
      if ((await loadStore(uid)).rebuildTrial) await checkScanAccess(spindle as unknown as EmuHost, String(msg.args[0]), uid);
      reply({ ok: true, data: true }); return;
    }
    if (msg.op === 'rebuild.collect.claim') {
      const chat = String(msg.args[0]), id = String(msg.args[1]), key = generationKey(uid, chat);
      const store = await loadStore(uid);
      const granted = store.rebuildTrial && settingsFor(store, chat).autoTranslate && !generationActive.has(chat) &&
        !stoppedRooms.has(key) && pendingCollections.get(key) === id;
      if (granted) pendingCollections.delete(key);
      reply({ ok: true, data: !!granted }); return;
    }
    if (msg.op === 'rebuild.collect.allowed') {
      const chat = String(msg.args[0]), id = String(msg.args[1]), key = generationKey(uid, chat);
      const store = await loadStore(uid);
      reply({ ok: true, data: store.rebuildTrial && settingsFor(store, chat).autoTranslate && !generationActive.has(chat) &&
        !stoppedRooms.has(key) && (!newestGeneration.has(key) || newestGeneration.get(key) === id) }); return;
    }
    if (msg.op === 'rebuild.input') {
      if (!(await loadStore(uid)).rebuildTrial) throw new Error('시험용 새 코어가 꺼져 있습니다.');
      const chat = String(msg.args[0] ?? ''), source = String(msg.args[1] ?? '');
      if (!chat || !source.trim()) throw new Error('번역할 글을 입력해 주세요.');
      const value = await settingsRepo(uid).read(), scope = engineScope(value, chat), own = settingsFor(value.lv, chat);
      const abort = rebuildAbort!;
      try {
        const settings = { ...await trialSettings(chat, uid), direction: 'outgoing' as const, targetLanguage: own.modelLanguage,
          presetId: scope.outgoingPresetId || 'builtin-inherit', chatPrompt: own.outgoingPrompt };
        const prepared = await requestContext(spindle, value, settings, chat, uid);
        const inputKey = JSON.stringify([uid, chat]);
        const previous = inputRecords.get(inputKey);
        const resume = previous?.source === source && previous.signature === settingsSignature(prepared) ? previous : undefined;
        const text = await translateInput(source, prepared, { signal: abort.signal,
          onProgress: record => {
            inputRecords.set(inputKey, record);
            const assessment = assess(planSource(source, prepared.rules), record);
            send({ type: 'rebuild_input_progress', requestId: msg.id, missing: assessment.missing }, uid);
          },
          complete: (request, signal) => trial().port.complete(request, signal, uid, chat) }, resume);
        inputRecords.delete(inputKey);
        if (!(await loadStore(uid)).rebuildTrial) throw new Error('번역 설정이 바뀌어 원문을 유지했습니다.');
        reply({ ok: true, data: text });
      } finally { emuAborts.delete(msg.id); }
      return;
    }
    if (msg.op === 'rebuild.bulk' || msg.op === 'rebuild.bulk.cancel') {
      if (!(await loadStore(uid)).rebuildTrial) throw new Error('새 엔진이 꺼져 있습니다.');
      const chat = String(msg.args[0] ?? '');
      if (!chat || lastChat.get(userKey(uid)) && lastChat.get(userKey(uid)) !== chat) throw new Error('현재 방을 선택해 주세요.');
      if (msg.op === 'rebuild.bulk.cancel') { bulk().cancel(chat, uid); reply({ ok: true, data: true }); return; }
      const cards = msg.args[1] ?? [];
      if (!Array.isArray(cards) || !cards.every(c => c && typeof c.id === 'string' && typeof c.source === 'string' &&
        Array.isArray(c.cards) && c.cards.every((row: unknown) => Array.isArray(row) && row.every(t => typeof t === 'string')))) throw new Error('카드 글자를 확인해 주세요.');
      reply({ ok: true, data: await bulk().run(chat, cards as BulkCards[], uid) }); return;
    }
    if (msg.op === 'rebuild.migration.audit') {
      if (!(await loadStore(uid)).rebuildTrial) throw new Error('시험용 새 코어가 꺼져 있습니다.');
      const room = String(msg.args[0] ?? '');
      if (!room) throw new Error('현재 방을 선택해 주세요.');
      const { auditLegacy } = await import('./host/migration');
      reply({ ok: true, data: await auditLegacy(trial().port, room, await trialSettings(room, uid), uid) });
      return;
    }
    if (msg.op.startsWith('rebuild.settings.')) {
      if (!(await loadStore(uid)).rebuildTrial) throw new Error('시험용 새 코어가 꺼져 있습니다.');
      const repo = settingsRepo(uid), room = String(msg.args[0] ?? '');
      let value: EngineSettings;
      switch (msg.op) {
        case 'rebuild.settings.get': value = ensureRoom(await repo.read(), room); break;
        case 'rebuild.settings.load': value = await repo.loadGuide(room, String(msg.args[1]), msg.args[2] as never); break;
        case 'rebuild.settings.choose':
          if (!['original', 'applied'].includes(String(msg.args[1]))) throw new Error('지침을 선택해 주세요.');
          value = await repo.chooseGuide(room, msg.args[1] as 'original' | 'applied', msg.args[2] as never); break;
        case 'rebuild.settings.set': value = await repo.saveGuide(msg.args[1] as never); break;
        case 'rebuild.settings.delete': value = await repo.deleteGuide(String(msg.args[1])); break;
        case 'rebuild.settings.save':
          parseRules(String(msg.args[2]));
          value = await repo.update(v => { ensureRoom(v, room); v.guides = editGuides(v.guides, room, msg.args[1] as never); v.rules[room] = String(msg.args[2]); return v; }); break;
        default: throw new Error('설정 동작을 확인해 주세요.');
      }
      reply({ ok: true, data: value });
      if (room && msg.op !== 'rebuild.settings.get') void publishGlossary(uid, room);
      return;
    }
    if (msg.op === 'rebuild.cards') {
      const [chat, id, source, cards] = msg.args;
      if (typeof chat !== 'string' || typeof id !== 'string' || typeof source !== 'string' ||
        !Array.isArray(cards) || !cards.every(c => Array.isArray(c) && c.every(t => typeof t === 'string'))) throw new Error('카드 글자를 확인해 주세요.');
      const allowed = async () => {
        const store = await loadStore(uid);
        return store.rebuildTrial === true && store.translateCards === true && !generationActive.has(chat);
      };
      if (!(await allowed())) throw new Error('생성 종료 뒤 카드 번역 설정을 확인해 주세요.');
      const view = await trial().service.runCards(chat, id, source, cards, await trialRequestSettings(chat, id, uid), await trialMode(chat, uid), allowed, uid);
      send({ type: 'rebuild_view', view }, uid); reply({ ok: true, data: view }); return;
    }
    if (['rebuild.cancel', 'rebuild.run', 'rebuild.prepare', 'rebuild.action', 'rebuild.compare', 'rebuild.preview', 'rebuild.edit'].includes(msg.op)) {
      const store = await loadStore(uid);
      if (!store.rebuildTrial) throw new Error('시험용 새 코어가 꺼져 있습니다.');
      const chatId = String(msg.args[0] ?? '');
      if (!chatId) throw new Error('채팅을 선택해 주세요.');
      if (msg.op === 'rebuild.cancel') {
        const view = await trial().service.cancel(chatId, String(msg.args[1]), await trialSettings(chatId, uid), await trialMode(chatId, uid), uid);
        send({ type: 'rebuild_view', view }, uid); reply({ ok: true, data: view }); return;
      }
      if (msg.op === 'rebuild.compare' || msg.op === 'rebuild.preview' || msg.op === 'rebuild.edit') {
        const id = String(msg.args[1] ?? ''), settings = await trialRequestSettings(chatId, String(msg.args[1] ?? ''), uid), mode = await trialMode(chatId, uid);
        const service = trial().service;
        if (msg.op === 'rebuild.compare') reply({ ok: true, data: await service.compare(chatId, id, settings, uid) });
        else if (msg.op === 'rebuild.preview') {
          if (!Array.isArray(msg.args[3]) || !(msg.args[3] as unknown[]).every(v => typeof v === 'string')) throw new Error('문단을 선택해 주세요.');
          const abort = rebuildAbort!;
          try { reply({ ok: true, data: await service.preview(chatId, id, String(msg.args[2]), msg.args[3] as string[], settings, uid, abort.signal) }); }
          finally { emuAborts.delete(msg.id); }
        } else {
          if (!msg.args[3] || typeof msg.args[3] !== 'object' || !Object.values(msg.args[3]).every(v => typeof v === 'string')) throw new Error('번역문을 확인해 주세요.');
          const options = msg.args[4] as { ai?: Record<string, string>; syncSource?: boolean } | undefined;
          if (options?.ai && (typeof options.ai !== 'object' || !Object.values(options.ai).every(v => typeof v === 'string'))) throw new Error('미리보기 번역문을 확인해 주세요.');
          const abort = rebuildAbort!;
          try {
            const view = await service.edit(chatId, id, String(msg.args[2]), msg.args[3] as Record<string, string>, settings, mode, uid, { ai: options?.ai, syncSource: options?.syncSource === true, signal: abort.signal });
            send({ type: 'rebuild_view', view }, uid); reply({ ok: true, data: view });
          } finally { emuAborts.delete(msg.id); }
        }
        return;
      }
      if (msg.op === 'rebuild.prepare') { await prepareTrial(chatId, uid); reply({ ok: true, data: true }); }
      else {
        const settings = await trialRequestSettings(chatId, String(msg.args[1] ?? ''), uid), mode = await trialMode(chatId, uid);
        const action = msg.args[2];
        if (msg.op === 'rebuild.action' && !['primary', 'continue', 'retranslate', 'clear'].includes(String(action))) throw new Error('메시지 동작을 확인해 주세요.');
        const view = msg.op === 'rebuild.action'
          ? await trial().service.action(chatId, String(msg.args[1] ?? ''), action as 'primary' | 'continue' | 'retranslate' | 'clear', settings, mode, uid)
          : await trial().service.run(chatId, String(msg.args[1] ?? ''), settings, mode, undefined, undefined, uid);
        send({ type: 'rebuild_view', view }, uid); reply({ ok: true, data: view });
      }
      return;
    }
    if (msg.op === 'lease') {
      if ((await loadStore(uid)).rebuildTrial) { reply({ ok: true, data: false }); return; }
      const id = String(msg.args[0] ?? '');
      const granted = !!id && !leasedGenerations.has(id);
      if (granted) {
        leasedGenerations.add(id);
        if (leasedGenerations.size > 200) leasedGenerations.delete(leasedGenerations.values().next().value as string);
      }
      reply({ ok: true, data: granted });
      return;
    }
    if (msg.op === 'lv.save') {
      // Our own settings, saved by the original form's one save button (src/host-emu/lv-form.ts). Answers only once they are stored.
      const arg = (msg.args[0] ?? {}) as { chatId?: string | null; settings?: unknown; asDefault?: boolean; connectionId?: string; excludeThinking?: boolean; paraNoExpand?: boolean; rebuildTrial?: boolean; translateCards?: boolean; rebuildTail?: number; rebuildRepairs?: number };
      const chatId = typeof arg.chatId === 'string' && arg.chatId ? arg.chatId : null;
      const store = await loadStore(uid);
      if (store.rebuildTrial || arg.rebuildTrial === true) {
        const enabled = arg.rebuildTrial ?? store.rebuildTrial === true;
        await settingsRepo(uid).update(v => {
          v.enabled = enabled;
          if (enabled) {
            // The submitted form is authoritative, including values equal to the OFF defaults.
            const settings = normalizeSettings(arg.settings, store.defaults, []);
            if (typeof arg.connectionId === 'string') settings.connectionId = arg.connectionId;
            if (chatId) v.lv.chats[chatId] = settings; else v.lv.defaults = settings;
            if (arg.asDefault) {
              v.lv.defaults = { ...settings };
              if (chatId && v.guides.rooms[chatId]) v.guides.rooms[''] = structuredClone(v.guides.rooms[chatId]!);
              if (chatId && v.rules[chatId] !== undefined) v.rules[''] = v.rules[chatId]!;
            }
            v.lv.rebuildTrial = true;
            // An unchanged OFF form must not overwrite the saved ON choice.
            if (typeof arg.paraNoExpand === 'boolean' && (store.rebuildTrial || arg.paraNoExpand !== store.paraNoExpand)) v.lv.paraNoExpand = arg.paraNoExpand;
            if (typeof arg.translateCards === 'boolean') v.lv.translateCards = arg.translateCards;
            if (Number.isSafeInteger(arg.rebuildTail) && arg.rebuildTail! > 0) v.lv.rebuildTail = arg.rebuildTail;
            if (Number.isSafeInteger(arg.rebuildRepairs) && arg.rebuildRepairs! >= 0) v.lv.rebuildRepairs = arg.rebuildRepairs;
          }
          return v;
        });
        if (enabled) ensureContentProcessor();
        else { trialRuntime?.runtime.cancelUser(uid); bulkRuntime?.cancelUser(uid); }
        trialRuntime?.port.reset(uid);
        reply({ ok: true, data: true }); await sendState(uid); return;
      }

      const settings = normalizeSettings(arg.settings, store.defaults, store.userBundles);
      const id = typeof arg.connectionId === 'string' ? arg.connectionId.trim() : settings.connectionId;
      settings.connectionId = id;
      if (chatId) store.chats[chatId] = settings;
      // A chat's 대사 지침 bookkeeping belongs to that chat's own scope of the original: it is not copied into the new-chat defaults.
      if (arg.asDefault && chatId) store.defaults = { ...settings, voiceFrom: '', voiceBackupSaved: false, voiceBackupPrompt: '', voiceBackupEnabled: false };
      else if (!chatId) store.defaults = settings;
      else store.defaults = { ...store.defaults, connectionId: id };
      if (typeof arg.rebuildTrial === 'boolean') store.rebuildTrial = arg.rebuildTrial;
      if (Number.isSafeInteger(arg.rebuildTail) && arg.rebuildTail! > 0) store.rebuildTail = arg.rebuildTail;
      if (Number.isSafeInteger(arg.rebuildRepairs) && arg.rebuildRepairs! >= 0) store.rebuildRepairs = arg.rebuildRepairs;
      if (!store.rebuildTrial) { trialRuntime?.runtime.cancelUser(uid); bulkRuntime?.cancelUser(uid); }
      trialRuntime?.port.reset(uid);
      if (typeof arg.paraNoExpand === 'boolean') store.paraNoExpand = arg.paraNoExpand;
      if (typeof arg.excludeThinking === 'boolean') store.excludeThinking = arg.excludeThinking;
      await saveStore(uid, store);
      reply({ ok: true, data: true });
      await sendState(uid);
      return;
    }
    if (msg.op === 'storage.get') {
      if ((await loadStore(uid)).rebuildTrial) {
        const value = legacyProjection(await settingsRepo(uid).read());
        configBaselines.set(userKey(uid), structuredClone(value));
        reply({ ok: true, data: value }); return;
      }
      await migrateGlossary(uid);
      const value = { ...await readTtConfig(uid, true), lvParaNoExpand: (await loadStore(uid)).paraNoExpand, lvExcludeThinking: (await loadStore(uid)).excludeThinking };
      configBaselines.set(userKey(uid), structuredClone(value) as ReturnType<typeof legacyProjection>);
      reply({ ok: true, data: value });
      return;
    }
    if (msg.op === 'storage.patch') {
      const source = msg.args[1] as import('./host-emu/runtime').FormSaveSource | undefined;
      if (source?.source === 'original-form' && source.switchingOff === true) {
        reply({ ok: true, data: { ...await readTtConfig(uid, true), lvParaNoExpand: (await loadStore(uid)).paraNoExpand, lvExcludeThinking: (await loadStore(uid)).excludeThinking } }); return;
      }
      const patchNew = async () => {
        const value = legacyProjection(await settingsRepo(uid).patchLegacy(msg.args[0], configBaselines.get(userKey(uid))));
        configBaselines.set(userKey(uid), structuredClone(value));
        reply({ ok: true, data: value });
        const open = lastChat.get(userKey(uid)); if (open) void publishGlossary(uid, open);
      };
      if ((await loadStore(uid)).rebuildTrial) { await patchNew(); return; }
      const prev = await readTtConfig(uid, true);
      // A pending legacy read may finish after the engine switch has been saved.
      if ((await loadStore(uid)).rebuildTrial) { await patchNew(); return; }
      const next = { ...prev, ...((msg.args[0] ?? {}) as Record<string, unknown>) };
      // The original saves its whole in-memory config: a bundle edit made since it loaded must not be undone by it.
      const pending = voiceRebases.get(userKey(uid));
      if (pending?.length && next.config && next.config !== prev.config) voiceRebases.set(userKey(uid), applyRebases(next.config as never, pending));
      await spindle.userStorage.setJson(TT_CONFIG_PATH, next, { indent: 2, userId: uid });
      configCache.set(userKey(uid), { at: Date.now(), value: next as TtConfig });
      reply({ ok: true, data: { ...next, lvParaNoExpand: (await loadStore(uid)).paraNoExpand, lvExcludeThinking: (await loadStore(uid)).excludeThinking } });
      // The glossary the memory extension reads is the original's: the chat on screen may just have changed it.
      const open = lastChat.get(userKey(uid));
      if (open) void publishGlossary(uid, open);
      return;
    }
    const bridge = createEmuBridge({
      host: { ...spindle, chat: { ...spindle.chat, updateMessage: (chat: string, id: string, patch: Record<string, unknown>) => legacyUpdate(uid, chat, id, patch) } } as unknown as EmuHost,
      uid,
      metadataPatch: hostCaps(spindle).metadataPatch,
      signalFor: (id) => emuAborts.get(id)?.signal,
      async chatSettings(chatId) {
        const store = await loadStore(uid);
        const settings = settingsFor(store, chatId);
        let connectionId = '';
        try {
          connectionId = (await resolveConnection(spindle as never, uid, effectiveConnectionId(store, chatId) || undefined, hintFor(uid, chatId))).id ?? '';
        } catch {
          // no connection at all: the original then shows its own "번역 연결을 지정해 주세요" message
        }
        return { connectionId, myLanguage: settings.myLanguage, autoTranslate: store.rebuildTrial ? false : settings.autoTranslate, outgoingPrompt: settings.outgoingPrompt, incomingPrompt: settings.incomingPrompt };
      },
      wide: wideReads,
      keptTags: async () => keptTagNames((await readTtConfig(uid)).config?.paragraph?.keepTags, (await loadStore(uid)).excludeThinking),
      projection: (chatId) => projectionFor(uid, chatId),
      async legacy(chatId) {
        const store = await loadStore(uid);
        if (store.rebuildTrial) return null;
        const cfg = (await readTtConfig(uid)).config;
        return { settings: settingsFor(store, chatId), kept: keptTagNames(cfg?.paragraph?.keepTags, store.excludeThinking) };
      },
      onLegacySkipped: (id) => {
        if (!legacySkipped.has(id)) legacySkipped.add(id);
      },
    });
    if (msg.op === 'generateActive') {
      // The original asks before translating a missed reply: never translate a half-written one.
      reply({ ok: true, data: generationActive.has(String(msg.args[0])) });
      return;
    }
    const fn = (bridge as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[msg.op];
    if (typeof fn !== 'function') {
      reply({ ok: false, error: `unknown op ${msg.op}`, status: 404 });
      return;
    }
    const cancellable = msg.op === 'generateRaw' || msg.op === 'translate';
    if (cancellable) emuAborts.set(msg.id, new AbortController());
    try {
      reply({ ok: true, data: await fn(...(cancellable ? [msg.args[0], msg.id] : msg.args)) });
    } finally {
      emuAborts.delete(msg.id);
    }
  } catch (e) {
    reply({ ok: false, error: friendlyError(errorText(e)), status: (e as { status?: number })?.status });
  } finally { if (rebuildAbort) emuAborts.delete(msg.id); }
}

// ---- frontend messages ----

async function handle(msg: ToBackend, uid: Uid): Promise<void> {
  switch (msg.type) {
    case 'hello':
      await sendState(uid);
      return;
    case 'hint': {
      const h = hints.get(userKey(uid)) ?? { chats: new Map<string, string>() };
      h.activeId = typeof msg.activeId === 'string' && msg.activeId ? msg.activeId : undefined;
      if (msg.chatId) {
        if (typeof msg.chatConnectionId === 'string' && msg.chatConnectionId) h.chats.set(msg.chatId, msg.chatConnectionId);
        else h.chats.delete(msg.chatId);
      }
      hints.set(userKey(uid), h);
      if (lastChat.get(userKey(uid)) !== msg.chatId) bulkRuntime?.cancelUser(uid);
      if (msg.chatId) lastChat.set(userKey(uid), msg.chatId);
      if (msg.open && msg.chatId) void publishGlossary(uid, msg.chatId);
      if (msg.chatId && (await loadStore(uid)).rebuildTrial) void prepareTrial(msg.chatId, uid, msg.open === true).catch(() => {});
      return;
    }
    case 'save_connection': {
      // The connection choice is saved the moment it changes: no separate save button.
      const id = typeof msg.connectionId === 'string' ? msg.connectionId.trim() : '';
      const store = await loadStore(uid);
      store.defaults = { ...store.defaults, connectionId: id };
      if (msg.chatId && store.chats[msg.chatId]) store.chats[msg.chatId] = { ...store.chats[msg.chatId]!, connectionId: id };
      await saveStore(uid, store);
      await sendState(uid);
      return;
    }
    case 'save_settings': {
      const store = await loadStore(uid);
      const settings = normalizeSettings(msg.settings, store.defaults, store.userBundles);
      if (msg.chatId) store.chats[msg.chatId] = settings;
      if (msg.asDefault || !msg.chatId) store.defaults = settings;
      await saveStore(uid, store);
      await sendState(uid);
      return;
    }
    case 'save_bundle': {
      const store = structuredClone(await loadStore(uid));
      const oldPrompt = store.userBundles.find((b) => b.id === msg.bundle.id)?.incomingVoicePrompt ?? null;
      const saved = saveBundle(store, msg.bundle);
      const saveNew = async () => {
        await settingsRepo(uid).saveGuide({ id: saved.id, name: saved.name, glossary: saved.glossary,
          context: saved.freeContext, voice: saved.incomingVoicePrompt });
        await sendState(uid);
      };
      if (store.rebuildTrial) { await saveNew(); return; }
      if (oldPrompt !== null && oldPrompt !== saved.incomingVoicePrompt) {
        // The rooms that use the bundle hold its 대사 지침 in the original's own scope (tt-config.json): change it there.
        const prev = await readTtConfig(uid, true);
        if ((await loadStore(uid)).rebuildTrial) { await saveNew(); return; }
        const tt = structuredClone(prev);
        const done = reapplyBundleVoice(store, tt as never, saved, oldPrompt);
        if (done.length) {
          await spindle.userStorage.setJson(TT_CONFIG_PATH, tt, { indent: 2, userId: uid });
          configCache.set(userKey(uid), { at: Date.now(), value: tt });
          voiceRebases.set(userKey(uid), [...(voiceRebases.get(userKey(uid)) ?? []), ...done]);
        }
      }
      await saveStore(uid, store);
      await sendState(uid);
      return;
    }
    case 'delete_bundle': {
      const store = await loadStore(uid);
      deleteBundle(store, msg.id);
      await saveStore(uid, store);
      await sendState(uid);
      return;
    }
    case 'emu':
      await emu(uid, msg);
      return;
    case 'emu_cancel':
      emuAborts.get(msg.id)?.abort();
      return;
    case 'notify':
      if (msg.kind === 'info' || msg.kind === 'warning' || msg.kind === 'error') spindle.toast[msg.kind](String(msg.text).slice(0, 500), { userId: uid });
      return;
  }
}

spindle.onFrontendMessage((payload, userId) => {
  if (!payload || typeof payload !== 'object' || typeof (payload as { type?: unknown }).type !== 'string') return;
  handle(payload as ToBackend, userId).catch((e) => {
    spindle.log.error(`[translator] ${(payload as { type: string }).type}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    spindle.toast.error(errorText(e), { userId });
  });
});



// Trial binding: all work is gated by the saved per-user switch (default false).
let trialRuntime: { port: ReturnType<typeof spindlePort>; service: TranslationHost; runtime: ReturnType<typeof attachRuntime> } | undefined;
async function legacyUpdate(uid: Uid, chat: string, id: string, patch: Record<string, unknown>) {
  // Includes delayed vendor saves and repair-on-read. ON owns only the new namespace.
  if ((await loadStore(uid)).rebuildTrial) throw new Error('새 엔진에서는 옛 번역 기록을 변경하지 않습니다.');
  if (trialRuntime) return trialRuntime.port.writeLegacy(chat, id, patch, uid);
  await spindle.chat.updateMessage(chat, id, patch);
}
function trial() {
  if (trialRuntime) return trialRuntime;
  const port = spindlePort(spindle, {
    tail: async uid => (await loadStore(uid)).rebuildTail ?? 20,
    publication: async (message, uid) => {
      if (!(await loadStore(uid)).rebuildTrial || await peerState() !== 'ok') return message.metadata;
      const projection = await projectionFor(uid, message.chatId);
      return publicationMetadata(message, projection.language, projection.kept, Date.now());
    },
    connection: async (chatId, uid) => ({ id: effectiveConnectionId(await loadStore(uid), chatId), hint: hintFor(uid, chatId) }),
    notify: message => spindle.log.warn(`[translator] ${message}`),
  });
  const service = new TranslationHost(port, view => send({ type: 'rebuild_view', view }, view.userId));
  const runtime = attachRuntime(spindle, service, {
    registerProcessor: false,
    afterGeneration: (event, uid) => {
      pendingCollections.set(generationKey(uid, event.chatId), event.generationId);
      send({ type: 'rebuild_collect', chatId: event.chatId, generationId: event.generationId }, uid);
    },
    prepare: (chat, uid) => port.prepare(chat, uid),
    settings: trialSettings,
    requestSettings: trialRequestSettings,
    enabled: async (_chat, uid) => (await loadStore(uid)).rebuildTrial === true,
    automatic: async (chat, uid) => !stoppedRooms.has(generationKey(uid, chat)) && settingsFor(await loadStore(uid), chat).autoTranslate,
    eligibleEvent: (event, uid) => !stoppedGenerations.has(generationKey(uid, event.generationId)) && !stoppedRooms.has(generationKey(uid, event.chatId)) &&
      (!newestGeneration.has(generationKey(uid, event.chatId)) || newestGeneration.get(generationKey(uid, event.chatId)) === event.generationId),
    mode: trialMode,
    present: view => send({ type: 'rebuild_view', view }, view.userId),
    notify: message => spindle.log.warn(`[translator] ${message}`),
  });
  trialRuntime = { port, service, runtime };
  return trialRuntime;
}
async function trialSettings(chatId: string, uid?: string): Promise<CoreSettings> {
  const value = ensureRoom(await settingsRepo(uid).read(), chatId), own = settingsFor(value.lv, chatId);
  const scope = engineScope(value, chatId);
  const rules = parseRules(value.rules[chatId] ?? value.rules[''] ?? '');
  if (scope.incomingPresetId === 'builtin-korean-style-keep-model-dialogue' && !rules.some(r => r.kind === 'paired-dialogue')) rules.push({ kind: 'paired-dialogue' });
  return { targetLanguage: own.myLanguage, direction: 'incoming', presetId: scope.incomingPresetId || 'builtin-inherit',
    customPresets: value.config.presets as CoreSettings['customPresets'], chatPrompt: own.incomingPrompt, batchChars: own.batchChars || 6000,
    repairAttempts: value.lv.rebuildRepairs ?? 1, rules, guides: roomFields(value.guides, chatId).values,
    prefill: value.config.paragraph.prefill ?? '' };
}

async function trialRequestSettings(chat: string, id: string, uid?: string): Promise<CoreSettings> {
  return requestContext(spindle, await settingsRepo(uid).read(), await trialSettings(chat, uid), chat, uid, id);
}
async function trialMode(_chatId: string, uid?: string): Promise<import('./host/display').DisplayMode> {
  const cfg = (await readTtConfig(uid)).config as Record<string, any> | undefined;
  return cfg?.paragraph?.viewMode === 'both' ? 'together' : 'translation';
}
async function prepareTrial(chatId: string, uid?: string, recover = false) {
  const rows = await trial().port.prepare(chatId, uid), settings = await trialSettings(chatId, uid), mode = await trialMode(chatId, uid);
  for (const row of rows) {
    trial().service.observe(row, uid);
    const view = trial().service.snapshot(chatId, row.id, settings, mode, uid);
    if (view) send({ type: 'rebuild_view', view, reason: 'snapshot' }, uid);
  }
  if (recover && !generationActive.has(chatId) && !stoppedRooms.has(generationKey(uid, chatId))) {
    const own = settingsFor(await loadStore(uid), chatId);
    const latest = rows.findLast(row => !row.isUser);
    if (latest && own.autoTranslate && own.healOffscreen) await trial().runtime.catchUp(chatId, latest.id, latest.content, uid);
  }
}

// The host has no processor disposer. Once enabled, OFF passes content through
// until the worker restarts; a fresh OFF worker never registers a processor.
function ensureContentProcessor() {
  if (processorRegistered) return;
  spindle.registerMessageContentProcessor(async ctx => {
    if (!(await loadStore(ctx.userId)).rebuildTrial) return { content: ctx.content };
    if (ctx.origin !== 'render' || !ctx.messageId) return;
    return trial().runtime.process(ctx);
  });
  processorRegistered = true;
}

let bulkRuntime: BulkTranslation | undefined;
function bulk() {
  return bulkRuntime ??= new BulkTranslation({
    service: trial().service, recent: (chat, uid) => trial().port.recent(chat, uid),
    allowed: async (chat, uid) => (await loadStore(uid)).rebuildTrial === true && !generationActive.has(chat) &&
      (!lastChat.get(userKey(uid)) || lastChat.get(userKey(uid)) === chat),
    settings: trialRequestSettings, mode: trialMode,
    cardsEnabled: async uid => (await loadStore(uid)).translateCards === true,
    progress: (progress, uid, chat) => send({ type: 'rebuild_bulk_progress', chat, progress }, uid),
  });
}

// User-scoped storage resolves the installer when no userId is supplied.
await loadStore(undefined);
