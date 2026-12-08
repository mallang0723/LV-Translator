import type { EmuHost } from './backend-ops';

/** The preserved scanner intentionally swallows failed card/lore reads. Probe its
 * sources on ON only so a permission refusal cannot turn into an empty-material message. */
export async function checkScanAccess(host: EmuHost, chatId: string, uid?: string) {
  const read = async <T>(permission: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); }
    catch (error) {
      const e = error as { code?: string; message?: string };
      if (/permission[_ ]denied/i.test(`${e?.code ?? ''} ${e?.message ?? error}`))
        throw new Error(`확장 권한: ${permission} 권한이 꺼져 있어 읽을 수 없습니다.`);
      return null; // Keep the original handling for missing/deleted data and other errors.
    }
  };
  const chat = await read('채팅', () => host.chats.get(chatId, uid));
  const meta = chat?.metadata ?? {};
  const ids = (meta.group === true || meta.group === 1) && Array.isArray(meta.character_ids)
    ? meta.character_ids.filter((id): id is string => typeof id === 'string') : chat?.character_id ? [chat.character_id] : [];
  for (const id of new Set(ids)) await read('캐릭터', () => host.characters.get(id, uid));
  if (typeof meta.persona_id === 'string' && meta.persona_id) await read('페르소나', () => host.personas.get(meta.persona_id as string, uid));
  else if (host.personas.getActive) await read('페르소나', () => host.personas.getActive!(uid));
  await read('월드북', () => host.world_books.list({ limit: 200, userId: uid }));
}
