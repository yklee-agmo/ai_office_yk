"""Low-poly modelling helpers shared by the art scripts.

Load inside Blender with:
    exec(open(r"<repo>/art/scripts/lowpoly.py", encoding="utf-8").read())
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

PALETTE = {
    "grass": "#A8D5A2", "grass_dark": "#86BF84", "soil": "#C9A27E", "soil_dark": "#A97F5E",
    "water": "#9FD3E6", "wood": "#D9B48F", "straw": "#F2D98D", "skin": "#F6D3B8",
    "shirt": "#9DB8E0", "pants": "#8C9FBF", "accent_red": "#F0A3A3", "cream": "#F7F3EA",
    "charcoal": "#5A5550", "lv1_green": "#8CCB8A", "lv2_blue": "#8FB3E8", "lv3_gold": "#F2C14E",
    "mint": "#9ED9C3", "mint_dark": "#7FC2AB", "hair": "#6B5344", "boot": "#F4B183",
    "steel": "#B8C2CC", "tractor": "#F08C7E", "tractor_dark": "#D9746A", "sky": "#8EC9E8",
    "coral": "#F28C8C", "white": "#FBFAF6",
    "wood_dark": "#B98F6A", "wall": "#EFE6D8", "wall_trim": "#D9CBB6", "glass": "#CFE8F2",
    "leaf": "#8CC97F", "leaf_dark": "#6FAF6A", "trunk": "#A8805F", "stone": "#D8D2C8",
    "rug": "#F3C6A5", "lavender": "#C9B6E4", "floor_warm": "#EAD8C3", "screen": "#4A5568",
    "carrot": "#F4A261", "tomato": "#EF8A80",
    "field": "#E2CB9F", "field_dark": "#C9AE80", "park": "#93CF86", "park_dark": "#76B86C",
    "pond": "#8CCDE6", "lily": "#7FC27A",
}


def srgb_to_linear(hex_color):
    h = hex_color.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c) + (1.0,)


def ensure_palette():
    for key, hex_color in PALETTE.items():
        name = "P_" + key
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = srgb_to_linear(hex_color)
        bsdf.inputs["Roughness"].default_value = 0.9
        spec = bsdf.inputs.get("Specular IOR Level")
        if spec:
            spec.default_value = 0.2
        m.diffuse_color = srgb_to_linear(hex_color)
        m["hex"] = hex_color
        m.use_fake_user = True  # keep unused palette colours (e.g. level colours) in the .blend


def collection(name):
    scene = bpy.context.scene
    c = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    if c.name not in scene.collection.children:
        scene.collection.children.link(c)
    return c


def clear_collection(name):
    c = bpy.data.collections.get(name)
    if not c:
        return
    for o in list(c.objects):
        data = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        if data is not None and data.users == 0 and isinstance(data, bpy.types.Mesh):
            bpy.data.meshes.remove(data)


# ---- geometry builders: each returns f(bm) that adds geometry around the origin ----

def box(sx, sy, sz, top_scale=1.0):
    def f(bm):
        geom = bmesh.ops.create_cube(bm, size=1.0)
        for v in geom["verts"]:
            v.co.x *= sx
            v.co.y *= sy
            v.co.z *= sz
            if v.co.z > 0:
                v.co.x *= top_scale
                v.co.y *= top_scale
    return f


def cyl(r, h, seg=10, r2=None):
    def f(bm):
        bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r,
                              radius2=r if r2 is None else r2, depth=h)
    return f


def ico(r, sub=2, scale=(1, 1, 1)):
    def f(bm):
        geom = bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
        for v in geom["verts"]:
            v.co.x *= scale[0]
            v.co.y *= scale[1]
            v.co.z *= scale[2]
    return f


def ring(r, thickness, seg=16, arc=360.0, width=None):
    """Torus-like ring in the XZ plane (axis = Y) with a square cross-section."""
    width = width or thickness

    def f(bm):
        n = seg if arc >= 360 else seg + 1
        layers = []
        for i in range(n):
            a = math.radians(arc) * i / seg
            ca, sa = math.cos(a), math.sin(a)
            quad = []
            for dr, dy in ((-thickness / 2, -width / 2), (thickness / 2, -width / 2),
                           (thickness / 2, width / 2), (-thickness / 2, width / 2)):
                rr = r + dr
                quad.append(bm.verts.new((rr * ca, dy, rr * sa)))
            layers.append(quad)
        pairs = list(zip(layers, layers[1:] + ([layers[0]] if arc >= 360 else [])))
        for a_, b_ in pairs:
            for k in range(4):
                bm.faces.new((a_[k], a_[(k + 1) % 4], b_[(k + 1) % 4], b_[k]))
        if arc < 360:
            bm.faces.new(layers[0][::-1])
            bm.faces.new(layers[-1])
    return f


def cap(r, cut_z, front_cut_z=None, sub=2, scale=(1, 1, 1)):
    """Hemisphere-ish cap (hair): icosphere with verts below cut_z removed.
    front_cut_z raises the cut on the -Y (face) side to leave a fringe line."""
    def f(bm):
        geom = bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
        for v in geom["verts"]:
            v.co.x *= scale[0]
            v.co.y *= scale[1]
            v.co.z *= scale[2]
        doomed = []
        for v in bm.verts:
            limit = cut_z
            if front_cut_z is not None and v.co.y < -r * 0.35:
                limit = front_cut_z
            if v.co.z < limit:
                doomed.append(v)
        bmesh.ops.delete(bm, geom=doomed, context="VERTS")
        bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=0.012)
    return f


def part(name, build, mats, coll, parent=None, pivot=(0, 0, 0), offset=(0, 0, 0),
         rot=(0, 0, 0), bevel=0.0):
    """Create (or rebuild) a mesh object. Geometry is built around the origin, shifted by
    offset, and the object sits at pivot (relative to parent)."""
    me = bpy.data.meshes.get(name) or bpy.data.meshes.new(name)
    bm = bmesh.new()
    build(bm)
    bmesh.ops.translate(bm, verts=bm.verts, vec=Vector(offset))
    bm.to_mesh(me)
    bm.free()
    me.materials.clear()
    for m in (mats if isinstance(mats, (list, tuple)) else [mats]):
        me.materials.append(bpy.data.materials["P_" + m])
    for p in me.polygons:
        p.use_smooth = False
    o = bpy.data.objects.get(name) or bpy.data.objects.new(name, me)
    if o.name not in coll.objects:
        coll.objects.link(o)
    o.parent = parent
    o.location = pivot
    o.rotation_euler = tuple(math.radians(a) for a in rot)
    for mod in list(o.modifiers):
        o.modifiers.remove(mod)
    if bevel > 0:
        b = o.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 1
        b.limit_method = "ANGLE"
    return o


def empty(name, coll, parent=None, pivot=(0, 0, 0), size=0.1):
    o = bpy.data.objects.get(name) or bpy.data.objects.new(name, None)
    if o.name not in coll.objects:
        coll.objects.link(o)
    o.parent = parent
    o.location = pivot
    o.empty_display_size = size
    return o


def assign_by_normal(obj, rules):
    """rules: list of (material_index, predicate(normal, center))."""
    for p in obj.data.polygons:
        for idx, pred in rules:
            if pred(p.normal, p.center):
                p.material_index = idx
                break
