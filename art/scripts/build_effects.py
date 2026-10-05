"""Effect props (A4): shipping truck (push result) and the icon set.

Truck timeline: drive 1-24 (wheels roll, body bobs, exhaust), stuck 101-124 (wheels spin in mud,
body shakes, mud flies). Parked = frame 1 without effects. Faces -Y.
Icons face the camera (root rotated 45 deg about Z) and are rendered as single 64x64 sprites.

Run inside Blender:
    REPO = r"<repo>"
    exec(open(REPO + "/art/scripts/build_effects.py", encoding="utf-8").read())
"""
import math

import bmesh
import bpy
from mathutils import Vector

exec(open(REPO + "/art/scripts/lowpoly.py", encoding="utf-8").read())  # noqa: F821

ensure_palette()
R = math.radians
O = bpy.data.objects

# ------------------------------------------------------------------ shipping truck
C = collection("PROP_Truck")
clear_collection("PROP_Truck")
truck = empty("Truck", C, size=0.4)
body = empty("Truck_Body", C, truck, size=0.2)  # everything above the wheels (bobs / shakes)
part("Truck_Chassis", box(0.88, 1.6, 0.14), "charcoal", C, body, (0, 0, 0.3), bevel=0.02)
part("Truck_Cab", box(0.86, 0.6, 0.5, top_scale=0.94), "sky", C, body, (0, -0.42, 0.37), (0, 0, 0.25), bevel=0.05)
part("Truck_Roof", box(0.8, 0.5, 0.04), "white", C, body, (0, -0.42, 0.89), bevel=0.01)
part("Truck_Windshield", box(0.7, 0.02, 0.24), "glass", C, body, (0, -0.725, 0.73), rot=(-8, 0, 0))
for s, x in (("L", 0.435), ("R", -0.435)):
    part(f"Truck_Window{s}", box(0.02, 0.36, 0.2), "glass", C, body, (x, -0.44, 0.74))
    part(f"Truck_Logo{s}", ico(0.06, 1, scale=(0.3, 1.4, 1)), "leaf", C, body, (x * 1.01, -0.42, 0.5), rot=(0, 0, 0))
part("Truck_Hood", box(0.84, 0.28, 0.3), "sky", C, body, (0, -0.84, 0.37), (0, 0, 0.15), bevel=0.04)
part("Truck_Grill", box(0.5, 0.02, 0.14), "white", C, body, (0, -0.985, 0.52))
for i, z in enumerate((0.49, 0.53, 0.57)):
    part(f"Truck_GrillBar{i}", box(0.46, 0.025, 0.012), "charcoal", C, body, (0, -0.99, z))
for s, x in (("L", 0.32), ("R", -0.32)):
    part(f"Truck_Light{s}", ico(0.05, 1), "straw", C, body, (x, -0.98, 0.56))
part("Truck_Bumper", box(0.9, 0.06, 0.06), "steel", C, body, (0, -1.0, 0.4))
part("Truck_Bed", box(0.88, 0.95, 0.06), "wood", C, body, (0, 0.32, 0.4))
for s, x in (("L", 0.43), ("R", -0.43)):
    part(f"Truck_Rail{s}", box(0.04, 0.95, 0.22), "wood_dark", C, body, (x, 0.32, 0.54))
part("Truck_RailBack", box(0.88, 0.04, 0.22), "wood_dark", C, body, (0, 0.78, 0.54))
for i, (x, y, top) in enumerate(((0.19, 0.12, "leaf"), (-0.19, 0.12, "tomato"), (0.0, 0.52, "carrot"))):
    cr = empty(f"Truck_Crate{i}", C, body, (x, y, 0.43), size=0.05)
    part(f"Truck_Crate{i}Box", box(0.32, 0.32, 0.24), "wood", C, cr, offset=(0, 0, 0.12), bevel=0.01)
    for j, z in enumerate((0.06, 0.18)):
        part(f"Truck_Crate{i}Slat{j}", box(0.33, 0.33, 0.03), "wood_dark", C, cr, (0, 0, z))
    for j in range(3):
        part(f"Truck_Crate{i}Veg{j}", ico(0.06, 1), top, C, cr, (-0.08 + j * 0.08, (j % 2) * 0.06 - 0.03, 0.26))
WHEELS = []
for s, x in (("L", 0.42), ("R", -0.42)):
    for e, y in (("F", -0.62), ("B", 0.45)):
        w = empty(f"Truck_Wheel{e}{s}", C, truck, (x, y, 0.2), size=0.05)
        part(f"Truck_Tire{e}{s}", cyl(0.2, 0.14, 12), "charcoal", C, w, rot=(0, 90, 0), bevel=0.015)
        part(f"Truck_Hub{e}{s}", cyl(0.09, 0.15, 8), "white", C, w, rot=(0, 90, 0))
        WHEELS.append(w)

# mud (stuck only)
mud = empty("Truck_Mud", C, truck, size=0.1)
part("Truck_MudPuddle", cyl(0.75, 0.02, 12), "soil_dark", C, mud, (0, 0.35, 0.01), rot=(0, 0, 0))
part("Truck_MudPuddle2", cyl(0.45, 0.025, 10), "soil", C, mud, (0.25, 0.2, 0.015))
splashes = []
for i in range(6):
    sp = part(f"Truck_MudSplash{i}", ico(0.045, 1), "soil_dark", C, mud)
    splashes.append(sp)
puffs = empty("Truck_Puffs", C, body, (0.3, 0.82, 0.3), size=0.05)
for i in range(2):
    part(f"Truck_Puff{i}", ico(0.06, 1), "white", C, puffs)

# animation
for o in WHEELS + [body] + splashes + list(puffs.children):
    o.animation_data_clear()
for w in WHEELS:  # drive: one turn per cycle; stuck: three fast turns
    for f, a in ((1, 0), (25, -360), (101, 0), (125, -1080)):
        w.rotation_euler = (R(a), 0, 0)
        w.keyframe_insert("rotation_euler", frame=f)
    w.rotation_euler = (0, 0, 0)
for f in range(1, 26, 3):  # drive bob
    body.location = (0, 0, 0.012 if (f // 3) % 2 else 0)
    body.rotation_euler = (0, 0, 0)
    body.keyframe_insert("location", frame=f)
    body.keyframe_insert("rotation_euler", frame=f)
for i, f in enumerate(range(101, 126, 2)):  # stuck: rear sunk, shaking
    body.location = (0, 0, -0.03)
    body.rotation_euler = (R(-4), R(2.5 if i % 2 else -2.5), 0)
    body.keyframe_insert("location", frame=f)
    body.keyframe_insert("rotation_euler", frame=f)
body.location, body.rotation_euler = (0, 0, 0), (0, 0, 0)
for i, sp in enumerate(splashes):  # mud flying back from the rear wheels
    side = 0.42 if i % 2 else -0.42
    for c in range(2):
        f0 = 101 + c * 12 + (i // 2) * 3
        start = Vector((side, 0.55, 0.08))
        end = Vector((side * (1.2 + 0.2 * (i % 3)), 1.1 + 0.1 * (i % 3), 0.0))
        for f, t in ((f0, 0.0), (f0 + 4, 0.5), (f0 + 8, 1.0)):
            p_ = start.lerp(end, t)
            p_.z += 0.35 * math.sin(math.pi * t)
            sp.location = p_
            sp.keyframe_insert("location", frame=f)
for i, pf in enumerate(puffs.children):  # exhaust while driving
    for c in range(2):
        f0 = 1 + c * 12 + i * 6
        for f, t in ((f0, 0.0), (f0 + 11, 1.0)):
            pf.location = (0, 0.25 * t, 0.15 * t)
            s = 0.4 + 0.9 * t
            pf.scale = (s, s, s)
            pf.keyframe_insert("location", frame=f)
            pf.keyframe_insert("scale", frame=f)
truck.location = (3.5, 3.0, 0)

# ------------------------------------------------------------------ icons (face the camera)
IC = collection("ICONS")
clear_collection("ICONS")


def icon(name, x):
    root = empty(f"Icon_{name}", IC, size=0.15)
    root.location = (x, 6.0, 0)
    root.rotation_euler = (0, 0, R(45))
    return root


def plate(r, depth, seg):
    """Flat polygon facing -Y (axis along Y)."""
    return cyl(r, depth, seg)


def star_mesh(r_out, r_in, depth, points=5):
    def f(bm):
        verts = []
        for i in range(points * 2):
            a = math.pi / 2 + i * math.pi / points
            r = r_out if i % 2 == 0 else r_in
            verts.append(bm.verts.new((math.cos(a) * r, 0, math.sin(a) * r)))
        face = bm.faces.new(verts)
        ext = bmesh.ops.extrude_face_region(bm, geom=[face])
        moved = [v for v in ext["geom"] if isinstance(v, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, verts=moved, vec=(0, depth, 0))
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0, -depth / 2, 0))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return f


# warning: rounded yellow triangle with "!"
w = icon("Warning", 0)
part("Icon_WarningPlate", plate(0.3, 0.07, 3), "lv3_gold", IC, w, (0, 0, 0.27), rot=(90, 0, 0), bevel=0.04)
part("Icon_WarningBar", box(0.06, 0.02, 0.19, top_scale=1.2), "charcoal", IC, w, (0, -0.045, 0.3))
part("Icon_WarningDot", box(0.06, 0.02, 0.06), "charcoal", IC, w, (0, -0.045, 0.15))

# crate (unpushed commits)
cr = icon("Crate", 1)
part("Icon_CrateBox", box(0.36, 0.36, 0.28), "wood", IC, cr, offset=(0, 0, 0.14), bevel=0.015)
for j, z in enumerate((0.07, 0.21)):
    part(f"Icon_CrateSlat{j}", box(0.37, 0.37, 0.035), "wood_dark", IC, cr, (0, 0, z))
for j, (x, y, m) in enumerate(((-0.08, -0.05, "leaf"), (0.08, 0.04, "tomato"), (0.0, 0.08, "carrot"))):
    part(f"Icon_CrateVeg{j}", ico(0.075, 1), m, IC, cr, (x, y, 0.31))

# pin + note (queued notion records / new memo on the board)
pn = icon("Pin", 2)
part("Icon_PinNote", box(0.32, 0.02, 0.32), "straw", IC, pn, (0, 0.02, 0.22), rot=(0, 6, 0))
for j in range(3):
    part(f"Icon_PinLine{j}", box(0.22, 0.025, 0.02), "wood_dark", IC, pn, (0, 0.005, 0.2 - j * 0.06), rot=(0, 6, 0))
part("Icon_PinHead", ico(0.07, 1), "coral", IC, pn, (0.0, -0.05, 0.36))
part("Icon_PinNeck", cyl(0.03, 0.05, 8), "coral", IC, pn, (0, -0.02, 0.36), rot=(90, 0, 0))

# star (level up / done)
st = icon("Star", 3)
part("Icon_StarBody", star_mesh(0.28, 0.12, 0.08), "lv3_gold", IC, st, (0, 0, 0.28), bevel=0.012)

# pc (floor on another PC)
pc = icon("PC", 4)
part("Icon_PCScreen", box(0.42, 0.06, 0.28), "steel", IC, pc, (0, 0, 0.3), bevel=0.02)
part("Icon_PCGlass", box(0.36, 0.065, 0.22), "screen", IC, pc, (0, -0.005, 0.3))
part("Icon_PCLeaf", ico(0.05, 1, scale=(1.4, 0.3, 0.8)), "leaf", IC, pc, (0, -0.04, 0.3))
part("Icon_PCStand", box(0.05, 0.05, 0.12), "steel", IC, pc, (0, 0.01, 0.12))
part("Icon_PCBase", box(0.22, 0.12, 0.03), "steel", IC, pc, (0, 0.0, 0.05), bevel=0.01)

# mail (email notification sent)
ml = icon("Mail", 5)
part("Icon_MailBody", box(0.42, 0.04, 0.28), "white", IC, ml, (0, 0, 0.26), bevel=0.015)
for j, a in enumerate((32, -32)):
    part(f"Icon_MailFlap{j}", box(0.25, 0.045, 0.025), "wall_trim", IC, ml, (0.1 * (1 if j else -1), -0.002, 0.33), rot=(0, a, 0))
part("Icon_MailSeal", cyl(0.045, 0.02, 10), "coral", IC, ml, (0, -0.03, 0.27), rot=(90, 0, 0))

print("effects built")
