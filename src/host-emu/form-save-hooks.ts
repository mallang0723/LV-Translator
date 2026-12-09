/** Carry the submitting form's origin through the original's asynchronous write
 * queue. No next-patch flag: validation can return without enqueueing anything.
 * Only the executable copy is adapted; pinned vendor bytes stay unchanged. */
export function connectFormSaveHooks(source: string): string {
  // Some emulator tests run small standalone scripts without the settings form.
  if (!source.includes('form.addEventListener("submit"')) return source;
  const patches = [
    ['  function queueConfigWrite(buildNextConfig, refreshForms) {',
      '  function queueConfigWrite(buildNextConfig, refreshForms, saveSource) {'],
    ['      const saved = await marinara.storage.patch({ config: normalized });',
      '      const saved = await marinara.storage.patch({ config: normalized }, saveSource);'],
    ['  async function saveConfig(nextConfig) {',
      '  async function saveConfig(nextConfig, saveSource) {'],
    ['      return next;\n    }, true);\n  }\n\n  function setStatus',
      '      return next;\n    }, true, saveSource);\n  }\n\n  function setStatus'],
    ['        await saveConfig(next);',
      '        await saveConfig(next, { source: "original-form", switchingOff: form.hasAttribute("data-lv-switching-off") });'],
  ];
  for (const [before, after] of patches) {
    if (source.split(before!).length !== 2) throw new Error('설정 저장 연결 지점을 확인하지 못했습니다.');
    source = source.replace(before!, after!);
  }
  return source;
}
