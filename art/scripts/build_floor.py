"""Build one office floor: 12x12 m, four 6x6 zones.

World grid (1 tile = 1 m), floor spans x 0..12, y 0..12. On screen (camera at +x,-y):
    farm   = x 0..6,  y 6..12  (top)
    office = x 6..12, y 6..12  (right)  back wall along y = 12
    lounge = x 0..6,  y 0..6   (left)   back wall along x = 0, elevator
    outdoor= x 6..12, y 0..6   (front)

Collections:
    FLOOR_Base  - floor, walls, beds, crops, wall-mounted items (one background image)
    FLOOR_Props - furniture/trees: every top-level object becomes its own sorted sprite
    FLOOR_Spots - empties marking where characters stand/sit (custom props: zone, pose, dir)

Run inside Blender:
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_floor.py", encoding="utf-8").read())
"""
import math

import bpy

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()
for name in ("FLOOR_Base", "FLOOR_Props", "FLOOR_Spots"):
    collection(name)
    clear_collection(name)
BASE = bpy.data.collections["FLOOR_Base"]
PROPS = bpy.data.collections["FLOOR_Props"]
SPOTS = bpy.data.collections["FLOOR_Spots"]

_count = {}


def uid(prefix):
    _count[prefix] = _count.get(prefix, 0) + 1
    return f"{prefix}{_count[prefix]:02d}"


def group(prefix, coll, loc, rotz=0.0):
    g = empty(uid(prefix), coll, size=0.2)
    g.location = (loc[0], loc[1], loc[2] if len(loc) > 2 else 0)
    g.rotation_euler = (0, 0, math.radians(rotz))
    return g


def p(g, sub, build, mat, pivot=(0, 0, 0), offset=(0, 0, 0), rot=(0, 0, 0), bevel=0.0):
    coll = g.users_collection[0]
    return part(f"{g.name}_{sub}", build, mat, coll, g, pivot, offset, rot, bevel)


def spot(zone, pose, direction, loc, note=""):
    e = empty(uid(f"SPOT_{zone}_{pose}_"), SPOTS, size=0.15)
    e.location = (loc[0], loc[1], 0)
    e["zone"], e["pose"], e["dir"], e["note"] = zone, pose, direction, note
    return e


# ---------------------------------------------------------------- floor
ZONE_TOP = {"farm": "grass", "office": "wood", "lounge": "floor_warm", "outdoor": "grass"}
ZONE_SIDE = {"farm": "soil_dark", "office": "wood_dark", "lounge": "wall_trim", "outdoor": "soil_dark"}


def zone_of(x, y):
    if x < 6:
        return "farm" if y >= 6 else "lounge"
    return "office" if y >= 6 else "outdoor"


slab = group("Slab", BASE, (6, 6, 0))
p(slab, "body", box(12, 12, 0.3), "wall_trim", offset=(0, 0, -0.2))
for x in range(12):
    for y in range(12):
        z = zone_of(x, y)
        t = group("Tile", BASE, (x + 0.5, y + 0.5, 0))
        o = p(t, "top", box(0.97, 0.97, 0.12), [ZONE_TOP[z], ZONE_SIDE[z]], offset=(0, 0, -0.06))
        assign_by_normal(o, [(0, lambda n, c: n.z > 0.5), (1, lambda n, c: True)])

# ---------------------------------------------------------------- walls
def wall(name, center, size):
    g = group(name, BASE, center)
    p(g, "body", box(*size), "wall", offset=(0, 0, size[2] / 2))
    p(g, "trim", box(size[0] + 0.02, size[1] + 0.02, 0.08), "wall_trim", offset=(0, 0, size[2] + 0.04))
    p(g, "base", box(size[0] + 0.02, size[1] + 0.02, 0.1), "wall_trim", offset=(0, 0, 0.05))
    return g


WALL_H = 1.5
wall("OfficeWall", (9, 11.925, 0), (6, 0.15, WALL_H))
wall("LoungeWall", (0.075, 3, 0), (0.15, 6, WALL_H))


def window(parent_loc, along_x, at, z=0.95):
    if along_x:
        g = group("Window", BASE, (at, parent_loc - 0.09, z))
        p(g, "frame", box(1.2, 0.05, 0.8), "white")
        p(g, "glass", box(1.04, 0.06, 0.64), "glass")
        p(g, "mullion", box(0.04, 0.07, 0.64), "white")
    else:
        g = group("Window", BASE, (parent_loc + 0.09, at, z))
        p(g, "frame", box(0.05, 1.2, 0.8), "white")
        p(g, "glass", box(0.06, 1.04, 0.64), "glass")
        p(g, "mullion", box(0.07, 0.04, 0.64), "white")


window(11.85, True, 8.6)
window(0.15, False, 2.5)

# office wall: whiteboard (planning) + bulletin board (notion records)
wb = group("Whiteboard", BASE, (6.95 + 0.0, 11.82, 0.85))
p(wb, "frame", box(1.1, 0.04, 0.7), "steel")
p(wb, "board", box(1.0, 0.05, 0.6), "white")
for i, (dx, dz, w, m) in enumerate(((-0.2, 0.12, 0.4, "sky"), (0.15, 0.0, 0.3, "coral"), (-0.1, -0.13, 0.5, "charcoal"))):
    p(wb, f"line{i}", box(w, 0.055, 0.025), m, (dx, 0, dz))
bb = group("BulletinBoard", BASE, (10.9, 11.82, 0.88))
p(bb, "frame", box(1.1, 0.04, 0.72), "wood_dark")
p(bb, "cork", box(1.0, 0.05, 0.62), "wood")
for i, (dx, dz, m) in enumerate(((-0.3, 0.15, "straw"), (0.0, 0.18, "sky"), (0.3, 0.12, "coral"),
                                 (-0.2, -0.12, "lv1_green"), (0.15, -0.14, "white"))):
    p(bb, f"note{i}", box(0.2, 0.055, 0.17), m, (dx, 0, dz), rot=(0, (i % 3 - 1) * 6, 0))

# lounge wall: elevator with floor sign above
el = group("Elevator", BASE, (0.17, 4.9, 0))
p(el, "frame", box(0.06, 1.3, 1.25), "steel", offset=(0, 0, 0.625))
p(el, "doorL", box(0.07, 0.54, 1.12), "white", (0, -0.28, 0.56))
p(el, "doorR", box(0.07, 0.54, 1.12), "white", (0, 0.28, 0.56))
p(el, "button", box(0.07, 0.12, 0.2), "charcoal", (0, 0.8, 0.6))
p(el, "buttonUp", ico(0.025, 1), "lv3_gold", (0.04, 0.8, 0.64))
p(el, "sign", box(0.07, 0.7, 0.2), "coral", (0, 0, 1.36))

# ---------------------------------------------------------------- farm (x 0..6, y 6..12)
def segments(start, end, seg_len=1.0):
    """Split a line into ~1 m pieces: long props are drawn as several sprites so that
    depth sorting against characters stays correct along their whole length."""
    (x0, y0), (x1, y1) = start, end
    length = math.hypot(x1 - x0, y1 - y0)
    n = max(1, int(round(length / seg_len)))
    ang = math.degrees(math.atan2(y1 - y0, x1 - x0))
    for i in range(n):
        t0, t1 = i / n, (i + 1) / n
        yield ((x0 + (x1 - x0) * (t0 + t1) / 2, y0 + (y1 - y0) * (t0 + t1) / 2), length / n, ang, i == n - 1)


def fence(start, end, height=0.45):
    for (cx, cy), seg, ang, last in segments(start, end):
        g = group("Fence", PROPS, (cx, cy), ang)
        p(g, "post0", box(0.08, 0.08, height), "wood_dark", (-seg / 2, 0, 0), (0, 0, height / 2))
        if last:
            p(g, "post1", box(0.08, 0.08, height), "wood_dark", (seg / 2, 0, 0), (0, 0, height / 2))
        for i, z in enumerate((height * 0.45, height * 0.85)):
            p(g, f"rail{i}", box(seg, 0.05, 0.06), "wood", (0, 0, z))


fence((0.1, 11.9), (5.9, 11.9))
fence((0.1, 6.1), (0.1, 11.9))
fence((5.95, 10.0), (5.95, 11.9))       # farm | office, gap y 9..10
fence((5.95, 6.1), (5.95, 9.0))
fence((0.1, 6.0), (2.5, 6.0))            # farm | lounge, gap x 2.5..3.5
fence((3.5, 6.0), (5.9, 6.0))


def bed(name, cx, cy, crop):
    g = group(name, BASE, (cx, cy))
    o = p(g, "soil", box(4.4, 1.0, 0.14), ["soil", "wood_dark"], offset=(0, 0, 0.07), bevel=0.02)
    assign_by_normal(o, [(0, lambda n, c: n.z > 0.5), (1, lambda n, c: True)])
    for i in range(8):
        x = -1.92 + i * 0.55
        for j, y in enumerate((-0.22, 0.22)):
            key = f"c{i}_{j}"
            if crop == "sprout":
                p(g, key + "a", ico(0.05, 1, scale=(1.6, 0.4, 0.8)), "leaf", (x - 0.04, y, 0.19), rot=(0, -30, 0))
                p(g, key + "b", ico(0.05, 1, scale=(1.6, 0.4, 0.8)), "leaf", (x + 0.04, y, 0.19), rot=(0, 30, 0))
            elif crop == "cabbage":
                p(g, key, ico(0.12, 1, scale=(1, 1, 0.8)), "leaf_dark", (x, y, 0.22))
                p(g, key + "in", ico(0.08, 1), "leaf", (x, y, 0.27))
            else:  # carrot tops
                for k, a in enumerate((-20, 0, 20)):
                    p(g, f"{key}{k}", cyl(0.025, 0.18, 5, r2=0.004), "leaf", (x, y, 0.2), offset=(0, 0, 0.09), rot=(a, a / 2, 0))
                p(g, key + "root", cyl(0.04, 0.03, 6), "carrot", (x, y, 0.155))
    return g


bed("Bed", 3.0, 10.9, "sprout")
bed("Bed", 3.0, 9.0, "cabbage")
bed("Bed", 3.0, 7.1, "carrot")

sc_ = group("Scarecrow", PROPS, (5.3, 11.3))
p(sc_, "post", cyl(0.04, 1.2, 6), "wood_dark", offset=(0, 0, 0.6))
p(sc_, "arms", box(0.9, 0.06, 0.06), "wood_dark", (0, 0, 0.85))
p(sc_, "shirt", box(0.34, 0.2, 0.38, top_scale=0.9), "sky", (0, 0, 0.78), bevel=0.02)
p(sc_, "head", ico(0.15, 1), "straw", (0, 0, 1.12))
p(sc_, "hat", cyl(0.24, 0.04, 10, r2=0.13), "wood", (0, 0, 1.24))
p(sc_, "hatTop", cyl(0.12, 0.1, 10), "wood", (0, 0, 1.3))

barrel = group("WaterBarrel", PROPS, (0.6, 6.6))
p(barrel, "body", cyl(0.25, 0.5, 10), "wood", offset=(0, 0, 0.25), bevel=0.02)
p(barrel, "hoopA", cyl(0.255, 0.04, 10), "wood_dark", (0, 0, 0.12))
p(barrel, "hoopB", cyl(0.255, 0.04, 10), "wood_dark", (0, 0, 0.4))
p(barrel, "water", cyl(0.22, 0.02, 10), "water", (0, 0, 0.49))

for i, x in enumerate((1.4, 3.0, 4.6)):
    spot("farm", "work", "sw", (x, 9.95), "Lv1 물주기 / Lv2 곡괭이")
    spot("farm", "work", "sw", (x, 8.05), "Lv1 물주기 / Lv2 곡괭이")
spot("farm", "tractor", "se", (0.9, 8.05), "Lv3 트랙터 시작 위치 (+x 방향으로 이동)")

# ---------------------------------------------------------------- office (x 6..12, y 6..12)
def office_chair(cx, cy, color="sky"):
    g = group("Chair", PROPS, (cx, cy))
    p(g, "base", cyl(0.2, 0.03, 8), "charcoal", (0, 0, 0.02))
    p(g, "stem", cyl(0.03, 0.18, 6), "steel", (0, 0, 0.12))
    p(g, "seat", box(0.42, 0.4, 0.06), color, (0, 0, 0.21), bevel=0.015)
    p(g, "back", box(0.42, 0.06, 0.36), color, (0, 0.2, 0.42), rot=(-8, 0, 0), bevel=0.015)
    return g


def desk(cx, cy, width=1.2, lv3=False):
    g = group("Desk", PROPS, (cx, cy))
    p(g, "top", box(width, 0.6, 0.05), "wood", (0, 0, 0.42), bevel=0.01)
    for i, (sx, sy) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
        p(g, f"leg{i}", box(0.05, 0.05, 0.4), "wood_dark", (sx * (width / 2 - 0.06), sy * 0.24, 0.2))
    p(g, "modesty", box(width - 0.12, 0.03, 0.22), "wood_dark", (0, -0.26, 0.28))
    if lv3:  # dual monitors + desk plant
        for i, dx in enumerate((-0.27, 0.27)):
            p(g, f"mon{i}", box(0.48, 0.04, 0.3), "screen", (dx, -0.12, 0.66), rot=(0, 0, -12 if dx < 0 else 12), bevel=0.01)
            p(g, f"monStand{i}", box(0.05, 0.05, 0.1), "steel", (dx, -0.14, 0.49))
        p(g, "plantPot", cyl(0.06, 0.1, 8), "coral", (width / 2 - 0.1, 0.15, 0.5))
        p(g, "plant", ico(0.08, 1), "leaf", (width / 2 - 0.1, 0.15, 0.6))
    else:  # laptop: screen faces +Y (the sitter)
        p(g, "laptopBase", box(0.36, 0.25, 0.02), "steel", (0, 0.05, 0.455))
        p(g, "laptopLid", box(0.36, 0.02, 0.24), "steel", (0, -0.08, 0.57), rot=(-15, 0, 0))
        p(g, "laptopLogo", ico(0.025, 1), "white", (0, -0.1, 0.58))
        p(g, "mug", cyl(0.04, 0.08, 8), "white", (width / 2 - 0.15, 0.12, 0.485))
    return g


for i, (cx, cy, lv3) in enumerate(((7.6, 10.2, False), (10.3, 10.2, True), (7.6, 7.9, False), (10.3, 7.9, False))):
    desk(cx, cy, 1.6 if lv3 else 1.2, lv3)
    office_chair(cx, cy + 0.55, "lv3_gold" if lv3 else "sky")
    spot("office", "sit", "sw", (cx, cy + 0.55), "Lv3 개인 책상 + 듀얼 모니터" if lv3 else "Lv2 노트북 책상")


def plant(cx, cy, size=1.0):
    g = group("Plant", PROPS, (cx, cy))
    p(g, "pot", cyl(0.16 * size, 0.3 * size, 8, r2=0.2 * size), "coral", offset=(0, 0, 0.15 * size))
    p(g, "leafA", ico(0.22 * size, 1), "leaf", (0, 0, 0.5 * size))
    p(g, "leafB", ico(0.16 * size, 1), "leaf_dark", (0.1 * size, -0.08 * size, 0.68 * size))
    return g


plant(11.5, 6.5)
plant(6.5, 11.4)
spot("office", "stand", "ne", (7.0, 11.25), "Lv1 서서 메모 (화이트보드 앞)")
spot("office", "stand", "ne", (10.9, 11.25), "게시판에 메모 붙이기 (노션 기록)")

# ---------------------------------------------------------------- lounge (x 0..6, y 0..6)
rug = group("Rug", BASE, (1.6, 2.5))
p(rug, "body", box(2.2, 2.4, 0.02), "rug", (0, 0, 0.01))
p(rug, "border", box(2.0, 2.2, 0.022), "coral", (0, 0, 0.011))
p(rug, "inner", box(1.9, 2.1, 0.024), "rug", (0, 0, 0.012))

sofa = group("Sofa", PROPS, (0.85, 2.5))  # faces +X
p(sofa, "seat", box(0.55, 1.8, 0.24), "lavender", offset=(0, 0, 0.12), bevel=0.03)
p(sofa, "back", box(0.2, 1.8, 0.6), "lavender", (-0.27, 0, 0), (0, 0, 0.3), bevel=0.03)
for s, y in (("L", -0.95), ("R", 0.95)):
    p(sofa, f"arm{s}", box(0.6, 0.18, 0.38), "lavender", (-0.02, y, 0), (0, 0, 0.19), bevel=0.03)
for i, y in enumerate((-0.43, 0.43)):
    p(sofa, f"cushion{i}", box(0.5, 0.82, 0.05), "white", (0.02, y, 0.25), bevel=0.02)
spot("lounge", "sit", "se", (1.0, 2.07), "Lv2 소파 + 머그컵")
spot("lounge", "sit", "se", (1.0, 2.93), "Lv2 소파 + 머그컵")

table = group("CoffeeTable", PROPS, (2.1, 2.5))
p(table, "top", box(0.6, 0.9, 0.05), "wood", (0, 0, 0.26), bevel=0.01)
for i, (sx, sy) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
    p(table, f"leg{i}", box(0.05, 0.05, 0.24), "wood_dark", (sx * 0.24, sy * 0.38, 0.12))
p(table, "book", box(0.2, 0.26, 0.04), "sky", (0.05, -0.15, 0.305), rot=(0, 0, 15))
p(table, "cup", cyl(0.04, 0.07, 8), "white", (-0.1, 0.2, 0.32))

cm = group("CoffeeMachine", PROPS, (0.45, 0.8))  # faces +X
p(cm, "counter", box(0.6, 0.9, 0.5), "wood", offset=(0, 0, 0.25), bevel=0.02)
p(cm, "body", box(0.35, 0.35, 0.45), "white", (-0.05, -0.15, 0.5), (0, 0, 0.225), bevel=0.02)
p(cm, "panel", box(0.02, 0.22, 0.14), "charcoal", (0.13, -0.15, 0.82))
p(cm, "nozzle", box(0.08, 0.08, 0.05), "steel", (0.12, -0.15, 0.66))
p(cm, "cups", cyl(0.05, 0.14, 8), "white", (0.05, 0.25, 0.57))
p(cm, "top", box(0.37, 0.37, 0.04), "coral", (-0.05, -0.15, 0.97))
spot("lounge", "stand", "nw", (1.3, 0.9), "Lv1 종이컵 커피")
spot("lounge", "stand", "nw", (1.3, 1.5), "Lv1 종이컵 커피")

mc = group("MassageChair", PROPS, (3.6, 4.6))  # faces -Y
p(mc, "base", box(0.7, 0.75, 0.24), "lavender", offset=(0, 0, 0.12), bevel=0.04)
p(mc, "back", box(0.7, 0.25, 0.8), "lavender", (0, 0.36, 0.2), (0, 0, 0.4), rot=(-12, 0, 0), bevel=0.05)
p(mc, "headrest", box(0.5, 0.2, 0.2), "white", (0, 0.42, 1.0), bevel=0.04)
for s, x in (("L", -0.38), ("R", 0.38)):
    p(mc, f"arm{s}", box(0.14, 0.7, 0.42), "lavender", (x, 0.02, 0), (0, 0, 0.21), bevel=0.03)
    p(mc, f"armPad{s}", box(0.12, 0.6, 0.04), "white", (x, 0.02, 0.44))
p(mc, "foot", box(0.5, 0.3, 0.18), "lavender", (0, -0.5, 0.1), rot=(20, 0, 0), bevel=0.03)
spot("lounge", "sit", "sw", (3.6, 4.55), "Lv3 안마의자")

plant(5.4, 0.6, 0.9)
plant(0.5, 5.75 - 0.15, 0.8)
spot("lounge", "enter", "se", (0.9, 4.9), "엘리베이터 출입 (세션 등장/퇴장)")

# lounge | outdoor hedge (gap y 2.5..3.5), office | outdoor planters (gap x 8.5..9.5)
def hedge(start, end):
    for (cx, cy), seg, ang, _ in segments(start, end, 1.2):
        g = group("Hedge", PROPS, (cx, cy), ang)
        p(g, "body", box(seg, 0.35, 0.42), "leaf_dark", offset=(0, 0, 0.21), bevel=0.06)
        p(g, "bump", ico(0.2, 1, scale=(1, 0.9, 0.7)), "leaf", (0, 0, 0.42))


hedge((6.0, 0.15), (6.0, 2.5))
hedge((6.0, 3.5), (6.0, 5.85))
hedge((6.15, 6.0), (8.5, 6.0))
hedge((9.5, 6.0), (11.85, 6.0))

# ---------------------------------------------------------------- outdoor (x 6..12, y 0..6)
def tree(cx, cy, size=1.0):
    g = group("Tree", PROPS, (cx, cy))
    p(g, "trunk", cyl(0.12 * size, 1.1 * size, 7, r2=0.09 * size), "trunk", offset=(0, 0, 0.55 * size))
    p(g, "canopyA", ico(0.7 * size, 1), "leaf", (0, 0, 1.5 * size))
    p(g, "canopyB", ico(0.5 * size, 1), "leaf_dark", (0.35 * size, -0.25 * size, 1.25 * size))
    p(g, "canopyC", ico(0.45 * size, 1), "leaf", (-0.3 * size, 0.3 * size, 1.95 * size))
    return g


# trees stay near the front corner so they never hide the office or lounge
tree(11.1, 1.1, 1.2)    # shade tree (tractor parks under it)
tree(6.9, 0.9, 0.85)

bench = group("Bench", PROPS, (8.6, 4.75))  # faces -Y
p(bench, "seat", box(1.4, 0.4, 0.06), "wood", (0, 0, 0.21), bevel=0.01)
p(bench, "backA", box(1.4, 0.05, 0.1), "wood", (0, 0.2, 0.38))
p(bench, "backB", box(1.4, 0.05, 0.1), "wood", (0, 0.2, 0.52))
for i, x in enumerate((-0.6, 0.6)):
    p(bench, f"leg{i}", box(0.06, 0.4, 0.18), "charcoal", (x, 0, 0.09))
    p(bench, f"post{i}", box(0.05, 0.05, 0.45), "charcoal", (x, 0.2, 0.4))
spot("outdoor", "sit", "sw", (8.3, 4.72), "Lv2 벤치 (곡괭이는 옆에)")
spot("outdoor", "sit", "sw", (8.9, 4.72), "Lv2 벤치")

for i, (x, y) in enumerate(((7.2, 3.2), (8.4, 2.0), (9.6, 3.0), (8.0, 1.0))):
    st = group("Stone", BASE, (x, y))
    p(st, "body", cyl(0.28, 0.04, 8), "stone", (0, 0, 0.02))
for i, (x, y, m) in enumerate(((9.8, 1.2, "coral"), (10.1, 1.5, "straw"), (7.6, 4.3, "lavender"), (7.3, 4.0, "white"))):
    fl = group("Flower", BASE, (x, y))
    p(fl, "leaf", ico(0.12, 1, scale=(1, 1, 0.5)), "leaf", (0, 0, 0.05))
    for k in range(3):
        a = k * 2.1
        p(fl, f"bloom{k}", ico(0.045, 1), m, (math.cos(a) * 0.07, math.sin(a) * 0.07, 0.12))

spot("outdoor", "walk", "sw", (7.4, 2.6), "Lv1 산책 경로")
spot("outdoor", "walk", "se", (9.4, 1.6), "Lv1 산책 경로")
spot("outdoor", "walk", "ne", (10.4, 3.6), "Lv1 산책 경로")
spot("outdoor", "park", "sw", (9.9, 1.6), "Lv3 트랙터 주차 (그늘)")
spot("outdoor", "rest", "sw", (10.8, 2.3), "Lv3 그늘에서 휴식")
spot("outdoor", "truck", "se", (8.6, 0.45), "출하 트럭 (A4)")

print("floor built:", len(BASE.objects), "base /", len([o for o in PROPS.objects if o.parent is None]),
      "props /", len(SPOTS.objects), "spots")
