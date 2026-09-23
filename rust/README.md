# rust/ — 카이브라 AI Rust 구성요소

| 폴더 | 내용 |
|---|---|
| `server/` | `ddolx-server` — 공개 포트 127.0.0.1:3000 게이트웨이(axum). 정적 파일과 `/api/v2` 2개 라우트는 직접, 나머지는 Next(:3001)로 무손실 프록시 |
| `crawler/` | 크롤러(별도 작업자 소유) |

## ddolx-server

```
브라우저·Tailscale(:8444) ─→ 127.0.0.1:3000 ddolx-server ─┬─ /_next/static/*        디스크 직접 (immutable)
                                                          ├─ public/ 실파일          디스크 직접 (max-age=0)
                                                          ├─ /api/v2/health·summary  sourcing.db 읽기 전용 (spawn_blocking)
                                                          └─ 그 외 전부              → 127.0.0.1:3001 Next standalone (스트리밍 프록시)
```

- 왜: Node 의 동기 SQLite 때문에 느린 쿼리 하나(실측 58초)가 도는 동안 정적 파일 요청까지 전부 멈췄다.
  - **지금 효과**: 정적 파일은 Node 가 멈춰도 Rust 가 바로 준다.
  - **아직 아님**: v2 라우트는 `health`·`summary` 2개뿐이고, 지금 화면(Next)은 요약을 Node 에서 읽는다. 읽기 API 격리(쿼리를 블로킹 스레드 풀에서 돌려 다른 요청을 막지 않음)는 화면(Svelte)이 v2 를 부르기 시작할 때부터 효과가 난다.
- 프록시: Host·쿠키·여러 Set-Cookie·상태·본문 그대로, 본문은 버퍼링 없이 프레임 단위 전달, 리다이렉트 비추종. 대기 상한은 연결 5초뿐 — 응답 대기 상한은 없다(이관 전 Next 직결과 같음. 상한을 두면 비멱등 쓰기가 시간 초과 뒤 재시도로 중복될 수 있다). Next 가 죽어 있으면 502 + `{ok:false, reason}`(한국어).
- 압축: Rust 가 만든 응답(텍스트류 정적 파일·v2 JSON)만 Accept-Encoding 에 맞춰 gzip + `Vary: Accept-Encoding`. 프록시 응답은 Next 가 스스로 압축하므로 건드리지 않는다.
- 정적: 없는 파일은 Next 로 넘긴다. `/_next/static/` 아래 탈출 경로(`..`·`%2F`·`\`·`:`)는 404. ETag 는 Next(send)와 같은 약한 ETag(압축 여부와 무관).

### API (`/api/v2`)

| 경로 | 응답 |
|---|---|
| `GET /api/v2/health` | `{ ok: true, node: <Next /api/llm-status 3초 안 응답>, db: <sourcing.db 존재>, version }` |
| `GET /api/v2/summary/{key}` | key ∈ `dbStatus`·`activeSeedTree`·`categoryReport`. 행 있음 200 `{ok:true, key, snapshotDate, computedAt, elapsedMs, data}` · 표/행 없음 200 `{ok:false, reason:"요약 준비 중 — …"}` · 모르는 key 404 · DB 오류 500 `{ok:false, reason:"저장소 조회 실패 — …"}` |

`screen_summary` 표는 Node 수집기(`lib/sourcingCollector.ts`)가 쓴다. 이 서버는 읽기만 한다(`SQLITE_OPEN_READ_ONLY`, DB 파일이 없으면 만들지 않고 500).
새 API 는 `server/src/api.rs` 에 핸들러를 두고 `server/src/lib.rs` `router()` 에 라우트를 더한다.

### 환경 변수 (`scripts/serve.mjs --ensure` 가 넣는다)

| 이름 | 기본 | 뜻 |
|---|---|---|
| `PORT` | 3000 | 바인딩 포트(주소는 127.0.0.1 고정) |
| `KAIBRA_NODE_URL` | `http://127.0.0.1:3001` | Next standalone |
| `KAIBRA_DATA_DIR` | (필수) | `sourcing.db` 폴더 — `%APPDATA%\카이브라 AI\data` |
| `KAIBRA_ROOT` | (필수) | 저장소 루트 — `.next/standalone/...` 정적 경로 계산 |

로그: `%APPDATA%\카이브라 AI\logs\카이브라-AI-serve-rs.log` (Next 는 기존 `카이브라-AI-serve.log`).

### 빌드 · 테스트 · 스테이징

실행 중인 exe 는 Windows 에서 잠긴다. 그래서 빌드는 `target/release`, 실행은 복사본 `target-stage` 로 한다 — 서버가 떠 있어도 빌드는 된다.

```bash
cargo build --release --manifest-path rust/server/Cargo.toml   # → rust/server/target/release/ddolx-server.exe
cargo test --manifest-path rust/server/Cargo.toml               # 통합 테스트(가짜 Next·임시 DB·임시 포트)
node scripts/serve.mjs --stage                                  # target/release → target-stage 복사(실행 중이면 실패 — 먼저 --stop)
```

### 기동 · 정지 · 상태

```bash
node scripts/serve.mjs --ensure   # Next(:3001)·Rust(:3000) 중 빠진 쪽만 기동, 공개 헬스(:3000/api/llm-status)까지 대기
node scripts/serve.mjs --stop     # :3000·:3001 의 이 저장소 프로세스(Rust ddolx-server · Next server.js)만 종료
node scripts/serve.mjs --status   # {"host","port","up","pids","rust":{…},"node":{…}}
```

`--ensure` 는 스테이징된 실행본이 없으면 Next 를 :3000 에 올리지 않고 사유와 함께 exit 1 한다.
:3000 에 이전 구성의 Next 가 떠 있으면 건드리지 않고 `--stop` 을 안내한다.

### 배포(교체) 절차

관제 keepalive(`--ensure`)가 매시 3·8·13…58분에 돈다 — 그 분을 피해 한 줄로 실행한다.

```bash
cargo build --release --manifest-path rust/server/Cargo.toml
node scripts/serve.mjs --stop && node scripts/serve.mjs --stage && node scripts/serve.mjs --ensure
node scripts/serve.mjs --status
```

Next 를 다시 빌드할 때(`npm run build:app`)도 먼저 `--stop` — standalone 폴더가 잠긴다.
