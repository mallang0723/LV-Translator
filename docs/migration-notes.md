# 0.6.0-v14 기록과 4b단계 이전

새 엔진 ON의 render에서 캐시된 해당 메시지 한 건만 판정한다. 새 번역과 판정 표시는 `spindle_metadata.lv_translator_v060`에 쓴다. 옛 기록과 공개본은 덮거나 지우지 않는다. 스위치 기본값은 꺼짐이며 OFF에서는 이전기를 실행하지 않는다. 0.5.x 문단 키 승계·실패 시험·검증 한계는 [stage4b-report.md](stage4b-report.md)에 기록했다. 0.4.x·충돌·저장 규칙은 [stage4-report.md](stage4-report.md)의 4단계 기준을 유지한다.

## 옛 저장 자료와 대응

| 위치 | 옛 필드 | 새 대응/주의 |
|---|---|---|
| `st_translator_tt[swipeIndex]` | `v,map,edited,view,at` | 현재 스와이프의 새 text 단위마다 vendor와 바이트 동일한 `blockKey(source)`로 map 조회. 안전하게 표시할 수 있는 번역은 `migrated:'0.5'`로 승계, 나머지는 pending. edited 키 존재·유한 숫자 at 유지 |
| `st_translator.entries[sourceHash]` | `parts,pieces,unit,total,truncatedPart,status,updatedAt,edited,error` | 비정규화 원문 전체 해시+길이가 일치하고, paragraph·pieces 없음·총 문단 수 일치인 경우 정확한 새 단위 범위만 승계. 잘린 문단은 미번역, 실패·통째 번역·보호 조각 대응 불명은 보존 |
| `st_translator.pub` | `v,h,lang,text,paras,edited,at` | 기억 서재용 파생본. 이전 원본으로 사용하지 않음 |
| 채팅 metadata의 `st_translator.glossary` | `text,hash,at` | 기존 단어장 공개 계약 보존 |
| `tt-config.json.config.defaults/chats[방]` | `glossary,freeContext,incomingVoicePrompt,freeContextEnabled,incomingVoiceEnabled` | GuideStore의 original 및 각 스위치. 꺼진 칸의 글도 보존 |
| 같은 방 설정 | `incomingPresetId,outgoingPresetId,incomingOriginalPrompt,outgoingOriginalPrompt` | 방향별 프리셋 선택·상속 프롬프트. 사용자 프리셋 id 중복을 dry-run에서 보고 |
| `tt-config.json.config.paragraph` | `keepTags,prefill,viewMode,rowConnectionId` | 규칙 목록, 프리필, translation/together, 명시 문단 연결 |
| `tt-config.json.config.presets/notes` | 사용자 프리셋, 저장한 기타 지침 | 프리셋 원문·replace 유지; notes는 context만 채운 세트 후보 |
| 방 설정의 문맥·스캔 | `contextEnabled,contextMessageCount,contextIncludeOriginal,contextIncludeTranslation,contextIncludeUserInput,loreEntries,autoCollectEnabled,autoCollectEvery` | 3·6단계로 보존. 이번 최소 연결에서 자동 스캔/로어 조회를 하지 않음 |
| `translator.json` (0.4 및 현행) | defaults/chats, userPresets, userBundles, notes, view, 연결/언어/제외/보호/분할 | 명시 대응표로 중복 정리. userBundles의 단어장은 합집합, 기타/대사 지침은 병합. voice 백업을 original/applied로 분리 |
| 같은 파일의 방 백업 | `voiceFrom,voiceBackupSaved,voiceBackupPrompt,voiceBackupEnabled` | 원래값/적용값/켬끔을 함께 보존. 묶음 적용값으로 원래 값을 덮지 않음 |

옛 blockKey는 `src/adapter/keys.ts`의 정규화 후 FNV-1a 32/base36이다. vendor에서 직접 추출한 함수와 입력 표의 UTF-8 결과 바이트를 시험한다. 곡선 따옴표·마크다운·공백 정규화로 서로 다른 원문도 같은 키가 될 수 있다. 이는 옛 화면도 사용하는 규칙이며 원문 전문 일치를 주장하지 않는다. 같은 키를 가진 반복 단위는 각각 같은 번역을 받는다. 새 offset id와 옛 키를 직접 비교하지 않는다.

HTML 섬·details 내부도 새 엔진의 정확한 text 단위로 키를 만든다. 옛 화면 문단과 경계가 다르면 일치하지 않는 단위만 pending이다. 정상 현재 슬롯의 키가 하나도 맞지 않아도 pending 새 기록을 저장하고 미번역 수·이어서 번역을 유지한다. 태그·코드·생각 블록 등 original 단위의 의도적 원문 판정은 기존 규칙 그대로다.

옛 번역의 `<x숫자>…</x숫자>`와 `⟪숫자⟫`는 vendor의 DOM wrapper/atom 표지다. DOM 복원 목록 없이 표지만 제거하면 서식·보호 요소를 잃을 수 있으므로 해당 번역은 미번역으로 남긴다. 빈 번역·새 실행 HTML·남은 봉인 표식·복원되지 않은 인라인 봉인도 승계하지 않는다. 기존 assess가 거부하는 원문 메아리도 pending으로 남긴다. 0.4의 보호 조각 검증은 바꾸지 않았다.

스와이프는 현재 번호의 슬롯만 사용한다. 메시지의 모든 스와이프가 태그 없는 텍스트라서 옛 제외 태그 설정이 결과에 영향을 주지 않을 때, 기존 `reconcileTt`를 그대로 호출하여 메모리에서만 보정한다. 전체 대화 조회·옛 키 재정렬 저장은 없다. 유일한 이동 대상이 없거나 범위 밖 슬롯이 남으면 메시지를 보존한다. HTML이 있어 옛 제외 태그 설정을 확정할 수 없는 삭제 보정도 보존한다. 삭제 이벤트의 번호를 추측해서 `shiftAfterDelete`를 적용하지 않는다. 정상 번호의 HTML 기록은 그대로 문단 키로 판정한다.

## 새 기록

```text
{ version: 1, entries: [{
  identity: { hash, date? },
  record: {
    version: 1, source, signature, rules?, properNames?, at?,
    outcomes: {
      "u시작:끝": {state:"translated", text, edited?, at?, migrated?:"0.5"}
        | {state:"original", reason} | {state:"pending"}
        | {state:"failed", error:"reply"|"request"|"limit"|"cancelled"}
    }
  }
}] }
```

같은 새 키에 선택 필드 `migrations: [{identity, stamp, kind, reasons}]`를 둔다. stamp는 현재 원문·스와이프·옛 원본 기록·단위 규칙의 식별값이며 원문 전문을 중복 저장하지 않는다. TT가 있으면 문단 키 이전 규칙 버전과 메시지 스와이프 목록도 포함하여 v13의 보존 표시를 다시 판정한다. 0.4만 있는 입력의 stamp는 유지한다. 같은 입력은 재계산하지 않고, 승계/보존 판정은 재시작 후에도 유지한다. 판정 표시는 번역 지우기 후에도 남아 즉시 재승계되는 일을 막는다. 원문·옛 기록·규칙이 달라지면 새 입력으로 판정한다. 옛 기록이 없거나 새 기록이 우선인 경우에는 불필요한 저장 없이 인스턴스 안에서만 판정을 기억한다.

원문 전문은 record.source **한 번만** 저장한다. identity는 해시/날짜이며 읽기·저장에서는 정확한 원문도 대조한다. 동일 글·동일 날짜 스와이프는 번역 기록을 공유한다. 다른 날짜의 같은 글은 별개 기록이다. 스와이프 번호를 저장 키로 쓰지 않으며 삭제 이벤트/새 저장 때 사라진 항목을 정리한다. 이전 작업 트리 형식의 identity.source는 읽을 수 있고 새 저장에서 중복을 제거한다.

설정 서명은 짧은 provenance 값이며 **표시/재사용의 허가 조건이 아니다**. previous와 무관한 사용자 프리셋 전체는 서명에서 제외한다. 이전기는 확인한 출처를 나타내는 서명을 채울 수 있으며 현재 설정 서명과 맞추려고 번역을 변경하지 않는다. 기존 번역의 rules를 함께 보관하므로 규칙 설정을 바꿔도 저장된 문단 경계/번역이 갑자기 사라지지 않는다.

이어쓰기·수정 시 이전 단위 원문과 등장 순번으로 바뀌지 않은 번역을 승계한다. 모델 호출 전부터 성공/손수정 결과를 유지한다. 명시 재번역은 성공한 단위만 교체하고 실패한 단위의 옛 번역·edited·at를 보존한다. 설정 변경 자체로 모델을 호출하지 않는다.

## 지침과 공개본

`rebuild-guides-v1.json` 한 파일에 sets/rooms를 둔다. 방의 original/applied/history, 칸별 선택, freeContextEnabled/incomingVoiceEnabled를 보존한다. 빈 칸 세트는 방 내용을 지우지 않으며 단어장은 같은 왼쪽 항목에서 방 값을 우선하고, 기타/대사는 세트 다음 방 값 순서로 이어 붙인다. load/choose/edit/save/delete/saveRoom과 저장소 메서드가 같은 모델을 사용한다. `roomFields`가 실제 입력칸에 넣을 값이며 번역에서도 같은 투영을 사용해야 한다. 전체 지침 UI와 옛 파일 이전은 다음 단계다.

`src/host/publication.ts`는 새 outcomes에서 LV-TX 공개본을 파생하는 순수 함수다. edited·at·h·lang·paras를 만드는 시험이 있다. **시험용 경로는 아직 pub를 발행하지 않는다.** 기존 공개본 삭제 주장은 검증에서 기각되었으므로 옛 refreshPub 정책을 바꾸지 않았다. 실제 공개 연결은 peer 정책·문단 대응을 확인한 뒤 같은 단계에서 함께 전환해야 한다.

## 이전 dry-run 보고

설정의 **옛 번역 기록 점검**을 눌렀을 때만 현재 방을 저장된 `rebuildTail` 개수로 새로 읽는다. 승계/부분/보존/충돌 수치와 **이어받음(0.5 문단 키)** 수, 메시지 id·현재 스와이프·사유를 표시한다. 추가 수치는 하나 이상의 TT 단위를 이어받은 메시지 수이며 승계+부분 집계의 부분집합이다. 키가 하나도 맞지 않으면 부분에는 들어가지만 추가 수치에는 들어가지 않는다. 옛 기록이 없는 메시지는 별도로 사유를 표시하며 집계에는 넣지 않는다. 후보 계산만 하고 설정·metadata·모델·캐시 준비에 쓰기를 하지 않는다. 조회를 자동 확대하지 않는다. 각 메시지의 현재 스와이프가 대상이며 다른 스와이프는 화면에서 선택하여 render할 때 판정한다.

새 엔진 ON에서는 옛 공개본 갱신·스와이프 번호 재정렬·지연된 옛 기록 저장을 차단한다. OFF의 기존 공개 계약과 저장 동작은 유지한다. 같은 인스턴스의 저장 큐에서 이전 판정 당시 원문·새/옛 기록을 다시 확인한다. 다른 워커와의 원자적 CAS를 보장하지는 않는다. 실데이터 사본 불변 검증과 실호스트 확인은 미완료다.
