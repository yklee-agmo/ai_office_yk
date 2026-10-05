"""Build the skill-level props: watering can (Lv1), pickaxe (Lv2), tractor (Lv3).

Each prop has a root empty at its ground/grip point and faces -Y like the character.

Run inside Blender:
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_props.py", encoding="utf-8").read())
"""
import math

import bpy

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()


def along(pivot, rot_x_deg, length):
    """Point at the end of a Z-up segment of `length` rotated about X (top tilts to -Y)."""
    a = math.radians(rot_x_deg)
    return (pivot[0], pivot[1] - math.sin(a) * length, pivot[2] + math.cos(a) * length)


# ---- Lv1: watering can (about 0.3 m) ----
C = collection("PROP_WateringCan")
clear_collection("PROP_WateringCan")
can = empty("WateringCan", C, size=0.15)
part("WateringCan_Body", cyl(0.1, 0.15, 12), "sky", C, can, offset=(0, 0, 0.075), bevel=0.01)
part("WateringCan_Shoulder", cyl(0.1, 0.03, 12, r2=0.07), "sky", C, can, offset=(0, 0, 0.165))
part("WateringCan_Lid", cyl(0.045, 0.02, 10), "white", C, can, offset=(0, 0, 0.19))
part("WateringCan_Stripe", cyl(0.102, 0.025, 12), "white", C, can, offset=(0, 0, 0.11))
SPOUT_PIVOT, SPOUT_ROT, SPOUT_LEN = (0, -0.085, 0.05), 50, 0.26
part("WateringCan_Spout", cyl(0.018, SPOUT_LEN, 8, r2=0.012), "sky", C, can, SPOUT_PIVOT,
     offset=(0, 0, SPOUT_LEN / 2), rot=(SPOUT_ROT, 0, 0))
part("WateringCan_Rose", cyl(0.02, 0.035, 10, r2=0.04), "white", C, can,
     along(SPOUT_PIVOT, SPOUT_ROT, SPOUT_LEN), rot=(SPOUT_ROT, 0, 0))
part("WateringCan_Handle", ring(0.08, 0.022, seg=10, arc=180), "sky", C, can, (0, 0.02, 0.17), rot=(0, 0, 90))
can.location = (1.3, -0.9, 0)

# ---- Lv2: pickaxe (about 0.8 m) ----
C = collection("PROP_Pickaxe")
clear_collection("PROP_Pickaxe")
pick = empty("Pickaxe", C, size=0.15)
part("Pickaxe_Handle", cyl(0.022, 0.78, 8), "wood", C, pick, offset=(0, 0, 0.39))
part("Pickaxe_Grip", cyl(0.026, 0.16, 8), "charcoal", C, pick, offset=(0, 0, 0.1))
part("Pickaxe_Collar", box(0.075, 0.065, 0.075), "steel", C, pick, (0, 0, 0.77), bevel=0.008)
for s, a in (("L", 100), ("R", -100)):
    part(f"Pickaxe_Blade{s}", cyl(0.03, 0.24, 6, r2=0.006), "steel", C, pick,
         (0.03 if a > 0 else -0.03, 0, 0.77), offset=(0, 0, 0.12), rot=(0, a, 0))
pick.location = (1.9, -0.9, 0)

# ---- Lv3: tractor (about 1.3 m long) ----
C = collection("PROP_Tractor")
clear_collection("PROP_Tractor")
tr = empty("Tractor", C, size=0.4)
part("Tractor_Chassis", box(0.5, 1.15, 0.2), "tractor_dark", C, tr, (0, -0.05, 0.34), bevel=0.02)
part("Tractor_Hood", box(0.46, 0.55, 0.3, top_scale=0.92), "tractor", C, tr, (0, -0.42, 0.59), bevel=0.035)
part("Tractor_Grill", box(0.34, 0.02, 0.18), "white", C, tr, (0, -0.70, 0.57))
for i, z in enumerate((0.52, 0.57, 0.62)):
    part(f"Tractor_GrillBar{i}", box(0.3, 0.025, 0.012), "charcoal", C, tr, (0, -0.705, z))
for s, x in (("L", 0.17), ("R", -0.17)):
    part(f"Tractor_Light{s}", ico(0.045, 1), "straw", C, tr, (x, -0.69, 0.70))
part("Tractor_Exhaust", cyl(0.03, 0.32, 8), "steel", C, tr, (0.15, -0.32, 0.9))
part("Tractor_ExhaustCap", cyl(0.04, 0.03, 8), "charcoal", C, tr, (0.15, -0.32, 1.07))
part("Tractor_SeatBase", box(0.3, 0.26, 0.08), "charcoal", C, tr, (0, 0.25, 0.6), bevel=0.015)
part("Tractor_SeatBack", box(0.3, 0.06, 0.24), "charcoal", C, tr, (0, 0.37, 0.74), bevel=0.015)
COL_PIVOT, COL_ROT, COL_LEN = (0, -0.1, 0.6), -35, 0.3
part("Tractor_SteeringColumn", cyl(0.02, COL_LEN, 6), "charcoal", C, tr, COL_PIVOT,
     offset=(0, 0, COL_LEN / 2), rot=(COL_ROT, 0, 0))
part("Tractor_SteeringWheel", ring(0.1, 0.018, seg=12), "charcoal", C, tr,
     along(COL_PIVOT, COL_ROT, COL_LEN), rot=(55, 0, 0))
for s, x in (("L", 0.40), ("R", -0.40)):
    wheel = empty(f"Tractor_RearWheel{s}", C, tr, (x, 0.28, 0.30))
    part(f"Tractor_RearTire{s}", cyl(0.3, 0.17, 14), "charcoal", C, wheel, rot=(0, 90, 0), bevel=0.02)
    part(f"Tractor_RearHub{s}", cyl(0.15, 0.18, 10), "white", C, wheel, rot=(0, 90, 0))
    part(f"Tractor_Fender{s}", ring(0.34, 0.04, seg=10, arc=180, width=0.2), "tractor", C, tr,
         (x, 0.28, 0.30), rot=(0, 0, 90))
for s, x in (("L", 0.33), ("R", -0.33)):
    wheel = empty(f"Tractor_FrontWheel{s}", C, tr, (x, -0.48, 0.17))
    part(f"Tractor_FrontTire{s}", cyl(0.17, 0.12, 12), "charcoal", C, wheel, rot=(0, 90, 0), bevel=0.015)
    part(f"Tractor_FrontHub{s}", cyl(0.08, 0.13, 8), "white", C, wheel, rot=(0, 90, 0))
tr.location = (0.2, 2.4, 0)
print("props built")
