import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { MessageContentProcessorCtxDTO, SpindleAPI } from 'lumiverse-spindle-types';
import { TranslationHost, type HostPort, type View } from '../../src/host/service';
import { RECORD_KEY, identify, recordsFrom, type Message } from '../../src/host/records';
import { attachRuntime, normalizeMessage, renderProcessor, spindlePort, type RuntimeOptions } from '../../src/host/spindle';
import { DEFAULT_RULES, parseRules } from '../../src/core/rules';
import type { Settings } from '../../src/core/engine';
import type { Request } from '../../src/core/prompt';
const settings: Settings = { targetLanguage: '한국어', repairAttempts: 0 };
const source = '<details class="card"><summary>Overview</summary>\n\n<div data-lumiverse-html-island><span>Visible text.</span></div>\n\n<status>Health: steady</status>\n\n<think>private thought</think>\n\nFinal prose.</details>';
// Keep echoed spans inspectable while supplying target-language text for vendor validation.
const fixtureText = (text: string) => `번역 ${text}${text.length >= 12 ? ' 옮겨진 문장입니다.'.repeat(Math.ceil(text.length / 30)) : ''}`;
const complete = async (request: Request) => ({ text: JSON.stringify(request.units.map(u => ({ id: u.id, text: fixtureText(u.text) }))) });
function fake(content = source) {
  const message: Message = { id: 'message', chatId: 'chat', content, swipes: [content], swipeIndex: 0, swipeDates: [10],
    metadata: { st_translator_tt: { '0': { v: 1, map: { old: '이전 번역' }, edited: { old: 1 }, view: 'both', at: 1 } },
      st_translator: { v: 1, entries: { old: { parts: ['옛 기록'] } }, pub: { text: '공개 계약' } }, unrelated: { keep: true } } };
  const reads: string[] = [], writes: string[] = [];
  const host: HostPort = {
    async readById(chatId, id) { reads.push(`${chatId}/${id}`); return chatId === message.chatId && id === message.id ? structuredClone(message) : null; },
    async writeRecordKey(chatId, id, key, value) {
      expect([chatId, id, key]).toEqual(['chat', 'message', RECORD_KEY]);
      writes.push(key); message.metadata[key] = JSON.parse(JSON.stringify(value));
    }, complete,
  };
  return { message, host, reads, writes, service: new TranslationHost(host) };
}
const tags = (text: string) => text.match(/<[^>]+>/g);

test('응답 하나 번역→저장→호스트 재생성→같은 표시, 옛 키는 바이트 불변', async () => {
  const f = fake(), before = JSON.stringify(f.message.metadata);
  const translated = await f.service.run('chat', 'message', settings);
  expect(translated.assessment.complete).toBe(true);
  const restarted = new TranslationHost(f.host);
  expect(await restarted.read('chat', 'message', settings)).toEqual(translated);
  const { [RECORD_KEY]: _new, ...old } = f.message.metadata;
  expect(JSON.stringify(old)).toBe(before);
  expect(f.reads.every(id => id === 'chat/message')).toBe(true);
  expect(f.writes.every(key => key === RECORD_KEY)).toBe(true);
});
test('정규식 카드·HTML 섬·생각 블록: 구조를 복제하지 않고 같은 위치에 합성한다', async () => {
  const f = fake();
  const translated = await f.service.run('chat', 'message', settings);
  expect(tags(translated.content)).toEqual(tags(source));
  expect(translated.content).toContain('<think>private thought</think>');
  expect(translated.content).toContain(`<status>${fixtureText('Health: steady')}</status>`);
  expect(translated.content).not.toContain('ptx-view');
  const together = await f.service.read('chat', 'message', settings, 'together');
  expect(tags(together.content)).toEqual(tags(source));
  expect(together.content).toContain('Visible text.\n번역 <span>Visible text.</span>');
  expect(together.content.match(/data-lumiverse-html-island/g)).toHaveLength(1);
});
test('긴 고정 자료도 처리기에서 원문 구조를 보존하며 전 단위 완료', async () => {
  const fixture = readFileSync(new URL('../fixtures/rebuild/long-source.txt', import.meta.url), 'utf8');
  const f = fake(fixture);
  const configured = { ...settings, rules: [...DEFAULT_RULES, ...parseRules('<keep>\n<unclosed>\nBEGIN_EXCLUDE ... END_EXCLUDE\npaired-dialogue')] };
  const view = await f.service.run('chat', 'message', configured);
  expect(view.assessment.complete).toBe(true);
  expect(view.assessment.total).toBe(view.assessment.translated + view.assessment.intentional);
  expect(tags(view.content)).toEqual(tags(fixture));
});
test('일부 실패는 N개 문단 미번역과 이어서 번역 입구를 제공하고 재개 시 빠진 것만 요청', async () => {
  const f = fake('One.\n\nTwo.');
  f.host.complete = req => complete({ ...req, units: req.units.slice(0, 1) });
  const partial = await f.service.run('chat', 'message', settings);
  expect(partial.status).toBe('1개 문단 미번역');
  expect(partial.actions).toEqual([{ id: 'continue', label: '이어서 번역' }]);
  const calls: string[] = [];
  f.host.complete = req => { calls.push(...req.units.map(u => u.text)); return complete(req); };
  const done = await f.service.continue('chat', 'message', settings);
  expect(calls).toEqual(['Two.']);
  expect(done.status).toBe('번역 완료');
  expect(done.actions).toEqual([]);
});
test('스와이프 이동·앞 슬롯 삭제 뒤에도 원문과 날짜가 같은 기록만 읽는다', async () => {
  const f = fake('First.');
  f.message.swipes = ['First.', 'Second.', 'Third.']; f.message.swipeDates = [10, 20, 30];
  await f.service.run('chat', 'message', settings);
  f.message.swipes = ['Third.', 'First.', 'Second.']; f.message.swipeDates = [30, 10, 20]; f.message.swipeIndex = 1;
  expect((await f.service.read('chat', 'message', settings)).assessment.complete).toBe(true);
  f.message.swipes.splice(0, 1); f.message.swipeDates.splice(0, 1); f.message.swipeIndex = 0;
  expect((await f.service.read('chat', 'message', settings)).content).toBe('번역 First.');
  f.message.swipeIndex = 1; f.message.content = 'Second.';
  const untouched = await f.service.read('chat', 'message', settings);
  expect(untouched.status).toBe('');
  expect(untouched.attempted).toBe(false);
  expect(untouched.assessment.complete).toBe(false);
  expect(untouched.content).toBe('Second.');
});
test('날짜가 없는 동일 원문 스와이프는 안전하게 기록을 공유한다', async () => {
  const f = fake('Same.');
  f.message.swipeDates = undefined;
  await f.service.run('chat', 'message', settings);
  f.message.swipes = ['Same.', 'Same.'];
  expect(identify(f.message)).not.toBeNull();
  expect((await f.service.read('chat', 'message', settings)).assessment.complete).toBe(true);
  expect((await f.service.run('chat', 'message', settings)).assessment.complete).toBe(true);
});
test('동일 문장도 고유 날짜가 다르면 다른 스와이프 기록으로 유지한다', async () => {
  const f = fake('Same.');
  f.message.swipes = ['Same.', 'Same.']; f.message.swipeDates = [10, 20];
  await f.service.run('chat', 'message', settings);
  f.message.swipeIndex = 1;
  expect((await f.service.read('chat', 'message', settings)).assessment.complete).toBe(false);
});
test('모델 대기 중 스와이프 삭제·본문 수정은 새 원문에 결과를 저장하지 않는다', async () => {
  const f = fake('Old.');
  f.host.complete = async req => {
    f.message.swipes = ['New.']; f.message.swipeDates = [20]; f.message.content = 'New.';
    f.service.observe(f.message);
    return complete(req);
  };
  await expect(f.service.run('chat', 'message', settings)).rejects.toThrow('바뀌어');
  const view = await f.service.read('chat', 'message', settings);
  expect(view.content).toBe('New.');
  expect(view.assessment.complete).toBe(false);
});
test('모델 대기 중 이동은 번호가 아닌 원문·날짜에 결과를 저장한다', async () => {
  const f = fake('Old.');
  f.message.swipes = ['Old.', 'Other.']; f.message.swipeDates = [10, 20];
  f.host.complete = async req => {
    f.message.swipes = ['Other.', 'Old.']; f.message.swipeDates = [20, 10]; f.message.swipeIndex = 1;
    return complete(req);
  };
  expect((await f.service.run('chat', 'message', settings)).content).toBe('번역 Old.');
});
test('동시 요청은 직렬화하며 성공 기록을 다시 번역하지 않는다', async () => {
  const f = fake('One.'); let count = 0;
  f.host.complete = async req => { count++; await Promise.resolve(); return complete(req); };
  const views = await Promise.all([f.service.run('chat', 'message', settings), f.service.run('chat', 'message', settings)]);
  expect(views[0]).toEqual(views[1]); expect(count).toBe(1);
});
test('알 수 없는 기록 형식은 덮어쓰지 않고 실패한다', async () => {
  const f = fake(); f.message.metadata[RECORD_KEY] = { version: 9, entries: [] };
  expect(() => recordsFrom(f.message)).toThrow();
  await expect(f.service.run('chat', 'message', settings)).rejects.toThrow();
  expect(f.writes).toHaveLength(0);
});
function runtimeOptions(present: View[] = [], notices: string[] = []): RuntimeOptions {
  return { settings: async () => settings, enabled: async () => true, mode: () => 'translation', present: view => present.push(view), notify: text => notices.push(text) };
}
const ctx = (origin: MessageContentProcessorCtxDTO['origin'], content = source): MessageContentProcessorCtxDTO => ({ origin, content, chatId: 'chat', messageId: 'message', isUser: false, userId: '' });
test('저장 처리기 경로에는 표시를 쓰지 않고 render 경로에서만 합성한다', async () => {
  const f = fake(); await f.service.run('chat', 'message', settings, 'translation', undefined, undefined, '');
  const present: View[] = [], notices: string[] = [], processor = renderProcessor(f.service, runtimeOptions(present, notices));
  const reads = f.reads.length;
  for (const origin of ['create', 'update', 'swipe_add', 'swipe_update'] as const) expect(await processor(ctx(origin))).toBeUndefined();
  expect(f.reads).toHaveLength(reads);
  expect((await processor(ctx('render')))?.content).toContain('번역 <span>Visible text.</span>');
  expect(present).toHaveLength(1);
  expect((await processor(ctx('render', 'A preceding processor changed this.')))?.content).toBe('A preceding processor changed this.');
  expect(present.at(-1)?.assessment.complete).toBe(false);
  expect(present.at(-1)?.status).toContain('표시 안 됨');
  expect(notices).toHaveLength(0);
});
test('생성 완료 이벤트는 id 하나만 읽고 Stop·에러·quiet·cleanup을 처리한다', async () => {
  const f = fake('One.'), views: View[] = [], notices: string[] = [];
  const handlers = new Map<string, (payload: any) => void>();
  let processor: ReturnType<typeof renderProcessor> | undefined;
  const api = { on: (event: string, handler: (payload: any) => void) => { handlers.set(event, handler); return () => { handlers.delete(event); }; },
    registerMessageContentProcessor: (fn: any) => { processor = fn; } } as Pick<SpindleAPI, 'on' | 'registerMessageContentProcessor'>;
  const dispose = attachRuntime(api, f.service, runtimeOptions(views, notices));
  const event = { generationId: 'generation', chatId: 'chat', messageId: 'message' };
  handlers.get('GENERATION_ENDED')!({ ...event, error: 'private-provider-value' });
  handlers.get('GENERATION_ENDED')!({ ...event, generationType: 'quiet' });
  expect(f.reads).toHaveLength(0);
  handlers.get('GENERATION_ENDED')!(event);
  handlers.get('GENERATION_ENDED')!(event);
  for (let i = 0; i < 30 && !views.length; i++) await new Promise(resolve => setTimeout(resolve, 0));
  expect(views).toHaveLength(1);
  expect(views[0]!.assessment.complete).toBe(true);
  const reads = f.reads.length;
  handlers.get('GENERATION_ENDED')!(event);
  await Promise.resolve();
  expect(f.reads.length).toBe(reads);
  dispose();
  expect(handlers.size).toBe(0);
  expect(await processor!(ctx('render', 'One.'))).toBeUndefined();
  expect(notices).toEqual([]);
});
test('생성 처리 도중 Stop은 모델 signal로 전달되고 완료 표시를 만들지 않는다', async () => {
  const f = fake('One.'), views: View[] = [];
  const handlers = new Map<string, (payload: any) => void>();
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  f.host.complete = async (_req, signal) => { start(); await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true })); return { text: '[]', aborted: true }; };
  const api = { on: (event: string, handler: (payload: any) => void) => { handlers.set(event, handler); return () => {}; }, registerMessageContentProcessor: () => {} } as Pick<SpindleAPI, 'on' | 'registerMessageContentProcessor'>;
  const dispose = attachRuntime(api, f.service, runtimeOptions(views));
  handlers.get('GENERATION_ENDED')!({ generationId: 'g', chatId: 'chat', messageId: 'message' });
  await started;
  handlers.get('GENERATION_STOPPED')!({ generationId: 'g', chatId: 'chat' });
  for (let i = 0; i < 30 && !views.length; i++) await new Promise(resolve => setTimeout(resolve, 0));
  expect(views[0]!.assessment.complete).toBe(false);
  dispose();
});
test('연결 선택·폴백은 한 경로, 알 수 없는 버전에서도 시도하고 비밀은 전달하지 않는다', async () => {
  const requests: any[] = [], writes: any[] = [], notices: string[] = [];
  const f = fake();
  const api = {
    host: { lumiverseVersion: 'unknown', capabilities: { 'chat-metadata-patch-v1': 1 } },
    connections: { list: async () => [{ id: 'default', is_default: true }, { id: 'paragraph' }] },
    generate: { quiet: async (req: unknown) => { requests.push(req); return { content: '[]' }; } },
    chat: { updateMessage: async (...args: unknown[]) => { writes.push(args); } },
  } as unknown as Pick<SpindleAPI, 'chat' | 'generate' | 'connections' | 'host'>;
  const options = { readById: f.host.readById, notify: (text: string) => notices.push(text), connectionId: 'deleted', paragraphConnectionId: 'paragraph' };
  const port = spindlePort(api, options);
  await port.complete({ messages: [], units: [] });
  expect(requests[0].connection_id).toBe('paragraph');
  await spindlePort(api, { ...options, paragraphConnectionId: undefined }).complete({ messages: [], units: [] });
  expect(requests[1].connection_id).toBe('default');
  expect(notices).toHaveLength(3);
  expect(notices[0]).toContain('호스트 버전');
  await port.readById('chat', 'message');
  await port.writeRecordKey('chat', 'message', RECORD_KEY, { version: 1, entries: [] });
  expect(writes[0][2].metadata[RECORD_KEY]).toEqual({ version: 1, entries: [] });
  expect(writes[0][2].metadata.unrelated).toEqual({ keep: true });
  api.generate.quiet = async () => { throw new Error('credential-fixture-value'); };
  await expect(port.complete({ messages: [], units: [] })).rejects.toThrow('번역 요청에 실패');
  expect(JSON.stringify(notices)).not.toContain('credential-fixture-value');
});
test('단건 저장 기능이 없으면 알려주고 주입된 안전한 저장 연결을 시도한다', async () => {
  const f = fake(), notices: string[] = [];
  const api = { host: { lumiverseVersion: '9.9.9', capabilities: {} } } as Pick<SpindleAPI, 'chat' | 'generate' | 'connections' | 'host'>;
  const options = { readById: f.host.readById, notify: (text: string) => notices.push(text) };
  const unsupported = spindlePort(api, options);
  await expect(unsupported.writeRecordKey('chat', 'message', RECORD_KEY, { version: 1, entries: [] })).rejects.toThrow('메시지');
  const bound = spindlePort(api, { ...options, writeRecordKey: f.host.writeRecordKey });
  await bound.writeRecordKey('chat', 'message', RECORD_KEY, { version: 1, entries: [] });
  expect(notices).toHaveLength(0);
  expect(f.writes).toHaveLength(1);
});
test('정규화는 normalized metadata와 이벤트 spindle_metadata를 읽되 변경하지 않는다', () => {
  const raw = { id: 'm', chat_id: 'c', content: 'Text.', swipe_id: 0, swipes: ['Text.'], extra: { spindle_metadata: { old: 'untouched' } } };
  expect(normalizeMessage(raw, 'c')?.metadata).toEqual({ old: 'untouched' });
  expect(normalizeMessage(raw, 'other')).toBeNull();
});

test('가짜 호스트의 처리기→정규식 카드→HTML 섬 경로에서 한 본문만 렌더된다', async () => {
  const f = fake(); await f.service.run('chat', 'message', settings, 'translation', undefined, undefined, '');
  const processor = renderProcessor(f.service, runtimeOptions());
  const result = await processor(ctx('render'));
  let cards = 0;
  const rendered = result!.content!.replace(/<status>([\s\S]*?)<\/status>/g, (_, body: string) => {
    cards++; return `<section class="regex-card">${body}</section>`;
  });
  expect(cards).toBe(1);
  expect(rendered.match(/<details\b/g)).toHaveLength(1);
  expect(rendered.match(/data-lumiverse-html-island/g)).toHaveLength(1);
  expect(rendered).toContain(`<section class="regex-card">${fixtureText('Health: steady')}</section>`);
  expect(rendered).toContain('<think>private thought</think>');
});
test('늦은 생성 완료가 다른 원문을 자동 번역하지 않는다', async () => {
  const f = fake('New swipe.');
  let requests = 0;
  f.host.complete = async req => { requests++; return complete(req); };
  await expect(f.service.run('chat', 'message', settings, 'translation', undefined, 'Old swipe.')).rejects.toThrow('바뀌어');
  expect(requests).toBe(0);
  expect(f.writes).toHaveLength(0);
});
