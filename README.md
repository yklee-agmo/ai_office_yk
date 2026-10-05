# 🌱 AI Office

Claude Code 세션을 2.5D 농장 오피스의 **농부 직장인**으로 보여 주는 웹 앱입니다.
터미널이나 VS Code에서 `claude`를 실행하면 오피스에 농부가 나타나고, 하는 일에 따라 걸어 다닙니다.

| 공간 | 농부가 여기 있으면 |
|---|---|
| 🌱 농장 | 작업 중 (파일 수정, 명령 실행) |
| 🏢 사무공간 | 계획·대화 중, 또는 사용자 확인이 필요함 |
| ☕ 휴게실 | 쉬는 중, 사용량 한도에 걸림 |
| 🌳 야외 | 일을 끝내고 대기 |

- 프로젝트(git 저장소)마다 **층**이 하나씩 생깁니다.
- 오래 일한 세션은 물뿌리개 → 곡괭이 → 트랙터로 **숙련도**가 오르고, 서브에이전트는 **견습생**으로 나옵니다.
- 오피스는 내 PC 안에서만 열립니다 (http://127.0.0.1:4848). 데이터는 외부로 나가지 않습니다.

---

## 1. 준비물

| 필요한 것 | 확인 방법 |
|---|---|
| Windows 10/11 또는 Ubuntu (WSL은 지원 안 함) | |
| **Node.js 22.18 이상** | `node -v` |
| **git** | `git --version` |
| **Claude Code**, 로그인까지 된 상태 (Max 구독 권장) | `claude` 실행 |
| (선택) **GitHub CLI** `gh`, 한 번 로그인 | `gh auth status` — 웹에서 PR 만들기·병합에 필요 |

## 2. 설치 (PC마다 한 번)

```bash
git clone https://github.com/yklee-agmo/ai_office_yk.git
cd ai_office_yk
npm run setup
npm link            # 어디서든 ai-office 명령을 쓰게 함
```

> 저장소가 비공개라면 관리자에게 GitHub 접근 권한을 먼저 받으세요.

`npm run setup`이 하는 일:
1. 화면을 빌드합니다.
2. 이 PC의 Claude 설정(`~/.claude/settings.json`)에 오피스 hook을 등록합니다. 기존 설정은 먼저 백업하고, 다른 hook은 건드리지 않습니다.
3. 로그인할 때 서버가 자동으로 켜지게 등록하고, 지금 바로 서버를 켭니다.

설치 확인:
```bash
ai-office status    # 서버·자동 시작·hook·계정이 모두 ✅ 인지 확인
ai-office open      # 브라우저로 오피스 열기
```

> `npm link`가 안 되는 환경(권한 등)에서는 저장소 폴더에서 `npm run office -- <명령>`으로 같은 명령을 쓸 수 있습니다.
> 예: `npm run office -- status`

> **저장소 폴더를 옮겼다면** `ai-office install`을 다시 실행하세요. hook이 저장소의 절대 경로를 가리키기 때문입니다.
> 잊어도 오피스 화면 위쪽에 **[지금 설치]** 버튼이 뜹니다.

## 3. 사용하기

### 평소처럼 Claude 쓰기
- 아무 폴더에서 `claude`를 실행하면 엘리베이터에서 농부가 나옵니다. 따로 할 일은 없습니다.
- **층 바꾸기**: 왼쪽 엘리베이터 패널 (⚠ 확인 필요, ● 작업 중, 📦 push 안 된 커밋)
- **농부 클릭**: 상태, 숙련도, 최근 기록, 계정, git 정보가 담긴 상세 패널이 열립니다.

### 웹에서 작업 맡기기
1. 화면의 **＋ 새 작업**을 누르고 지시를 씁니다.
2. Claude가 세션 전용 브랜치(`office/…`)와 작업 폴더에서 일합니다. 내 작업 폴더는 건드리지 않습니다.
3. 턴이 끝날 때마다 자동 커밋하고, 10분 조용하면 자동 push합니다 (출하 트럭 🚚).
4. 상세 패널에서 이어서 지시하거나 중단할 수 있습니다.
5. 다 끝나면 상세 패널 **Git** 섹션에서 고릅니다.
   - **[PR 만들기] → [병합]**: main에 넣기. 병합하면 작업 폴더와 세션 브랜치를 자동으로 정리합니다.
   - **[작업 정리]**: PR 없이 끝내기. push 안 된 작업이 있으면 지우지 않습니다.
- 커밋 전에 비밀정보(.env, API 키, 토큰)를 검사해서, 발견하면 커밋을 멈춥니다. force push는 하지 않습니다.

### 화면 위쪽 카드
| 카드 | 하는 일 |
|---|---|
| 👤 계정 | 계정별 구독(Max)·한도 상태, 한도에 걸렸을 때 자동/수동 전환 선택 |
| 🔍 기억 | 지난 대화와 작업 요약 검색 (이 층만 / 전체) |
| 📒 노션 | 노션 기록 대기열, 이번주 할 일 보기 (설정한 사람만) |
| 🔔 알림 | 알림 메일 받는 주소, 테스트 메일, 브라우저 알림 켜기 |

## 4. 여러 Claude 계정 쓰기

한 계정의 사용량 한도에 걸리면 다른 계정으로 **같은 세션을 이어서** 작업할 수 있습니다.

```bash
ai-office account add second     # 계정 추가 (hook도 같이 등록)
ai-office account login second   # 브라우저가 열리면 그 계정으로 로그인
ai-office account list           # 계정별 로그인·구독(Max) 상태
```

- **웹에서 시작한 세션**: 👤 카드에서 **자동 전환**을 고르면, 한도에 걸릴 때 다음 계정으로 알아서 이어 갑니다. **수동 전환**이면 휴게실에서 기다리고, 상세 패널에서 계정을 고르면 이어 갑니다.
- **터미널 세션**: 한도에 걸리면 알림이 옵니다. 다른 계정으로 `claude --resume`하면 같은 대화를 이어 갈 수 있습니다. 대화 기록 폴더는 모든 계정이 같이 씁니다.

## 5. 장기 기억

- 세션이 3분쯤 조용해지면 오피스가 그동안의 대화를 요약해서 프로젝트의 `.office/` 폴더에 남깁니다. 요약에는 저비용 모델(haiku)을 씁니다.
  - `.office/memory.md`: 남은 일, 결정사항, 주의점, 최근 작업
  - `.office/history/`: 요약 원본 기록
- **새 Claude 세션은 시작할 때 memory.md를 자동으로 읽습니다.** 지난번에 어디까지 했는지 다시 설명하지 않아도 됩니다.
- 꼭 기억시킬 내용은 memory.md의 **`## 직접 메모`** 섹션에 직접 적으세요. 이 섹션은 자동 정리 때도 유지됩니다.
- `.office/`를 프로젝트 저장소에 커밋하면 다른 PC에서도 같은 기억으로 이어집니다.
- 검색:
  ```bash
  ai-office memory search "로그인 버그"
  ai-office memory show              # 지금 폴더 프로젝트의 memory.md
  ```

## 6. (선택) 노션 기록

팀 노션의 **일일정리**에 작업 로그를 남기고, **주간보고**에서 이번주 할 일을 읽어 옵니다. 노션 토큰은 필요 없습니다. Claude 계정에 연결된 **claude.ai 노션 커넥터**를 씁니다.

1. claude.ai의 커넥터 설정에서 Notion을 연결합니다.
2. 설정 파일을 만듭니다.
   ```bash
   ai-office notion init     # ~/.ai-office/notion.json 생성
   ```
3. 파일을 열어 내 페이지 ID와 프로젝트 표를 채웁니다. 페이지 ID는 노션 페이지 URL 끝의 32자리입니다. `match`에는 이 프로젝트로 볼 저장소 폴더 이름을 적습니다.
4. 오피스 **📒 노션** 카드에서 **[연결 확인]**을 누릅니다.

동작 방식:
- 세션 요약이 생기면 `## [HH:MM] 축약명 · 제목` 형식의 항목이 대기열에 쌓입니다. **[기록]**을 누르면 오늘 날짜 페이지 맨 아래에 추가됩니다. 기존 내용은 고치지 않습니다.
- 기록 방식은 확인 후 기록(기본) / 자동 기록 / 끄기 중에서 고릅니다.
- 오피스는 주간보고를 읽기만 하고, 쓰지 않습니다.
- 노션에 쓸 수 없으면 그 프로젝트의 `주간업무_전달.md`에 남깁니다.

## 7. (선택) 이메일 알림

화면을 보고 있지 않아도 손을 써야 하는 일을 메일로 알려 줍니다.
- 알리는 일: 한도 도달, 쓸 수 있는 계정 없음, push 실패·충돌, 비밀정보 감지, 10분 넘게 기다리는 승인 요청, 로그인 만료
- 2분 안에 생긴 알림은 한 통으로 묶고, 같은 문제는 해결될 때까지 한 번만 보냅니다.

```bash
ai-office notify --to me@example.com    # 받는 주소 (기본: git user.email)
```

- 메일은 Claude 계정에 연결된 **claude.ai Gmail 커넥터**로 보냅니다 (claude.ai 커넥터 설정에서 Gmail 연결).
- 모든 계정이 한도라 Claude를 못 쓸 때도 받으려면 SMTP 예비 계정을 `~/.ai-office/secrets.json`에 넣으세요. Gmail이면 앱 비밀번호를 씁니다.
  ```json
  {"smtp": {"host": "smtp.gmail.com", "port": 465, "user": "me@example.com", "pass": "앱 비밀번호"}}
  ```
- 🔔 카드의 **[테스트 메일 보내기]**로 확인하고, **[브라우저 알림 켜기]**로 화면을 열어 둔 동안 브라우저 알림도 받을 수 있습니다.

## 8. 명령 모음

| 명령 | 설명 |
|---|---|
| `ai-office status` | 서버·자동 시작·hook·계정·노션·알림 상태 한눈에 보기 |
| `ai-office open` | 브라우저로 오피스 열기 |
| `ai-office start` / `stop` / `restart` | 서버 켜기 / 끄기 / 다시 켜기 |
| `ai-office logs` | 서버 로그 마지막 50줄 |
| `ai-office install` | 설치 다시 하기 (폴더를 옮겼거나 hook이 빠졌을 때) |
| `ai-office update` | 새 버전 받기 + 다시 빌드 + 재시작 |
| `ai-office uninstall` | 자동 시작 해제, 서버 중지, hook 제거 |
| `ai-office account list` / `add` / `login` / `remove` `<이름>` | Claude 계정 관리 |
| `ai-office memory search "<키워드>"` / `memory show` | 지난 대화 검색 / 이 프로젝트 기억 보기 |
| `ai-office notion init` | 노션 설정 파일 만들기 |
| `ai-office notify --to <메일>` | 알림 받는 주소 |
| `ai-office help` | 도움말 |

## 9. 데이터는 어디에 있나요?

| 위치 | 내용 | git |
|---|---|---|
| `~/.ai-office/office.db` | 세션·층·계정 상태, 검색 인덱스 (PC마다 따로) | 올라가지 않음 |
| `~/.ai-office/accounts/` | 추가한 Claude 계정 폴더 | 올라가지 않음 |
| `~/.ai-office/notion.json`, `notify.json`, `secrets.json` | 개인 설정 | 올라가지 않음 |
| `~/.ai-office/server.log` | 서버 로그 | 올라가지 않음 |
| `<프로젝트>/.office/` | 그 프로젝트의 기억 (memory.md, history) | 커밋하면 다른 PC로 따라감 |
| `~/.claude/settings.json` | Claude 설정 안의 오피스 hook | PC마다 따로 |

- 오피스는 Claude 로그인 토큰을 읽지 않습니다. 구독 종류(Max 등)만 확인합니다.
- 다른 웹사이트가 오피스 API를 부르지 못하도록, 쓰기 요청은 서버를 켤 때마다 새로 만드는 토큰과 출처 검사를 거칩니다.

## 10. 문제 해결

| 증상 | 해결 |
|---|---|
| `claude`를 켜도 농부가 안 나와요 | `ai-office status`에서 hook이 ❌이면 `ai-office install`. 서버가 꺼져 있으면 `ai-office start` |
| 화면이 안 열려요 | `ai-office status` → 서버 ❌이면 `ai-office start`, 그래도 안 되면 `ai-office logs` |
| 폴더를 옮기거나 다른 PC에서 clone했어요 | 그 PC에서 `npm run setup` (또는 `ai-office install`) |
| 서버가 꺼져 있던 동안의 작업은요? | hook이 따로 모아 두었다가 서버가 켜지면 순서대로 반영합니다 |
| PR 만들기가 실패해요 | `gh auth status`로 GitHub 로그인 확인. GitHub 저장소만 지원합니다 |
| 노션 카드가 "설정 없음"이에요 | `ai-office notion init` 후 파일을 채우고 [연결 확인] |
| 알림 메일이 안 와요 | 🔔 카드의 [테스트 메일 보내기] 결과 확인, claude.ai에서 Gmail 커넥터 연결 확인 |
| 오피스를 완전히 지우고 싶어요 | `ai-office uninstall` 후 저장소 폴더와 `~/.ai-office` 삭제 |

---

개발에 참여하려면 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), 기획 전체는 [docs/SPEC.md](docs/SPEC.md)를 보세요.
