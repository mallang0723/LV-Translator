/** Optional adapter hooks around the pinned scanner and guide validation. OFF still uses its own
 * generation hook, selection dialogs, merge rules and timer unchanged. */
export function connectScanHooks(source: string): string {
  const patches = [
    ['    if (enabled && !voicePrompt.trim()) {',
      '    if (enabled && !voicePrompt.trim() && !form.hasAttribute("data-rebuild-guides-saved")) {'],
    ['  async function collectMaterial(chatId, withMessages = true) {',
      '  async function collectMaterial(chatId, withMessages = true) {\n    const access = marinara.beforeScan?.(chatId); if (access) await access;'],
    ['  function autoCollectTick(chatId) {', '  function autoCollectTick(chatId, allowed = null) {'],
    ['        if (disposed) return;\n        const speech = await scanChat',
      '        if (disposed || (allowed && !(await allowed()))) return;\n        const speech = await scanChat'],
    ['        if (disposed) return;\n        const added = await collectApply',
      '        if (disposed || (allowed && !(await allowed()))) return;\n        const added = await collectApply'],
    ['  const automaticTranslation = createMarinaraAutomaticTranslation({',
      `  marinara.registerCollect?.(async (chatId, allowed) => {
    const refresh = async () => {
      if (!(await allowed())) return false;
      await configWriteQueue;
      const value = await marinara.storage.get();
      if (!(await allowed())) return false;
      storedConfig = normalizeStoredConfig(value?.config);
      return true;
    };
    if (await refresh()) paragraph.autoCollectTick(chatId, refresh);
  });
  const automaticTranslation = createMarinaraAutomaticTranslation({`],
  ];
  for (const [before, after] of patches) {
    if (source.split(before!).length !== 2) throw new Error('스캔 연결 지점을 확인하지 못했습니다.');
    source = source.replace(before!, after!);
  }
  return source;
}
