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
npm install
npm run hooks:install   # Claude Code 전역 설정에 hook 등록 (설정 백업 후, 자기 항목만 추가)
npm start               # UI 빌드 + 서버 실행 → http://127.0.0.1:4848
```

이후 아무 터미널/IDE에서 `claude`를 실행하면 엘리베이터에서 농부가 나옵니다.

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 모드: 서버(자동 재시작) + Vite → http://localhost:5173 |
| `npm start` | UI 빌드 후 서버 한 개로 실행 (포트 4848) |
| `npm run hooks:status` / `hooks:uninstall` | hook 설치 확인 / 제거 (제거 시에도 백업) |
| `node scripts/demo.mjs` | 가짜 hook 이벤트로 화면 확인 (서버 실행 중일 때) |
| `npm test` | 세션 상태 머신 테스트 |

- 서버가 꺼져 있어도 hook은 조용히 넘어갑니다 (비동기, 0.8초 제한, 출력 없음). Claude 작업에는 영향이 없습니다.
- 데이터: `~/.ai-office/office.db` (PC별 캐시, git에 올라가지 않음). 위치는 `AI_OFFICE_HOME`, 포트는 `AI_OFFICE_PORT`로 변경.

## 구조

```
server/   index.ts (HTTP + SSE), sessions.ts (hook 이벤트 → 상태/구역/레벨/견습생), store.ts (SQLite), hook.mjs (Claude hook)
web/      Vite + PixiJS 화면 (src/office.ts 층, character.ts 농부·견습생, layout.ts 자리·경로)
shared/   서버와 화면이 함께 쓰는 타입
art/      Blender 원본, 모델 생성 스크립트, 스프라이트 렌더 파이프라인
scripts/  hook 설치, 개발 실행, 데모
```

## 아트 다시 렌더

```bash
blender -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- --out web/public/sprites
blender -b art/blender/a1_floor.blend -P art/scripts/render_sprites.py -- --config art/floor.config.json --out web/public/sprites
```
