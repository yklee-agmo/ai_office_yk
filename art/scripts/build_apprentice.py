"""Apprentices (sub-agents, A3): scout (Explore), surveyor (Plan), worker (general-purpose),
plus the harvest basket for delivering results and the work-crew flag.

Apprentices are 70% scale chibis with a white bandana. The bandana is rendered again on its own
(`tint` layer) so the app can colour it with the parent session's colour.
Root empties sit at the feet, characters face -Y.

Timeline: idle 1-48, walk 101-124, work 401-424, deliver 501-524.

Run inside Blender:
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_apprentice.py", encoding="utf-8").read())
"""
import math

import bpy
from mathutils import Euler, Vector

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()
R = math.radians
O = bpy.data.objects
HIPS = 0.26
KINDS = {
    # prefix: (vest colour, collection label)
    "Scout": "sky",
    "Surveyor": "carrot",
    "Worker": "grass_dark",
}


def attach(name, C, parent, rot_deg, grip):
    e = empty(name, C, parent, size=0.05)
    e.rotation_euler = tuple(R(a) for a in rot_deg)
    e.location = -(Euler(tuple(R(a) for a in rot_deg)).to_matrix() @ Vector(grip))
    return e


def basket(prefix, C, parent, pivot):
    b = empty(f"{prefix}_Basket", C, parent, pivot, size=0.05)
    part(f"{prefix}_BasketBody", cyl(0.17, 0.14, 10, r2=0.2), "wood", C, b, offset=(0, 0, 0.07), bevel=0.01)
    part(f"{prefix}_BasketRim", cyl(0.205, 0.03, 10), "wood_dark", C, b, (0, 0, 0.14))
    part(f"{prefix}_BasketHandle", ring(0.17, 0.02, seg=10, arc=180), "wood_dark", C, b, (0, 0, 0.14))
    part(f"{prefix}_BasketCabbage", ico(0.08, 1), "leaf", C, b, (-0.06, 0.03, 0.17))
    part(f"{prefix}_BasketTomato", ico(0.05, 1), "tomato", C, b, (0.07, -0.04, 0.16))
    part(f"{prefix}_BasketTomato2", ico(0.045, 1), "tomato", C, b, (0.03, 0.08, 0.16))
    part(f"{prefix}_BasketCarrot", cyl(0.03, 0.16, 6, r2=0.005), "carrot", C, b, (0.08, 0.06, 0.2), rot=(0, 120, 30))
    part(f"{prefix}_BasketCarrotTop", ico(0.035, 1, scale=(1, 1, 1.6)), "leaf", C, b, (0.01, 0.02, 0.26))
    return b


def make(prefix, x):
    cname = f"CHAR_{prefix}"
    C = collection(cname)
    clear_collection(cname)
    vest = KINDS[prefix]
    root = empty(prefix, C, size=0.25)

    for s, sx in (("L", 0.08), ("R", -0.08)):
        leg = part(f"{prefix}_Leg{s}", box(0.13, 0.14, 0.14), "pants", C, root, (sx, 0, HIPS), (0, 0, -0.07))
        part(f"{prefix}_Boot{s}", box(0.15, 0.2, 0.12), "charcoal", C, leg, (0, -0.015, -0.14), (0, 0, -0.06), bevel=0.015)
    body = part(f"{prefix}_Body", box(0.36, 0.26, 0.32, top_scale=0.88), "white", C, root, (0, 0, HIPS), (0, 0, 0.16), bevel=0.02)
    part(f"{prefix}_Vest", box(0.375, 0.275, 0.2, top_scale=0.92), vest, C, body, (0, 0, 0.1), (0, 0, 0.1), bevel=0.015)
    part(f"{prefix}_Belt", box(0.37, 0.27, 0.04), "wood_dark", C, body, (0, 0, 0.02))
    for s, sx in (("L", 0.205), ("R", -0.205)):
        arm = part(f"{prefix}_Arm{s}", box(0.1, 0.11, 0.1), "white", C, body, (sx, 0, 0.27), (0, 0, -0.04), bevel=0.01)
        fore = part(f"{prefix}_Forearm{s}", box(0.08, 0.09, 0.1), "skin", C, arm, (0, 0, -0.09), (0, 0, -0.05))
        part(f"{prefix}_Hand{s}", ico(0.06, 1), "skin", C, fore, (0, 0, -0.11))

    head = part(f"{prefix}_Head", ico(0.28, 2, scale=(1.05, 1, 0.95)), "skin", C, body, (0, 0, 0.32), (0, 0, 0.26))
    part(f"{prefix}_Hair", cap(0.292, -0.12, front_cut_z=0.08, scale=(1.05, 1.02, 0.96)), "hair", C, head, (0, 0.006, 0.26))
    # bandana (white -> tinted with the parent's colour in the app)
    part(f"{prefix}_Bandana", cap(0.305, 0.06, front_cut_z=0.13, scale=(1.05, 1.03, 0.97)), "white", C, head, (0, 0.004, 0.26))
    for i, a in enumerate((-25, 25)):
        part(f"{prefix}_BandanaTail{i}", box(0.06, 0.03, 0.13, top_scale=1.4), "white", C, head,
             (0.05 * (1 if i else -1), 0.29, 0.3), rot=(-25, a, 0))
    for s, sx in (("L", 0.1), ("R", -0.1)):
        part(f"{prefix}_Eye{s}", box(0.05, 0.02, 0.065), "charcoal", C, head, (sx, -0.262, 0.24))
        part(f"{prefix}_Cheek{s}", ico(0.035, 1, scale=(1, 0.5, 0.8)), "coral", C, head, (sx * 1.55, -0.24, 0.17))
    part(f"{prefix}_Mouth", box(0.05, 0.015, 0.014), "charcoal", C, head, (0, -0.275, 0.16))

    hand_r, hand_l = O[f"{prefix}_HandR"], O[f"{prefix}_HandL"]
    tool_hidden = []  # visible only in the work animation
    if prefix == "Scout":
        mg = attach(f"{prefix}_Magnifier", C, hand_r, (90, 0, 0), (0, 0, 0))
        part(f"{prefix}_MagnifierHandle", cyl(0.016, 0.12, 6), "wood_dark", C, mg, offset=(0, 0, 0.06))
        part(f"{prefix}_MagnifierRing", ring(0.06, 0.016, seg=12), "steel", C, mg, (0, 0, 0.18), rot=(90, 0, 0))
        part(f"{prefix}_MagnifierGlass", cyl(0.052, 0.008, 12), "glass", C, mg, (0, 0, 0.18))
        bino = empty(f"{prefix}_Binoculars", C, head, (0, -0.33, 0.25), size=0.05)
        for i, sx in enumerate((-0.06, 0.06)):
            part(f"{prefix}_BinoTube{i}", cyl(0.045, 0.14, 10), "charcoal", C, bino, (sx, 0, 0), rot=(90, 0, 0))
            part(f"{prefix}_BinoLens{i}", cyl(0.035, 0.01, 10), "glass", C, bino, (sx, -0.071, 0), rot=(90, 0, 0))
        part(f"{prefix}_BinoBridge", box(0.06, 0.06, 0.03), "steel", C, bino)
        tool_hidden = [f"{prefix}_Binoculars"]
        root["work_hide"] = f"{prefix}_Magnifier"
    elif prefix == "Surveyor":
        sc = empty(f"{prefix}_Scroll", C, body, (0, 0.17, 0.17), size=0.05)  # carried across the back
        sc.rotation_euler = (0, R(55), 0)
        part(f"{prefix}_ScrollPaper", cyl(0.04, 0.32, 10), "sky", C, sc)
        for i, z in enumerate((-0.13, 0.13)):
            part(f"{prefix}_ScrollBand{i}", cyl(0.042, 0.025, 10), "white", C, sc, (0, 0, z))
        ml = attach(f"{prefix}_Mallet", C, hand_r, (180, 0, 90), (0, 0, 0.05))
        part(f"{prefix}_MalletHandle", cyl(0.018, 0.3, 6), "wood", C, ml, offset=(0, 0, 0.15))
        part(f"{prefix}_MalletHead", cyl(0.05, 0.14, 8), "wood_dark", C, ml, (0, 0, 0.32), rot=(0, 90, 0))
        st = empty(f"{prefix}_Stake", C, root, (-0.05, -0.42, 0), size=0.05)
        part(f"{prefix}_StakePost", box(0.05, 0.05, 0.22, top_scale=1.0), "wood", C, st, offset=(0, 0, 0.11))
        part(f"{prefix}_StakeFlag", box(0.08, 0.01, 0.05), "coral", C, st, (0.04, 0, 0.2))
        part(f"{prefix}_StakeLine", box(0.6, 0.008, 0.008), "white", C, st, (0.3, 0, 0.06))
        tool_hidden = [f"{prefix}_Mallet", f"{prefix}_Stake"]
    else:  # Worker
        pouch = empty(f"{prefix}_Pouch", C, body, (-0.17, -0.1, 0.04), size=0.05)
        part(f"{prefix}_PouchBag", box(0.12, 0.08, 0.12, top_scale=0.85), "wood", C, pouch, bevel=0.01)
        part(f"{prefix}_PouchFlap", box(0.125, 0.085, 0.03), "wood_dark", C, pouch, (0, 0, 0.055))
        seeds = empty(f"{prefix}_Seeds", C, root, size=0.05)
        tool_hidden = [f"{prefix}_Seeds"]
    basket(prefix, C, root, (0, -0.3, 0.33))
    tool_hidden.append(f"{prefix}_Basket")
    root["tool_hidden"] = ",".join(tool_hidden)

    # ---------------------------------------------------------------- animation
    PARTS = [f"{prefix}_{n}" for n in ("Body", "Head", "LegL", "LegR", "ArmL", "ArmR", "ForearmL", "ForearmR")]
    base = {n: tuple(O[n].location) for n in PARTS}
    for n in PARTS:
        O[n].animation_data_clear()

    def key(f, pose):
        for n in PARTS:
            o = O[n]
            rx, ry, rz, dz = pose.get(n.split("_", 1)[1], (0, 0, 0, 0))
            o.rotation_euler = (R(rx), R(ry), R(rz))
            bx, by, bz = base[n]
            o.location = (bx, by, bz + dz)
            o.keyframe_insert("rotation_euler", frame=f)
            o.keyframe_insert("location", frame=f)

    key(1, {})
    key(13, {"Body": (0, 0, 0, 0.012), "Head": (0, 5, 0, 0)})
    key(25, {})
    key(37, {"Body": (0, 0, 0, 0.012), "Head": (0, -5, 0, 0)})
    key(49, {})

    def walk(s, arms=True):
        p = {"LegL": (32 * s, 0, 0, 0), "LegR": (-32 * s, 0, 0, 0)}
        if arms:
            p.update({"ArmL": (-38 * s, 0, 0, 0), "ArmR": (38 * s, 0, 0, 0)})
        return p

    for f, pose in ((101, walk(1)), (107, {"Body": (0, 0, 0, 0.035)}), (113, walk(-1)),
                    (119, {"Body": (0, 0, 0, 0.035)}), (125, walk(1))):
        key(f, pose)

    if prefix == "Scout":  # binoculars to the eyes, scanning left and right
        for f, yaw in ((401, 25), (407, 0), (413, -25), (419, 0), (425, 25)):
            key(f, {"Head": (-6, 0, yaw, 0), "Body": (0, 0, yaw * 0.4, 0),
                    "ArmL": (-110, 0, -18, 0), "ArmR": (-110, 0, 18, 0),
                    "ForearmL": (-75, 0, 0, 0), "ForearmR": (-75, 0, 0, 0)})
    elif prefix == "Surveyor":  # hammering a stake
        for f, up in ((401, True), (407, False), (413, True), (419, False), (425, True)):
            key(f, {"ArmR": (-160 if up else -45, 0, 0, 0), "ArmL": (-35, 0, 0, 0),
                    "Body": (4 if up else 16, 0, 0, 0), "Head": (12, 0, 0, 0),
                    "LegL": (-10, 0, 0, 0), "LegR": (6, 0, 0, 0)})
    else:  # sowing seeds with a sweep of the right arm
        for f, throw in ((401, False), (407, True), (413, False), (419, True), (425, False)):
            key(f, {"ArmR": (-80 if throw else 35, 0, 25 if throw else 0, 0), "ArmL": (-20, 0, 0, 0),
                    "Body": (6, 0, -12 if throw else 8, 0), "Head": (8, 0, 0, 0)})
        seeds = O[f"{prefix}_Seeds"]
        for i in range(5):
            sd = part(f"{prefix}_Seed{i}", ico(0.018, 1), "wood_dark", C, seeds)
            sd.animation_data_clear()
            for c, f0 in enumerate((407, 419)):
                start = Vector((-0.25 + 0.03 * i, -0.3, 0.45))
                end = Vector((-0.45 + 0.1 * i, -0.75 - 0.05 * i, 0.0))
                for f, t in ((f0, 0.0), (f0 + 2, 0.35), (f0 + 5, 1.0)):
                    pnt = start.lerp(end, t)
                    pnt.z += 0.15 * math.sin(math.pi * t)
                    sd.location = pnt
                    sd.keyframe_insert("location", frame=f)
                sd.location = (0, 0, -1)  # hidden below ground between throws
                sd.keyframe_insert("location", frame=f0 + 6)
                sd.keyframe_insert("location", frame=f0 - 1)

    # deliver: carrying the harvest basket with both hands
    for f, s in ((501, 1), (507, 0), (513, -1), (519, 0), (525, 1)):
        pose = walk(s, arms=False) if s else {"Body": (0, 0, 0, 0.035)}
        pose.update({"ArmL": (-58, 0, -10, 0), "ArmR": (-58, 0, 10, 0),
                     "ForearmL": (-30, 0, 0, 0), "ForearmR": (-30, 0, 0, 0)})
        key(f, pose)

    for n in PARTS:
        O[n].rotation_euler = (0, 0, 0)
        O[n].location = base[n]
    root.scale = (0.7, 0.7, 0.7)
    root.location = (x, -3.0, 0)
    for name in tool_hidden:
        stack = [O[name]]
        while stack:
            o = stack.pop()
            o.hide_render = o.hide_viewport = True
            stack.extend(o.children)
    return root


for i, prefix in enumerate(KINDS):
    make(prefix, -2.0 - i * 1.0)

# ---------------------------------------------------------------- work-crew flag ("작업반 xN", text drawn by the app)
FC = collection("PROP_CrewFlag")
clear_collection("PROP_CrewFlag")
flag = empty("CrewFlag", FC, size=0.2)
part("CrewFlag_Base", cyl(0.12, 0.05, 8), "stone", FC, flag, offset=(0, 0, 0.025))
part("CrewFlag_Pole", cyl(0.02, 1.2, 6), "wood_dark", FC, flag, offset=(0, 0, 0.6))
part("CrewFlag_Top", ico(0.035, 1), "lv3_gold", FC, flag, (0, 0, 1.22))
segs = []
for i in range(3):
    pivot = (0.0, 0, 1.13) if i == 0 else (0.16, 0, 0)
    parent = flag if i == 0 else segs[-1]
    seg = empty(f"CrewFlag_Seg{i}", FC, parent, pivot, size=0.03)
    part(f"CrewFlag_Cloth{i}", box(0.16, 0.015, 0.3 - i * 0.03), "white", FC, seg, offset=(0.08, 0, -0.14 + i * 0.015))
    segs.append(seg)
for i, seg in enumerate(segs):
    seg.animation_data_clear()
    for f in range(1, 26, 4):
        seg.rotation_euler = (0, 0, R(14 * math.sin((f - 1) / 24 * 2 * math.pi + i * 1.2)))
        seg.keyframe_insert("rotation_euler", frame=f)
    seg.rotation_euler = (0, 0, 0)
flag.location = (-5.5, -3.0, 0)
print("apprentices + crew flag built")
