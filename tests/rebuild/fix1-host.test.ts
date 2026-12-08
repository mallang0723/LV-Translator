import { test, expect } from 'bun:test';
import { spindlePort, renderProcessor, attachRuntime } from '../../src/host/spindle';
import { TranslationHost } from '../../src/host/service';
import { RECORD_KEY } from '../../src/host/records';
const settings={targetLanguage:'한국어'};
function fake() {
 const reads:any[]=[],writes:any[]=[],calls:any[]=[],notices:string[]=[];
 const row={id:'m',content:'Hello there.',swipes:['Hello there.'],swipe_id:0,metadata:{old:{unchanged:true}}};
 const api:any={host:{lumiverseVersion:'0.6.59',capabilities:{}},chat:{getMessages:async(...a:any[])=>{reads.push(a);return [structuredClone(row)];},updateMessage:async(...a:any[])=>{writes.push(a);row.metadata=a[2].metadata;}},connections:{list:async(uid:string)=>{calls.push(['connections',uid]);return [{id:'c',is_default:true}];}},generate:{quiet:async(req:any)=>{calls.push(req);const units=JSON.parse(req.messages[1].content).units;return {content:JSON.stringify(units.map((u:any)=>({id:u.id,text:'안녕하세요.'}))) };}}};
 return {api,row,reads,writes,calls,notices};
}
test('F11 F12 F16 실제 tail 읽기·metadata 병합·quiet, 렌더/진행 중 재조회 없음',async()=>{
 const f=fake(); const port=spindlePort(f.api,{tail:20,notify:(s:string)=>f.notices.push(s)} as any); const service=new TranslationHost(port);
 await service.run('chat','m',settings,'translation',undefined,undefined,'user-b');
 expect(f.reads).toEqual([['chat',{tail:20}]]);
 expect(f.writes.at(-1)[2].metadata.old).toEqual({unchanged:true});
 expect(f.writes.at(-1)[2].metadata[RECORD_KEY]).toBeDefined();
 const req=f.calls.find(x=>x.type==='quiet'); expect(req.userId).toBe('user-b'); expect(req.parameters).toEqual({temperature:0.3});
 const options:any={settings:async()=>settings,enabled:async()=>true,mode:()=> 'translation',present:()=>{},notify:()=>{}};
 const process=renderProcessor(service,options);
 await process({origin:'render',chatId:'chat',messageId:'m',content:'Hello there.',isUser:false,userId:'user-b'});
 expect(f.reads).toHaveLength(1);
});
test('F13 이벤트 사용자별 작업·설정·모델 호출 분리',async()=>{
 const f=fake(), handlers=new Map<string,Function>(), users:string[]=[], views:any[]=[];
 f.api.on=(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);}; f.api.registerMessageContentProcessor=()=>{};
 const service=new TranslationHost(spindlePort(f.api,{tail:20,notify:()=>{}} as any));
 const dispose=attachRuntime(f.api,service,{settings:async(_c:string,uid:string)=>{users.push(uid);return settings;},enabled:async()=>true,mode:()=> 'translation',present:(v:any)=>views.push(v),notify:()=>{}} as any);
 handlers.get('GENERATION_ENDED')!({generationId:'g',chatId:'chat',messageId:'m',content:'Hello there.'},'user-b');
 for(let i=0;i<30&&!views.length;i++) await new Promise(r=>setTimeout(r,0));
 expect(users).toContain('user-b');expect(f.calls.find(x=>x.type==='quiet')?.userId).toBe('user-b');dispose();
});
test('F18 대체: render 불일치는 서버 알림 대신 메시지별 표시 누락 상태',async()=>{
 const f=fake();const service=new TranslationHost(spindlePort(f.api,{tail:20,notify:()=>{}} as any));const notices:string[]=[],views:any[]=[];
 const process=renderProcessor(service,{settings:async()=>settings,enabled:async()=>true,mode:()=> 'translation',present:v=>views.push(v),notify:s=>notices.push(s)});
 const ctx:any={origin:'render',chatId:'chat',messageId:'m',content:'Different.',isUser:false};
 await process(ctx);expect(notices).toHaveLength(0);
 await service.run('chat','m',settings);await process(ctx);await process(ctx);expect(notices).toHaveLength(0);
 expect(views).toHaveLength(2);
 expect(views.every(v=>v.status==='1개 문단 표시 안 됨' && !v.assessment.complete && v.actions.length===1)).toBe(true);
});
test('기본 꺼짐: 생성·렌더는 읽기/저장/모델 호출 없이 통과',async()=>{
 const f=fake(),handlers=new Map<string,Function>();let process:Function=()=>{};
 f.api.on=(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);};f.api.registerMessageContentProcessor=(fn:Function)=>{process=fn;};
 const service=new TranslationHost(spindlePort(f.api,{notify:()=>{}}));
 const dispose=attachRuntime(f.api,service,{settings:async()=>settings,enabled:async()=>false,mode:()=> 'translation',present:()=>{},notify:()=>{}});
 handlers.get('GENERATION_ENDED')!({generationId:'g',chatId:'chat',messageId:'m'});
 await process({origin:'render',chatId:'chat',messageId:'m',content:'Hello there.',isUser:false});await Promise.resolve();
 expect(f.reads).toEqual([]);expect(f.writes).toEqual([]);expect(f.calls).toEqual([]);dispose();
});
test('F20 생성 중복 기억은 오래된 id부터 버린다',async()=>{
 const f=fake(),handlers=new Map<string,Function>();let checked=0;
 f.api.on=(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);};f.api.registerMessageContentProcessor=()=>{};
 const service=new TranslationHost(spindlePort(f.api,{notify:()=>{}}));
 const runtime=attachRuntime(f.api,service,{settings:async()=>settings,enabled:async()=>{checked++;return false;},mode:()=> 'translation',present:()=>{},notify:()=>{},handledLimit:2});
 for(const generationId of ['a','b','b','c','a']) await runtime.ended({generationId,chatId:'chat',messageId:'m'} as any);
 expect(checked).toBe(4);runtime();
});
test('F17 스와이프 삭제 이벤트에서 남지 않은 기록 정리',async()=>{
 const f=fake(),handlers=new Map<string,Function>();
 f.api.on=(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);};f.api.registerMessageContentProcessor=()=>{};
 const service=new TranslationHost(spindlePort(f.api,{notify:()=>{}}));
 const runtime=attachRuntime(f.api,service,{settings:async()=>settings,enabled:async()=>true,mode:()=> 'translation',present:()=>{},notify:()=>{}});
 await service.run('chat','m',settings);
 const updated={...f.row,content:'Another source.',swipes:['Another source.']};
 handlers.get('MESSAGE_SWIPED')!({chatId:'chat',messageId:'m',action:'deleted',message:updated});
 for(let i=0;i<15 && f.writes.at(-1)[2].metadata[RECORD_KEY].entries.length;i++)await new Promise(r=>setTimeout(r,0));
 expect(f.writes.at(-1)[2].metadata[RECORD_KEY].entries).toEqual([]);runtime();
});
test('F11 옛 저장 경로와 같은 큐에서 새 기록 키를 보존',async()=>{
 const f=fake();const port=spindlePort(f.api,{notify:()=>{}});
 const service=new TranslationHost(port);await service.run('chat','m',settings);
 const saved=f.row.metadata as any;
 await (port as any).writeLegacy('chat','m',{metadata:{old:{changed:true}}});
 expect(f.row.metadata as Record<string,unknown>).toEqual({old:{changed:true},[RECORD_KEY]:saved[RECORD_KEY]});
});
test('F13 한 사용자 OFF는 다른 사용자의 진행 작업을 중지하지 않는다',async()=>{
 const f=fake(),handlers=new Map<string,Function>(),signals=new Map<string,AbortSignal>();let release!:()=>void;
 const gate=new Promise<void>(r=>{release=r;});
 f.api.on=(name:string,fn:Function)=>{handlers.set(name,fn);return()=>handlers.delete(name);};f.api.registerMessageContentProcessor=()=>{};
 const port=spindlePort(f.api,{notify:()=>{}});
 port.complete=async(req,signal,uid)=>{signals.set(uid!,signal!);await gate;return {text:JSON.stringify(req.units.map(u=>({id:u.id,text:'번역'})))};};
 const runtime=attachRuntime(f.api,new TranslationHost(port),{settings:async()=>settings,enabled:async()=>true,mode:()=> 'translation',present:()=>{},notify:()=>{}});
 const a=runtime.ended({generationId:'g',chatId:'chat',messageId:'m'} as any,'a');
 const b=runtime.ended({generationId:'g',chatId:'chat',messageId:'m'} as any,'b');
 for(let i=0;i<30&&signals.size<2;i++)await new Promise(r=>setTimeout(r,0));
 try{
  (runtime as any).cancelUser('a');expect(signals.get('a')!.aborted).toBe(true);expect(signals.get('b')!.aborted).toBe(false);
 }finally{release();await Promise.all([a,b]);runtime();}
});
