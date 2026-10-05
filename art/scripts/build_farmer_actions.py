"""Level variants, hand props and zone actions for the main character (A2).

Run after build_farmer.py and build_props.py (both rebuild their collections):
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_farmer.py", encoding="utf-8").read())
    exec(open(REPO + "/art/scripts/build_props.py", encoding="utf-8").read())
    exec(open(REPO + "/art/scripts/build_farmer_actions.py", encoding="utf-8").read())

Timeline (see art/STYLE_GUIDE.md):
    401 water (Lv1 farm)      501 pickaxe (Lv2 farm)     601 drive (Lv3 farm, with tractor)
    701 memo (Lv1 office)     801 type (Lv2 office)      901 type_pro (Lv3 office)
    1001 coffee (Lv1 lounge)  1101 sofa_mug (Lv2 lounge) 1201 massage (Lv3 lounge)
    1301 bench_rest (Lv2 outdoor)  1401 shade_rest (Lv3 outdoor)   (Lv1 outdoor = walk)
    1501 supervise (any level: hands on hips while apprentices work)
"""
import math

import bpy
from mathutils import Euler, Matrix, Vector

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()
C = bpy.data.collections["CHAR_Farmer"]
O = bpy.data.objects
root = O["Farmer"]
root_loc = root.location.copy()
root.location = (0, 0, 0)  # build in root space; restored at the end
R = math.radians

# ------------------------------------------------------------------ sprout stages
hat = O["Farmer_Hat"]
s2 = empty("Farmer_Sprout2", C, hat, (0, 0, 0.16))
part("Farmer_Sprout2Stem", cyl(0.014, 0.14, 6), "grass_dark", C, s2, offset=(0, 0, 0.07))
for i, (x, z, a, sc) in enumerate(((0.06, 0.13, -35, 1.25), (-0.06, 0.13, 35, 1.25), (0.0, 0.16, 0, 1.0))):
    rot = (0, a, 0) if i < 2 else (35, 0, 0)
    part(f"Farmer_Sprout2Leaf{i}", ico(0.05 * sc, 1, scale=(1.6, 0.35, 0.8)), "grass", C, s2, (x, 0.0 if i < 2 else 0.04, z), rot=rot)
s3 = empty("Farmer_Sprout3", C, hat, (0, 0, 0.16))
part("Farmer_Sprout3Stem", cyl(0.014, 0.17, 6), "grass_dark", C, s3, offset=(0, 0, 0.085))
for i, (x, a) in enumerate(((0.06, -35), (-0.06, 35))):
    part(f"Farmer_Sprout3Leaf{i}", ico(0.06, 1, scale=(1.6, 0.35, 0.8)), "grass", C, s3, (x, 0, 0.1), rot=(0, a, 0))
for i in range(5):
    a = i * 2 * math.pi / 5
    part(f"Farmer_Sprout3Petal{i}", ico(0.035, 1, scale=(1, 1, 0.6)), "coral", C, s3,
         (math.cos(a) * 0.045, math.sin(a) * 0.045, 0.19))
part("Farmer_Sprout3Center", ico(0.03, 1), "lv3_gold", C, s3, (0, 0, 0.2))


# ------------------------------------------------------------------ hand props
def attach(name, parent, rot_deg, grip):
    """Empty under `parent` rotated by rot_deg (XYZ), placed so local point `grip` sits at the parent origin."""
    e = empty(name, C, parent, size=0.05)
    rm = Euler(tuple(R(a) for a in rot_deg)).to_matrix()
    e.rotation_euler = tuple(R(a) for a in rot_deg)
    e.location = -(rm @ Vector(grip))
    return e


hand_r, hand_l = O["Farmer_HandR"], O["Farmer_HandL"]

# Lv1 watering can (0.8 scale) hanging from the right hand by its handle
can = attach("Farmer_HandCan", hand_r, (80, 0, 0), (0, 0.016, 0.2))
k = 0.8
part("Farmer_HandCanBody", cyl(0.1 * k, 0.15 * k, 12), "sky", C, can, offset=(0, 0, 0.075 * k))
part("Farmer_HandCanStripe", cyl(0.102 * k, 0.025 * k, 12), "white", C, can, offset=(0, 0, 0.11 * k))
part("Farmer_HandCanTop", cyl(0.1 * k, 0.03 * k, 12, r2=0.07 * k), "sky", C, can, offset=(0, 0, 0.165 * k))
part("Farmer_HandCanSpout", cyl(0.018 * k, 0.26 * k, 8, r2=0.012 * k), "sky", C, can,
     (0, -0.085 * k, 0.05 * k), offset=(0, 0, 0.13 * k), rot=(50, 0, 0))
ROSE = Vector((0, -0.085 * k - math.sin(R(50)) * 0.26 * k, 0.05 * k + math.cos(R(50)) * 0.26 * k))
part("Farmer_HandCanRose", cyl(0.02 * k, 0.035 * k, 10, r2=0.04 * k), "white", C, can, tuple(ROSE), rot=(50, 0, 0))
part("Farmer_HandCanHandle", ring(0.08 * k, 0.022 * k, seg=10, arc=180), "sky", C, can, (0, 0.016, 0.17 * k), rot=(0, 0, 90))

# Lv2 pickaxe in the right hand (handle continues the arm line, blades in the swing plane)
pk = attach("Farmer_HandPickaxe", hand_r, (180, 0, 90), (0, 0, 0.1))
part("Farmer_HandPickaxeHandle", cyl(0.022, 0.78, 8), "wood", C, pk, offset=(0, 0, 0.39))
part("Farmer_HandPickaxeGrip", cyl(0.026, 0.16, 8), "charcoal", C, pk, offset=(0, 0, 0.1))
part("Farmer_HandPickaxeCollar", box(0.075, 0.065, 0.075), "steel", C, pk, (0, 0, 0.77))
for s, a in (("L", 100), ("R", -100)):
    part(f"Farmer_HandPickaxeBlade{s}", cyl(0.03, 0.24, 6, r2=0.006), "steel", C, pk,
         (0.03 if a > 0 else -0.03, 0, 0.77), offset=(0, 0, 0.12), rot=(0, a, 0))

# Lv2 pickaxe leaning next to the bench
bp = empty("Farmer_BenchPickaxe", C, root, (0.4, 0.05, 0.0), size=0.05)
bp.rotation_euler = (0, R(-16), R(90))
part("Farmer_BenchPickaxeHandle", cyl(0.022, 0.78, 8), "wood", C, bp, offset=(0, 0, 0.39))
part("Farmer_BenchPickaxeCollar", box(0.075, 0.065, 0.075), "steel", C, bp, (0, 0, 0.77))
for s, a in (("L", 100), ("R", -100)):
    part(f"Farmer_BenchPickaxeBlade{s}", cyl(0.03, 0.24, 6, r2=0.006), "steel", C, bp,
         (0.03 if a > 0 else -0.03, 0, 0.77), offset=(0, 0, 0.12), rot=(0, a, 0))

# Lv1 memo pad (left) + pencil (right)
pad = attach("Farmer_Pad", hand_l, (80, 0, 0), (0, 0, -0.01))
part("Farmer_PadPaper", box(0.13, 0.17, 0.015), "white", C, pad)
part("Farmer_PadTop", box(0.13, 0.03, 0.02), "lv1_green", C, pad, (0, 0.075, 0.003))
for i in range(3):
    part(f"Farmer_PadLine{i}", box(0.09, 0.008, 0.017), "sky", C, pad, (0, 0.03 - i * 0.035, 0.001))
pen = attach("Farmer_Pencil", hand_r, (60, 0, 20), (0, 0, 0.0))
part("Farmer_PencilBody", cyl(0.012, 0.14, 6), "straw", C, pen, offset=(0, 0, -0.05))
part("Farmer_PencilTip", cyl(0.012, 0.03, 6, r2=0.002), "charcoal", C, pen, (0, 0, -0.135))

# Lv1 paper cup / Lv2 mug in the right hand (upright while holding, tilted while sipping)
cup = attach("Farmer_Cup", hand_r, (95, 0, 0), (0, 0.04, 0.05))
part("Farmer_CupBody", cyl(0.042, 0.11, 10, r2=0.05), "white", C, cup, offset=(0, 0, 0.055))
part("Farmer_CupSleeve", cyl(0.047, 0.04, 10), "coral", C, cup, (0, 0, 0.05))
part("Farmer_CupLid", cyl(0.052, 0.015, 10), "wood_dark", C, cup, (0, 0, 0.115))
mug = attach("Farmer_Mug", hand_r, (95, 0, 0), (0, 0.05, 0.05))
part("Farmer_MugBody", cyl(0.048, 0.1, 10), "lavender", C, mug, offset=(0, 0, 0.05))
part("Farmer_MugCoffee", cyl(0.042, 0.01, 10), "wood_dark", C, mug, (0, 0, 0.098))
part("Farmer_MugHandle", ring(0.03, 0.012, seg=8, arc=180), "lavender", C, mug, (0.048, 0, 0.05), rot=(0, 90, 0))

# ------------------------------------------------------------------ poses
PARTS = ["Farmer_Body", "Farmer_Head", "Farmer_LegL", "Farmer_LegR", "Farmer_ArmL", "Farmer_ArmR",
         "Farmer_BootL", "Farmer_BootR", "Farmer_ForearmL", "Farmer_ForearmR"]
base = {n: tuple(O[n].location) for n in PARTS}
# forearms were not keyed by build_farmer: pin them straight on every common keyframe
for n in ("Farmer_ForearmL", "Farmer_ForearmR"):
    O[n].animation_data_clear()
    for f in (1, 49, 101, 125, 201, 249, 301, 325):
        O[n].rotation_euler = (0, 0, 0)
        O[n].keyframe_insert("rotation_euler", frame=f)


def key(f, pose):
    for n in PARTS:
        o = O[n]
        rx, ry, rz, dz = pose.get(n, (0, 0, 0, 0))
        o.rotation_euler = (R(rx), R(ry), R(rz))
        bx, by, bz = base[n]
        o.location = (bx, by, bz + dz)
        o.keyframe_insert("rotation_euler", frame=f)
        o.keyframe_insert("location", frame=f)


def P(*dicts, **parts):
    out = {}
    for d in dicts:
        out.update(d)
    for k_, v in parts.items():
        out["Farmer_" + k_] = v
    return out


SIT = P(Body=(0, 0, 0, -0.02), LegL=(-80, 0, 0, -0.02), LegR=(-80, 0, 0, -0.02),
        BootL=(75, 0, 0, 0), BootR=(75, 0, 0, 0), ArmL=(-28, 0, 4, 0), ArmR=(-28, 0, -4, 0))
GROUND = P(Body=(-12, 0, 0, -0.22), LegL=(-85, 0, 0, -0.22), LegR=(-85, 0, 0, -0.22))

# water 401-424: pour with the right hand, look at the bed
for f, a in ((401, -42), (407, -54), (413, -42), (419, -54), (425, -42)):
    key(f, P(Body=(4, 0, 0, 0), Head=(10, 0, 0, 0), ArmR=(a, 0, 0, 0), ArmL=(8, 0, 0, 0)))

# pickaxe 501-524: overhead -> strike -> lift
for f, arm, body, head in ((501, -195, -6, -4), (505, -150, 0, 0), (509, -55, 14, 10),
                           (513, -50, 14, 10), (519, -120, 4, 4), (525, -195, -6, -4)):
    key(f, P(Body=(body, 0, 0, 0), Head=(head, 0, 0, 0), LegL=(-12, 0, 0, 0), LegR=(8, 0, 0, 0),
             ArmR=(arm, 8, 0, 0), ArmL=(arm, -8, 0, 0), ForearmL=(0, 0, 0, 0)))

# drive 601-624: seated on the tractor, hands on the wheel, small steering wiggle
for i, f in enumerate(range(601, 626, 4)):
    w = 4 if i % 2 else -4
    key(f, P(SIT, Body=(0, 0, 0, -0.02 + (0.008 if i % 2 else 0)),
             ArmL=(-62, w, -6, 0), ArmR=(-62, w, 6, 0), ForearmL=(-12, 0, 0, 0), ForearmR=(-12, 0, 0, 0)))

# memo 701-724: pad in the left hand, scribbling with the right
for i, f in enumerate(range(701, 726, 4)):
    key(f, P(Head=(14, 0, 0, 0), ArmL=(-72, 0, -14, 0), ForearmL=(-35, 0, 0, 0),
             ArmR=(-58, 0, 10 if i % 2 else 18, 0), ForearmR=(-45 if i % 2 else -52, 0, 0, 0)))


def typing(a, extra=None):
    hi, lo = (-66, -58) if a else (-58, -66)
    pose = P(SIT, Head=(10, 0, 0, 0), ArmL=(hi, 0, -5, 0), ArmR=(lo, 0, 5, 0),
             ForearmL=(-25, 0, 0, 0), ForearmR=(-25, 0, 0, 0))
    if extra:
        pose.update(extra)
    return pose


# type 801-812 (12-frame cycle, hands alternate every 2 frames)
for i, f in enumerate(range(801, 814, 2)):
    key(f, typing(i % 2 == 0))
# type_pro 901-948: typing while glancing between the two monitors
for i, f in enumerate(range(901, 950, 6)):
    turn = (15, 0, -15, 0)[(i // 2) % 4]
    key(f, typing(i % 2 == 0, P(Head=(8, 0, turn, 0))))


def sip(f, sipping, seated):
    arm = (-45, 0, 15, 0) if sipping else (-40, 0, 10, 0)
    fore = (-95, 0, 0, 0) if sipping else (-55, 0, 0, 0)
    head = (-8, 0, 0, 0) if sipping else (4, 0, 0, 0)
    pose = P(SIT) if seated else {}
    pose.update(P(ArmR=arm, ForearmR=fore, Head=head, ArmL=(5, 0, 0, 0) if not seated else (-28, 0, 4, 0)))
    key(f, pose)


for start, seated in ((1001, False), (1101, True)):
    for off, s in ((0, False), (12, False), (20, True), (28, True), (36, False), (48, False)):
        sip(start + off, s, seated)

# massage 1201-1212: reclined, gentle vibration
for i, f in enumerate(range(1201, 1214, 2)):
    key(f, P(SIT, Body=(-14, 0, 0, -0.02 + (0.006 if i % 2 else -0.004)), Head=(-10, 0, 3 if i % 2 else -3, 0),
             ArmL=(-25, -12, 0, 0), ArmR=(-25, 12, 0, 0)))

# bench_rest 1301-1348: leaning back on the hands, looking up
for f, z in ((1301, 5), (1325, -5), (1349, 5)):
    key(f, P(SIT, Body=(-8, 0, 0, -0.02), Head=(-10, 0, z, 0), ArmL=(25, -10, 0, 0), ArmR=(25, 10, 0, 0)))

# shade_rest 1401-1448: sitting on the grass under the tree
for f, z in ((1401, 6), (1425, -6), (1449, 6)):
    key(f, P(GROUND, Head=(-12, 0, z, 0), ArmL=(35, -12, 0, 0), ArmR=(35, 12, 0, 0)))

# supervise 1501-1548: hands on hips, watching the apprentices work (nods, looks around)
AKIMBO = P(ArmL=(0, -42, 0, 0), ArmR=(0, 42, 0, 0), ForearmL=(0, 85, 0, 0), ForearmR=(0, -85, 0, 0))
for f, head, dz in ((1501, (0, 0, 0, 0), 0), (1513, (10, 0, 0, 0), 0.008), (1525, (0, 0, 0, 0), 0),
                    (1537, (0, 0, 14, 0), 0.008), (1549, (0, 0, 0, 0), 0)):
    key(f, P(AKIMBO, Head=head, Body=(0, 0, 0, dz)))

# ------------------------------------------------------------------ water drops (root space)
scene = bpy.context.scene
scene.frame_set(407)
bpy.context.view_layer.update()
tip = O["Farmer_HandCanRose"].matrix_world.translation.copy()
drops = empty("Farmer_WaterDrops", C, root, size=0.05)
for i in range(3):
    d = part(f"Farmer_WaterDrop{i}", ico(0.018, 1, scale=(1, 1, 1.6)), "water", C, drops, tuple(tip))
    d.animation_data_clear()
    for c in range(3):  # three falls per 24-frame cycle, staggered per drop
        f0 = 401 + c * 8 + i * 3
        for f, t in ((f0, 0.0), (f0 + 7, 1.0)):
            d.location = (tip.x, tip.y - 0.02 * t, tip.z - tip.z * t * 0.95)
            d.keyframe_insert("location", frame=f)
    if d.animation_data and d.animation_data.action:
        for fc in getattr(d.animation_data.action, "fcurves", []):
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR"

# ------------------------------------------------------------------ tractor: rolling wheels + exhaust puffs
for n in ("Tractor_RearWheelL", "Tractor_RearWheelR", "Tractor_FrontWheelL", "Tractor_FrontWheelR"):
    w = O[n]
    w.animation_data_clear()
    spin = -360 if "Rear" in n else -720
    for f, a in ((601, 0), (625, spin)):
        w.rotation_euler = (R(a), 0, 0)
        w.keyframe_insert("rotation_euler", frame=f)
    w.rotation_euler = (0, 0, 0)
TC = bpy.data.collections["PROP_Tractor"]
puffs = empty("Tractor_Puffs", TC, O["Tractor"], (0.15, -0.32, 1.1), size=0.05)
for i in range(2):
    pf = part(f"Tractor_Puff{i}", ico(0.06, 1), "white", TC, puffs)
    pf.animation_data_clear()
    for c in range(2):
        f0 = 601 + c * 12 + i * 6
        for f, t in ((f0, 0.0), (f0 + 11, 1.0)):
            pf.location = (0, 0.05 * t, 0.3 * t)
            s = 0.4 + 0.8 * t
            pf.scale = (s, s, s)
            pf.keyframe_insert("location", frame=f)
            pf.keyframe_insert("scale", frame=f)

for n in PARTS:
    O[n].rotation_euler = (0, 0, 0)
    O[n].location = base[n]
root.location = root_loc
scene.frame_end = 1549
scene.frame_set(1)
print("actions built")
