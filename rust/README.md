# rust/ — 카이브라 AI Rust 구성요소

| 폴더 | 내용 |
|---|---|
| `server/` | `ddolx-server` — 공개 포트 127.0.0.1:3000 게이트웨이(axum). 정적 파일·새 화면 `/v2`(Svelte SPA)·`/api/v2` 네이티브 라우트는 직접, 나머지는 Next(:3001)로 무손실 프록시 |
| `crawler/` | 크롤러(별도 작업자 소유) |

## ddolx-server

```
브라우저·Tailscale(:8444) ─→ 127.0.0.1:3000 ddolx-server ─┬─ /_next/static/*        디스크 직접 (immutable)
                                                          ├─ public/ 실파일          디스크 직접 (max-age=0)
                                                          ├─ /v2/*                   ui/build (Svelte SPA, 없는 경로는 index.html)
                                                          ├─ /api/v2/(네이티브 표 참고) sourcing.db 읽기 풀 · 쓰기 연결 1개 (spawn_blocking)
                                                          ├─ /api/v2/events          SSE — Node /api/v2/status 를 서버 안에서 읽어 바뀔 때만
                                                          └─ 그 외 전부(Node 의 /api/v2/* 포함) → 127.0.0.1:3001 Next standalone (스트리밍 프록시)
```

- 왜: Node 의 동기 SQLite 때문에 느린 쿼리 하나(실측 58초)가 도는 동안 정적 파일 요청까지 전부 멈췄다.
  - **지금 효과**: 정적 파일은 Node 가 멈춰도 Rust 가 바로 준다.
  - **v2**: 새 화면(`ui/`, Svelte)이 부르는 순수 DB·파일 읽기와 단순 DB 쓰기는 Rust 네이티브, 외부 호출이 얽힌 것은 Node(`app/api/v2/**`)다(명세 ui/README.md A-7, 계약 ui/src/lib/api/contract/*). Rust 라우터에 없는 `/api/v2/*` 는 그대로 Next 로 간다. 옛 Next 화면은 여전히 Node 에서 읽는다.
- 프록시: Host·쿠키·여러 Set-Cookie·상태·본문 그대로, 본문은 버퍼링 없이 프레임 단위 전달, 리다이렉트 비추종. 대기 상한은 연결 5초뿐 — 응답 대기 상한은 없다(이관 전 Next 직결과 같음. 상한을 두면 비멱등 쓰기가 시간 초과 뒤 재시도로 중복될 수 있다). Next 가 죽어 있으면 502 + `{ok:false, reason}`(한국어).
- 압축: Rust 가 만든 응답(텍스트류 정적 파일·v2 JSON)만 Accept-Encoding 에 맞춰 gzip + `Vary: Accept-Encoding`. 프록시 응답은 Next 가 스스로 압축하므로 건드리지 않는다.
- 정적: 없는 파일은 Next 로 넘긴다. `/_next/static/` 아래 탈출 경로(`..`·`%2F`·`\`·`:`)는 404. ETag 는 Next(send)와 같은 약한 ETag(압축 여부와 무관).

### API (`/api/v2` 네이티브 — 번호는 ui/README.md A-7)

| # | 경로 | 소스 | 응답·대응 TS |
|---|---|---|---|
| — | `GET /api/v2/health` | api.rs | `{ ok: true, node: <Next /api/llm-status 3초 안 응답>, db: <sourcing.db 존재>, version }` |
| — | `GET /api/v2/summary/{key}` | api.rs | key ∈ `dbStatus`·`activeSeedTree`·`categoryReport`. 행 있음 200 · 표/행 없음 200 `{ok:false, reason:"요약 준비 중 — …"}` · 모르는 key 404 · DB 오류 500 |
| 1 | `GET /api/v2/me` | session.rs | 쿠키 `kaibra_worker` 의 이름(lib/worker.ts workerNameFromCookie) |
| 2 | `GET /api/v2/session/recent` | session.rs | 이름별 마지막 접속 5명(recentWorkers) |
| 3 | `POST /api/v2/session` | session.rs | 이름 저장 — 쿠키(Next 와 같은 바이트) + access_log 1줄(쓰기 연결), 기록 실패는 logReason |
| 5 | `GET /api/v2/events` | events.rs | SSE — 연결이 있을 때만 Node `/api/v2/status` 를 2초마다 읽어 바뀔 때만 `status`(asOf 빼고 비교), 20초 `ping` |
| 9 | `GET /api/v2/sourcing/tree` | sourcing.rs | 큐레이션 시장 › 상위 › 중위(키워드 수 = categoryReport 요약, 통과 수 = keyword_score) |
| 10 | `GET /api/v2/sourcing/keywords` | keywords.rs | 공용 키워드 표 — recommend(recommendKeywords)·cat(categoryKeywords)·starred·search(채점분 ∪ keyword_lookup), 필터 뒤 최대 400행 |
| 13 | `POST /api/v2/sourcing/keywords/{kw}/watch` | sourcing.rs | ★ 확정/숨김/해제 — watchlist(없으면 저장분으로 새 줄) + access_log |
| — | `GET /api/v2/auth/me` | auth.rs | `{role: owner·partner·null, name}` — 두 포트 모두 |
| — | `POST /api/v2/auth/login` | auth.rs | `{name, password}` → 세션 쿠키 `ddolx_session`(30일). 틀리면 401 "남은 시도 N번", IP 10분 5회 실패면 429 잠김, 승인 전·차단 403 |
| — | `POST /api/v2/auth/logout` | auth.rs | 이 기기 세션 삭제 |
| — | `POST /api/v2/auth/requests` | auth.rs | 가입 요청 `{name 2~12자, password 8~128자, note ≤40자}` → pending + 요청 쿠키 `ddolx_request`(7일). 중복 409 · 예약 이름 400 · 요청 받기 끔 403 · IP 10분 5회 429 · 거절된 IP 24시간 429 · 대기 20건 503 |
| — | `GET·DELETE /api/v2/auth/requests/mine` | auth.rs | 대기 화면 상태(pending·active·rejected·blocked). active 면 **한 번** 세션을 만들어 준다(`entered: true`). DELETE = 대기 중 요청 취소 |
| — | `GET /api/v2/people` | auth.rs | 🔒주인 — 가입 요청(이름·한마디·IP·기기·24시간 로그인 실패) + 계정(상태·마지막 접속·세션 수) |
| — | `POST /api/v2/people/{id}/{action}` | auth.rs | 🔒주인 — approve · reject · logout-all · block · unblock(차단·거절·로그아웃시키기 = 세션 전부 삭제). 안 맞는 상태 409 |
| — | `GET /api/v2/activity?who=&kind=` | auth.rs | 🔒주인 — 계정·로그인 기록 최근 500줄(kind = login·account). 쿠팡 쓰기 기록(Node 소유)은 화면이 합친다 |
| — | `GET·PUT /api/v2/security` | auth.rs | 🔒주인 — `{signupOpen}` 가입 요청 받기 |

- 읽기는 `SQLITE_OPEN_READ_ONLY` 풀(DB 파일이 없으면 만들지 않는다). 쓰기(access_log·watchlist)는 풀과 분리된 **쓰기 연결 1개**
  (`SQLITE_OPEN_READ_WRITE`, CREATE 없음, journal_mode=WAL 확인, busy_timeout 5초, 뮤텍스로 한 번에 하나, spawn_blocking).
  **표는 만들지 않는다** — 스키마 소유자는 Node(`lib/sourcingSchema.ts`)이고, 표가 없으면 사유를 돌려준다.
- 큐레이션 시장·법무 규칙표는 **돌고 있는 Next 가 읽는 복사본**(`<ROOT>/.next/standalone/defaults/`)을 읽는다(법무는 `<KAIBRA_DATA_DIR>/legal_gates.json` 이 있으면 그것 — readableDataPath 규칙).
  `defaults/` 를 고친 뒤에는 `npm run build:app`(prepare-standalone 이 복사)해야 두 서버가 같은 값을 본다. Node 를 은퇴시킬 때 `<ROOT>/defaults` 로 옮길지 다시 본다.
- 켜진 시장은 `<KAIBRA_DATA_DIR>/settings.json` sourcingFocus(lib/settings.ts 의 dataPath — KAIBRA_CONFIG_DIR 가 아니다).
- TS 가 정본인 규칙(이름 규칙·쿠키·recommendKeywords·categoryKeywords·keywordScores·portfolioVerdict·등급·readSettings·poolExclusion·setWatchStatus)은
  `tests/equivalence.rs` 가 TS 로 뽑은 기대값(`tests/fixtures/expected.json`·`pool_exclusion_cases.json`, 같은 픽스처 DB `sourcing.sql`)과 대조한다.
  `src/unicode_other.rs` 는 Node 에서 뽑은 `\p{C}` 표다(생성물 — 머리말의 명령으로 다시 뽑는다).
- 새 API 는 모듈에 핸들러를 두고 `server/src/lib.rs` `router()` 에 라우트를 더한다.

### 동업자 접근 (ui/README.md E-2)

Funnel 과 serve 는 둘 다 127.0.0.1 로 들어와 주소로 못 가른다 — **포트로 가른다.**

```
대표님 기기 ─ tailscale serve(:8444, 테일넷 전용) ─→ 127.0.0.1:PORT(3000)              주인 포트 = 전부 주인
친구       ─ tailscale funnel(:443, 공개 https)  ─→ 127.0.0.1:KAIBRA_PUBLIC_PORT(3100) 공개 포트 = 로그인한 동업자만
```

- 공개 포트: 로그인 없이 열리는 것은 `/v2/*`(로그인 화면)·`/api/v2/auth/*` 뿐. 나머지는 API 401 · 화면 303 → `/v2/login`.
  주인 전용(`/api/v2/{people,activity,security,session}` · `/settings` · `/api/config` · `POST /api/settings`)은 API 403 · 화면 303 → `/v2/denied`.
  Tailscale-User-* 헤더는 지우고, 쓰기 요청의 Origin 이 Host 와 다르면 403. 뒤(Next·핸들러)로 넘길 때 로그인 쿠키는 빼고
  `kaibra_worker` 를 로그인한 사람 이름으로 고정한다 — 기존 기록(approvals.log·access_log)이 그대로 "누가"를 남긴다.
- 주인 포트: 들어온 요청은 전부 주인(작업자 이름 쿠키가 없으면 "대표"). `Tailscale-Funnel-Request` 헤더가 붙은 요청은 403(Funnel 이 이 포트를 잘못 가리킨 사고 방어 — 헤더 이름은 배포 때 실측).
- 저장소 `<KAIBRA_DATA_DIR>/auth.db`(Rust 소유, 처음 쓸 때 표를 만든다). 비밀번호 argon2id, 세션·요청 토큰은 SHA-256 해시만. 접속 IP 는 X-Forwarded-For 의 마지막 값(Funnel 이 붙인 값).
- 켜는 순서: ① `serve.mjs` 가 `KAIBRA_PUBLIC_PORT` 기본 3100 으로 기동(환경 변수로 덮어쓸 수 있다) ② `tailscale funnel --bg --https=8443 http://127.0.0.1:3100`
  (443 은 이 PC 의 다른 서비스(:4600)가 tailnet 전용으로 쓴다 — 친구 링크 = `https://node.tail9d635c.ts.net:8443/v2/login`)
  ③ **주인 포트(3000)는 절대 funnel 하지 않는다.** 끌 때 `tailscale funnel --https=8443 off`.

### 새 화면 `/v2`

`<KAIBRA_ROOT>/ui/build`(SvelteKit 정적 빌드, base `/v2`). `/v2/_app/immutable/*` = `public, max-age=31536000, immutable` + gzip,
`index.html` = `no-cache`, 그 밖 실파일 = `public, max-age=0`(ETag). 파일이 없는 `/v2/*` 는 index.html(SPA), 단 `/v2/_app/*` 는 404.
빌드가 없으면 503 + 사유.

### 환경 변수 (`scripts/serve.mjs --ensure` 가 넣는다)

| 이름 | 기본 | 뜻 |
|---|---|---|
| `PORT` | 3000 | 주인 포트(주소는 127.0.0.1 고정) — 로컬·`tailscale serve` 만 |
| `KAIBRA_PUBLIC_PORT` | (없음) | 공개 포트 — `tailscale funnel` 만 가리킨다. 없으면 열지 않는다. PORT 와 같으면 기동 거부 |
| `KAIBRA_NODE_URL` | `http://127.0.0.1:3001` | Next standalone |
| `KAIBRA_DATA_DIR` | (필수) | `sourcing.db`·`auth.db` 폴더 — `%APPDATA%\카이브라 AI\data` |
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

### 옛 화면 → 새 화면(2026-09-24)

게이트웨이가 옛 화면 **주소**(GET·HEAD — `/` · `/sourcing/**` · `/products` · `/products/new` · `/orders` · `/cs` · `/ops` · `/profit` · `/tax` · `/partner` · `/growth` · `/settings`)를
새 화면(`/v2/…`)으로 302 한다(src/legacy.rs — 표와 시험이 한 곳). `/api/**`·`/_next/**`·정적 파일은 그대로 Next 로 간다(v2 어댑터가 옛 API 라우트를 부른다).
PC 반영은 `powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1` 한 줄(받기 → ui·Next·Rust 빌드 → 서버 교체 → 바탕화면 바로가기 정리 → 새 화면 열기).
바탕화면 바로가기만 다시 만들 때는 `scripts\desktop-shortcut.ps1`(`-WhatIf` 로 지울 목록만 보기) — 바로가기는 `scripts\open-app.vbs`(서버 확인 → Edge/Chrome 앱 창으로 `/v2`).
Electron 설치본(`DDOL X 윙스.exe`)은 Next 만 띄우므로 새 화면이 없다 — 바로가기 정리에서 함께 지운다(설치 제거는 따로).

### 배포(교체) 절차

관제 keepalive(`--ensure`)가 매시 3·8·13…58분에 돈다 — 그 분을 피해 한 줄로 실행한다.

```bash
cargo build --release --manifest-path rust/server/Cargo.toml
node scripts/serve.mjs --stop && node scripts/serve.mjs --stage && node scripts/serve.mjs --ensure
node scripts/serve.mjs --status
```

Next 를 다시 빌드할 때(`npm run build:app`)도 먼저 `--stop` — standalone 폴더가 잠긴다.

## kaibra-crawler

`rust/crawler` — 상품 수집기. 옛 Python 수집기(incoming_crawlers·PyInstaller, 2026-09-23 은퇴)와 **같은 CLI·stdout JSON 계약**이라
`lib/crawlerBridge.ts` 가 그대로 부른다(`KAIBRA_CRAWLER_PATH` 또는 `crawler-dist/kaibra-crawler.exe`).

- 소스: naver·1688 = HTTP(reqwest), coupang·aliexpress·temu = 헤드리스 브라우저를 DevTools 프로토콜로 구동(chromedriver 없음).
  소스는 순차 실행, stdout 은 JSON 한 덩어리, 로그는 stderr.
- 브라우저 엔진: `--engine moli|chrome` → 환경변수 `KAIBRA_BROWSER_ENGINE` → 기본 **moli**. 잘못된 값은 종료 코드 2.
  moli(https://github.com/lexmount/moli) 경로: `KAIBRA_MOLI_PATH`(설정 시 그 경로만) → PATH 의 `moli.exe` →
  `%LOCALAPPDATA%\Moli\bin\moli.exe`. 못 찾거나 실패하면 Chrome 으로 넘어가지 않고 그 소스를 실패로 기록한다.
  moli 는 `moli serve --host 127.0.0.1 --port 0 --layout --user-agent <UA>` 단일 프로세스(`--layout` 필수 — 가시성 판정).
  moli 는 `file://` 이동을 거부하고, Accept-Language 는 CDP `Emulation.setUserAgentOverride` 로 Chrome `--lang` 과 같게 맞춘다.
  moli 는 fake UA 풀의 **데스크톱 항목(2,090/6,933)만** 쓴다 — 모바일 알리 페이지의 상품 카드를 그리지 못해 0건이 된다.
- Chrome 은 전용 임시 프로필(`%TEMP%\kaibra-crawler-chrome-*`)로 띄운다. 끝날 때 종료하는 것은 (1) 수집기가 띄운
  Chrome 본 프로세스(자기 `Child` 핸들)와 (2) 그 아래 `chrome.exe` 중 **핸들을 먼저 연 뒤** 다시 찍은 프로세스 목록에서
  부모 PID 가 이어지고, 핸들로 읽은 생성 시각이 부모(→본 프로세스)보다 늦은 것뿐이다. 부모 PID 만 맞고 부모보다 먼저
  생긴 프로세스(PID 재사용으로 섞인 사용자 Chrome 등)는 핸들만 닫고 종료하지 않는다.
- 수집기 자신은 "핸들이 닫히면 전부 종료" 작업 개체에 들어가 있어, 수집기가 강제 종료되면 수집기가 띄운 자식 프로세스
  (Chrome 포함)도 함께 끝난다. 임시 프로필은 2초 안에 못 지우면 남겨 두고 다음 실행 때 30분 넘은 것만 지운다.
- 실행 전체 시간 예산: naver 만이면 80초, 그 밖이면 330초(브리지 제한 90초·6분보다 짧게). 넘기면 남은 소스를
  "시간 예산 소진" 실패로 기록하고 JSON 을 낸다.

```
npm run build:crawler   # cargo build --release + crawler-dist 로 복사
npm run test:crawler    # cargo test
```
