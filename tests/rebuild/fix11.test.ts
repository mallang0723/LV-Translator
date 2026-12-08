import { expect, test } from 'bun:test';
import { withHost, makeMessage, settle } from '../helpers/fake-host';

test('fix11 생성 완료: 번역 종료 뒤 수집 1회, 중복·중지·quiet·impersonate 제외', async () => {
  await withHost({ caps: { 'chat-lean-messages-v1': 1 }, store: { rebuildTrial: true, rebuildRepairs: 0, defaults: { autoTranslate: true } } }, async h => {
    h.messages.push(makeMessage('m', 'Hello.'));
    let release!: () => void;
    h.setComplete(async () => { await new Promise<void>(r => { release = r; }); return { content: '안녕.', finish_reason: 'stop' }; });
    h.event('GENERATION_STARTED', { chatId: 'chat', generationId: 'g' });
    await h.emit({ generationId: 'g', messageId: 'm', content: 'Hello.' });
    expect(h.sent.filter(m => m.type === 'rebuild_collect')).toHaveLength(0);
    expect(h.calls).toHaveLength(1);
    release(); await settle(); await settle();
    expect(h.sent.filter(m => m.type === 'rebuild_collect')).toHaveLength(1);
    await h.emit({ generationId: 'g', messageId: 'm', content: 'Hello.' });
    for (const generationType of ['quiet', 'impersonate']) await h.emit({ generationId: generationType, generationType, messageId: 'm', content: 'Hello.' });
    h.event('GENERATION_STARTED', { chatId: 'chat', generationId: 'stopped' });
    h.event('GENERATION_STOPPED', { chatId: 'chat', generationId: 'stopped' });
    await h.emit({ generationId: 'stopped', messageId: 'm', content: 'Hello.' });
    expect(h.sent.filter(m => m.type === 'rebuild_collect')).toHaveLength(1);
    expect(h.calls).toHaveLength(1);
  });
});

for (const autoTranslate of [false, true]) test(`fix11 자동 번역 ${autoTranslate}: 오류 종료·잘못된 유형은 수집 0`, async () => {
  await withHost({ caps: { 'chat-lean-messages-v1': 1 }, store: { rebuildTrial: true, defaults: { autoTranslate } } }, async h => {
    h.messages.push(makeMessage('m', 'Hello.'));
    for (const payload of [{ error: '생성 실패' }, { generationType: 'quiet' }, { generationType: 'impersonate' }, { messageId: undefined }])
      await h.emit({ messageId: 'm', content: 'Hello.', ...payload });
    if (!autoTranslate) await h.emit({ generationId: 'normal', messageId: 'm', content: 'Hello.' });
    expect(h.sent.filter(m => m.type === 'rebuild_collect')).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });
});

test('fix11 번역 진행 중 중지 후 늦은 완료는 수집 0', async () => {
  await withHost({ caps: { 'chat-lean-messages-v1': 1 }, store: { rebuildTrial: true, rebuildRepairs: 0, defaults: { autoTranslate: true } } }, async h => {
    h.messages.push(makeMessage('m', 'Hello.'));
    let release!: () => void;
    h.setComplete(async () => { await new Promise<void>(r => { release = r; }); return { content: '안녕.', finish_reason: 'stop' }; });
    await h.emit({ messageId: 'm', content: 'Hello.' });
    h.event('GENERATION_STOPPED', { chatId: 'chat', generationId: 'generation' });
    const writes = h.updates.length;
    release(); await settle(); await settle();
    expect(h.sent.filter(m => m.type === 'rebuild_collect')).toHaveLength(0);
    expect(h.updates).toHaveLength(writes);
  });
});
