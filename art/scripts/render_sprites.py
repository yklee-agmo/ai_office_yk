"""Render isometric sprite sheets from a .blend file.

Usage (Windows / Ubuntu):
  blender -b art/blender/a0_style_guide.blend -P art/scripts/render_sprites.py -- \
      [--config art/sprites.config.json] [--out web/public/sprites] [--only name1,name2]

For each sprite in the config it renders every direction x animation frame with an
orthographic 2:1 dimetric camera, packs them into <name>.png and writes a PixiJS
spritesheet <name>.json (frames + animations + per-frame anchor).
"""
import json
import math
import os
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    args = {"config": "art/sprites.config.json", "out": "web/public/sprites", "only": None}
    i = 0
    while i < len(argv):
        key = argv[i].lstrip("-")
        args[key] = argv[i + 1]
        i += 2
    if args["only"]:
        args["only"] = set(args["only"].split(","))
    for k in ("config", "out"):
        if not os.path.isabs(args[k]):
            args[k] = os.path.join(ROOT, args[k])
    return args


def with_children(names):
    result = set()

    def walk(o):
        result.add(o)
        for c in o.children:
            walk(c)

    for n in names:
        walk(bpy.data.objects[n])
    return result


def setup_render(scene, w, h):
    r = scene.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.film_transparent = True
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"


def place_camera(cam, cfg, anchor, w, h):
    ppm = cfg["pixelsPerMeter"]
    el = math.radians(cfg["camera"]["elevationDeg"])
    az = math.radians(cfg["camera"]["azimuthDeg"])
    d = cfg["camera"]["distance"]
    cam.data.type = "ORTHO"
    cam.data.sensor_fit = "AUTO"
    cam.data.ortho_scale = max(w, h) / ppm
    cam.rotation_euler = (math.pi / 2 - el, 0, az)
    view_dir = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    cam.location = Vector(anchor) + view_dir * d
    return cam


def set_shift(cam, anchor_px, w, h):
    ax, ay = anchor_px  # pixels from top-left
    m = max(w, h)
    cam.data.shift_x = (w / 2 - ax) / m
    cam.data.shift_y = (ay - h / 2) / m


def sample_frames(spec):
    start, end, count = spec
    step = (end - start + 1) / count
    return [int(round(start + i * step)) for i in range(count)]


def render_to_array(scene, path):
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    bpy.data.images.remove(img)
    return arr.reshape(h, w, 4)  # bottom-to-top rows


def save_sheet(rows, w, h, path):
    """rows: list of lists of HxWx4 arrays (bottom-to-top). Row 0 is drawn at the top."""
    cols = max(len(r) for r in rows)
    H, W = h * len(rows), w * cols
    sheet = np.zeros((H, W, 4), dtype=np.float32)
    for ri, row in enumerate(rows):
        y0 = H - (ri + 1) * h  # numpy row 0 = bottom of image
        for ci, frame in enumerate(row):
            sheet[y0:y0 + h, ci * w:(ci + 1) * w] = frame
    img = bpy.data.images.new(os.path.basename(path), W, H, alpha=True)
    img.pixels.foreach_set(sheet.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    return W, H


def render_sprite(scene, cam, cfg, spec, out_dir, tmp):
    name = spec["name"]
    w, h = spec["size"]
    keep = with_children(spec["include"])
    saved = {o: o.hide_render for o in scene.objects}
    for o in scene.objects:
        if o.type in ("MESH", "CURVE", "EMPTY", "SURFACE", "META", "FONT"):
            o.hide_render = o not in keep

    setup_render(scene, w, h)
    if "anchorObject" in spec:
        anchor = bpy.data.objects[spec["anchorObject"]].matrix_world.translation.copy()
    else:
        anchor = Vector(spec["anchorWorld"])
    place_camera(cam, cfg, anchor, w, h)
    set_shift(cam, spec["anchorPx"], w, h)

    rot_obj = bpy.data.objects[spec["rotate"]] if spec.get("rotate") else None
    base_rot = rot_obj.rotation_euler.z if rot_obj else 0.0
    directions = spec.get("directions", [None])
    anims = spec.get("anims", {"static": None})

    rows, frames_meta, animations = [], {}, {}
    for anim, anim_spec in anims.items():
        frame_nums = sample_frames(anim_spec) if anim_spec else [scene.frame_current]
        for d in directions:
            if rot_obj is not None and d is not None:
                rot_obj.rotation_euler.z = base_rot + math.radians(cfg["directions"][d])
            row, keys = [], []
            for i, f in enumerate(frame_nums):
                scene.frame_set(f)
                if rot_obj is not None and d is not None:
                    rot_obj.rotation_euler.z = base_rot + math.radians(cfg["directions"][d])
                row.append(render_to_array(scene, os.path.join(tmp, f"{name}_{anim}_{d}_{i}.png")))
                key = "_".join(p for p in (name, anim if anim_spec else None, d, str(i)) if p)
                keys.append(key)
                frames_meta[key] = {
                    "frame": {"x": i * w, "y": len(rows) * h, "w": w, "h": h},
                    "sourceSize": {"w": w, "h": h},
                    "spriteSourceSize": {"x": 0, "y": 0, "w": w, "h": h},
                    "anchor": {"x": spec["anchorPx"][0] / w, "y": spec["anchorPx"][1] / h},
                }
            animations["_".join(p for p in (name, anim if anim_spec else None, d) if p)] = keys
            rows.append(row)

    if rot_obj is not None:
        rot_obj.rotation_euler.z = base_rot
    for o, v in saved.items():
        o.hide_render = v

    png = os.path.join(out_dir, f"{name}.png")
    W, H = save_sheet(rows, w, h, png)
    sheet = {
        "frames": frames_meta,
        "animations": animations,
        "meta": {"image": f"{name}.png", "format": "RGBA8888", "size": {"w": W, "h": H}, "scale": "1"},
    }
    with open(os.path.join(out_dir, f"{name}.json"), "w", encoding="utf-8", newline="\n") as fp:
        json.dump(sheet, fp, indent=1)
    print(f"[sprites] {name}: {len(frames_meta)} frames -> {png} ({W}x{H})")


def main():
    args = parse_args()
    with open(args["config"], encoding="utf-8") as fp:
        cfg = json.load(fp)
    os.makedirs(args["out"], exist_ok=True)
    scene = bpy.context.scene
    cam = scene.camera
    frame0 = scene.frame_current
    with tempfile.TemporaryDirectory() as tmp:
        for spec in cfg["sprites"]:
            if args["only"] and spec["name"] not in args["only"]:
                continue
            render_sprite(scene, cam, cfg, spec, args["out"], tmp)
    scene.frame_set(frame0)


main()
