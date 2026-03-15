# NanoClaw 핸드오프 문서 — 2026-03-15

원래 계획(`pure-foraging-fog.md`)과 실제 구현 결과의 차이를 정리한 문서입니다.

---

## 계획 대비 실제 구현 현황

### Part A: 버그 수정

| 항목 | 계획 | 실제 결과 | 비고 |
|------|------|-----------|------|
| A-1 채널 임포트 누락 | `src/channels/index.ts`에 slack/telegram import 추가 | ✅ 이미 완료 (이전 세션) | — |
| A-2 TG 응답 느림 | `POLL_INTERVAL` 1000ms로 단축 | ✅ 이미 완료 (`config.ts: 1000`) | — |
| A-3 스케줄 미실행 | 채널 연결 후 동작 확인 | ⚠️ 미검증 | 09:00 KST 대기 필요 |

**계획에 없었으나 이번 세션에서 추가 수정한 항목:**

| 항목 | 원인 | 수정 내용 | 파일 |
|------|------|-----------|------|
| Slack 재시작 후 메시지 유실 | Socket Mode는 연결 끊김 중 이벤트 재전송 안 함 | `syncMissedMessages()` 추가 — 시작 시 `conversations.history`로 누락분 복구 | `src/channels/slack.ts` |
| TG 중복 메시지 | 재시작 시 cursor 항상 롤백 → 같은 메시지 반복 전송 | `containerHasResponded[jid]` 플래그 — 응답 후 rollback 스킵 | `src/index.ts` |

---

### Part B: 통합 기능

| 항목 | 계획 | 실제 결과 |
|------|------|-----------|
| B-1 LLM 클라이언트 | `src/integrations/llm-client.ts` 신규 생성 | ✅ 이미 완료 (이전 세션) |
| B-2 Daily/Weekly/Monthly Digest | `src/integrations/digest.ts` 신규 생성 | ✅ 이미 완료 (이전 세션) |
| B-3 HR Digest | `src/integrations/hr-digest.ts` 신규 생성 | ✅ 이미 완료 (이전 세션) |
| B-4 비정기 브리핑 `/brief` | `telegram.ts`에 커맨드 핸들러 추가 | ✅ 이미 완료 (이전 세션) |
| B-5 Notion 연동 | 아래 별도 항목 참조 | ✅ 완료 (이번 세션, 수정 포함) |
| B-6 TG 커맨드 `/status`, `/digest`, `/brief` | `telegram.ts`에 구현 | ✅ 이미 완료 (이전 세션) |
| B-7 통합 스케줄러 | `src/integrations/scheduler.ts` 신규 생성 | ✅ 이미 완료 (이전 세션) |
| B-8 환경설정 | `config.ts` 환경변수 확장 | ✅ 이미 완료, `DIGEST_APP_TOKEN` 추가됨 |

#### B-5 Notion 연동 — 계획 대비 실제 변경사항

| 항목 | 원래 계획 | 실제 구현 | 사유 |
|------|-----------|-----------|------|
| 트리거 이모지 | `bookmark` | `pikachu_dancing` | 사용자 요청 변경 |
| 확인 응답 방식 | 슬랙 스레드에 텍스트 메시지 | `reactions.add('pokeball')` | 사용자 요청 변경 |
| `reaction_added` 수신 주체 | 영주 봇 (`SLACK_APP_TOKEN`) | **캡터 봇** (`DIGEST_APP_TOKEN`) | 영주 봇이 전 채널 미가입 → 이벤트 미수신 |
| Notion property명 | `Title`, `Channel`, `Author`, `Source`, `Date` | `메모 내용`, `출처`, `날짜` | 실제 인박스 DB 스키마가 한글 |
| Notion 확인 방식 | 채널 + 저자 프로퍼티로 저장 | 프로퍼티 3개(`메모 내용`, `출처`, `날짜`) + 페이지 본문에 채널/저자/링크 | DB 스키마 미일치 |
| `@notionhq/client` 버전 | `^2.2.0` (계획) | `5.12.0` (실설치) | v5.x에서 `databases.query` 삭제, property 구조 변경 |
| `ChannelOpts` 콜백 | `onReaction?` 추가 계획 | 추가하지 않음 | `reactionApp`이 직접 처리하므로 불필요 |

**추가된 인프라 (계획 없음):**
- `SlackChannel.reactionApp` — 캡터 봇 전용 두 번째 Bolt 인스턴스
- `SlackChannel.setupReactionHandlers(app)` — 어느 App에든 반응 핸들러 등록
- `DIGEST_APP_TOKEN` 환경변수 (캡터 봇 Socket Mode App-Level Token)

---

### Part C: 프로젝트 정리

| 항목 | 계획 | 실제 결과 |
|------|------|-----------|
| C-1 레거시 파일 삭제 | `.mcp.json`, `ecosystem.config.cjs`, `nanoclaw_cmd`, `groups/main/venv/` 등 | ❌ 미완료 — 파일 모두 잔존 |
| C-2 `.env.example` 완성 | 모든 환경변수 포함 | ⚠️ 부분 완료 — `DIGEST_BOT_TOKEN`, `DIGEST_APP_TOKEN` 항목 누락 |
| C-3 `CLAUDE.md` 파일 관리 규칙 | CLAUDE.md에 규칙 추가 | ✅ 이미 완료 (이전 세션) |

---

## 수정된 파일 목록 (이번 세션)

| 파일 | 변경 내용 |
|------|-----------|
| `src/channels/registry.ts` | `ChannelOpts`에 `getLastTimestamp?` 추가 |
| `src/channels/slack.ts` | `reactionApp` 필드 추가, `syncMissedMessages()` 추가, `setupReactionHandlers(app)` 분리, `connect()`/`disconnect()`에 reactionApp 시작/종료 |
| `src/integrations/notion-sync.ts` | property명 한글로 수정(`메모 내용`/`출처`/`날짜`), 확인 방식 `reactions.add('pokeball')`로 변경, 페이지 본문에 채널/저자/permalink 추가 |
| `src/index.ts` | `containerHasResponded` 플래그, `getLastTimestamp` 콜백, shutdown 시 조건부 rollback |
| `.env` | `DIGEST_APP_TOKEN` 추가 |

---

## 현재 아키텍처 — Slack 봇 구성

```
SlackChannel
├── this.app          (SLACK_BOT_TOKEN + SLACK_APP_TOKEN)
│   ├── message 이벤트 처리 (수신/전송)
│   ├── syncChannelMetadata() — 채널명 DB 동기화
│   └── syncMissedMessages() — 재시작 시 누락 메시지 복구
│
└── this.reactionApp  (DIGEST_BOT_TOKEN + DIGEST_APP_TOKEN)  ← 이번 세션 추가
    └── reaction_added 이벤트 처리 → notion-sync.ts → Notion 인박스 저장 + :pokeball: 반응
```

**캡터 봇 Slack 앱 (`A0AKA8593S5`) 설정:**
- Socket Mode: ✅
- Scopes: `reactions:read`, `reactions:write`, `channels:history`, `groups:history`, etc.
- Event Subscriptions: `reaction_added` ✅

---

## Notion 인박스 DB 스키마

DB ID: `0c3496b5-6d0e-4184-bcee-53860cb750ee`
DataSource ID: `01d308bd-c4fa-4f99-bff5-bbc1e2fb65bc`
SDK: `@notionhq/client` v5.12.x (v2.x와 API 구조 다름)

| Property | 타입 | 슬랙 저장 값 |
|----------|------|-------------|
| `메모 내용` | title | 메시지 앞 100자 |
| `출처` | select | `슬랙` (고정) |
| `날짜` | date | 메시지 작성일 |
| `생성일` | created_time | 자동 |
| `분류`, `상태`, `우선순위` | select | (저장 안 함, 기본값) |

페이지 본문: 채널명, 작성자, 원문 permalink, 전체 메시지 인용

---

## 환경변수 현황

```bash
# 이번 세션 추가
DIGEST_APP_TOKEN=xapp-1-A0AKA8593S5-...   # 캡터 봇 Socket Mode

# 이번 세션 변경
NOTION_TRIGGER_EMOJI=pikachu_dancing       # bookmark → pikachu_dancing

# .env.example에 아직 없는 항목 (C-2 미완료)
DIGEST_BOT_TOKEN=                          # 캡터 봇 Bot Token (전 채널 가입된 봇)
DIGEST_APP_TOKEN=                          # 캡터 봇 App-Level Token (Socket Mode)
```

---

## 텔레그램 응답 지연/무응답 수정 (이번 세션 후반)

### 근본 원인

| # | 원인 | 영향 |
|---|------|------|
| 1 | `IDLE_TIMEOUT=18000000` (5시간) | 컨테이너가 응답 후 5시간 동안 슬롯 점유 → 5그룹 대화 시 전체 슬롯 소진 |
| 2 | `notifyIdle()`이 `waitingGroups`를 확인하지 않음 | 다른 그룹이 대기 중이어도 idle 컨테이너가 종료되지 않음 |
| 3 | 폴링 루프 고정 1초 대기 | 메시지 도착 후 최대 1000ms 추가 지연 |
| 4 | 5회 재시도 후 메시지를 조용히 버림 | 사용자가 왜 응답이 없는지 알 수 없음 |

### 수정 내역

| Fix | 파일 | 내용 |
|-----|------|------|
| 1 | `src/group-queue.ts` | `notifyIdle()`: `waitingGroups.length > 0`이면 idle 컨테이너 즉시 종료 |
| 2 | `.env` | `IDLE_TIMEOUT=300000` (5분), `CONTAINER_TIMEOUT=600000` (10분) |
| 3 | `src/message-notifier.ts` (신규) | `notifyNewMessage()` EventEmitter — 순환 의존성 방지를 위해 별도 모듈 |
| 3 | `src/index.ts` | 폴링 대기를 `waitForMessageOrTimeout()`으로 교체 |
| 3 | `src/channels/telegram.ts` | 메시지 저장 후 `notifyNewMessage()` 호출 |
| 3 | `src/channels/slack.ts` | 메시지 저장 후 `notifyNewMessage()` 호출 |
| 4 | `src/group-queue.ts` | `onRetryExhausted` 콜백 필드 + `scheduleRetry()`에서 호출 |
| 4 | `src/index.ts` | `onRetryExhausted` 콜백에서 사용자에게 "⚠️ 메시지 처리에 실패했습니다" 전송 |

---

## 미완료 항목 (다음 세션 백로그)

### 즉시 가능
- [ ] **C-1 레거시 파일 삭제**: `.mcp.json`, `ecosystem.config.cjs`, `nanoclaw_cmd`, `groups/main/venv/`, `groups/main/__pycache__/`, `groups/main/create_daily_file.sh`
- [ ] **C-2 `.env.example`에 항목 추가**: `DIGEST_BOT_TOKEN`, `DIGEST_APP_TOKEN`

### 검증 필요
- [ ] **A-3 스케줄 동작 확인**: Daily Digest 09:00 KST 정상 실행 여부 (로그 확인)
- [ ] **`/digest daily` 수동 실행**: Slack + TG 동시 발송 검증

### 선택적 개선
- [ ] **`:pokeball:` 반응 주체**: 현재 캡터 봇(`captor`) 이름으로 달림 → 영주 봇으로 바꾸려면 `handleReaction`에 `this.app.client` 전달하도록 변경
- [ ] **영주 봇 Digest 채널 가입**: `syncMissedMessages` 시 `not_in_channel` 경고 제거
- [ ] **`/brief` 커맨드 실 동작 검증**: 슬랙 채널 ID → 요약 → TG 응답 흐름 테스트

---

## 검증 체크리스트 현황

| # | 기능 | 상태 |
|---|------|------|
| 1 | 슬랙 봇 연결 + 메시지 응답 | ✅ 동작 확인 |
| 2 | TG 봇 연결 + 응답 | ✅ 동작 확인 |
| 3 | Daily Digest `/digest daily` | ⚠️ 미검증 |
| 4 | HR Digest | ⚠️ 미검증 |
| 5 | Weekly Digest | ⚠️ 미검증 |
| 6 | 비정기 브리핑 `/brief` | ⚠️ 미검증 |
| 7 | Notion 연동 `:pikachu_dancing:` → DB + `:pokeball:` | ✅ 동작 확인 |
| 8 | `/status` TG 커맨드 | ⚠️ 미검증 |
| 9 | 스케줄 09:00 KST 자동 실행 | ⚠️ 미검증 |
| 10 | `npm run build` | ✅ 성공 |
