# Agent Queue Prototype

뮤즈와 피클을 무료로 자동화 활용하기 위한 개인용 멀티 에이전트 작업 큐 프로토타입.
공식 API가 없는 개인 에이전트를 직접 호출하지 않고, 작업 큐를 사이에 두고 에이전트가 폴링으로 가져가는 구조다.
설계 근거와 동작 흐름은 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 참고.

## 실행

```bash
AGENT_QUEUE_TOKEN=원하는-토큰 node src/server.js
# 브라우저에서 http://localhost:8787
```

의존성 없음. Node.js 18 이상.

## 테스트

```bash
node tests/smoke.test.js
node tests/e2e.test.js
```

## API

모든 요청에 `Authorization: Bearer <토큰>` 헤더 필요.

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | /api/projects | 프로젝트 목표를 조사·문서·검토 작업으로 분해 |
| POST | /api/tasks | 작업 등록. type은 research, document, code, pickle_call, pickle_web 중 하나 |
| GET | /api/tasks?status=&assignee= | 작업 목록 (peek) |
| POST | /api/take | 가장 오래된 대기 작업 인수 (claimed) |
| POST | /api/tasks/:id/approve | 승인 대기 작업 승인 |
| POST | /api/tasks/:id/status | 상태 전이 |
| POST | /api/tasks/:id/reply | 결과 제출. needsReview면 검토 상태로 |

상태 흐름: approval_required → queued → claimed → running → review → done (실패 시 failed)

## 뮤즈 워커 설정 예시

뮤즈에게 한 번 지시한다.

> 매일 오전 9시와 오후 3시에 작업 큐(주소와 토큰은 Secure Vault 참조)에서 assignee=muse인 대기 작업을 확인해 한 건씩 인수하고, 서브에이전트로 실행·검토한 뒤 결과를 reply로 제출해줘. 승인 필요 작업과 결제·외부 전송은 멈추고 알려줘.

## 피클 핸드오프

pickle_call, pickle_web 작업은 피클 담당으로 자동 배정된다.
피클 미니앱 중계 또는 작업 카드 전달로 결과를 회수해 같은 큐에 reply한다.

## 무료 배포

- Vercel, Render, Fly.io 무료 티어에 올릴 수 있다. 데이터 파일 대신 Supabase 무료 티어 DB로 교체하면 지속성이 생긴다.
- 토큰은 환경 변수로만 관리한다. 코드와 채팅에 넣지 않는다.

## 한계

- 폴링 지연, 뮤즈·피클 무료 한도가 처리량 상한이다.
- 개인용 구조다. 서비스화하려면 실행 엔진을 API 모델과 BYOK로 교체하고 큐 인터페이스는 재사용한다.

## 워커

```bash
QUEUE_URL=http://localhost:8787 AGENT_QUEUE_TOKEN=토큰 node src/worker.js
```

큐를 폴링해 작업을 인수, 실행, 검토, 완료까지 처리한다. 실제 운영에서는 뮤즈 예약 작업이 이 역할을 맡는다.
