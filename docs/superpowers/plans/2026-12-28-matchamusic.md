# MatchaMusic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mac 음악 앱의 재생에 맞춰 가사가 흐르는, 모니터용 로컬 화면을 만든다.

**Architecture:** `server.mjs`가 `127.0.0.1`에서 정적 파일과 작은 JSON API를 제공한다. `music.mjs`는 `osascript`로 음악 앱을 읽고 조작하며, `lyrics.mjs`는 LRCLIB에서 가사를 찾아 정규화한다. 브라우저는 1초마다 상태를 읽고 사이 시간은 계산한다.

**Tech Stack:** Node.js 20+ 표준 라이브러리, `node:test`, HTML/CSS/JS (빌드 없음)

**Spec:** `docs/superpowers/specs/2026-12-28-matchamusic-design.md`

## Global Constraints

- npm 의존성 0개, 빌드 단계 없음, ES 모듈, `"engines": {"node": ">=20"}`
- 서버는 `127.0.0.1`에만 열고 기본 포트는 `4747`, `PORT` 환경 변수로 바꾼다
- 스크립트에 넣는 값은 문자열로 이어 붙이지 않고 `osascript` 인자로 넘긴다
- LRCLIB에는 제목과 가수만 보낸다. `User-Agent`는 `MatchaMusic/<version>`이고 개인정보를 넣지 않는다
- 가사·앨범 아트·음원을 디스크에 남기지 않는다. 테스트에는 직접 쓴 문장만 쓴다
- 화면 문구는 한국어, 코드 주석은 영어로 꼭 필요한 이유만 쓴다
- 테스트는 실제 음악 앱과 네트워크를 쓰지 않는다. 커밋 메시지에 AI 표시를 넣지 않는다
- 서브에이전트는 커밋·푸시하지 않는다. 오케스트레이터가 안전 판단을 거쳐 커밋한다

## Review Focus

- 다른 웹사이트가 `localhost:4747`로 재생 명령을 보내면 거부한다 (Task 1)
- 곡이 바뀌는 순간 늦게 도착한 이전 곡의 가사나 아트는 버린다 (Task 3, 4)
- 음악 앱에서 앞뒤로 건너뛰면 가사도 즉시 그 위치로 간다 (Task 4)
- 제목이 같은 다른 가수의 노래 가사를 보여 주지 않는다 (Task 2)
- `Esc`로 대시보드를 보는 중에 다음 곡으로 넘어가도 무대로 끌려가지 않는다 (Task 3)

---

### Task 1: 음악 앱 연결과 서버

**Files:** Create `package.json`, `LICENSE`(MIT, 2026 whiyoung), `.gitignore`, `music.mjs`, `server.mjs`, `test/server.test.mjs`

**Interfaces (Produces):**

```js
// music.mjs
/** status: 'closed' | 'denied' | 'stopped' | 'paused' | 'playing'
 *  track is null when closed/denied/stopped or when Music refuses to describe it */
getState(): Promise<{status, track: null | {id, title, artist, album, duration}, position, at}>
getPlaylists(): Promise<Array<{id, name, count}>>
playPlaylist(id): Promise<void>
control(action: 'open' | 'playpause' | 'next' | 'previous'): Promise<void>
getArtwork(trackId): Promise<Buffer | null>   // null if that track is no longer current or has no art
// server.mjs
createApp({music, lyrics}): http.Server       // listens only when run directly
```

`position`과 `duration`은 초, `at`은 위치를 읽은 순간의 `Date.now()`다. `id`는 `persistentID`다.

| 경로 | 응답 |
|---|---|
| `GET /api/state` | `getState()` 결과. 동시 요청은 진행 중인 읽기 하나를 공유한다 |
| `GET /api/playlists` | `getPlaylists()` 결과. 음악 앱이 꺼져 있으면 `[]` |
| `POST /api/play` `{playlistId}` | 204. ID가 `/^[0-9A-F]{16}$/`가 아니면 400 |
| `POST /api/control` `{action}` | 204. 표에 없는 동작은 400 |
| `GET /api/artwork?id=` | 이미지와 실제 형식의 `Content-Type`(JPEG/PNG), 없으면 404 |
| `GET /api/lyrics?title=&artist=&duration=` | Task 2에서 연결 |
| 그 외 GET | `public/` 정적 파일. 폴더 밖은 404 |

- [ ] **Step 1: 실패하는 테스트** — 가짜 `music` 객체와 임의 포트로 다음을 확인한다
  - 상태·플레이리스트 JSON 반환, 동시 상태 요청 3개에 `getState` 1회 호출
  - `Host: evil.example` → 403, `Origin: https://evil.example`인 POST → 403, `Origin`이 자기 주소면 204
  - `content-type`이 `application/json`이 아닌 POST → 415, 1KB 넘는 본문 → 413, 깨진 JSON → 400
  - 잘못된 플레이리스트 ID와 동작 → 400이고 `music`은 호출되지 않음
  - `/../package.json`과 `/%2e%2e/package.json` → 404
  - `music`이 던지면 500 JSON이고 서버는 계속 응답
- [ ] **Step 2:** `node --test` → 실패 확인
- [ ] **Step 3: 구현**
  - 상태는 JXA 한 번으로 읽는다. `running()`이 거짓이면 다른 속성을 읽지 않는다(읽으면 앱이 켜진다)
  - `-1743` 오류는 `denied`, 현재 곡을 읽지 못하는 오류는 `track: null`로 바꾼다. `osascript`는 10초 뒤 중단한다
  - 플레이리스트는 `specialKind`가 `none`이고 곡이 있는 것만 음악 앱 순서대로 준다
  - 아트는 AppleScript `raw data`를 `mkdtemp` 임시 파일로 받아 읽고 즉시 지운다. 마지막 한 곡만 메모리에 둔다
  - `open`은 `open -ga Music`이다. 직접 실행하면 주소를 출력하고, 포트가 사용 중이면 `PORT` 사용법을 알려 주고 종료한다
- [ ] **Step 4:** `node --test` → 전부 통과, 경고 없음
- [ ] **Step 5:** 실제 음악 앱에서 `/api/state`, `/api/playlists`, `/api/artwork`를 읽기 전용으로 확인한다. 재생은 건드리지 않는다

### Task 2: 가사

**Files:** Create `lyrics.mjs`, `test/lyrics.test.mjs`; Modify `server.mjs`, `test/server.test.mjs`

**Interfaces (Produces):**

```js
parseLrc(text): Line[]
parseLyricsfile(yaml): Line[]        // only the subset LRCLIB emits
pickRecord(records, {title, artist, duration}): record | null
createLyrics({fetch}): { find({title, artist, duration}): Promise<Line[] | null> }
// Line = {start, end, words: [{text, start, end}]}  seconds; text keeps its trailing space
```

`GET /api/lyrics` → `{lines: Line[] | null}`. LRCLIB 오류는 502.

- [ ] **Step 1: 실패하는 테스트**
  - LRC: `[00:01.50]`와 `[00:01.500]`, 한 줄에 시각 여러 개, 메타 태그 무시, 시간순 정렬, 빈 줄은 앞 줄을 끝내고 결과에서 빠짐
  - LRC 줄은 단어 시간을 글자 수 비율로 나눈다. 한 줄이 켜지는 시간은 `min(다음 줄까지, 글자 수 × 0.35초 + 0.5초)`다
  - 띄어쓰기 없는 일본어·중국어 줄은 글자 단위로 나눈다
  - Lyricsfile: 따옴표 없는 값, 작은따옴표(`''` 풀기), 큰따옴표, `words`가 없는 줄. 단어의 끝은 다음 단어의 시작, 마지막은 줄의 끝
  - 깨진 Lyricsfile이면 `syncedLyrics`로 대신한다
  - `pickRecord`: 길이 차 3초 이내의 싱크 가사만, 단어 싱크 우선, 그다음 길이 차가 작은 것
  - `pickRecord`: 제목은 괄호·`feat.`·대소문자·공백·기호를 뺀 뒤 비교한다. 가수가 다르면 제외하되, 한쪽만 한글이면(`아이유`/`IU`) 허용한다
  - `find`: 제목+가수로 찾고, 맞는 것이 없으면 제목만으로 한 번 더 찾는다. 결과(없음 포함)는 최근 50곡까지 메모리에 두고, 오류는 기억하지 않는다
  - `find`: 429면 `Retry-After` 동안 요청하지 않고 오류를 던진다. 요청은 8초 뒤 중단한다
- [ ] **Step 2:** `node --test` → 실패 확인
- [ ] **Step 3:** 구현하고 서버에 연결. `title`·`artist`가 비었거나 `duration`이 양수가 아니면 400
- [ ] **Step 4:** `node --test` → 전부 통과
- [ ] **Step 5:** 실제 LRCLIB에서 `Ditto/NewJeans/186`은 단어 싱크, `밤편지/아이유`는 줄 싱크가 나오는지 줄 수만 출력해 확인한다. 가사는 출력하지 않는다

### Task 3: 대시보드와 화면 전환

**Files:** Create `public/index.html`, `public/style.css`, `public/app.js`, `public/logic.js`, `test/logic.test.mjs`

**Interfaces (Produces):**

```js
// public/logic.js — pure, no DOM
nextView(view, prev, next): 'dashboard' | 'stage'   // prev/next: state from /api/state, prev null on first load
positionAt(state, now): number                       // playing: position + (now - at)/1000, clamped to [0, duration]
```

- [ ] **Step 1: 실패하는 테스트**
  - `nextView`: 첫 로드에 재생 중 → 무대, 멈춤→재생 → 무대, 재생 중 곡 변경 → 현재 화면 유지, 일시정지 → 유지, 정지·종료·거부 → 대시보드
  - `positionAt`: 재생 중 진행, 일시정지 고정, 곡 길이에서 멈춤
- [ ] **Step 2:** `node --test` → 실패 확인
- [ ] **Step 3: 구현**
  - 대시보드: 순흑 배경, 플레이리스트 이름을 초대형 굵은 글자 목록으로(이름과 곡 수), 아래에 지금 재생 중 막대. 막대를 누르면 무대로 간다
  - 플레이리스트를 누르면 재생하고 전체 화면을 요청한다. 전체 화면 실패는 무시한다
  - 상태별 안내 문구와 "음악 앱 열기" 버튼은 설계서의 실패 처리 표를 따른다
  - 상태는 앞 요청이 끝난 뒤 1초 후에 다시 읽는다. 곡 이름 등은 `textContent`로만 넣는다
  - 무대에는 앨범 아트, 제목, 가수와 이전·재생·다음·대시보드·전체 화면 버튼을 둔다. 버튼은 `<button>`과 `aria-label`, 보이는 포커스 표시를 쓴다
  - 단축키 `Esc`·`F`·`Space`. 버튼에 포커스가 있으면 `Space`를 가로채지 않는다
  - 전환은 확대와 흐림으로 0.8초, "동작 줄이기"면 단순 페이드
- [ ] **Step 4:** `node --test` → 전부 통과

### Task 4: 가사 무대

**Files:** Create `public/stage.js`, `README.md`; Modify `public/index.html`, `public/style.css`, `public/app.js`, `public/logic.js`, `test/logic.test.mjs`

**Interfaces:** Consumes `positionAt`, `GET /api/lyrics`, `GET /api/artwork`. Produces:

```js
// logic.js
lineIndexAt(lines, t): number        // last line with start <= t, -1 before the first
pickColors(rgba: Uint8ClampedArray): [string, string, string]   // vivid colors, never near-black; grey art gives soft greys
```

- [ ] **Step 1: 실패하는 테스트**
  - `lineIndexAt`: 첫 줄 전 `-1`, 정확히 시작 시각, 줄 사이, 뒤로 이동
  - `pickColors`: 빨강·파랑 그림에서 두 색이 나옴, 검은 그림과 회색 그림도 유효한 색 3개
- [ ] **Step 2:** `node --test` → 실패 확인
- [ ] **Step 3: 구현**
  - `requestAnimationFrame`으로 현재 줄과 단어를 갱신한다. 현재 줄은 크고 밝게 가운데, 지난 줄은 위로 흐려지고 다음 줄은 어둡게 보인다
  - 단어는 켜질 때 왼쪽에서 오른쪽으로 채워지며 살짝 떠오른다. 움직임은 `transform`·`opacity`·배경 위치만 바꾼다
  - 글자 크기는 화면에 맞춰 커지고, 긴 줄은 줄바꿈한다. 단어 중간에서 끊지 않는다(`word-break: keep-all`, 넘치면 끊음)
  - 가장자리 빛은 앨범 색 3개로 천천히 움직인다. 색은 32×32 캔버스에서 뽑는다
  - 간주가 5초를 넘으면 점 세 개로 진행을 보여 준다
  - 가사가 없으면 앨범 아트와 제목을 크게 보여 준다. 오류면 15초 뒤 같은 곡일 때만 다시 시도한다
  - 응답이 왔을 때 곡 ID가 바뀌었으면 버린다
  - 무대에서 재생 중이면 Wake Lock을 잡고, 탭이 다시 보이면 다시 잡는다. 3초간 움직임이 없으면 커서와 버튼을 숨긴다
  - README: 소개, 실행법, 처음 뜨는 자동화 권한, 단축키, 전체 화면 제약, LRCLIB로 보내는 정보, macOS 확인 범위, 가사 권리와 MIT 범위
- [ ] **Step 4:** `node --test` → 전부 통과
- [ ] **Step 5 (오케스트레이터):** 직접 쓴 가사를 주는 가짜 서버로 1920×1080, 3840×2160, 1280×720 화면을 캡처하고, 실제 음악 앱으로도 확인한다
