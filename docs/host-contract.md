# 0.6.0-v7 추가 호스트 계약

현재 진입점은 새 엔진 스위치 ON에서 `rebuild.action`, `rebuild.input`, `rebuild.settings.*`를 사용한다.
OFF는 기존 어댑터를 사용한다. 새 compare/preview/edit는 준비 상태이며 화면에서 호출하지 않는다.
[stage3b-report.md](stage3b-report.md)에 구현과 검증 한계를 기록했다.

- 설정: 기존 타입의 `userStorage.getJson/setJson`으로 `rebuild-settings-v1.json` 한 파일에 저장한다.
  옛 두 파일을 읽어 초기화하되 ON 저장·OFF 전환에서 쓰지 않는다. 기존 storage RPC는 ON에서 새 저장소로 연결한다.
- 입력: 기존 `generate.quiet` 연결 경로와 순수 코어를 사용한다. 입력 결과에 메시지 metadata를 쓰지 않는다.
- 자동: 기존 생성 시작/종료/중지 이벤트만 사용한다. 자동 설정과 수동 진입점을 구분한다.
  초기 중지는 런타임 생성 전부터 기억하며 같은 인스턴스의 늦은 종료·복귀를 차단한다.
- 요청 문맥: 설정 수량으로 `chat.getMessages(chatId, {tail})`를 읽는다. 현재 메시지 제외를 위해 응답은 수량+1,
  입력은 수량을 요청한다. tail은 아래의 기존 호스트 계약이며 단건 API를 가정하지 않는다.
- 상속 프롬프트: `chats.get(chatId, userId)`의 기존 metadata 키를 읽는다.
  라이브 프리셋은 `personas.get(id, userId)` 또는 `personas.getActive(userId)`를 읽는다.
- 기존 로어북 선택: 타입에 있는 `world_books.entries.get(entryId, userId)`로 선택된 항목만 읽는다.
  전체 대화·전체 로어북 목록을 새 요청 문맥 경로에서 조회하지 않는다.
- render와 스냅샷은 요청 문맥 조회를 하지 않는다. 기록 저장·실제 render 확인·2초 안전망 계약은 유지한다.
- 기존 공개 handshake의 표시 버전은 v6이며 LV-TX 계약 버전은 1 그대로다.

이하 v5 계약은 경과와 공통 호출 근거다. v5의 미연결·설정 저장 위치 설명은 위 v6 내용으로 대체한다.

---

# 0.6.0-v5 호스트 호출 계약

v5에서는 3-1 상태 결함을 수정했고 3-2 전체 UI 보존에서 중단했다. 새 action/compare/preview/edit RPC는 내부 준비 코드이며 현재 프런트 단추는 기존 `rebuild.run`을 호출한다. 전체 설정·입력창·자동 번역 진입점을 전환하지 않았다.

실제 render 결과는 `TranslationHost`에 원문·스와이프·기록·설정·표시 방식과 함께 보관한다. `rebuild.prepare`의 snapshot은 현재 값과 일치할 때 그 결과를 재전달한다. 저장 결과만으로 `rendered`를 만들지 않는다. 번역 시작·종료와 작업 중 render에는 `translating`을, 기록 존재 여부에는 `attempted`를 전달한다. 이 변경은 새로운 호스트 API를 사용하지 않는다. 실제 렌더러가 실행되기 전·두 탭 사이 순서는 실호스트에서 별도로 확인해야 한다.

판단 근거는 설치된 `lumiverse-spindle-types` 0.6.59와 현재 어댑터의 호출이다. 이번 수정에서는 실호스트 접속·서버 기동을 하지 않았다. 제공된 Lumiverse 1.3.0 실호스트 확인 보고의 관측과 fix3 지시서의 호스트 소스 확인 사실을 아래에 반영했다. 버전 문자열로 동작을 차단하지 않는다.

| 용도 | 선택한 호출 | 근거 파일:줄 | 새 구현과 이유 |
|---|---|---|---|
| 메시지 읽기 | `chat.getMessages(chatId, {tail})` | `src/host-emu/backend-ops.ts:40,247`; `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:481` | `src/host/spindle.ts:49`. 타입에는 옵션이 없지만 Lumiverse 1.3.0에서 tail이 실제 동작함을 제공된 실호스트 보고로 확인했다. 옛 어댑터의 tail 계약을 좁은 캐스트로 연결한다. id 단건 API를 가정하지 않는다. |
| 기록 저장 | `chat.updateMessage(chatId, messageId, {metadata})` | `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:518`; `src/host-emu/backend-ops.ts:291,322` | `src/host/spindle.ts:66`. 캐시의 최신 metadata에 새 이름공간만 합친다. `metadata_patch`와 가상 capability를 새 경로의 전제로 쓰지 않는다. |
| 저장 뒤 표시 안전망 | 프런트 `ctx.display.invalidate(['*'])` | `node_modules/lumiverse-spindle-types/dist/dom.d.ts:799`; `src/host/render-watch.ts` | 정상 metadata 수정 이벤트가 재렌더를 일으킨다(아래 1.3.0 소스 확인 사실). 저장 완료 뒤 2초 안에 `View.rendered`가 없을 때만 메시지당 한 번 호출한다. API 없음·후속 render 없음은 보이는 새로고침 안내로 끝낸다. |
| 옛 경로와 쓰기 직렬화 | 같은 `updateMessage` 호출 | `src/backend.ts:251,281,403,541`; `src/host/spindle.ts:93` | 시험용 실행 중 옛 어댑터 저장도 동일 메시지 큐로 보낸다. 옛 metadata 스냅샷이 새 기록 키를 제거하지 않게 합친다. OFF의 원래 호출은 그대로 둔다. |
| 모델 요청 | `generate.quiet({type:'quiet', messages, connection_id, parameters:{temperature:0.3}, userId, signal})` | `src/connection.ts:116`; `src/host-emu/backend-ops.ts:366` | `src/host/spindle.ts:75`. 검증되지 않은 매개변수 없는 raw 대신 기존 번역 호출을 따른다. 프리필 assistant 메시지도 전달한다. |
| 연결 선택 | `connections.list(userId)` | `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:627`; `src/connection.ts:78` | `src/host/spindle.ts:72`. 명시 연결→채팅→활성→기본→첫 연결 순서. 연결 실패 원문은 기록·알림에 넣지 않는다. |
| 생성/중지 | `on('GENERATION_ENDED'/'GENERATION_STOPPED', (event,userId)=>…)` | `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:167,169`; `src/host-emu/generation.ts` | `src/host/spindle.ts:165`. uid를 설정/작업 키/연결/모델/프런트 전달까지 유지한다. quiet·impersonate·오류는 제외한다. |
| 변경 캐시 | MESSAGE_EDITED / MESSAGE_SWIPED / SWIPE_EDITED / MESSAGE_SENT / MESSAGE_DELETED | `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:179,188,207`; `src/backend.ts:304` | `src/host/spindle.ts:167`. 메시지 스냅샷으로 캐시 갱신, 삭제 시 제거. 삭제된 스와이프 기록도 정리한다. |
| 표시 합성 | `registerMessageContentProcessor`의 **render만** | `node_modules/lumiverse-spindle-types/dist/api.d.ts:352,359`; `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:1487` | `src/host/spindle.ts:148`. create/update/swipe에는 반환하지 않는다. 1.3.0 실측에서 render 호출·합성 뒤 표시 정규식 적용·DB 불변을 확인했다. render 입력은 저장 원문과 다르다. 단위 원문을 render 입력에서 순서대로 찾아 합성하며, 찾지 못한 번역 단위는 메시지에 표시 누락 상태와 재시도 입구를 낸다. 마크다운과의 순서는 미확인이다. |
| 설정 저장 | `userStorage.getJson/setJson` | `node_modules/lumiverse-spindle-types/dist/spindle-api.d.ts:420,424`; `src/backend.ts:39,47` | 기존 `translator.json`에 기본 false 시험 스위치, 조회 개수, 보충 횟수. 지침 저장소는 별도 새 파일 한 곳으로 준비한다. |
| 화면 상태·수동 번역 | 기존 `sendToFrontend` / emu 요청·응답 | `src/backend.ts:55,336`; `src/frontend.ts`의 `call` | `rebuild.run/prepare`와 `rebuild_view`. 기존 액션 행에 시험 단추 하나만 만들며 본문 복제 DOM은 만들지 않는다. |

## 조회 개수와 수명

새 경로의 기본 tail은 **20개**다. 기존 어댑터의 평상시 끝 조회 크기에서 가져왔으며 설정 화면에서 양의 정수로 바꿀 수 있다. 메시지가 범위 밖이면 조회 개수를 늘리라는 오류를 보이고 자동으로 범위를 확대하지 않는다. 전체 조회나 무제한 옵션은 없다.

사용자·방별 첫 준비/캐시 미스에서 tail 요청 한 번, 동시 첫 읽기는 같은 Promise를 공유한다. 새 생성 id가 캐시에 없으면 해당 요청에서 tail 한 번을 추가로 읽는다. 방 열기·새로고침 때 준비하며, 이후 이벤트 스냅샷으로 갱신한다. **렌더와 진행 저장은 목록 조회 0회**다. 가짜 호스트의 자동 1건→렌더→수동 이어가기 시나리오는 총 `{tail:20}` 1회다. 설정 저장 시 캐시를 비우고 다음 준비에서 새 조회 개수를 사용한다.

이 수치는 새 경로에만 해당한다. 옛 어댑터는 시험 스위치가 켜져 있어도 방을 열 때마다 별도로 tail=80을 읽는다(1.3.0 실측). 기존 vendor의 `onChatChanged`와 어댑터의 `listMessages` 연결이 근거다. 옛 경로의 조회 정리는 후속 3단계에서 다룬다.

`getMessages/updateMessage` 타입에는 userId 인자가 없다. 여기에 가상 인자를 덧붙이지 않는다. 방/메시지 id는 호스트가 소유권을 판정하며 로컬 캐시와 작업 큐에는 uid를 포함한다. 사용자 인자를 지원하는 연결·생성·설정·프런트 전달에는 이벤트 uid를 그대로 쓴다.

생성 중복 id 기억은 기존 lease의 **200개** FIFO 규모를 따르며 `RuntimeOptions.handledLimit`으로 변경할 수 있다. 번역량이나 대화 조회 제한이 아니다. 장기 실행에서도 오래된 id부터 제거하며 진행 중 작업은 별도 AbortController로 관리한다.

## 저장 직후 갱신: 확인 사실과 안전망

**1.3.0 소스 확인 사실(타입 계약 아님)**: 확장이 `chat.updateMessage(..., {metadata})`로 저장하면 호스트가 메시지 수정 이벤트를 내고, 화면은 해당 메시지의 표시 캐시를 버린 뒤 render를 다시 요청한다. fix3 지시서에 제공된 사실을 사용했으며 이번 작업에서 호스트 소스를 추가로 열거나 실호스트에 접속하지 않았다. fix2의 2번 중단 판단은 이 추가 근거로 해소했다.

정상 경로는 기존 metadata 저장뿐이다. 같은 content를 다시 쓰거나 추가 metadata 쓰기로 갱신을 유도하지 않는다. 수동의 `rebuild.run` 응답과 자동·수동 공통 `rebuild_view`를 같은 프런트 감시기로 받는다. `original.refreshMessages()`는 단추·상태의 DOM 스캔이며 본문 render를 직접 호출하는 API가 아니다.

저장 결과가 완전하면 “번역 저장됨 · 표시 확인 중”을 표시한다. `RENDER_WAIT_MS = 2000`은 최종 저장 이후 호스트 이벤트·render 왕복을 기다리는 UI 유예 시간이며 보장된 호스트 지연 수치가 아니다. 새 코어의 진행 저장은 배치 종료에 따른 것으로 고정 간격이 없다. 이 시간 안에 실제 `View.rendered`가 오면 안전망을 취소한다. 없으면 타입에 있는 `ctx.display.invalidate(['*'])`를 메시지당 한 번만 호출한다. 같은 상수만큼 더 기다려도 render가 없으면 “번역 저장됨 · 새로고침하면 표시됩니다”를 메시지의 보이는 상태로 남긴다. 완료로 바꾸지 않는다.

설치 타입의 invalidate는 표시 해석 캐시 무효화 API이며, 이번 구현은 이 호출이 모든 호스트에서 render를 반드시 재실행한다고 단정하지 않는다. API가 없는 호스트는 오류 없이 호출을 생략하고 첫 대기 뒤 위 안내로 간다. 호스트 버전으로 차단하지 않는다. 중복 RPC/이벤트는 이미 받은 완료 render를 저장 대기로 되돌리거나 안전망을 반복하지 않는다. 방 이동·OFF·종료 시 대기를 취소한다. 실제 render가 불완전하면 기존 표시 누락·이어서 번역 상태를 따른다.

## 남은 표시·저장 제약

render 입력은 저장 원문과 바이트가 같지 않다. 저장 원문 전체의 오프셋을 render 오프셋으로 쓰거나 특정 호스트 변환을 흉내 내지 않는다. `record.source` 전문은 단위 대조용으로 유지하고 `identity`에는 해시와 기존 날짜만 둔다.

표시 정규식은 번역 합성 뒤 적용된다. 영어 낱말에 맞춘 정규식은 번역 뒤 일치하지 않을 수 있는 설계상 한계가 있다. 표시 정규식을 원문에 먼저 적용하는 변경은 이번 범위에 없다. 저장 origin에 번역문을 반환하는 우회도 하지 않는다.

같은 백엔드 인스턴스의 새/옛 쓰기는 직렬화하지만, 다른 확장·다른 워커의 metadata 전체 쓰기와의 원자적 CAS는 이 API에 없다. 그 범위를 원자 저장이라고 주장하지 않는다. 다중 워커와 정규식 카드의 검증은 `realhost-checklist.md`를 따른다.
