"""Build one office floor: 16x16 m, four 8x8 zones.

World grid (1 tile = 1 m), floor spans x 0..16, y 0..16. On screen (camera at +x,-y):
    farm   = x 0..8,  y 8..16  (top)    tilled field, 4 raised beds, fences
    office = x 8..16, y 8..16  (right)  back wall along y = 16
    lounge = x 0..8,  y 0..8   (left)   back wall along x = 0, elevator
    outdoor= x 8..16, y 0..8   (front)  park lawn, pond, stone path

Collections:
    FLOOR_Base  - floor, walls, beds, crops, wall-mounted items (one background image)
    FLOOR_Props - furniture/trees: every top-level object becomes its own sorted sprite
    FLOOR_Spots - empties for the app (custom props zone / pose / dir / note):
                  character spots (work, sit, stand, walk, rest, park, truck, enter, tractor)
                  navigation (hub, gate, aisle_row, aisle_col) and helper points
                  (supervise, apprentice, extra)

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

S = 8          # zone size (m)
N = 2 * S      # floor size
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
ZONE_TOP = {"farm": "field", "office": "wood", "lounge": "floor_warm", "outdoor": "park"}
ZONE_SIDE = {"farm": "field_dark", "office": "wood_dark", "lounge": "wall_trim", "outdoor": "park_dark"}


def zone_of(x, y):
    if x < S:
        return "farm" if y >= S else "lounge"
    return "office" if y >= S else "outdoor"


slab = group("Slab", BASE, (S, S, 0))
p(slab, "body", box(N, N, 0.3), "wall_trim", offset=(0, 0, -0.2))
for x in range(N):
    for y in range(N):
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
wall("OfficeWall", (S + S / 2, N - 0.075, 0), (S, 0.15, WALL_H))
wall("LoungeWall", (0.075, S / 2, 0), (0.15, S, WALL_H))


def window(wall_face, along_x, at, z=0.95):
    if along_x:
        g = group("Window", BASE, (at, wall_face - 0.04, z))
        p(g, "frame", box(1.2, 0.05, 0.8), "white")
        p(g, "glass", box(1.04, 0.06, 0.64), "glass")
        p(g, "mullion", box(0.04, 0.07, 0.64), "white")
    else:
        g = group("Window", BASE, (wall_face + 0.04, at, z))
        p(g, "frame", box(0.05, 1.2, 0.8), "white")
        p(g, "glass", box(0.06, 1.04, 0.64), "glass")
        p(g, "mullion", box(0.07, 0.04, 0.64), "white")


OFFICE_FACE = N - 0.15   # inner face of the office wall
LOUNGE_FACE = 0.15
window(OFFICE_FACE, True, 11.0)
window(OFFICE_FACE, True, 14.0)
window(LOUNGE_FACE, False, 3.4)

wb = group("Whiteboard", BASE, (9.3, OFFICE_FACE - 0.03, 0.85))
p(wb, "frame", box(1.1, 0.04, 0.7), "steel")
p(wb, "board", box(1.0, 0.05, 0.6), "white")
for i, (dx, dz, w, m) in enumerate(((-0.2, 0.12, 0.4, "sky"), (0.15, 0.0, 0.3, "coral"), (-0.1, -0.13, 0.5, "charcoal"))):
    p(wb, f"line{i}", box(w, 0.055, 0.025), m, (dx, 0, dz))
bb = group("BulletinBoard", BASE, (15.1, OFFICE_FACE - 0.03, 0.88))
p(bb, "frame", box(1.1, 0.04, 0.72), "wood_dark")
p(bb, "cork", box(1.0, 0.05, 0.62), "wood")
for i, (dx, dz, m) in enumerate(((-0.3, 0.15, "straw"), (0.0, 0.18, "sky"), (0.3, 0.12, "coral"),
                                 (-0.2, -0.12, "lv1_green"), (0.15, -0.14, "white"))):
    p(bb, f"note{i}", box(0.2, 0.055, 0.17), m, (dx, 0, dz), rot=(0, (i % 3 - 1) * 6, 0))

ELEVATOR_Y = 6.6
el = group("Elevator", BASE, (LOUNGE_FACE + 0.02, ELEVATOR_Y, 0))
p(el, "frame", box(0.06, 1.3, 1.25), "steel", offset=(0, 0, 0.625))
p(el, "doorL", box(0.07, 0.54, 1.12), "white", (0, -0.28, 0.56))
p(el, "doorR", box(0.07, 0.54, 1.12), "white", (0, 0.28, 0.56))
p(el, "button", box(0.07, 0.12, 0.2), "charcoal", (0, 0.8, 0.6))
p(el, "buttonUp", ico(0.025, 1), "lv3_gold", (0.04, 0.8, 0.64))
p(el, "sign", box(0.07, 0.7, 0.2), "coral", (0, 0, 1.36))


# ---------------------------------------------------------------- fences & hedges (split into ~1 m sprites)
def segments(start, end, seg_len=1.0):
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


def hedge(start, end):
    for (cx, cy), seg, ang, _ in segments(start, end, 1.2):
        g = group("Hedge", PROPS, (cx, cy), ang)
        p(g, "body", box(seg, 0.35, 0.42), "leaf_dark", offset=(0, 0, 0.21), bevel=0.06)
        p(g, "bump", ico(0.2, 1, scale=(1, 0.9, 0.7)), "leaf", (0, 0, 0.42))


# gaps line up with the walking aisles (see navigation below)
GATE_FARM_OFFICE_Y = 11.85     # farm aisle row
GATE_FARM_LOUNGE_X = 4.0
GATE_LOUNGE_OUTDOOR_Y = 4.0
GATE_OFFICE_OUTDOOR_X = 13.1   # between the front desks
fence((0.1, N - 0.1), (S - 0.1, N - 0.1))
fence((0.1, S + 0.1), (0.1, N - 0.1))
fence((S - 0.05, S + 0.1), (S - 0.05, GATE_FARM_OFFICE_Y - 0.45))
fence((S - 0.05, GATE_FARM_OFFICE_Y + 0.45), (S - 0.05, N - 0.1))
fence((0.1, S), (GATE_FARM_LOUNGE_X - 0.5, S))
fence((GATE_FARM_LOUNGE_X + 0.5, S), (S - 0.1, S))
hedge((S, 0.15), (S, GATE_LOUNGE_OUTDOOR_Y - 0.5))
hedge((S, GATE_LOUNGE_OUTDOOR_Y + 0.5), (S, S - 0.15))
hedge((S + 0.15, S), (GATE_OFFICE_OUTDOOR_X - 0.5, S))
hedge((GATE_OFFICE_OUTDOOR_X + 0.5, S), (N - 0.15, S))

# ---------------------------------------------------------------- farm (x 0..8, y 8..16): tilled field
BED_X0, BED_X1 = 1.2, 6.4
BED_Y = [9.3, 11.0, 12.7, 14.4]                  # bed centres (1 m deep)
FARM_ROWS = [8.4, 10.15, 11.85, 13.55, 15.4]     # aisles between fence / beds
FARM_COLS = [0.65, 6.95]                         # aisles at both ends of the beds


def bed(cy, crop):
    cx = (BED_X0 + BED_X1) / 2
    length = BED_X1 - BED_X0
    g = group("Bed", BASE, (cx, cy))
    o = p(g, "soil", box(length, 1.0, 0.14), ["soil", "wood_dark"], offset=(0, 0, 0.07), bevel=0.02)
    assign_by_normal(o, [(0, lambda n, c: n.z > 0.5), (1, lambda n, c: True)])
    count = int(length / 0.5)
    for i in range(count):
        x = -length / 2 + 0.25 + i * 0.5
        for j, y in enumerate((-0.22, 0.22)):
            key = f"c{i}_{j}"
            if crop == "sprout":
                p(g, key + "a", ico(0.05, 1, scale=(1.6, 0.4, 0.8)), "leaf", (x - 0.04, y, 0.19), rot=(0, -30, 0))
                p(g, key + "b", ico(0.05, 1, scale=(1.6, 0.4, 0.8)), "leaf", (x + 0.04, y, 0.19), rot=(0, 30, 0))
            elif crop == "cabbage":
                p(g, key, ico(0.12, 1, scale=(1, 1, 0.8)), "leaf_dark", (x, y, 0.22))
                p(g, key + "in", ico(0.08, 1), "leaf", (x, y, 0.27))
            elif crop == "tomato":
                if j == 1:
                    continue
                p(g, key + "stake", cyl(0.012, 0.5, 5), "wood_dark", (x, 0, 0.14), offset=(0, 0, 0.25))
                p(g, key + "leaf", ico(0.11, 1, scale=(1, 1, 1.4)), "leaf", (x, 0, 0.38))
                p(g, key + "fruitA", ico(0.045, 1), "tomato", (x + 0.07, -0.06, 0.33))
                p(g, key + "fruitB", ico(0.04, 1), "tomato", (x - 0.06, -0.08, 0.43))
            else:  # carrot tops
                for k, a in enumerate((-20, 0, 20)):
                    p(g, f"{key}{k}", cyl(0.025, 0.18, 5, r2=0.004), "leaf", (x, y, 0.2), offset=(0, 0, 0.09), rot=(a, a / 2, 0))
                p(g, key + "root", cyl(0.04, 0.03, 6), "carrot", (x, y, 0.155))


for cy, crop in zip(BED_Y, ("carrot", "cabbage", "sprout", "tomato")):
    bed(cy, crop)

sc_ = group("Scarecrow", PROPS, ((BED_X0 + BED_X1) / 2, BED_Y[2]))  # standing in the sprout bed
p(sc_, "post", cyl(0.04, 1.3, 6), "wood_dark", offset=(0, 0, 0.65))
p(sc_, "arms", box(0.9, 0.06, 0.06), "wood_dark", (0, 0, 0.92))
p(sc_, "shirt", box(0.34, 0.2, 0.38, top_scale=0.9), "sky", (0, 0, 0.86), bevel=0.02)
p(sc_, "head", ico(0.15, 1), "straw", (0, 0, 1.2))
p(sc_, "hat", cyl(0.24, 0.04, 10, r2=0.13), "wood", (0, 0, 1.32))
p(sc_, "hatTop", cyl(0.12, 0.1, 10), "wood", (0, 0, 1.38))

barrel = group("WaterBarrel", PROPS, (7.55, 9.3))   # in the strip between the beds and the office fence
p(barrel, "body", cyl(0.25, 0.5, 10), "wood", offset=(0, 0, 0.25), bevel=0.02)
p(barrel, "hoopA", cyl(0.255, 0.04, 10), "wood_dark", (0, 0, 0.12))
p(barrel, "hoopB", cyl(0.255, 0.04, 10), "wood_dark", (0, 0, 0.4))
p(barrel, "water", cyl(0.22, 0.02, 10), "water", (0, 0, 0.49))
for i, (x, y, z, rz) in enumerate(((7.5, 14.1, 0, 90), (7.5, 14.7, 0, 90), (7.5, 14.4, 0.32, 90))):
    hay = group("Hay", PROPS, (x, y, z), rz)
    p(hay, "bale", box(0.55, 0.36, 0.32), "straw", offset=(0, 0, 0.16), bevel=0.03)
    p(hay, "band", box(0.56, 0.37, 0.04), "wood_dark", (0, 0, 0.16))

for row in FARM_ROWS[1:4]:
    for x in (2.0, 3.8, 5.6):
        spot("farm", "work", "sw", (x, row), "Lv1 물주기 / Lv2 곡괭이")
for row in (FARM_ROWS[0], FARM_ROWS[4]):
    spot("farm", "tractor", "se", (BED_X0, row), f"Lv3 트랙터 시작 (x {BED_X1}까지 왕복)")


# ---------------------------------------------------------------- office (x 8..16, y 8..16)
def office_chair(cx, cy, color="sky"):
    g = group("Chair", PROPS, (cx, cy))
    p(g, "base", cyl(0.2, 0.03, 8), "charcoal", (0, 0, 0.02))
    p(g, "stem", cyl(0.03, 0.18, 6), "steel", (0, 0, 0.12))
    p(g, "seat", box(0.42, 0.4, 0.06), color, (0, 0, 0.21), bevel=0.015)
    p(g, "back", box(0.42, 0.06, 0.36), color, (0, 0.2, 0.42), rot=(-8, 0, 0), bevel=0.015)


def desk(cx, cy, width=1.2, lv3=False):
    g = group("Desk", PROPS, (cx, cy))
    p(g, "top", box(width, 0.6, 0.05), "wood", (0, 0, 0.42), bevel=0.01)
    for i, (sx, sy) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
        p(g, f"leg{i}", box(0.05, 0.05, 0.4), "wood_dark", (sx * (width / 2 - 0.06), sy * 0.24, 0.2))
    p(g, "modesty", box(width - 0.12, 0.03, 0.22), "wood_dark", (0, -0.26, 0.28))
    if lv3:
        for i, dx in enumerate((-0.27, 0.27)):
            p(g, f"mon{i}", box(0.48, 0.04, 0.3), "screen", (dx, -0.12, 0.66), rot=(0, 0, -12 if dx < 0 else 12), bevel=0.01)
            p(g, f"monStand{i}", box(0.05, 0.05, 0.1), "steel", (dx, -0.14, 0.49))
        p(g, "plantPot", cyl(0.06, 0.1, 8), "coral", (width / 2 - 0.1, 0.15, 0.5))
        p(g, "plant", ico(0.08, 1), "leaf", (width / 2 - 0.1, 0.15, 0.6))
    else:
        p(g, "laptopBase", box(0.36, 0.25, 0.02), "steel", (0, 0.05, 0.455))
        p(g, "laptopLid", box(0.36, 0.02, 0.24), "steel", (0, -0.08, 0.57), rot=(-15, 0, 0))
        p(g, "laptopLogo", ico(0.025, 1), "white", (0, -0.1, 0.58))
        p(g, "mug", cyl(0.04, 0.08, 8), "white", (width / 2 - 0.15, 0.12, 0.485))


def plant(cx, cy, size=1.0):
    g = group("Plant", PROPS, (cx, cy))
    p(g, "pot", cyl(0.16 * size, 0.3 * size, 8, r2=0.2 * size), "coral", offset=(0, 0, 0.15 * size))
    p(g, "leafA", ico(0.22 * size, 1), "leaf", (0, 0, 0.5 * size))
    p(g, "leafB", ico(0.16 * size, 1), "leaf_dark", (0.1 * size, -0.08 * size, 0.68 * size))


DESK_X = [9.8, 12.0, 14.2]
DESK_ROWS = [11.0, 13.6]
for row in DESK_ROWS:
    for x in DESK_X:
        lv3 = row == DESK_ROWS[1] and x == DESK_X[2]
        desk(x, row, 1.6 if lv3 else 1.2, lv3)
        office_chair(x, row + 0.55, "lv3_gold" if lv3 else "sky")
        spot("office", "sit", "sw", (x, row + 0.55), "Lv3 개인 책상 + 듀얼 모니터" if lv3 else "Lv2 노트북 책상")

shelf = group("Bookshelf", PROPS, (12.6, OFFICE_FACE - 0.2))
p(shelf, "body", box(1.0, 0.35, 1.25), "wood", offset=(0, 0, 0.625), bevel=0.02)
for i, z in enumerate((0.35, 0.72, 1.08)):
    p(shelf, f"shelf{i}", box(0.92, 0.3, 0.03), "wood_dark", (0, -0.03, z))
    for k, m in enumerate(("sky", "coral", "straw", "lv1_green", "lavender")):
        p(shelf, f"book{i}_{k}", box(0.12, 0.22, 0.26 - (k % 2) * 0.05), m, (-0.34 + k * 0.17, -0.05, z + 0.14))
cooler = group("WaterCooler", PROPS, (8.55, 12.9))
p(cooler, "body", box(0.34, 0.34, 0.7), "white", offset=(0, 0, 0.35), bevel=0.02)
p(cooler, "bottle", cyl(0.13, 0.32, 10), "pond", (0, 0, 0.86))
p(cooler, "tap", box(0.08, 0.04, 0.06), "sky", (0, -0.18, 0.55))
plant(15.5, 8.6)
plant(8.6, 15.3)
plant(15.5, 15.2, 0.9)
spot("office", "stand", "ne", (9.3, 15.25), "Lv1 서서 메모 (화이트보드 앞)")
spot("office", "stand", "ne", (15.1, 15.25), "게시판에 메모 붙이기 (노션 기록)")

# ---------------------------------------------------------------- lounge (x 0..8, y 0..8)
rug = group("Rug", BASE, (1.7, 4.4))
p(rug, "body", box(2.2, 2.4, 0.02), "rug", (0, 0, 0.01))
p(rug, "border", box(2.0, 2.2, 0.022), "coral", (0, 0, 0.011))
p(rug, "inner", box(1.9, 2.1, 0.024), "rug", (0, 0, 0.012))

sofa = group("Sofa", PROPS, (0.85, 4.4))  # faces +X
p(sofa, "seat", box(0.55, 1.8, 0.24), "lavender", offset=(0, 0, 0.12), bevel=0.03)
p(sofa, "back", box(0.2, 1.8, 0.6), "lavender", (-0.27, 0, 0), (0, 0, 0.3), bevel=0.03)
for s, y in (("L", -0.95), ("R", 0.95)):
    p(sofa, f"arm{s}", box(0.6, 0.18, 0.38), "lavender", (-0.02, y, 0), (0, 0, 0.19), bevel=0.03)
for i, y in enumerate((-0.43, 0.43)):
    p(sofa, f"cushion{i}", box(0.5, 0.82, 0.05), "white", (0.02, y, 0.25), bevel=0.02)
spot("lounge", "sit", "se", (1.0, 3.97), "Lv2 소파 + 머그컵")
spot("lounge", "sit", "se", (1.0, 4.83), "Lv2 소파 + 머그컵")

table = group("CoffeeTable", PROPS, (2.15, 4.4))
p(table, "top", box(0.6, 0.9, 0.05), "wood", (0, 0, 0.26), bevel=0.01)
for i, (sx, sy) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
    p(table, f"leg{i}", box(0.05, 0.05, 0.24), "wood_dark", (sx * 0.24, sy * 0.38, 0.12))
p(table, "book", box(0.2, 0.26, 0.04), "sky", (0.05, -0.15, 0.305), rot=(0, 0, 15))
p(table, "cup", cyl(0.04, 0.07, 8), "white", (-0.1, 0.2, 0.32))

cm = group("CoffeeMachine", PROPS, (0.45, 1.0))  # faces +X
p(cm, "counter", box(0.6, 0.9, 0.5), "wood", offset=(0, 0, 0.25), bevel=0.02)
p(cm, "body", box(0.35, 0.35, 0.45), "white", (-0.05, -0.15, 0.5), (0, 0, 0.225), bevel=0.02)
p(cm, "panel", box(0.02, 0.22, 0.14), "charcoal", (0.13, -0.15, 0.82))
p(cm, "nozzle", box(0.08, 0.08, 0.05), "steel", (0.12, -0.15, 0.66))
p(cm, "cups", cyl(0.05, 0.14, 8), "white", (0.05, 0.25, 0.57))
p(cm, "top", box(0.37, 0.37, 0.04), "coral", (-0.05, -0.15, 0.97))
spot("lounge", "stand", "nw", (1.3, 1.0), "Lv1 종이컵 커피")
spot("lounge", "stand", "nw", (1.3, 1.6), "Lv1 종이컵 커피")

vm = group("VendingMachine", PROPS, (0.45, 2.15))  # faces +X
p(vm, "body", box(0.55, 0.7, 1.25), "coral", offset=(0, 0, 0.625), bevel=0.03)
p(vm, "glass", box(0.02, 0.5, 0.7), "glass", (0.28, -0.05, 0.8))
for r, z in enumerate((0.6, 0.8, 1.0)):
    for k in range(3):
        p(vm, f"can{r}_{k}", cyl(0.04, 0.1, 8), ("sky", "straw", "lv1_green")[(r + k) % 3], (0.24, -0.2 + k * 0.15, z))
p(vm, "slot", box(0.02, 0.3, 0.1), "charcoal", (0.28, -0.05, 0.25))

mc = group("MassageChair", PROPS, (5.0, 6.6))  # faces -Y
p(mc, "base", box(0.7, 0.75, 0.24), "lavender", offset=(0, 0, 0.12), bevel=0.04)
p(mc, "back", box(0.7, 0.25, 0.8), "lavender", (0, 0.36, 0.2), (0, 0, 0.4), rot=(-12, 0, 0), bevel=0.05)
p(mc, "headrest", box(0.5, 0.2, 0.2), "white", (0, 0.42, 1.0), bevel=0.04)
for s, x in (("L", -0.38), ("R", 0.38)):
    p(mc, f"arm{s}", box(0.14, 0.7, 0.42), "lavender", (x, 0.02, 0), (0, 0, 0.21), bevel=0.03)
    p(mc, f"armPad{s}", box(0.12, 0.6, 0.04), "white", (x, 0.02, 0.44))
p(mc, "foot", box(0.5, 0.3, 0.18), "lavender", (0, -0.5, 0.1), rot=(20, 0, 0), bevel=0.03)
spot("lounge", "sit", "sw", (5.0, 6.55), "Lv3 안마의자")

for i, (x, y, m) in enumerate(((4.6, 2.6, "coral"), (5.6, 2.1, "sky"))):
    bag = group("BeanBag", PROPS, (x, y))
    p(bag, "body", ico(0.38, 2, scale=(1, 1, 0.6)), m, (0, 0, 0.2))
plant(7.4, 0.6, 0.9)
plant(0.5, 7.6, 0.8)
plant(3.0, 0.5, 0.8)
spot("lounge", "enter", "se", (0.9, ELEVATOR_Y), "엘리베이터 출입 (세션 등장/퇴장)")


# ---------------------------------------------------------------- outdoor (x 8..16, y 0..8): park
def tree(cx, cy, size=1.0):
    g = group("Tree", PROPS, (cx, cy))
    p(g, "trunk", cyl(0.12 * size, 1.1 * size, 7, r2=0.09 * size), "trunk", offset=(0, 0, 0.55 * size))
    p(g, "canopyA", ico(0.7 * size, 1), "leaf", (0, 0, 1.5 * size))
    p(g, "canopyB", ico(0.5 * size, 1), "leaf_dark", (0.35 * size, -0.25 * size, 1.25 * size))
    p(g, "canopyC", ico(0.45 * size, 1), "leaf", (-0.3 * size, 0.3 * size, 1.95 * size))


def bench(cx, cy):
    g = group("Bench", PROPS, (cx, cy))  # faces -Y
    p(g, "seat", box(1.4, 0.4, 0.06), "wood", (0, 0, 0.21), bevel=0.01)
    p(g, "backA", box(1.4, 0.05, 0.1), "wood", (0, 0.2, 0.38))
    p(g, "backB", box(1.4, 0.05, 0.1), "wood", (0, 0.2, 0.52))
    for i, x in enumerate((-0.6, 0.6)):
        p(g, f"leg{i}", box(0.06, 0.4, 0.18), "charcoal", (x, 0, 0.09))
        p(g, f"post{i}", box(0.05, 0.05, 0.45), "charcoal", (x, 0.2, 0.4))


def lamp(cx, cy):
    g = group("Lamp", PROPS, (cx, cy))
    p(g, "base", cyl(0.1, 0.06, 8), "charcoal", (0, 0, 0.03))
    p(g, "pole", cyl(0.03, 1.4, 6), "charcoal", offset=(0, 0, 0.7))
    p(g, "head", cyl(0.12, 0.14, 8, r2=0.06), "charcoal", (0, 0, 1.46))
    p(g, "light", ico(0.08, 1), "straw", (0, 0, 1.38))


tree(14.6, 2.6, 1.35)   # shade tree (tractor parks under it); trees stay near the front corner
tree(9.2, 1.0, 0.85)
tree(15.3, 5.8, 0.85)
bench(10.0, 6.9)
bench(14.4, 6.9)
lamp(10.9, 5.3)
lamp(13.4, 5.3)

pond = group("Pond", BASE, (11.6, 2.4))
p(pond, "rim", cyl(1.08, 0.06, 16), "stone", (0, 0, 0.03))
p(pond, "water", cyl(0.95, 0.065, 16), "pond", (0, 0, 0.035))
for i, (x, y, r) in enumerate(((0.3, 0.2, 0.16), (-0.35, -0.25, 0.13), (0.1, -0.45, 0.11))):
    p(pond, f"lily{i}", cyl(r, 0.02, 8), "lily", (x, y, 0.075))
p(pond, "lilyFlower", ico(0.05, 1), "coral", (0.3, 0.2, 0.1))
for i, a in enumerate((0.3, 1.4, 2.6, 3.9, 5.1)):
    p(pond, f"rock{i}", ico(0.14 + 0.03 * (i % 2), 1, scale=(1.2, 1, 0.6)), "stone", (math.cos(a) * 1.1, math.sin(a) * 1.1, 0.05))

path_pts = [(8.6, 4.0), (9.4, 4.0), (10.2, 4.1), (11.0, 4.0), (11.8, 4.0), (12.6, 4.1), (13.1, 4.9),
            (13.1, 5.7), (13.1, 6.5), (13.1, 7.3)]
for (x, y) in path_pts:
    st = group("Stone", BASE, (x, y))
    p(st, "body", cyl(0.28, 0.04, 8), "stone", (0, 0, 0.02))
for i, (x, y, m) in enumerate(((9.5, 2.9, "coral"), (9.8, 3.2, "straw"), (13.8, 4.4, "lavender"), (14.1, 4.6, "white"),
                               (15.4, 1.2, "coral"), (12.2, 6.6, "straw"))):
    fl = group("Flower", BASE, (x, y))
    p(fl, "leaf", ico(0.12, 1, scale=(1, 1, 0.5)), "leaf", (0, 0, 0.05))
    for k in range(3):
        a = k * 2.1
        p(fl, f"bloom{k}", ico(0.045, 1), m, (math.cos(a) * 0.07, math.sin(a) * 0.07, 0.12))

spot("outdoor", "sit", "sw", (9.7, 6.87), "Lv2 벤치 (곡괭이는 옆에)")
spot("outdoor", "sit", "sw", (10.3, 6.87), "Lv2 벤치")
spot("outdoor", "sit", "sw", (14.4, 6.87), "Lv2 벤치")
spot("outdoor", "rest", "sw", (13.8, 3.4), "Lv3 그늘에서 휴식")
spot("outdoor", "park", "sw", (13.4, 1.5), "Lv3 트랙터 주차 (그늘)")
spot("outdoor", "truck", "se", (10.4, 0.6), "출하 트럭 (A4)")
for (x, y, d) in ((9.4, 2.2, "sw"), (10.2, 5.0, "se"), (12.6, 5.8, "ne"), (13.0, 3.6, "nw"), (12.8, 1.0, "sw")):
    spot("outdoor", "walk", d, (x, y), "Lv1 산책 경로")

# ---------------------------------------------------------------- navigation for the app (web/src/layout.ts)
spot("farm", "hub", "sw", (GATE_FARM_LOUNGE_X, FARM_ROWS[0]))
spot("office", "hub", "sw", (GATE_OFFICE_OUTDOOR_X, 12.45))
spot("lounge", "hub", "sw", (3.6, 5.2))
spot("outdoor", "hub", "sw", (12.0, 4.0))
spot("farm", "gate", "sw", (S, GATE_FARM_OFFICE_Y), "farm|office")
spot("farm", "gate", "sw", (GATE_FARM_LOUNGE_X, S), "farm|lounge")
spot("lounge", "gate", "sw", (S, GATE_LOUNGE_OUTDOOR_Y), "lounge|outdoor")
spot("office", "gate", "sw", (GATE_OFFICE_OUTDOOR_X, S), "office|outdoor")
for r in FARM_ROWS:
    spot("farm", "aisle_row", "sw", (S / 2, r))
for c in FARM_COLS:
    spot("farm", "aisle_col", "sw", (c, 12.0))
for (x, y) in ((7.55, 10.6), (7.55, 13.1), (0.65, 9.3), (0.65, 14.4)):
    spot("farm", "supervise", "sw", (x, y), "견습생 감독 위치")
for r in FARM_ROWS[1:]:
    for x in (2.6, 4.6):
        spot("farm", "apprentice", "sw", (x, r))
for zone, pts in {
    "farm": [(2.9, FARM_ROWS[0]), (5.3, FARM_ROWS[0]), (2.9, FARM_ROWS[4]), (5.3, FARM_ROWS[4])],
    "office": [(10.9, 12.45), (15.4, 12.45), (9.0, 9.3), (11.0, 9.3), (15.4, 9.6)],
    "lounge": [(3.4, 1.4), (4.6, 3.6), (5.8, 4.6), (3.2, 6.2), (6.6, 1.6)],
    "outdoor": [(9.6, 5.6), (12.2, 6.4), (14.6, 4.6), (10.0, 1.2), (15.2, 3.6)],
}.items():
    for (x, y) in pts:
        spot(zone, "extra", "sw", (x, y))

print("floor built:", len(BASE.objects), "base /", len([o for o in PROPS.objects if o.parent is None]),
      "props /", len(SPOTS.objects), "spots")
