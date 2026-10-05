# AI Office 아트 스타일 가이드 (A0)

> 기준 파일: `art/blender/a0_style_guide.blend` · 렌더 설정: `art/sprites.config.json` · 렌더 스크립트: `art/scripts/render_sprites.py`

## 1. 스타일
- **로우폴리 파스텔**: 단순한 도형, 평면 셰이딩(flat), 부드러운 파스텔 색.
- 외곽선 없음. 그림자는 Blender 조명이 만드는 면 밝기 차이로만 표현.
- 질감 텍스처는 쓰지 않는다. 모든 색은 아래 팔레트 재질(`P_*`)에서만 가져온다.

## 2. 팔레트
Blender 재질 이름은 `P_<키>`. 새 색이 필요하면 이 표와 재질을 함께 추가한다.

| 키 | HEX | 용도 |
|---|---|---|
| grass | `#A8D5A2` | 잔디 윗면 |
| grass_dark | `#86BF84` | 잔디 그늘, 풀 디테일 |
| soil | `#C9A27E` | 흙 윗면 |
| soil_dark | `#A97F5E` | 흙 옆면, 고랑 |
| water | `#9FD3E6` | 물, 물뿌리개 물줄기 |
| wood | `#D9B48F` | 나무 가구, 울타리 |
| straw | `#F2D98D` | 밀짚모자 |
| skin | `#F6D3B8` | 피부 |
| shirt | `#9DB8E0` | 기본 셔츠 |
| pants | `#8C9FBF` | 바지, 멜빵 |
| accent_red | `#F0A3A3` | 볼터치, 강조 |
| cream | `#F7F3EA` | 벽, 배경, UI 바탕 |
| charcoal | `#5A5550` | 눈, 신발, 글자 |
| lv1_green | `#8CCB8A` | 숙련도 Lv1 모자띠·이름표 |
| lv2_blue | `#8FB3E8` | 숙련도 Lv2 모자띠·이름표 |
| lv3_gold | `#F2C14E` | 숙련도 Lv3 모자띠·이름표 |
| mint | `#9ED9C3` | 멜빵바지 |
| mint_dark | `#7FC2AB` | 멜빵 그늘 |
| hair | `#6B5344` | 머리카락 |
| boot | `#F4B183` | 장화 |
| white | `#FBFAF6` | 셔츠, 바퀴 휠, 그릴 |
| coral | `#F28C8C` | 넥타이, 볼터치 |
| sky | `#8EC9E8` | 물뿌리개 |
| steel | `#B8C2CC` | 곡괭이 날, 배기관 |
| tractor | `#F08C7E` | 트랙터 차체 |
| tractor_dark | `#D9746A` | 트랙터 하부 |

팔레트의 기준 정의는 `art/scripts/lowpoly.py`의 `PALETTE`이다 (이 표와 함께 갱신).

- 색 관리: **View Transform = Standard** (AgX/Filmic은 파스텔이 회색으로 빠짐).
- 재질: Principled BSDF, Roughness 0.9, Specular 0.2.

## 3. 시점과 크기 규격

| 항목 | 값 |
|---|---|
| 카메라 | 직교(Orthographic), 고도 30°, 방위 45° → 2:1 다이메트릭 |
| 1 타일 | 월드 1m × 1m → 화면 **128 × 64 px** 다이아몬드 |
| 픽셀 밀도 | 90.51 px/m (= 128 / √2) |
| 타일 두께 | 0.2m (옆면 약 16px) |
| 타일 스프라이트 | 128 × 96 px, 기준점(타일 윗면 중심) = (64, 40) |
| 캐릭터 키 | 약 1.15m (2등신, 머리 지름 ≈ 몸통 높이) |
| 캐릭터 스프라이트 | **128 × 160 px**, 기준점(발 중심) = (64, 144) — 위쪽 여유는 점프·만세 동작용 |
| 큰 소품 (트랙터 등) | 256 × 192 px 프레임 사용 예정 |

- 좌표: 바닥면 z = 0. 캐릭터 루트(Empty) 원점 = 발 중심.
- 캐릭터 정면은 **-Y** 방향 (화면 왼쪽 아래 = `sw`).

## 4. 메인 캐릭터 — "농부 직장인"

농부 흉내가 아니라 **농장에서 일하는 AI 오피스 직원**이 콘셉트다. 아래 특징은 모든 레벨·구역에서 유지한다.

| 요소 | 디자인 | 의미 |
|---|---|---|
| 모자 위 새싹 | 밀짚모자 꼭대기의 새싹 두 잎 | AI 오피스 상징. 레벨이 오르면 자란다 (Lv1 새싹 → Lv2 잎 추가 → Lv3 꽃) |
| 밀짚모자 | 뒤로 젖혀 써서 얼굴이 보이게, 모자띠 = 레벨 색 | 숙련도 표시 |
| 둥근 안경 | 검은 테 | 직장인 느낌, 얼굴 식별 포인트 |
| 넥타이 + 사원증 | 코랄 넥타이, 가슴 사원증 = 레벨 색 | 직장인 + 숙련도 표시 |
| 흰 셔츠 + 민트 멜빵바지 | 반팔 셔츠 | 사무실과 농장의 중간 |
| 살구색 장화 | | 농장 작업 |

- 빌드 스크립트: `art/scripts/build_farmer.py` (다시 실행하면 같은 모델과 애니메이션이 재생성됨)
- 레벨 색은 `Farmer_HatBand`, `Farmer_Badge` 재질만 바꾸면 된다.

## 5. 숙련도 도구

| 레벨 | 도구 | 크기 | 스프라이트 |
|---|---|---|---|
| Lv1 | 물뿌리개 (하늘색 + 흰 줄) | 약 0.3m | `prop_watering_can` 64×64 |
| Lv2 | 곡괭이 (나무 자루 + 강철 날) | 약 0.8m | `prop_pickaxe` 96×96 |
| Lv3 | 트랙터 (코랄 차체, 큰 뒷바퀴, 좌석·핸들) | 약 1.3m | `prop_tractor` 256×192 |

- 빌드 스크립트: `art/scripts/build_props.py`
- 도구마다 루트 Empty가 바닥(또는 손잡이) 기준점이고, 정면은 -Y.
- A2에서 손에 들거나(물뿌리개·곡괭이) 올라타는(트랙터) 동작과 합쳐 렌더한다.

## 6. 방향과 애니메이션
- 방향 4개: `sw`(0°), `se`(90°), `ne`(180°), `nw`(270°) — 루트를 Z축으로 회전해 렌더. 좌우 반전은 쓰지 않는다 (비대칭 장비 때문).
- 애니메이션은 `.blend` 타임라인 구간으로 정의하고, 구간에서 일정 간격으로 프레임을 뽑는다.

| 동작 | 타임라인 | 프레임 수 | 재생 속도(권장) |
|---|---|---|---|
| idle (대기) | 1–48 | 4 | 6 fps |
| walk (걷기) | 101–124 | 6 | 10 fps |
| sit (앉기) | 201–248 | 4 | 6 fps |
| jump (점프, 만세) | 301–324 | 8 | 16 fps |
| 구역별 작업 동작 (A2) | 401~ (동작마다 100 단위) | 4–8 | 아래 표 |

- **sit**: 좌판 높이 **0.24m** 기준 (의자·소파·벤치 가구는 이 높이로 만든다). 무릎을 굽혀 장화가 아래로 내려온 자세로 숨쉬기 반복. 사무공간 책상, 휴게실 소파, 야외 벤치에서 쓴다.
- **jump**: 웅크리기 → 도약 → 만세(팔을 옆으로 올림) → 착지. 레벨업 승급 연출, 작업 완료(push 성공) 때 쓴다. 최고 높이 0.24m.

- 캐릭터는 뼈대(armature) 대신 **부위별 오브젝트 계층**(몸통·머리·팔·다리)으로 움직인다. 가볍고 수정이 쉽다.
  - 피벗: 다리 = 엉덩이, 팔 = 어깨, 팔뚝 = 팔꿈치, 머리 = 목.

### 6.1 숙련도 × 구역 동작 (A2)

빌드: `art/scripts/build_farmer_actions.py` (build_farmer → build_props 다음에 실행)

| | 🌱 농장 | 🏢 사무공간 | ☕ 휴게실 | 🌳 야외 |
|---|---|---|---|---|
| **Lv1** | `water` 401 물뿌리개 물주기 (물방울) | `memo` 701 서서 메모장에 쓰기 | `coffee` 1001 종이컵 커피 홀짝 | `walk` 산책 |
| **Lv2** | `pickaxe` 501 곡괭이 내리치기 | `type` 801 노트북 타이핑 | `sofa_mug` 1101 소파에서 머그컵 | `bench_rest` 1301 벤치에서 기대기 + 옆에 곡괭이 |
| **Lv3** | `drive` 601 트랙터 운전 (바퀴 회전, 배기 연기) | `type_pro` 901 듀얼모니터 번갈아 보며 타이핑 | `massage` 1201 안마의자에 기대 진동 | `shade_rest` 1401 그늘 잔디에 앉아 휴식 (트랙터는 주차 스프라이트) |

권장 재생 속도(PixiJS `animationSpeed`, 60fps 기준): water·pickaxe·jump 0.16, drive·memo 0.12, type·massage 0.25, type_pro 0.1, coffee·sofa_mug 0.06, bench_rest·shade_rest 0.05.

**레벨별 외형** — 같은 모델에 렌더 설정만 바꿔 적용

| | 모자띠·사원증 | 새싹 |
|---|---|---|
| Lv1 | 초록 `lv1_green` | 두 잎 새싹 (`Farmer_Sprout`) |
| Lv2 | 파랑 `lv2_blue` | 더 큰 세 잎 (`Farmer_Sprout2`) |
| Lv3 | 금색 `lv3_gold` | 꽃 핀 새싹 (`Farmer_Sprout3`) |

**손 소품** — 손(`Farmer_HandR/L`)의 자식, 기본 숨김이고 해당 동작에서만 보인다 (`sprites.config.json`의 `hide`/`show`)
- `Farmer_HandCan`+`Farmer_WaterDrops`, `Farmer_HandPickaxe`, `Farmer_BenchPickaxe`, `Farmer_Pad`+`Farmer_Pencil`, `Farmer_Cup`, `Farmer_Mug`

**스프라이트 시트**

| 시트 | 프레임 | 기준점 | 내용 |
|---|---|---|---|
| `farmer_lv1` | 128×160 | (64,144) | 공통 4 + water·memo·coffee |
| `farmer_lv2` | 128×160 | (64,144) | 공통 4 + type·sofa_mug |
| `farmer_lv2_tools` | 192×208 | (96,160) | pickaxe·bench_rest (곡괭이가 커서 넓은 프레임) |
| `farmer_lv3` | 128×160 | (64,144) | 공통 4 + type_pro·massage·shade_rest |
| `farmer_lv3_drive` | 256×224 | (128,170) | 트랙터에 탄 캐릭터 (트랙터 좌석에 임시 부모 연결) |

- 공통 4 = idle·walk·sit·jump. 시트 폭은 최대 2048px, 동작 묶음 단위로 줄바꿈한다.
- 레벨업 연출의 반짝임·"Lv UP" 말풍선은 앱(PixiJS)에서 그리고, 캐릭터는 `jump`를 재생한다.

### 6.2 견습생(보조 에이전트) — A3

빌드: `art/scripts/build_apprentice.py` · 메인 캐릭터의 70% 크기, 둥근 얼굴에 점 눈, **흰 두건**

| 종류 (서브에이전트) | 조끼 색 | 늘 지닌 것 | `work` 동작 (401) |
|---|---|---|---|
| 정찰꾼 `scout` (Explore) | 하늘 `sky` | 오른손 돋보기 | 쌍안경을 눈에 대고 좌우로 살핌 |
| 측량사 `surveyor` (Plan) | 주황 `carrot` | 등에 멘 설계도 두루마리 | 나무망치로 말뚝 박기 (말뚝에 줄) |
| 일꾼 `worker` (general-purpose 등) | 초록 `grass_dark` | 허리 씨앗 주머니 | 팔을 휘둘러 씨 뿌리기 (씨앗 입자) |

- 공통 동작: `idle` 1, `walk` 101, `work` 401, `deliver` 501 (수확 바구니를 두 손으로 들고 걷기 = 결과 전달).
- 스프라이트: `apprentice_<종류>` 96×112, 기준점 (48,100), 4방향.
- **두건 색 = 메인 캐릭터(세션) 색**: 같은 프레임 배치의 `apprentice_<종류>_tint.png/json`에는 두건만 렌더돼 있다 (다른 부위는 holdout). 앱은 본 스프라이트 위에 tint 스프라이트를 겹치고 `tint`에 세션 색을 준다.
- 등장·퇴장(반짝이며 생겨남/사라짐)은 앱에서 스케일·투명도로 처리한다.

**메인 캐릭터 감독 자세** — `supervise` 1501: 허리에 손을 얹고 고개를 끄덕이거나 둘러본다. 모든 레벨 시트에 포함. (기획서의 "팔짱" 대신, 짧은 팔로도 잘 읽히는 허리 손 자세로 정했다.)

**작업반 깃발** — `crew_flag` 96×128, 기준점 (40,116), `wave` 4프레임. 천은 흰색이라 앱에서 세션 색으로 tint, "작업반 ×N" 글자는 앱이 그린다. 견습생이 5명을 넘으면 개별 견습생 대신 깃발 하나로 묶는다.

### 6.3 연출 소품 — A4

빌드: `art/scripts/build_effects.py`

**출하 트럭** `truck` 256×224, 기준점 (128,160), 4방향 — 하늘색 운전석 + 채소 상자를 실은 나무 짐칸

| 동작 | 타임라인 | 쓰는 때 |
|---|---|---|
| `parked` | 1 (1프레임) | 출하 대기 (캐릭터가 `deliver`로 상자를 싣는 동안) |
| `drive` | 1–24 (6) | **push 성공** — 바퀴 회전·배기 연기, 앱이 트럭을 화면 밖으로 이동 |
| `stuck` | 101–124 (6) | **push 실패/충돌** — 진흙 웅덩이, 바퀴 헛돎, 차체 흔들림, 진흙 튐 + ⚠ 아이콘 |

**아이콘** — 64×64, 기준점 (32,54), 카메라를 향하도록 45° 돌려 렌더. 앱에서 0.4~0.7배로 줄여 쓴다.

| 아이콘 | 의미 |
|---|---|
| `icon_warning` ⚠ | push 충돌, 비밀정보 감지, 인증 만료 등 사용자 조치 필요 |
| `icon_crate` 📦 | 아직 push하지 않은 커밋 수 (층 표지판 배지) |
| `icon_pin` 📌 | 노션 기록 대기열 / 게시판에 새 메모 |
| `icon_star` ⭐ | 레벨업, 작업 완료 |
| `icon_pc` 💻 | 층이 있는 PC (다른 PC 층 표시) |
| `icon_mail` ✉ | 알림 메일 발송됨 |

**앱(PixiJS)에서 그리는 것** — 글자·효과는 아트로 굽지 않는다
- 말풍선: 흰 둥근 사각형 + 꼬리, 테두리 `wall_trim`, 글자 `charcoal` 12px. 현재 도구/작업 요약 (예: "Edit server.ts").
- 배지: 흰 알약 모양 + 아이콘 + 숫자.
- 레벨업: `jump` 동작 + ⭐ 아이콘 반짝임/위로 떠오름 + "Lv UP" 말풍선.
- 견습생 등장·퇴장: 스케일 0→1 팝 + 투명도.
- **회색 층(다른 PC, 오프라인)**: 층 배경에 `ColorMatrixFilter` 채도 제거 + 밝기 0.85, 투명도 0.8. 캐릭터는 그리지 않고 마지막 상태만 표지판에 표시.
- 참고 구현: `web/public/sprites/floor.html` 하단의 A4 블록.

## 7. 층(Floor) 구성 — A1

기준 파일: `art/blender/a1_floor.blend` · 빌드: `art/scripts/build_floor.py` · 렌더 설정: `art/floor.config.json`

| 구역 | 격자 범위 (m) | 화면 위치 | 바닥 | 주요 물건 |
|---|---|---|---|---|
| 🌱 농장 | x 0–8, y 8–16 | 위 | **모래빛 흙밭** `field` | 밭 4줄(당근·양배추·새싹+허수아비·토마토), 물통, 건초더미, 울타리 |
| 🏢 사무공간 | x 8–16, y 8–16 | 오른쪽 | 나무 | 뒷벽(창문 2, 화이트보드, 책장, 게시판), 노트북 책상 5, Lv3 듀얼모니터 책상 1, 정수기 |
| ☕ 휴게실 | x 0–8, y 0–8 | 왼쪽 | 따뜻한 베이지 | 뒷벽(창문, **엘리베이터 + 층 표지**), 커피머신, 자판기, 소파, 러그, 안마의자, 빈백 2 |
| 🌳 야외 | x 8–16, y 0–8 | 앞 | **진한 잔디 공원** `park` | 연못(연잎), 돌길, 가로등 2, 벤치 2, 그늘나무, 꽃 |

- 층 크기 16×16m → 화면 2160×1300 px. 격자 (8,8)이 화면 (1080,690).
- 농장과 야외는 바닥색으로 바로 구분된다: 농장 = 경작지(모래빛 흙), 야외 = 공원(진한 잔디).
- 벽은 뒤쪽 두 변에만 둔다 (사무공간 y=16, 휴게실 x=0). 앞쪽은 열린 단면.
- 구역 경계: 울타리(농장), 생울타리(야외). 경계마다 1m 통로를 비우고, **농장 쪽 틈은 밭 사이 통로와 같은 줄**에 둔다.
- **나무처럼 키 큰 물건은 앞쪽 모서리 근처에만** 둔다 (뒤 구역을 가리지 않게).

**렌더 방식 (층)**
- `floor_a_base.png`: 바닥·벽·가구 전부를 그림자와 함께 한 장으로.
- `floor_a_props.png`: `FLOOR_Props`의 각 물건을 같은 카메라로 따로 렌더해 잘라낸 아틀라스. 다른 물건은 holdout 처리돼 가려진 부분이 비어 있다.
- 앱은 배경 위에 가구 스프라이트를 `sortY`(바닥 기준점의 화면 y)로, 캐릭터를 발 위치 y로 함께 정렬해 그린다.
- 울타리·생울타리 같은 긴 물건은 **1m 단위로 쪼개** 정렬 오류를 막는다.

**캐릭터 자리(spot)** — `FLOOR_Spots`의 Empty, JSON `spots`로 내보냄

**길찾기 데이터**도 같은 Empty로 내보낸다 (`hub` 구역 거점, `gate` 구역 사이 틈 — note에 `farm|office`, `aisle_row`/`aisle_col` 농장 통로, `supervise`/`apprentice` 견습생 관련 위치, `extra` 여분 자리). 앱(`web/src/layout.ts`)은 좌표를 코드에 두지 않고 이 데이터만 읽는다 — 배치를 바꾸면 Blender에서 다시 렌더만 하면 된다.

| pose | 쓰는 곳 | 동작 |
|---|---|---|
| work | 농장 밭 사이 통로 6곳 | 물주기/곡괭이 (A2) |
| tractor | 농장 통로 시작점 | Lv3 트랙터 |
| sit | 사무 책상 4, 소파 2, 안마의자 1, 벤치 2 | sit |
| stand | 화이트보드·게시판 앞, 커피머신 앞 | idle (A2 소품) |
| walk / rest / park | 야외 산책 경로, 그늘, 트랙터 주차 | walk / idle |
| enter | 엘리베이터 앞 | 세션 등장·퇴장 |
| truck | 야외 앞쪽 | 출하 트럭 (A4) |

- JSON `grid`: 격자→화면 변환 (`px = origin + x·gx + y·gy`, 1m = x(64,32) / y(64,−32) / z(0,−78.4)).
- 확인 페이지: `web/public/sprites/floor.html` (아트 확인용 정적 미리보기, A3·A4 예시 위치는 12×12 시절 좌표). 실제 화면은 `npm start`.

## 8. 이름 규칙
- Blender 오브젝트: `<그룹>_<부위>` (예: `Farmer_ArmL`, `Tile_Soil_Ridge0`)
- 컬렉션: `TILES`, `CHAR_<이름>`, `PROP_<이름>`, `RIG_Camera_Light`
- 스프라이트 시트: `<이름>.png` + `<이름>.json` (PixiJS spritesheet 형식)
  - 프레임 키: `<시트>_<동작>_<방향>_<번호>` (예: `farmer_lv1_walk_se_3`)
  - 애니메이션 키: `<시트>_<동작>_<방향>` (예: `farmer_lv1_idle_sw`)

## 9. 렌더 방법

```bash
# Windows
"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- --out web/public/sprites
# Ubuntu
blender -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- --out web/public/sprites
# 일부만
... -- --only farmer_lv1
```

- 새 스프라이트는 `art/sprites.config.json`에 항목만 추가하면 된다 (포함할 오브젝트, 프레임 크기, 기준점, 방향, 동작 구간).
- 결과 확인: `web/public/sprites`에서 `python -m http.server` 실행 후 `preview.html` 열기.
- 현재 렌더 시간: 타일 2종 + 캐릭터 40프레임 약 1분.

```bash
# 층 렌더 (배경 + 가구 아틀라스 + spot JSON, 약 40초)
blender -b art/blender/a1_floor.blend -P art/scripts/render_sprites.py -- --config art/floor.config.json --out web/public/sprites
```
