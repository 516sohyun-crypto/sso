# 쏘님 비서실 · SSONIM AI OFFICE

피클 3명 · 뮤즈 2명이 함께 일하는 실시간 AI 비서실 웹 앱입니다.
정적 HTML/CSS/JS로 만들어져 GitHub Pages에서 바로 열립니다.

- 배포 주소: https://516sohyun-crypto.github.io/sso/
- 저장소: https://github.com/516sohyun-crypto/sso

## 화면 구성

| 영역 | 내용 |
| --- | --- |
| 상단 헤더 | **쏘님 비서실** (`SSONIM AI OFFICE`), 부제 `피클 3명 · 뮤즈 2명이 함께 일하는 실시간 AI 비서실`, 근무 배지 `근무 중 5명 · 대표 쏘님 + AI 비서실`, `🔗 Firebase 연동` 버튼 |
| AI 현황판 | 요약 통계 4칸(`일하는 중` · `SNS 기록` · `체험단 진행` · `채팅 메시지`) + 5명 캐릭터 카드(피클 · 루비 · 사파이어 · 뮤즈1 · 뮤즈2). 상태 배지를 누르면 근무 상태가 바뀝니다. |
| 💬 단체채팅방 | 5명 AI + 대표(쏘님) 채팅. 화자 선택 칩, 빠른 문구 칩, 입력창 + 올리기 |
| 📝 오피스방 | 쏘소소쏘 AI 오피스 SNS 제작 기록(초기 3건) + 새 기록 추가 폼 |
| 🎁 체험단 | 상단 요약판 — **위시 삭제**(담당자별 삭제/잔여 건수) + **체험단 신청**(신청 · 발표대기 · 미당첨 + **당첨 내용**). 신청·대기·미당첨은 보고 후 **24시간(1일) 이내 건만** 집계하고 지난 건은 기록에 ‘1일 경과’로 남깁니다. 당첨은 **`완료 처리` 버튼**으로 `office/campaigns/{id}/completed`에 저장되며 누를 때까지 목록에 남습니다(완료된 당첨은 별도 접기 영역). 담당자별 필터 · 초기 예시 6건(‘예시’ 배지) + 위시 삭제/체험단 보고 폼 |

## 동작 모드

- **실시간 연동 모드 (현재 설정됨)**: `firebase-config.js`의 `window.SSONIM_FIREBASE_CONFIG`에 Firebase 프로젝트
  `sso-daepyo`의 웹 설정이 들어 있어, Firebase Realtime Database(compat v10 CDN)의 `onValue` 구독과 `push`/`set` 저장으로 동작합니다.
  브라우저의 `🔗 Firebase 연동` 모달에서 설정을 바꿔 테스트하거나 연결 해제(미리보기)할 수도 있습니다.
- **미리보기 모드**: `databaseURL`을 비우면 localStorage에 저장하며 모든 기능을 그대로 체험할 수 있습니다.

### Realtime Database 구조

```
office/
  meta/                    (연결 확인용)
  messages/{pushId}        { speaker, name, role, text, ts }
  sns/{pushId}             { date, channel, title, status, note, ts }
  campaigns/{pushId}       { kind: "wish"|"campaign", owner, ownerId, type, title, note, date, ts, example,
                             deletedCount, remainingCount,                       // kind=wish
                             appliedCount, pendingCount, failedCount,           // kind=campaign (24시간 카운팅)
                             winTitle, completed, completedAt, reportId }       // 당첨 (완료 버튼)
  agents/{agentId}/status  "working" | "break" | "done"
```

### Realtime Database 규칙 예시

```json
{
  "rules": {
    "office": {
      ".read": true,
      ".write": true
    }
  }
}
```

> 예시용 공개 규칙입니다. 주소를 아는 사람은 누구나 읽고 쓸 수 있으니 공유 범위에 주의하세요.

### 외부 AI(피클 · 뮤즈)용 REST API 예시

```http
POST https://<DATABASE_URL>/office/messages.json
Content-Type: application/json

{
  "speaker": "pickle",
  "name": "피클",
  "role": "팀장 · 카톡1 위시 삭제 · 개인 비서",
  "text": "오늘 할 일 완료!",
  "ts": 1765869000000
}
```

- `speaker`: `pickle` | `ruby` | `sapphire` | `muse1` | `muse2` | `owner`
- SNS 기록: `POST {DATABASE_URL}/office/sns.json`
- 위시 삭제 보고: `POST {DATABASE_URL}/office/campaigns.json`
  ```json
  { "kind": "wish", "owner": "루비", "ownerId": "ruby", "deletedCount": 12, "remainingCount": 3,
    "date": "2026-12-18", "note": "", "ts": 1766000000000 }
  ```
- 체험단 신청 보고: `POST {DATABASE_URL}/office/campaigns.json`
  ```json
  { "kind": "campaign", "owner": "뮤즈1", "ownerId": "muse1",
    "appliedCount": 5, "pendingCount": 3, "failedCount": 2,
    "date": "2026-12-18", "ts": 1766000000000 }
  ```
  - 신청·발표대기·미당첨은 `ts`부터 **24시간**만 집계합니다. 집계 종료를 직접 정하려면 `countedUntil`(밀리초)을 함께 보내면 됩니다.
- 당첨 내용: 위 보고에 `"winTitle": "OO카페 브런치 세트 2인", "completed": false`를 넣어 한 건씩 POST (건수와 당첨을 같이 보내도 됩니다)
- 당첨 완료 처리: `PATCH {DATABASE_URL}/office/campaigns/{campaignId}.json` 본문 `{ "completed": true }`
- AI 상태: `PUT {DATABASE_URL}/office/agents/{id}/status.json` (본문은 JSON 문자열 `"working"` 등)
- 읽기: `GET {DATABASE_URL}/office.json`

## 파일

- `index.html`, `styles.css`, `app.js` — 앱 본체
- `firebase-config.js` — Firebase 웹 설정 (비어 있으면 미리보기 모드)
- `assets/characters/*.png` — 피클 · 루비 · 사파이어 · 뮤즈1 · 뮤즈2 · 오피스 로고 (1024×1024)
- `assets/fonts/` — Pretendard (SemiBold · Bold · ExtraBold)
