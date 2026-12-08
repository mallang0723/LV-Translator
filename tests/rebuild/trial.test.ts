import { test, expect } from 'bun:test';
import { withHost, makeMessage } from '../helpers/fake-host';
import { RECORD_KEY } from '../../src/host/records';

test('시험용 연결 OFF는 원래 백엔드 동작 유지, 새 요청·쓰기 없음',async()=>{
 await withHost({},async h=>{
  h.messages.push(makeMessage('m','Hello there.'));
  await h.emit({messageId:'m',content:'Hello there.'});
  expect(h.calls).toHaveLength(0);expect(h.updates).toHaveLength(0);expect(h.readOptions).toHaveLength(0);
  await h.send({type:'emu',id:'disabled',op:'rebuild.run',args:['chat','m']});
  expect(h.sent.find(m=>m.type==='emu_result'&&m.id==='disabled')?.ok).toBe(false);
 });
});
test('시험용 연결 ON 자동 1건→저장→렌더→단추 요청은 성공분 재호출 없음',async()=>{
 await withHost({store:{rebuildTrial:true,defaults:{autoTranslate:true}},caps:{'chat-lean-messages-v1':1}},async h=>{
  h.messages.push(makeMessage('m','Hello there.'));
  h.setComplete(async req=>({content:JSON.stringify(JSON.parse(req.messages[1].content).units.map((u:any)=>({id:u.id,text:'안녕하세요.'}))),finish_reason:'stop'}));
  await h.emit({messageId:'m',content:'Hello there.'});
  expect(h.calls).toHaveLength(1);expect(h.messages[0]!.metadata?.[RECORD_KEY]).toBeDefined();
  expect((await h.render(h.messages[0]!))?.content).toBe('안녕하세요.');
  await h.send({type:'emu',id:'manual',op:'rebuild.run',args:['chat','m']});
  expect(h.sent.find(m=>m.type==='emu_result'&&m.id==='manual')?.data.content).toBe('안녕하세요.');
  expect(h.calls).toHaveLength(1);expect(h.counts.fullReads).toBe(0);
  expect(h.readOptions).toEqual([{tail:20}]);
 });
});
test('시험용 수동 경로는 사용자 메시지를 AI 응답으로 번역하지 않는다',async()=>{
 await withHost({store:{rebuildTrial:true,defaults:{autoTranslate:true}},caps:{'chat-lean-messages-v1':1}},async h=>{
  h.messages.push(makeMessage('u','User text.','user'));
  await h.send({type:'emu',id:'user',op:'rebuild.run',args:['chat','u']});
  expect(h.sent.find(m=>m.type==='emu_result'&&m.id==='user')?.ok).toBe(false);
  expect(h.calls).toHaveLength(0);expect(h.updates).toHaveLength(0);
 });
});
