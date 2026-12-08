# 0.6.0-v13 기록과 4단계 이전

새 엔진 ON의 render에서 캐시된 해당 메시지 한 건만 판정한다. 새 번역과 판정 표시는 `spindle_metadata.lv_translator_v060`에 쓴다. 옛 기록과 공개본은 덮거나 지우지 않는다. 스위치 기본값은 꺼짐이며 OFF에서는 이전기를 실행하지 않는다. 구현·실패 시험·검증 한계는 [stage4-report.md](stage4-report.md)에 기록했다.

## 옛 저장 자료와 대응

| 위치 | 옛 필드 | 새 대응/주의 |
|---|---|---|
| `st_translator_tt[swipeIndex]` | `v,map,edited,view,at` | 원문 전문·원문 전체 식별값이 없으므로 보존. 번호 이동이나 문단 키 일치만으로 승계하지 않음 |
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

옛 blockKey는 `src/adapter/keys.ts`의 정규화 후 FNV-1a 32/base36이다. 곡선 따옴표·마크다운·공백 정규화로 서로 다른 원문도 같은 키가 될 수 있다. 새 offset id와 직접 비교하지 않는다.

옛 번역의 `<x숫자>…</x숫자>`와 `⟪숫자⟫`는 vendor의 서식 표지다. 조사 결과 해당 문단 맵에는 원문 근거가 없어, v13에서는 표지를 제거해 승계하는 경로를 열지 않았다. 0.4 기록에 이런 표지가 섞여 있거나 새 단위에 인라인 봉인이 있으면 해당 단위를 승계하지 않는다. 임의 HTML 제거·위치 추정·문단 개수만의 대응은 없다.

## 새 기록

```text
{ version: 1, entries: [{
  identity: { hash, date? },
  record: {
    version: 1, source, signature, rules?, properNames?, at?,
    outcomes: {
      "u시작:끝": {state:"translated", text, edited?, at?}
        | {state:"original", reason} | {state:"pending"}
        | {state:"failed", error:"reply"|"request"|"limit"|"cancelled"}
    }
  }
}] }
```

같은 새 키에 선택 필드 `migrations: [{identity, stamp, kind, reasons}]`를 둔다. stamp는 현재 원문·스와이프·옛 원본 기록·단위 규칙의 식별값이며 원문 전문을 중복 저장하지 않는다. 같은 입력은 재계산하지 않고, 승계/보존 판정은 재시작 후에도 유지한다. 판정 표시는 번역 지우기 후에도 남아 즉시 재승계되는 일을 막는다. 원문·옛 기록·규칙이 달라지면 새 입력으로 판정한다. 옛 기록이 없거나 새 기록이 우선인 경우에는 불필요한 저장 없이 인스턴스 안에서만 판정을 기억한다.

원문 전문은 record.source **한 번만** 저장한다. identity는 해시/날짜이며 읽기·저장에서는 정확한 원문도 대조한다. 동일 글·동일 날짜 스와이프는 번역 기록을 공유한다. 다른 날짜의 같은 글은 별개 기록이다. 스와이프 번호를 저장 키로 쓰지 않으며 삭제 이벤트/새 저장 때 사라진 항목을 정리한다. 이전 작업 트리 형식의 identity.source는 읽을 수 있고 새 저장에서 중복을 제거한다.

설정 서명은 짧은 provenance 값이며 **표시/재사용의 허가 조건이 아니다**. previous와 무관한 사용자 프리셋 전체는 서명에서 제외한다. 이전기는 확인한 출처를 나타내는 서명을 채울 수 있으며 현재 설정 서명과 맞추려고 번역을 변경하지 않는다. 기존 번역의 rules를 함께 보관하므로 규칙 설정을 바꿔도 저장된 문단 경계/번역이 갑자기 사라지지 않는다.

이어쓰기·수정 시 이전 단위 원문과 등장 순번으로 바뀌지 않은 번역을 승계한다. 모델 호출 전부터 성공/손수정 결과를 유지한다. 명시 재번역은 성공한 단위만 교체하고 실패한 단위의 옛 번역·edited·at를 보존한다. 설정 변경 자체로 모델을 호출하지 않는다.

## 지침과 공개본

`rebuild-guides-v1.json` 한 파일에 sets/rooms를 둔다. 방의 original/applied/history, 칸별 선택, freeContextEnabled/incomingVoiceEnabled를 보존한다. 빈 칸 세트는 방 내용을 지우지 않으며 단어장은 같은 왼쪽 항목에서 방 값을 우선하고, 기타/대사는 세트 다음 방 값 순서로 이어 붙인다. load/choose/edit/save/delete/saveRoom과 저장소 메서드가 같은 모델을 사용한다. `roomFields`가 실제 입력칸에 넣을 값이며 번역에서도 같은 투영을 사용해야 한다. 전체 지침 UI와 옛 파일 이전은 다음 단계다.

`src/host/publication.ts`는 새 outcomes에서 LV-TX 공개본을 파생하는 순수 함수다. edited·at·h·lang·paras를 만드는 시험이 있다. **시험용 경로는 아직 pub를 발행하지 않는다.** 기존 공개본 삭제 주장은 검증에서 기각되었으므로 옛 refreshPub 정책을 바꾸지 않았다. 실제 공개 연결은 peer 정책·문단 대응을 확인한 뒤 같은 단계에서 함께 전환해야 한다.

## 이전 dry-run 보고

설정의 **옛 번역 기록 점검**을 눌렀을 때만 현재 방을 저장된 `rebuildTail` 개수로 새로 읽는다. 승계/부분/보존/충돌 수치와 메시지 id·현재 스와이프·사유를 표시한다. 옛 기록이 없는 메시지는 별도로 사유를 표시하며 네 집계에는 넣지 않는다. 후보 계산만 하고 설정·metadata·모델·캐시 준비에 쓰기를 하지 않는다. 조회를 자동 확대하지 않는다. 각 메시지의 현재 스와이프가 대상이며 다른 스와이프는 화면에서 선택하여 render할 때 판정한다.

새 엔진 ON에서는 옛 공개본 갱신·스와이프 번호 재정렬·지연된 옛 기록 저장을 차단한다. OFF의 기존 공개 계약과 저장 동작은 유지한다. 같은 인스턴스의 저장 큐에서 이전 판정 당시 원문·새/옛 기록을 다시 확인한다. 다른 워커와의 원자적 CAS를 보장하지는 않는다. 실데이터 사본 불변 검증과 실호스트 확인은 미완료다.
