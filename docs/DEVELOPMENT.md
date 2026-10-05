# AI Office 개발 안내

사용자 안내는 [README.md](../README.md), 전체 기획과 결정 사항은 [SPEC.md](SPEC.md), 아트 규격은 [art/STYLE_GUIDE.md](../art/STYLE_GUIDE.md).

## 개발 명령

| 명령 | 설명 |
|---|---|
| `npm run dev` | 서버(파일 바뀌면 재시작) + Vite → http://localhost:5173 |
| `npm start` | 화면 빌드 후 서버 하나로 실행 (포트 4848, 이미 켜져 있으면 조용히 종료) |
| `npm run server` / `npm run web` / `npm run build` | 서버만 / Vite만 / 화면 빌드 |
| `npm test` | 서버·화면·스크립트 테스트 (`node --test`) |
| `npm run typecheck` | `tsc --noEmit` |
| `node scripts/demo.mjs` | 가짜 hook 이벤트로 화면 확인. **실제 서버(4848)가 아니라 데모용 서버로 보낼 것** (스크립트 상단 주석) |
| `npm run hooks:status` / `hooks:install` / `hooks:uninstall` | 현재 계정(`CLAUDE_CONFIG_DIR`)의 hook만 다룰 때 |
| `npm run service:status` / `service:logs` / `service:start` / `service:stop` / `service:restart` | 자동 시작 서버 |

사용자 명령 `ai-office`(scripts/office.mjs)는 위 스크립트들을 묶은 것이다.
테스트할 때는 실제 서버와 섞이지 않게 `AI_OFFICE_PORT`와 `AI_OFFICE_HOME`을 따로 준다.

## 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `AI_OFFICE_PORT` | 4848 | 서버 포트 |
| `AI_OFFICE_HOME` | `~/.ai-office` | DB, 계정 폴더, 개인 설정, 로그, spool |
| `AI_OFFICE_DEFAULT_CONFIG` | `~/.claude` | 기본 Claude 계정 폴더 |
| `AI_OFFICE_CLAUDE` / `AI_OFFICE_GH` | `claude` / `gh` | 테스트에서 가짜 실행 파일로 바꿀 때 |
| `AI_OFFICE_SUMMARY_DELAY_MS` / `AI_OFFICE_SUMMARY_MODEL` | 3분 / haiku | 기억 요약 |
| `AI_OFFICE_NOTION_MODEL` | haiku | 노션 기록 |
| `AI_OFFICE_INTERNAL` | - | 오피스가 띄운 백그라운드 `claude -p`에 붙임. hook이 이 세션을 무시한다 |

## 구조

```
server/   index.ts (HTTP + SSE), sessions.ts (hook 이벤트 → 상태/구역/레벨/견습생), store.ts (SQLite), hook.mjs (Claude hook)
          floors.ts (층=프로젝트), runner.ts (웹에서 claude 실행·계정 전환·PR), gitops.ts (worktree·커밋·push·비밀정보 검사),
          pr.ts (PR·병합·worktree 정리), accounts.ts (계정·한도), security.ts (토큰·Origin), setup.ts (hook 점검),
          memory.ts (요약 → memory.md), transcripts.ts (대화 읽기·검색 인덱스), memory-hook.mjs (새 세션에 memory.md 주입),
          notion.ts (노션 일일정리·주간보고), notify.ts·smtp.ts (이메일 알림), oneshot.ts (백그라운드 claude -p)
web/      Vite + PixiJS (office.ts 층, character.ts 농부·견습생, layout.ts 자리·경로, floorbar.ts 층 선택,
          panel.ts 상세 패널, launch.ts 새 작업, accounts.ts·search.ts·notion.ts·notify.ts 상단 카드)
shared/   서버와 화면이 함께 쓰는 타입
art/      Blender 원본, 모델 생성 스크립트, 스프라이트 렌더 파이프라인
config/   레포 공통 기본값만: notify.json (알림 간격), notion.example.json (노션 설정 틀)
scripts/  office.mjs (사용자 명령), hooks.mjs, service.mjs, accounts.mjs, memory.mjs, dev.mjs, demo.mjs
```

### 원칙
- 서버는 Node 24의 TypeScript 직접 실행(타입 지우기)만 쓴다: `erasableSyntaxOnly`, 생성자 매개변수 속성 금지, import에 `.ts` 확장자.
- 서버 npm 의존성 없음 (SQLite는 `node:sqlite`, SMTP도 직접). 화면만 pixi.js + vite.
- **개인 값은 레포에 넣지 않는다**: 노션 페이지 ID, 메일 주소, SMTP 비밀번호는 `~/.ai-office/`의 `notion.json`, `notify.json`, `secrets.json`.
- hook은 비동기·0.8초 제한·출력 없음. 서버가 꺼져 있으면 `~/.ai-office/spool.jsonl`에 쌓고 서버가 켜질 때 시간순으로 반영한다.
- 백그라운드 `claude -p`(요약·노션·메일)는 `--allowedTools`로 필요한 도구만 허용한다. 프롬프트는 stdin으로 보낸다(`--allowedTools`가 가변 인자라서).

## 아트 다시 렌더

```bash
blender -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- --out web/public/sprites
blender -b art/blender/a1_floor.blend -P art/scripts/render_sprites.py -- --config art/floor.config.json --out web/public/sprites
```

Windows: `"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"`. 자세한 내용은 art/STYLE_GUIDE.md.
