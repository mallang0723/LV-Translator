import { test, expect } from 'bun:test';
test('시험용 단추 하나, 기존 숨김 해제, OFF에서 옛 단추·본문 앵커 복귀',async()=>{
 const {JSDOM}=await import(process.env.DOM_MODULE||'jsdom');
 const result=await Bun.build({entrypoints:['tests/rebuild/trial-dom.fixture.ts'],target:'browser'});
 expect(result.success).toBe(true);
 const dom=new JSDOM('<body><div data-message-id="m"><div><div data-component="MessageContent">Original body.</div><span data-spindle-mount="message_footer"></span></div><div data-component="BubbleActions"><button>a</button><button>b</button><button>c</button></div></div>',{url:'http://local.invalid/chat/chat',runScripts:'outside-only'});
 const w=dom.window;
 try{
  w.eval(await result.outputs[0]!.text());
  const body=w.document.querySelector('[data-component="MessageContent"]');
  expect(w.document.querySelectorAll('[data-ptx-host-button]')).toHaveLength(1);
  expect(w.document.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
  body.setAttribute('data-ptx-hidden','');w.setTrial(true);
  expect(body.hasAttribute('data-ptx-hidden')).toBe(false);
  expect(w.document.querySelectorAll('[data-ptx-host-button]')).toHaveLength(0);
  expect(w.document.querySelectorAll('[data-rebuild-translate]')).toHaveLength(1);
  w.document.querySelector('[data-rebuild-translate]').click();await Promise.resolve();
  expect(w.document.querySelector('[data-rebuild-translate]').textContent).toContain('이어서 번역');
  expect(body.textContent).toBe('Original body.');
  expect(w.document.querySelectorAll('.ptx-view')).toHaveLength(0);
  w.setTrial(false);expect(w.document.querySelectorAll('[data-rebuild-translate]')).toHaveLength(0);
  expect(w.document.querySelectorAll('[data-ptx-host-button]')).toHaveLength(1);
  expect(body.classList.contains('mari-message-content')).toBe(true);
 }finally{w.stopTrial?.();w.close();}
});
