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
| 캐릭터 스프라이트 | **128 × 128 px**, 기준점(발 중심) = (64, 112) |
| 큰 소품 (트랙터 등) | 256 × 192 px 프레임 사용 예정 |

- 좌표: 바닥면 z = 0. 캐릭터 루트(Empty) 원점 = 발 중심.
- 캐릭터 정면은 **-Y** 방향 (화면 왼쪽 아래 = `sw`).

## 4. 방향과 애니메이션
- 방향 4개: `sw`(0°), `se`(90°), `ne`(180°), `nw`(270°) — 루트를 Z축으로 회전해 렌더. 좌우 반전은 쓰지 않는다 (비대칭 장비 때문).
- 애니메이션은 `.blend` 타임라인 구간으로 정의하고, 구간에서 일정 간격으로 프레임을 뽑는다.

| 동작 | 타임라인 | 프레임 수 | 재생 속도(권장) |
|---|---|---|---|
| idle (대기) | 1–48 | 4 | 6 fps |
| walk (걷기) | 101–124 | 6 | 10 fps |
| 구역별 작업 동작 (A2) | 201~ (동작마다 100 단위) | 6–8 | 8–10 fps |

- 캐릭터는 뼈대(armature) 대신 **부위별 오브젝트 계층**(몸통·머리·팔·다리)으로 움직인다. 가볍고 수정이 쉽다.
  - 피벗: 다리 = 엉덩이, 팔 = 어깨, 머리 = 목.

## 5. 이름 규칙
- Blender 오브젝트: `<그룹>_<부위>` (예: `Farmer_ArmL`, `Tile_Soil_Ridge0`)
- 컬렉션: `TILES`, `CHAR_<이름>`, `PROP_<이름>`, `RIG_Camera_Light`
- 스프라이트 시트: `<이름>.png` + `<이름>.json` (PixiJS spritesheet 형식)
  - 프레임 키: `<시트>_<동작>_<방향>_<번호>` (예: `farmer_lv1_walk_se_3`)
  - 애니메이션 키: `<시트>_<동작>_<방향>` (예: `farmer_lv1_idle_sw`)

## 6. 렌더 방법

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
