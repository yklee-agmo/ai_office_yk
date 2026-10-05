# 🌱 AI Office

Claude Code 세션들을 2.5D 아이소메트릭 농장 오피스의 **농부 직장인**으로 보여주는 개인용 웹 앱.
세션이 일하면 🌱농장, 계획·대화 중이면 🏢사무공간, 쉬거나 한도에 걸리면 ☕휴게실, 끝나면 🌳야외로 걸어갑니다.
오래 일한 세션은 물뿌리개 → 곡괭이 → 트랙터로 숙련도가 오르고, 서브에이전트는 견습생으로 나타납니다.

- 기획서: [docs/SPEC.md](docs/SPEC.md) · 아트 규격: [art/STYLE_GUIDE.md](art/STYLE_GUIDE.md)

## 요구 사항
- Node.js 22.18 이상 (TypeScript를 빌드 없이 실행, 내장 `node:sqlite` 사용) — Windows / Ubuntu
- Claude Code

## 실행

```bash
npm run setup            # 패키지 설치 + 이 PC의 Claude 설정에 hook 등록 + 화면 빌드
npm run service:install  # 로그인할 때 서버가 자동으로 켜지게 (지금도 바로 시작) → http://127.0.0.1:4848
```

- 자동 시작: Windows는 작업 스케줄러(권한이 없으면 시작프로그램 폴더), Ubuntu는 systemd 사용자 서비스.
  `npm run service:status` / `service:logs` / `service:uninstall`. 직접 실행하려면 `npm start`(이미 켜져 있으면 조용히 종료).
- 서버가 꺼져 있는 동안의 이벤트는 hook이 `~/.ai-office/spool.jsonl`에 쌓아 두고, 서버가 켜질 때 원래 시각 순서대로 반영합니다.
- PC를 재시작해도 층·계정·세션 기록(이름, 숙련도)이 남고, `claude --resume`으로 다시 연 세션은 같은 농부로 이어집니다.
  더 이상 돌지 않는 세션은 "완료 후 대기"로 정리되고, 웹 세션의 자동 push 예약도 다시 잡힙니다.

> **hook은 git에 들어 있지 않습니다.** hook은 PC마다(계정마다) 있는 Claude 사용자 설정(`~/.claude/settings.json`,
> 추가 계정은 그 계정 폴더)에 저장되고, 이 저장소의 **절대 경로**를 가리킵니다. 그래서
> **다른 PC에서 clone했을 때, 폴더를 옮겼을 때** 는 `npm run setup`(또는 `npm run hooks:install`)을 다시 실행하세요.
> 잊어도 괜찮습니다: 서버가 시작할 때 점검해서, hook이 없거나 예전 폴더를 가리키면 화면 위쪽에 **[지금 설치]** 버튼이 뜹니다.
> 설치·제거 전에는 설정 파일을 백업하고, 다른 hook은 건드리지 않습니다.

이후 아무 터미널/IDE에서 `claude`를 실행하면 엘리베이터에서 농부가 나옵니다.

- **층**: 프로젝트(git 저장소)마다 한 층. 왼쪽 엘리베이터 패널에서 층을 고릅니다 (⚠ 확인 필요, ● 작업 중, 📦 미push 커밋).
- **상세 패널**: 농부를 클릭하면 상태·숙련도·최근 기록·브랜치가 나옵니다.
- **＋ 새 작업**: 지금 층의 프로젝트에서 Claude 세션을 시작합니다. git 저장소면 세션 전용 브랜치(`office/…`)와 작업 폴더를 만들어 그 안에서 일하고, 턴마다 커밋, 10분 쉬면 push합니다(출하 트럭). 끝나면 패널에서 **[PR 만들기] → [병합]** (병합 후 작업 폴더·세션 브랜치 자동 정리), PR 없이 끝낼 때는 **[작업 정리]**. 웹에서 시작한 세션에는 패널에서 이어서 메시지를 보내거나 중단할 수 있습니다.
- **여러 Claude 계정**: 상단 "👤 계정" 카드에서 계정별 구독(Max 5x 등)·한도 상태를 보고, 한도에 걸렸을 때 자동/수동 전환을 고릅니다.
  ```bash
  npm run account:add second     # ~/.ai-office/accounts/second (대화 기록 폴더는 기본 계정과 공유)
  npm run account:login second   # 브라우저 로그인
  npm run account:list
  ```
  자동 전환이면 웹에서 시작한 세션이 한도에 걸릴 때 다음 계정으로 같은 세션을 이어갑니다.
- **장기 기억**: 세션이 3분쯤 조용해지면 새로 쌓인 대화를 저비용 모델(haiku)로 요약해 프로젝트의
  `.office/history/YYYY-MM.jsonl`(원본 기록)과 `.office/memory.md`(남은 일·결정사항·주의점·최근 작업)를 갱신합니다.
  새 Claude 세션은 시작할 때 memory.md를 자동으로 읽습니다. memory.md의 **"## 직접 메모"** 섹션은 손으로 고쳐도 유지됩니다.
  `.office/`를 프로젝트 레포에 커밋해 두면 다른 PC에서도 같은 기억으로 이어집니다 (서버가 history를 읽어 그 PC의 DB를 다시 만듦).
  지난 대화는 상단 **"🔍 기억"** 또는 `npm run memory -- search "로그인 버그"` / `npm run memory -- show`로 찾습니다.
- **노션 기록**: 상단 **"📒 노션"** 카드. 팀 규칙(`config/notion.json`, work_on.md 사본)대로 노션 프로젝트 층의 세션 요약을
  일일정리 오늘 페이지 맨 아래에 `## [HH:MM] 축약명 · 제목` 형식으로 추가합니다. 기본은 **확인 후 기록**(대기열에서 [기록]), 자동/끄기 선택 가능.
  "이번주 할 일 보기"로 주간보고의 그 프로젝트 섹션을 읽어 옵니다 (오피스는 주간보고에 쓰지 않음).
  노션은 계정의 claude.ai 노션 커넥터로 접근하고(토큰 저장 없음), 실패하면 프로젝트의 `주간업무_전달.md`에 남깁니다.
- **이메일 알림**: 상단 **"🔔 알림"** 카드. 한도 도달·사용 가능한 계정 없음·push 실패/충돌·비밀정보 감지·10분 넘은 승인 대기·로그인 만료를
  2분 단위로 묶어 메일로 보냅니다 (같은 문제는 해결될 때까지 한 번만). 기본은 Claude 계정의 Gmail 커넥터, 안 되면 SMTP 예비:
  `~/.ai-office/secrets.json`에 `{"smtp": {"host": "smtp.gmail.com", "port": 465, "user": "…", "pass": "앱 비밀번호"}}`.
  화면을 열어 두면 브라우저 알림도 뜹니다.
- 다른 웹사이트가 API를 호출하지 못하도록, 쓰기 요청은 서버가 시작할 때마다 새로 만드는 토큰과 Origin 검사를 거칩니다.

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 모드: 서버(자동 재시작) + Vite → http://localhost:5173 |
| `npm start` | UI 빌드 후 서버 한 개로 실행 (포트 4848) |
| `npm run hooks:status` / `hooks:uninstall` | hook 설치 확인 / 제거 (제거 시에도 백업) |
| `node scripts/demo.mjs` | 가짜 hook 이벤트로 화면 확인 (데모용 서버에 보내기: 스크립트 상단 주석 참고) |
| `npm run memory -- search "<키워드>"` | 지난 대화·요약 검색 (`show`: 이 프로젝트의 memory.md) |
| `npm test` | 서버·화면·스크립트 테스트 |

- 서버가 꺼져 있어도 hook은 조용히 넘어갑니다 (비동기, 0.8초 제한, 출력 없음). Claude 작업에는 영향이 없습니다.
- 데이터: `~/.ai-office/office.db` (PC별 캐시, git에 올라가지 않음). 위치는 `AI_OFFICE_HOME`, 포트는 `AI_OFFICE_PORT`로 변경.

## 구조

```
server/   index.ts (HTTP + SSE), sessions.ts (hook 이벤트 → 상태/구역/레벨/견습생), store.ts (SQLite), hook.mjs (Claude hook)
          floors.ts (층=프로젝트), runner.ts (웹에서 claude 실행·계정 전환), gitops.ts (worktree·커밋·push·비밀정보 검사),
          accounts.ts (계정·한도), security.ts, memory.ts (요약 → memory.md), transcripts.ts (대화 읽기·검색 인덱스),
          memory-hook.mjs (새 세션에 memory.md 주입), notion.ts (노션 일일정리·주간보고), oneshot.ts (백그라운드 claude -p), notify.ts·smtp.ts (이메일 알림), pr.ts (PR·병합·worktree 정리)
web/      Vite + PixiJS 화면 (src/office.ts 층, character.ts 농부·견습생, layout.ts 자리·경로,
          floorbar.ts 층 선택, panel.ts 상세 패널, launch.ts 새 작업, accounts.ts 계정 카드, search.ts 기억 검색, notion.ts 노션 카드, notify.ts 알림 카드)
shared/   서버와 화면이 함께 쓰는 타입
art/      Blender 원본, 모델 생성 스크립트, 스프라이트 렌더 파이프라인
config/   notion.json (노션 페이지 ID·프로젝트 표), notify.json (알림 받는 주소·간격)
scripts/  hook 설치, 계정 관리(accounts.mjs), 기억 검색(memory.mjs), 서비스 등록, 개발 실행, 데모
```

## 아트 다시 렌더

```bash
blender -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- --out web/public/sprites
blender -b art/blender/a1_floor.blend -P art/scripts/render_sprites.py -- --config art/floor.config.json --out web/public/sprites
```
