import { startOriginal } from '../../../src/host-emu/boot';
import { openRebuildCompare } from '../../../src/host-emu/rebuild-compare';

Object.assign(window, {
  openRebuildCompare,
  startCompareHost() {
    return startOriginal({
      activeChatId: () => null,
      bridge: {} as any,
      storage: { get: async () => ({ config: {} }), patch: async () => ({}) },
      trial: { enabled: () => true, run: async () => '', status: () => '' },
      addStyle(css) {
        const style = document.createElement('style');
        style.dataset.compareShim = '';
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      },
    });
  },
});
