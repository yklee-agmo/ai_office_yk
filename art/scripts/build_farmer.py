"""Build the main character: '농부 직장인' (farmer office worker).

Signature traits: straw hat with a sprout on top (AI office mascot motif), round glasses,
necktie + ID badge (level color), mint overalls, apricot rubber boots.
Root empty 'Farmer' sits at the feet, the character faces -Y.

Run inside Blender:
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_farmer.py", encoding="utf-8").read())
"""
import math

import bpy

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()
C = collection("CHAR_Farmer")
clear_collection("CHAR_Farmer")

HIPS = 0.26
LEVEL_MAT = "lv1_green"
TILT = -3.2  # torso front leans back slightly

root = empty("Farmer", C, size=0.3)

# legs + boots
for s, x in (("L", 0.085), ("R", -0.085)):
    leg = part(f"Farmer_Leg{s}", box(0.13, 0.14, 0.14), "mint", C, root, (x, 0, HIPS), (0, 0, -0.07))
    part(f"Farmer_Boot{s}", box(0.15, 0.21, 0.12), "boot", C, leg, (0, -0.015, -0.14), (0, 0, -0.06), bevel=0.015)

# torso (white shirt) + overalls
body = part("Farmer_Body", box(0.38, 0.27, 0.34, top_scale=0.86), "white", C, root, (0, 0, HIPS), (0, 0, 0.17), bevel=0.02)
part("Farmer_OverallPants", box(0.395, 0.285, 0.11), "mint", C, body, (0, 0, 0), (0, 0, 0.055), bevel=0.01)
part("Farmer_Bib", box(0.24, 0.02, 0.14), "mint", C, body, (0, -0.13, 0.17), rot=(TILT, 0, 0))
for s, x in (("L", 0.095), ("R", -0.095)):
    part(f"Farmer_Strap{s}", box(0.035, 0.02, 0.1), "mint", C, body, (x, -0.123, 0.285), rot=(TILT, 0, 0))
part("Farmer_Badge", box(0.07, 0.012, 0.085), LEVEL_MAT, C, body, (0.055, -0.143, 0.165), rot=(TILT, 0, 0))
part("Farmer_TieKnot", box(0.045, 0.03, 0.04), "coral", C, body, (0, -0.122, 0.315))
part("Farmer_Tie", box(0.05, 0.015, 0.08, top_scale=0.8), "coral", C, body, (0, -0.127, 0.265), rot=(TILT, 0, 0))

# arms: sleeve -> forearm -> hand (pivot at shoulder)
for s, x in (("L", 0.215), ("R", -0.215)):
    arm = part(f"Farmer_Arm{s}", box(0.11, 0.12, 0.1), "white", C, body, (x, 0, 0.29), (0, 0, -0.04), bevel=0.01)
    fore = part(f"Farmer_Forearm{s}", box(0.08, 0.09, 0.11), "skin", C, arm, (0, 0, -0.09), (0, 0, -0.055))
    part(f"Farmer_Hand{s}", ico(0.06, 1), "skin", C, fore, (0, 0, -0.12))

# head
head = part("Farmer_Head", ico(0.27, 2, scale=(1.06, 1, 0.94)), "skin", C, body, (0, 0, 0.34), (0, 0, 0.25))
part("Farmer_Hair", cap(0.285, -0.13, front_cut_z=0.1, scale=(1.06, 1.02, 0.95)), "hair", C, head, (0, 0.008, 0.25))
for s, x in (("L", 0.095), ("R", -0.095)):
    part(f"Farmer_Eye{s}", box(0.05, 0.02, 0.075), "charcoal", C, head, (x, -0.25, 0.23))
    part(f"Farmer_Glass{s}", ring(0.062, 0.012, seg=14), "charcoal", C, head, (x, -0.262, 0.23))
    part(f"Farmer_Cheek{s}", ico(0.035, 1, scale=(1, 0.5, 0.8)), "coral", C, head, (x * 1.6, -0.225, 0.16))
part("Farmer_GlassBridge", box(0.06, 0.012, 0.012), "charcoal", C, head, (0, -0.266, 0.24))
part("Farmer_Mouth", box(0.04, 0.015, 0.012), "charcoal", C, head, (0, -0.262, 0.15))

# straw hat (tilted back) with level band and sprout
hat = empty("Farmer_Hat", C, head, (0, 0.01, 0.42))
hat.rotation_euler = (math.radians(-16), 0, 0)
part("Farmer_HatBrim", cyl(0.37, 0.05, 14, r2=0.21), "straw", C, hat)
part("Farmer_HatCrown", cyl(0.2, 0.14, 14, r2=0.18), "straw", C, hat, offset=(0, 0, 0.09))
part("Farmer_HatBand", cyl(0.205, 0.045, 14), LEVEL_MAT, C, hat, offset=(0, 0, 0.045))
sprout = empty("Farmer_Sprout", C, hat, (0, 0, 0.16))
part("Farmer_SproutStem", cyl(0.012, 0.09, 6), "grass_dark", C, sprout, offset=(0, 0, 0.045))
for s, x, a in (("L", 0.045, -30), ("R", -0.045, 30)):
    part(f"Farmer_SproutLeaf{s}", ico(0.045, 1, scale=(1.6, 0.35, 0.8)), "grass", C, sprout, (x, 0, 0.09), rot=(0, a, 0))

# animation: idle 1-48, walk 101-124, sit 201-248, jump 301-324 (see art/STYLE_GUIDE.md)
O = bpy.data.objects
PARTS = ["Farmer_Body", "Farmer_Head", "Farmer_LegL", "Farmer_LegR", "Farmer_ArmL", "Farmer_ArmR",
         "Farmer_BootL", "Farmer_BootR"]
base = {n: tuple(O[n].location) for n in PARTS}
for n in PARTS:
    O[n].animation_data_clear()


def key(f, pose):
    for n in PARTS:
        o = O[n]
        rx, ry, rz, dz = pose.get(n, (0, 0, 0, 0))
        o.rotation_euler = (math.radians(rx), math.radians(ry), math.radians(rz))
        bx, by, bz = base[n]
        o.location = (bx, by, bz + dz)
        o.keyframe_insert("rotation_euler", frame=f)
        o.keyframe_insert("location", frame=f)


key(1, {})
key(13, {"Farmer_Body": (0, 0, 0, 0.012), "Farmer_Head": (0, 4, 0, 0)})
key(25, {})
key(37, {"Farmer_Body": (0, 0, 0, 0.012), "Farmer_Head": (0, -4, 0, 0)})
key(49, {})


def walk(s):
    return {"Farmer_LegL": (30 * s, 0, 0, 0), "Farmer_LegR": (-30 * s, 0, 0, 0),
            "Farmer_ArmL": (-35 * s, 0, 0, 0), "Farmer_ArmR": (35 * s, 0, 0, 0)}


passing = {"Farmer_Body": (0, 0, 0, 0.03)}
key(101, walk(1))
key(107, passing)
key(113, walk(-1))
key(119, passing)
key(125, walk(1))


# sit: 201-248 — sitting on a seat 0.24 m high (chair, sofa, bench), breathing loop
def sit(breath=0.0, tilt=0):
    return {"Farmer_Body": (0, 0, 0, -0.02 + breath),
            "Farmer_LegL": (-80, 0, 0, -0.02), "Farmer_LegR": (-80, 0, 0, -0.02),
            "Farmer_BootL": (75, 0, 0, 0), "Farmer_BootR": (75, 0, 0, 0),  # knees bent, boots hang
            "Farmer_ArmL": (-28, 0, 4, 0), "Farmer_ArmR": (-28, 0, -4, 0),
            "Farmer_Head": (0, tilt, 0, 0)}


key(201, sit())
key(213, sit(0.01, 4))
key(225, sit())
key(237, sit(0.01, -4))
key(249, sit())


# jump: 301-324 — crouch, launch, apex (arms up), land, recover (Lv UP / 작업 완료)
def lift(dz, legs=(0, 0), swing=0, cheer=0, squash=0.0):
    """swing: arms forward/back (X rot), cheer: arms raised out to the sides like '만세' (Y rot)."""
    return {"Farmer_Body": (0, 0, 0, dz + squash),
            "Farmer_LegL": (legs[0], 0, 0, dz), "Farmer_LegR": (legs[1], 0, 0, dz),
            "Farmer_ArmL": (swing, -cheer, 0, 0), "Farmer_ArmR": (swing, cheer, 0, 0)}


key(301, {})
key(304, lift(0, swing=30, squash=-0.045))
key(307, lift(0.12, legs=(10, -10), cheer=120))
key(310, lift(0.24, legs=(-20, 15), cheer=155))
key(313, lift(0.24, legs=(-20, 15), cheer=155))
key(316, lift(0.1, legs=(5, -5), cheer=100))
key(319, lift(0, swing=15, squash=-0.04))
key(325, {})
for n in PARTS:
    O[n].rotation_euler = (0, 0, 0)
    O[n].location = base[n]
root.location = (-1.2, 0, 0)
print("farmer built:", len(C.objects), "objects")
