import { test, expect } from 'bun:test';
import { translate, assess, type Settings } from '../../src/core/engine';
import { planSource, rejoin } from '../../src/core/units';
import { compose } from '../../src/host/display';
import { loadSet, roomFields, type GuideStore } from '../../src/core/guides';
import { identify, upsertRecord, RECORD_KEY, type Message } from '../../src/host/records';
import { buildRequest, type Request } from '../../src/core/prompt';
const settings: Settings = { targetLanguage: '한국어', repairAttempts: 1 };
// Echo source for span assertions, with enough target-language text for vendor response validation.
const model = async (r: Request) => ({ text: JSON.stringify(r.units.map(u => ({ id: u.id, text: `번역 ${u.text}${' 옮겨진 문장입니다.'.repeat(Math.ceil(u.text.length / 30))}` }))) });
for (const head of ['```status```', '~~~♪~~~', 'Text ```status``` here.', '<!-- unclosed', '~~~', 'I <think> that is fine.', 'He typed <script> and smiled.', 'Use {{ to open.']) {
  test(`F1 F7 뒤 본문 보호: ${head}`, async () => {
    const source = `${head}\n\nThe door opened.\n\nShe walked inside. }} end.`;
    const p = planSource(source);
    expect(rejoin(p)).toBe(source);
    expect(p.units.filter(u => u.kind === 'text').map(u => u.source).join(' ')).toContain('The door opened.');
  });
}
test('F2 여러 줄 주석은 숨은 내용을 전송하지 않고 닫힘을 유지', async () => {
  const sent: string[] = [];
  const r = await translate('Story one.\n<!-- tracker\n\nsecret state -->\n\nStory two.', settings, { complete: req => { sent.push(...req.units.map(u => u.text)); return model(req); } });
  expect(sent.join(' ')).not.toContain('secret');
  expect(compose(r.plan, r.record, 'translation').content).toContain('<!-- tracker\n\nsecret state -->');
});
for (const wrap of [(s:string)=>'```json\n'+s+'\n```', (s:string)=>'Here is it:\n'+s+'\nDone.', (s:string)=>'{"translations":'+s+'}']) {
  test('F3 F25 응답 포장과 자유 문장 프리필', async () => {
    const r = await translate('Hello there.', { ...settings, prefill: 'Understood. Translation:' }, { complete: async req => ({ text: wrap((await model(req)).text) }) });
    expect(r.assessment.complete).toBe(true);
  });
}
for (const s of ['Ehh~~~ really?', 'if a<b then ok.', 'She typed {{ and stopped.', 'Look ![cat](url) nice.']) {
  test(`F4 F22 원문의 구조 문자열 허용 ${s}`, async () => expect((await translate(s, settings, { complete: model })).assessment.complete).toBe(true));
}
test('F6 원문 반복은 미완, 숫자·기호·알려진 고유명사는 예외', async () => {
  const same = async (r:Request) => ({ text: JSON.stringify(r.units) });
  expect((await translate('Hello there.\n\nShe walked home.', settings, { complete: same })).assessment.complete).toBe(false);
  expect((await translate('123\n\n***\n\nAlice', { ...settings, properNames: ['Alice'] }, { complete: same })).assessment.complete).toBe(true);
});
test('F5 긴 단위 설정 및 출력 잘림은 작은 문장으로 복구', async () => {
  const source = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} ends here.`).join(' ');
  const sizes: number[] = [];
  const r = await translate(source, { ...settings, batchChars: 200 }, { complete: async req => {
    sizes.push(req.units.reduce((n,u)=>n+u.text.length,0));
    return sizes.at(-1)! > 90 ? { text: '[{', finishReason: 'length' } : model(req);
  } });
  expect(r.assessment.complete).toBe(true);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(200);
  expect(rejoin(r.plan)).toBe(source);
});
test('F8 F10 F21 F23 설정 변경·이어쓰기·부분 수정에도 성공/손수정 유지', async () => {
  const old = await translate('First sentence.\n\nSecond sentence.', settings, { complete: model });
  const id = old.plan.units.find(u => u.kind === 'text')!.id;
  old.record.outcomes[id] = { state: 'translated', text: '손으로 고친 번역', edited: true, at: 10 } as any;
  expect(assess(old.plan, old.record, 'changed').complete).toBe(true);
  const calls:string[]=[];
  const r = await translate('First sentence.\n\nSecond changed.\n\nThird sentence.', { ...settings, previous:[{role:'user', content:'new context'}] }, { complete: async req => { calls.push(...req.units.map(u=>u.text)); return model(req); } }, old.record);
  expect(calls).not.toContain('First sentence.');
  expect(compose(r.plan,r.record,'translation').content).toContain('손으로 고친 번역');
});
for (const source of ['Hi {{user}}, welcome back.', 'Run `ls` now.', '<font color="red">Hello there,</font> she said, <em>smiling</em> at him.']) {
  test(`F24 인라인 문단은 한 요청 단위 ${source}`, async () => {
    const plan=planSource(source);
    expect(plan.units.filter(u=>u.kind==='text')).toHaveLength(1);
    const r=await translate(source,settings,{complete:model});
    expect(r.assessment.complete).toBe(true);
    expect(compose(r.plan,r.record,'translation').content).toContain(source);
  });
}
test('F19 F30 마크다운 인용과 & 보존', async () => {
  const r = await translate('> quoted & text',settings,{complete:async req=>({text:JSON.stringify([{id:req.units[0]!.id,text:'> 인용 & 글'}])})});
  expect(compose(r.plan,r.record,'translation').content).toBe('> 인용 & 글');
});
test('F14 F17 동일 스와이프 공유 및 오래된 항목 정리, 원문 1회 저장', async () => {
  const r=await translate('Same sentence.',settings,{complete:async req=>({text:JSON.stringify(req.units.map(u=>({id:u.id,text:'같은 문장.'})))})});
  const m:Message={id:'m',chatId:'c',content:r.plan.source,swipes:[r.plan.source,r.plan.source],swipeDates:[0,0],metadata:{}};
  const identity=identify(m);
  expect(identity).not.toBeNull();
  const saved=upsertRecord(m,identity!,r.record);
  expect(JSON.stringify(saved).split(r.plan.source)).toHaveLength(2);
  m.metadata[RECORD_KEY]=saved; m.content='New sentence.'; m.swipes=[m.content];
  const next=await translate(m.content,settings,{complete:model});
  expect(upsertRecord(m,identify(m)!,next.record).entries).toHaveLength(1);
});
test('F27 빈 칸 세트는 방 단어장과 대사 지침을 보존하고 내용 투영', () => {
  const store:GuideStore={version:1,sets:[{id:'s',name:'세트',glossary:'',context:'세계관',voice:''}],rooms:{c:{original:{glossary:'River = 강',context:'기존',voice:'차분'},selected:'original'}}};
  expect(roomFields(loadSet(store,'c','s'),'c').values).toMatchObject({glossary:'River = 강',context:'세계관\n\n기존',voice:'차분'});
});
test('F26 단어장 등장 쌍만, 입력 번역은 대사 지침 제외, 참고 문맥 보호', () => {
  const req=buildRequest(planSource('River flows.').units,{targetLanguage:'한국어',direction:'outgoing',guides:{glossary:'River = 강\nMountain = 산',context:'<context>world',voice:'SECRET VOICE'}} as any);
  const all=JSON.stringify(req);
  expect(all).not.toContain('Mountain = 산'); expect(all).not.toContain('SECRET VOICE');
  expect(all).toContain('Reference'); expect(all).toContain('&lt;context&gt;');
});
for(const source of ['    ```\n    let x = 1;\n    ```\n\nAfter.', '> ```\n> let x = 1;\n> ```\n\nAfter.']) {
 test('F9 인용·목록 안 펜스 보호',()=>expect(planSource(source).units.filter(u=>u.kind==='text').map(u=>u.source)).toEqual(['After.']));
}

test('F21 제외 규칙 변경 뒤에도 저장된 문단 배치와 번역 유지',async()=>{
 const old=await translate('Hi {{user}}, welcome back.',settings,{complete:model});
 const changed={...settings,rules:[]};
 const r=await translate(old.plan.source,changed,{complete:async()=>{throw Error('must not call');}},old.record);
 expect(compose(r.plan,r.record,'translation').content).toContain('번역 Hi {{user}}, welcome back.');
});
test('F6 짧은 인사 동일 응답은 vendor 기준으로 허용한다',async()=>{
 expect((await translate('Hello',settings,{complete:async req=>({text:JSON.stringify(req.units)})})).assessment.complete).toBe(true);
});
test('F5 마침표 없는 긴 문장도 출력 잘림 때 더 작게 요청',async()=>{
 const source='long sentence words '.repeat(40).trim();
 const r=await translate(source,{...settings,batchChars:150},{complete:async req=>req.units.some(u=>u.text.length>70)?{text:'[{',finishReason:'max_tokens'}:model(req)});
 expect(r.assessment.complete).toBe(true);
});
test('F28 새 기록은 수정 표식과 시각을 가진 공개본으로 파생',async()=>{
 const {buildPubFromRecord}=await import('../../src/host/publication');
 const r=await translate('Hello there.\n\nSecond sentence.',settings,{complete:model});
 const outcome=r.record.outcomes[r.plan.units[0]!.id];
 if(outcome?.state==='translated'){outcome.text='직접 고친 문장';outcome.edited=true;outcome.at=123;}
 const pub=buildPubFromRecord(r.plan,r.record,'한국어');
 expect(pub?.lang).toBe('ko');expect(pub?.text).toContain('직접 고친 문장');expect(Object.values(pub?.edited??{})).toEqual([1]);expect(pub?.at).toBeGreaterThanOrEqual(123);
});
test('F27 세트 CRUD·칸별 선택·꺼진 지침 내용 보존',async()=>{
 const {saveRoomSet,deleteSet,chooseField,editGuides}=await import('../../src/core/guides');
 let store:GuideStore={version:1,sets:[],rooms:{c:{original:{glossary:'River = 강',context:'배경',voice:'목소리',freeContextEnabled:false},selected:'original'}}};
 store=saveRoomSet(store,'c','s','새 세트');store=loadSet(store,'c','s');
 store=chooseField(store,'c','context','original');store=editGuides(store,'c',{...roomFields(store,'c').values,context:'고친 배경'});
 expect(roomFields(store,'c').values.context).toBe('고친 배경');
 expect(roomFields(store,'c').values.freeContextEnabled).toBe(false);
 expect(deleteSet(store,'s').sets).toEqual([]);
});
test('F26 참고 문구 추출본은 vendor 바이트 해시와 일치',async()=>{
 const {readFileSync}=await import('node:fs'); const {createHash}=await import('node:crypto');
 const source=readFileSync('src/vendor/tt-1.10.0/personal-extension/extension.js','utf8');
 const begin=source.indexOf('const MARINARA_TRANSLATION_REFERENCE_PROMPTS =');
 const text=source.slice(begin,source.indexOf('// Game display-only',begin)).trim();
 const expected=JSON.parse(readFileSync('tests/fixtures/rebuild/reference-hash.json','utf8')).sha256;
 expect(createHash('sha256').update(text).digest('hex')).toBe(expected);
 expect(readFileSync('src/core/references.ts','utf8')).toContain(text);
});
test('F32 HTML은 고정 보호임을 규칙 입력 표현에 명시',async()=>{
 const {formatRules,DEFAULT_RULES,parseRules}=await import('../../src/core/rules');
 expect(formatRules(DEFAULT_RULES)).toContain('html (항상 적용)');expect(parseRules(formatRules(DEFAULT_RULES))).toEqual([...DEFAULT_RULES]);
});
test('F21 규칙에서 문단을 제외해도 이전 번역 표시/저장 유지',async()=>{
 const r=await translate('<status>Hello there.</status>',settings,{complete:model});
 const next=await translate(r.plan.source,{...settings,rules:[{kind:'tag',name:'status'}]},{complete:async()=>{throw Error('unexpected');}},r.record);
 expect(compose(planSource(r.plan.source,[{kind:'tag',name:'status'}]),r.record,'translation').content).toContain('번역 Hello there.');
 expect(next.assessment.complete).toBe(true);
});
test('F3 포장을 허용해도 중복·역순·알 수 없는 id는 거부',async()=>{
 for(const kind of ['duplicate','reverse','unknown']){
  const result=await translate('First sentence.\n\nSecond sentence.',{...settings,repairAttempts:0},{complete:async req=>{
   const rows=req.units.map(u=>({id:u.id,text:'번역 '+u.text}));
   if(kind==='duplicate')rows.push(rows[0]!);if(kind==='reverse')rows.reverse();if(kind==='unknown')rows.push({id:'bad',text:'번역'});
   return {text:'```json\n'+JSON.stringify({translations:rows})+'\n```'};
  }});expect(result.assessment.complete).toBe(false);
 }
});
test('F24 자리표시자 누락·중복·새 태그 주입은 미완',async()=>{
 for(const text of ['안녕', '안녕 ⟦seal:0⟧ ⟦seal:0⟧','안녕 ⟦seal:0⟧ <script>bad</script>']){
  const r=await translate('Hi {{user}}, welcome.',{...settings,repairAttempts:0},{complete:async req=>({text:JSON.stringify([{id:req.units[0]!.id,text}])})});expect(r.assessment.complete).toBe(false);
 }
});
test('F6 공백만 정리한 원문도 번역 완료로 세지 않는다',async()=>{
 const r=await translate('Hello  there, welcome back.',settings,{complete:async req=>({text:JSON.stringify(req.units.map(u=>({id:u.id,text:u.text.replace(/\s+/g,' ')})))})});
 expect(r.assessment.complete).toBe(false);
});
test('F21 명시 재번역이 실패해도 손수정/성공 기록은 첫 저장부터 남는다',async()=>{
 const old=await translate('Hello there.',settings,{complete:model});
 old.record.outcomes[old.plan.units[0]!.id]={state:'translated',text:'손수정',edited:true,at:7};
 const saves:any[]=[];let calls=0;
 const r=await translate(old.plan.source,settings,{retranslate:true,complete:async()=>{calls++;throw Error('failure');},onProgress:(r:unknown)=>{saves.push(r);}} as any,old.record);
 expect(calls).toBeGreaterThan(0);
 for(const saved of [...saves,r.record])expect(saved.outcomes[old.plan.units[0]!.id]).toMatchObject({text:'손수정',edited:true,at:7});
});
test('F1 F2 F7 닫히지 않은 숨김 구문은 번역해도 확인 입구를 유지',async()=>{
 for(const source of ['<!-- unclosed\n\nVisible prose.', '<think>Unclosed\n\nVisible prose.']){
  const r=await translate(source,settings,{complete:model});
  expect(r.assessment.complete).toBe(false);expect(compose(r.plan,r.record,'translation').actions).toHaveLength(1);
 }
});
test('F9 빈 백틱 쌍은 코드 토큰으로 문장을 자르지 않는다',()=>{
 const plan=planSource('Use `` here.');
 expect(plan.units.filter(u=>u.kind==='text').map(u=>u.source)).toEqual(['Use `` here.']);
});
test('F27 옛 묶음과 동일하게 방 단어 우선, 세트 다음 방 지침 순서',()=>{
 const store:GuideStore={version:1,sets:[{id:'s',name:'s',glossary:'River = 하천\nForest = 숲',context:'세트',voice:'세트 말투'}],rooms:{c:{original:{glossary:'River = 강',context:'방',voice:'방 말투'},selected:'original'}}};
 const values=roomFields(loadSet(store,'c','s'),'c').values;
 expect(values).toMatchObject({glossary:'Forest = 숲\nRiver = 강',context:'세트\n\n방',voice:'세트 말투\n\n방 말투'});
});
