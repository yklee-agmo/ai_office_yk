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
from mathutils import Matrix, Vector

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


def save_sheet(seqs, w, h, path, max_w=2048):
    """seqs: list of frame lists (HxWx4, bottom-to-top). Sequences are laid out left to right and
    wrap to a new row when the next one does not fit in max_w. Returns {seq_index: [(x, y), ...]}."""
    per_row = max(1, max_w // w)
    placed, col, row = [], 0, 0
    for seq in seqs:
        if col + len(seq) > per_row:
            col, row = 0, row + 1
        placed.append([((col + i) * w, row * h) for i in range(len(seq))])
        col += len(seq)
    W = max(x + w for spots in placed for x, _ in spots)
    H = h * (row + 1)
    sheet = np.zeros((H, W, 4), dtype=np.float32)
    for seq, spots in zip(seqs, placed):
        for frame, (x, y) in zip(seq, spots):
            y0 = H - y - h  # numpy row 0 = bottom of image
            sheet[y0:y0 + h, x:x + w] = frame
    img = bpy.data.images.new(os.path.basename(path), W, H, alpha=True)
    img.pixels.foreach_set(sheet.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    return W, H, placed


def set_hidden(names, hidden):
    for o in with_children(names):
        o.hide_render = hidden


def render_sprite(scene, cam, cfg, spec, out_dir, tmp):
    """Optional spec keys:
    hide      - objects (with children) hidden unless an animation lists them in `show`
    materials - {object: material} override of material slot 0 (level colours)
    attach    - [[child, parent, [x, y, z]]] temporary parenting (e.g. farmer on the tractor seat)
    anims     - {name: [start, end, count]} or {name: {"frames": [...], "show": [...]}}"""
    name = spec["name"]
    w, h = spec["size"]
    objs = bpy.data.objects
    saved_hide = {o: o.hide_render for o in scene.objects}
    saved_mat = {}
    for oname, mname in spec.get("materials", {}).items():
        o = objs[oname]
        saved_mat[o] = o.data.materials[0]
        o.data.materials[0] = bpy.data.materials[mname]
    saved_parent = {}
    for child, parent, loc in spec.get("attach", []):
        c = objs[child]
        saved_parent[c] = (c.parent, c.location.copy(), c.rotation_euler.copy())
        c.parent = objs[parent]
        c.location = loc
        c.rotation_euler = (0, 0, 0)

    keep = with_children(spec["include"])
    for o in scene.objects:
        if o.type in ("MESH", "CURVE", "EMPTY", "SURFACE", "META", "FONT"):
            o.hide_render = o not in keep
    hide = spec.get("hide", [])
    set_hidden(hide, True)

    setup_render(scene, w, h)
    bpy.context.view_layer.update()
    if "anchorObject" in spec:
        anchor = objs[spec["anchorObject"]].matrix_world.translation.copy()
    else:
        anchor = Vector(spec["anchorWorld"])
    place_camera(cam, cfg, anchor, w, h)
    set_shift(cam, spec["anchorPx"], w, h)

    rot_obj = objs[spec["rotate"]] if spec.get("rotate") else None
    base_rot = rot_obj.rotation_euler.z if rot_obj else 0.0
    directions = spec.get("directions", [None])
    anims = spec.get("anims", {"static": None})

    # tint layer: the listed objects rendered alone (everything else held out) in the same frames,
    # so the app can colour them per session (e.g. the apprentice bandana)
    tint = with_children(spec["tint"]) if spec.get("tint") else set()
    seqs, tint_seqs, seq_keys, animations = [], [], [], {}
    for anim, anim_spec in anims.items():
        show, hide_here = [], []
        if isinstance(anim_spec, dict):
            show = anim_spec.get("show", [])
            hide_here = anim_spec.get("hide", [])
            anim_spec = anim_spec["frames"]
        set_hidden(show, False)
        set_hidden(hide_here, True)
        frame_nums = sample_frames(anim_spec) if anim_spec else [scene.frame_current]
        for d in directions:
            seq, tseq, keys = [], [], []
            for i, f in enumerate(frame_nums):
                scene.frame_set(f)
                if rot_obj is not None and d is not None:
                    rot_obj.rotation_euler.z = base_rot + math.radians(cfg["directions"][d])
                seq.append(render_to_array(scene, os.path.join(tmp, f"{name}_{anim}_{d}_{i}.png")))
                if tint:
                    held = [o for o in keep if o not in tint and not o.hide_render]
                    for o in held:
                        o.is_holdout = True
                    tseq.append(render_to_array(scene, os.path.join(tmp, f"{name}_{anim}_{d}_{i}_t.png")))
                    for o in held:
                        o.is_holdout = False
                keys.append("_".join(p for p in (name, anim if anim_spec else None, d, str(i)) if p))
            animations["_".join(p for p in (name, anim if anim_spec else None, d) if p)] = keys
            seqs.append(seq)
            tint_seqs.append(tseq)
            seq_keys.append(keys)
        set_hidden(show, True)
        set_hidden([n for n in hide_here if n not in hide], False)

    if rot_obj is not None:
        rot_obj.rotation_euler.z = base_rot
    for c, (parent, loc, rot) in saved_parent.items():
        c.parent, c.location, c.rotation_euler = parent, loc, rot
    for o, m in saved_mat.items():
        o.data.materials[0] = m
    for o, v in saved_hide.items():
        o.hide_render = v

    png = os.path.join(out_dir, f"{name}.png")
    W, H, placed = save_sheet(seqs, w, h, png, spec.get("maxWidth", 2048))
    frames_meta = {}
    for keys, spots in zip(seq_keys, placed):
        for key, (x, y) in zip(keys, spots):
            frames_meta[key] = {
                "frame": {"x": x, "y": y, "w": w, "h": h},
                "sourceSize": {"w": w, "h": h},
                "spriteSourceSize": {"x": 0, "y": 0, "w": w, "h": h},
                "anchor": {"x": spec["anchorPx"][0] / w, "y": spec["anchorPx"][1] / h},
            }
    sheet = {
        "frames": frames_meta,
        "animations": animations,
        "meta": {"image": f"{name}.png", "format": "RGBA8888", "size": {"w": W, "h": H}, "scale": "1"},
    }
    with open(os.path.join(out_dir, f"{name}.json"), "w", encoding="utf-8", newline="\n") as fp:
        json.dump(sheet, fp, indent=1)
    if tint:
        save_sheet(tint_seqs, w, h, os.path.join(out_dir, f"{name}_tint.png"), spec.get("maxWidth", 2048))
        # own frame names, so texture caches never confuse the tint layer with the main sheet
        rename = lambda k: f"{name}_tint" + k[len(name):]  # noqa: E731
        sheet = {
            "frames": {rename(k): v for k, v in frames_meta.items()},
            "animations": {rename(k): [rename(x) for x in v] for k, v in animations.items()},
            "meta": {**sheet["meta"], "image": f"{name}_tint.png"},
        }
        with open(os.path.join(out_dir, f"{name}_tint.json"), "w", encoding="utf-8", newline="\n") as fp:
            json.dump(sheet, fp, indent=1)
    print(f"[sprites] {name}: {len(frames_meta)} frames -> {png} ({W}x{H}){' + tint' if tint else ''}")


def project(scene, cam, co, w, h):
    """World point -> pixel (from top-left) in the current camera frame."""
    from bpy_extras.object_utils import world_to_camera_view
    v = world_to_camera_view(scene, cam, Vector(co))
    return v.x * w, (1 - v.y) * h


def pack_shelves(sizes, max_w=2048, pad=2):
    """Simple shelf packing. sizes: list of (w, h). Returns positions and atlas size."""
    order = sorted(range(len(sizes)), key=lambda i: -sizes[i][1])
    pos, x, y, shelf_h, W = [None] * len(sizes), 0, 0, 0, 0
    for i in order:
        w, h = sizes[i]
        if x + w > max_w:
            x, y, shelf_h = 0, y + shelf_h + pad, 0
        pos[i] = (x, y)
        x += w + pad
        shelf_h = max(shelf_h, h)
        W = max(W, x)
    return pos, (W, y + shelf_h)


def save_rgba(arr, path):
    """arr: HxWx4 top-to-bottom rows."""
    h, w = arr.shape[:2]
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True)
    img.pixels.foreach_set(np.ascontiguousarray(arr[::-1]).ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def render_floor(scene, cam, cfg, spec, out_dir, tmp):
    """Floor = one background image (everything, with shadows) + every top-level object in the
    props collection rendered alone in the same camera (others as holdout), cropped and packed,
    + spot coordinates. The app draws props over the background, sorted with the characters."""
    name = spec["name"]
    w, h = spec["size"]
    setup_render(scene, w, h)
    # other views of the same floor: "camera" overrides (rotated azimuth, top view), "hide" drops the
    # walls that would stand between the camera and the floor, lights turn with the camera
    view_cfg = {**cfg, "camera": {**cfg["camera"], **spec.get("camera", {})}}
    anchor = Vector(spec["anchorWorld"])
    place_camera(cam, view_cfg, anchor, w, h)
    set_shift(cam, spec["anchorPx"], w, h)
    r = scene.render
    hidden = {o: o.hide_render for o in scene.objects}
    holdout = {o: getattr(o, "is_holdout", False) for o in scene.objects}
    lights = [o for o in scene.objects if o.type == "LIGHT"]
    light_mw = {o: o.matrix_world.copy() for o in lights}
    turn = math.radians(spec.get("lightTurnDeg", view_cfg["camera"]["azimuthDeg"] - cfg["camera"]["azimuthDeg"]))
    if turn:
        about = Matrix.Translation(anchor) @ Matrix.Rotation(turn, 4, "Z") @ Matrix.Translation(-anchor)
        for o in lights:
            o.matrix_world = about @ light_mw[o]
    dropped = with_children(spec.get("hide", []))

    # 1) background: base + props together so shadows and occlusion are baked in
    show = set()
    for cname in spec["base"] + [spec["props"]]:
        show |= set(bpy.data.collections[cname].all_objects)
    show -= dropped
    for o in scene.objects:
        if o.type not in ("CAMERA", "LIGHT"):
            o.hide_render = o not in show
    r.use_border = False
    scene.render.filepath = os.path.join(out_dir, f"{name}_base.png")
    bpy.ops.render.render(write_still=True)

    # 2) props: each top-level object alone, everything else held out
    props = [o for o in bpy.data.collections[spec["props"]].objects if o.parent is None and o not in dropped]
    pad = spec.get("padding", 4)
    crops, meta = [], []
    for prop in props:
        keep = with_children([prop.name])
        for o in show:
            o.is_holdout = o not in keep
        xs, ys = [], []
        for o in keep:
            if o.type != "MESH":
                continue
            for c in o.bound_box:
                px, py = project(scene, cam, o.matrix_world @ Vector(c), w, h)
                xs.append(px)
                ys.append(py)
        x0, x1 = max(0, int(min(xs)) - pad), min(w, int(math.ceil(max(xs))) + pad)
        y0, y1 = max(0, int(min(ys)) - pad), min(h, int(math.ceil(max(ys))) + pad)
        r.use_border, r.use_crop_to_border = True, True
        r.border_min_x, r.border_max_x = x0 / w, x1 / w
        r.border_min_y, r.border_max_y = (h - y1) / h, (h - y0) / h
        arr = render_to_array(scene, os.path.join(tmp, f"{prop.name}.png"))[::-1]  # top-to-bottom
        ch, cw = arr.shape[:2]
        sx, sy = project(scene, cam, prop.matrix_world.translation, w, h)
        crops.append(arr)
        meta.append({"name": prop.name, "x": x0, "y": y0, "w": cw, "h": ch,
                     "sortY": round(sy, 1), "anchor": [round(sx, 1), round(sy, 1)],
                     "grid": [round(prop.location.x, 3), round(prop.location.y, 3)]})
        print(f"[floor] prop {prop.name} {cw}x{ch}")
    r.use_border = False
    for o, v in holdout.items():
        o.is_holdout = v
    for o, v in hidden.items():
        o.hide_render = v
    for o, mw in light_mw.items():
        o.matrix_world = mw

    positions, (AW, AH) = pack_shelves([(m["w"], m["h"]) for m in meta])
    atlas = np.zeros((AH, AW, 4), dtype=np.float32)
    for m, arr, (ax, ay) in zip(meta, crops, positions):
        atlas[ay:ay + m["h"], ax:ax + m["w"]] = arr
        m["frame"] = {"x": ax, "y": ay, "w": m["w"], "h": m["h"]}
    save_rgba(atlas, os.path.join(out_dir, f"{name}_props.png"))

    # 3) spots + grid projection (so the app can convert grid <-> screen)
    spots = []
    for o in bpy.data.collections[spec["spots"]].objects:
        px, py = project(scene, cam, o.matrix_world.translation, w, h)
        spots.append({"name": o.name, "zone": o.get("zone"), "pose": o.get("pose"), "dir": o.get("dir"),
                      "note": o.get("note"), "grid": [round(o.location.x, 3), round(o.location.y, 3)],
                      "px": [round(px, 1), round(py, 1)]})
    o0 = project(scene, cam, (0, 0, 0), w, h)
    ox = project(scene, cam, (1, 0, 0), w, h)
    oy = project(scene, cam, (0, 1, 0), w, h)
    oz = project(scene, cam, (0, 0, 1), w, h)
    data = {
        "base": {"image": f"{name}_base.png", "w": w, "h": h},
        "props": {"image": f"{name}_props.png", "w": AW, "h": AH, "items": meta},
        "grid": {"origin": [round(v, 3) for v in o0],
                 "x": [round(ox[0] - o0[0], 4), round(ox[1] - o0[1], 4)],
                 "y": [round(oy[0] - o0[0], 4), round(oy[1] - o0[1], 4)],
                 "z": [round(oz[0] - o0[0], 4), round(oz[1] - o0[1], 4)]},
        "zones": spec.get("zones", {}),
        "spots": sorted(spots, key=lambda s: s["name"]),
    }
    with open(os.path.join(out_dir, f"{name}.json"), "w", encoding="utf-8", newline="\n") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=1)
    print(f"[sprites] {name}: base {w}x{h}, {len(meta)} props -> atlas {AW}x{AH}, {len(spots)} spots")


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
            if spec.get("type") == "floor":
                render_floor(scene, cam, cfg, spec, args["out"], tmp)
            else:
                render_sprite(scene, cam, cfg, spec, args["out"], tmp)
    scene.frame_set(frame0)


main()
