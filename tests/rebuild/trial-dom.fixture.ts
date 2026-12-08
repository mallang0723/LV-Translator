import { startDomBridge } from '../../src/host-emu/dom-bridge';
let enabled = false;
let status = '';
const bridge = startDomBridge(document, { trial: {
  enabled: () => enabled,
  status: () => status,
  run: async () => { status = '1개 문단 미번역 · 이어서 번역'; return status; },
} });
Object.assign(window, { setTrial: (value:boolean) => { enabled=value;bridge.scan(); }, stopTrial: () => bridge.destroy() });
