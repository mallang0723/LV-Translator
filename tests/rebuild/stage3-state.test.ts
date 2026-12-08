import { test, expect } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';
import { createRenderWatch } from '../../src/host/render-watch';
import { MessageCache } from '../../src/host-emu/message-cache';
import { startDomBridge } from '../../src/host-emu/dom-bridge';
import { fixture } from './fix4-dom.fixture';

const complete = async (req: any) => ({ content: JSON.stringify(JSON.parse(req.messages[1].content).units.map((u: any) => ({ id: u.id, text: '실제 표시된 한국어 번역문입니다.' }))), finish_reason: 'stop' });
const rpc = (op: string, id = op) => ({ type: 'emu' as const, id, op, args: ['chat', 'm'] });

test('3-1 콜드 열기: 프런트 구독 전 실제 render 결과를 prepare에서 복구', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    h.messages.push(makeMessage('m', 'This is a complete source paragraph.')); h.setComplete(complete);
    await h.send(rpc('rebuild.run'));
    expect((await h.render(h.messages[0]!))?.content).toBe('실제 표시된 한국어 번역문입니다.');
    const watch = createRenderWatch({ changed() {}, invalidate() { throw new Error('방 열기 무효화 금지'); } });
    const start = h.sent.length;
    await h.send(rpc('rebuild.prepare'));
    for (const msg of h.sent.slice(start)) if (msg.type === 'rebuild_view') watch.receive(msg.view, msg.reason);
    expect(watch.label('chat', 'm')).toBe('번역 완료 (시험용)');
    watch.clear();
  });
});

test('3-1 실제 render가 없으면 snapshot만으로 완료하지 않음', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    h.messages.push(makeMessage('m', 'This is a complete source paragraph.')); h.setComplete(complete);
    await h.send(rpc('rebuild.run'));
    const watch = createRenderWatch({ changed() {} }); const start = h.sent.length;
    await h.send(rpc('rebuild.prepare'));
    for (const msg of h.sent.slice(start)) if (msg.type === 'rebuild_view') watch.receive(msg.view, msg.reason);
    expect(watch.label('chat', 'm')).toBe('번역 기록 있음 · 표시 확인 대기'); watch.clear();
  });
});

test('3-1 자동 번역 요청·중간 render 동안 번역 중 표시', async () => {
  await withHost({ store: { rebuildTrial: true, defaults: { autoTranslate: true } } }, async h => {
    h.messages.push(makeMessage('m', 'This is a complete source paragraph.'));
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    h.setComplete(async req => { await gate; return complete(req); });
    const watch = createRenderWatch({ changed() {} });
    const send = h.api.sendToFrontend;
    h.api.sendToFrontend = (msg: any, uid: string) => { send(msg, uid); if (msg.type === 'rebuild_view') watch.receive(msg.view, msg.reason); };
    try {
      await h.emit({ messageId: 'm', content: h.messages[0]!.content });
      expect(watch.label('chat', 'm')).toBe('번역 중…');
      await h.render(h.messages[0]!);
      expect(watch.label('chat', 'm')).toBe('번역 중…');
    } finally { release(); await settle(); watch.clear(); }
  });
});

test('3-1 미시도 메시지는 경고 없이 단추만 표시', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    h.messages.push(makeMessage('m', 'This has never been translated.'));
    const watch = createRenderWatch({ changed() {} });
    await h.send(rpc('rebuild.prepare')); await h.render(h.messages[0]!);
    for (const msg of h.sent) if (msg.type === 'rebuild_view') watch.receive(msg.view, msg.reason);
    expect(watch.label('chat', 'm')).toBe(''); expect(h.calls).toHaveLength(0); watch.clear();
  });
});

test('3-1 역할 미확인·내 메시지에는 AI 단추 없음, 확인된 응답만 한 벌', () => {
  const f = fixture(true); const cache = new MessageCache();
  const bridge = startDomBridge(f.doc as any, { trial: { enabled: () => true,
    eligible: id => cache.isAssistant('chat', id), status: () => '', run: async () => '' } });
  try {
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
    cache.seed('chat', [{ id: 'm', chatId: 'chat', content: 'Text', role: 'user' }]); bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
    cache.seed('chat', [{ id: 'm', chatId: 'chat', content: 'Text', role: 'assistant' }]); bridge.scan(); bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(1);
    cache.seed('chat', [{ id: 'm', chatId: 'chat', content: 'Text', role: 'user' }]); bridge.scan();
    expect(f.doc.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
  } finally { bridge.destroy(); f.restore(); }
});

test('3-2 원문 전환은 이전 완료 render에 가려지지 않음', async () => {
  await withHost({ store: { rebuildTrial: true } }, async h => {
    h.messages.push(makeMessage('m', 'This is a complete source paragraph.')); h.setComplete(complete);
    const watch = createRenderWatch({ changed() {} }); const send = h.api.sendToFrontend;
    h.api.sendToFrontend = (msg: any, uid: string) => { send(msg, uid); if (msg.type === 'rebuild_view') watch.receive(msg.view, msg.reason); };
    await h.send(rpc('rebuild.run')); await h.render(h.messages[0]!);
    await h.send({ type: 'emu', id: 'original', op: 'rebuild.action', args: ['chat', 'm', 'primary'] });
    expect(watch.view('chat', 'm')?.original).toBe(true);
    expect(watch.label('chat', 'm')).not.toContain('완료'); watch.clear();
  });
});
