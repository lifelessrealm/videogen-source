"""Local GLB creation from an isolated subject or a uniform turnaround sheet.

The built-in method intersects projected silhouettes. Hunyuan3D uses the native
ComfyUI 0.50 single-view and multiview workflows. Silhouette meshes can include projected surface
textures, a vertical three-joint deformation chain, and looping rotation clips.
"""
from __future__ import annotations

import io
import json
import re
import struct
import tempfile
import time
import uuid
from contextlib import suppress
from itertools import product
from pathlib import Path
from urllib.parse import urlencode

import numpy as np
from PIL import Image, ImageOps

if __package__:
    from . import engine
else:
    import engine

_CHECKPOINTS = {
    "hunyuan": "hunyuan3d-dit-v2-mv_fp16.safetensors",
    "hunyuan2": "hunyuan3d-dit-v2_fp16.safetensors",
    "hunyuan21": "hunyuan_3d_v2.1.safetensors",
}
_VIEWS = ("front", "left", "back", "right")
_LAYOUTS = {"single": (1, 1), "pair": (2, 1), "triple": (3, 1),
            "strip": (4, 1), "grid": (2, 2)}
# Visual hull resolution, Hunyuan octree resolution, denoising steps.
_DETAIL = {"draft": (64, 96, 12), "standard": (104, 160, 20),
           "high": (160, 224, 28)}


def _check(cancelled):
    if cancelled():
        raise engine.Cancelled("Mesh generation stopped.")


def _foreground(panel):
    """Keep the subject's tight color crop and mask, ignoring uniform margins."""
    from scipy import ndimage
    panel.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
    pixels = np.asarray(panel)
    rgb, alpha = pixels[:, :, :3], pixels[:, :, 3]
    if np.count_nonzero(alpha < 32) > .015 * alpha.size:
        mask = alpha > 108
    else:
        # Flood only background-connected pixels. White highlights inside an
        # outlined subject shouldn't create tunnels through the geometry.
        border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]])
        bg = np.median(border, axis=0)
        difference = np.max(np.abs(rgb.astype(np.float32) - bg), axis=-1)
        margin = difference <= 32
        edge = np.zeros_like(margin)
        edge[[0, -1]] = True
        edge[:, [0, -1]] = True
        if (margin & edge).sum() < edge.sum() * .64:
            raise ValueError("Use an isolated subject on transparency or a plain, contrasting background.")
        mask = ~ndimage.binary_propagation(edge & margin, mask=margin)
    labels, count = ndimage.label(mask)
    sizes = np.bincount(labels.ravel())
    if not count or sizes[1:].max() < max(18, mask.size * .003):
        raise ValueError("No clear subject found. Check the panel layout and background contrast.")
    keep = sizes >= max(6, sizes[1:].max() * .008)
    keep[0] = False
    mask = keep[labels]
    y, x = np.where(mask)
    crop = np.s_[y.min():y.max()+1, x.min():x.max()+1]
    # Extend opaque colors to the boundary so sampling a rounded edge does
    # not include the white background or the RGB values of transparent pixels.
    mask = mask[crop].copy()
    colors = rgb[crop].copy()
    if not mask.all():
        indices = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
        colors = colors[tuple(indices)]
    return mask, colors


def read_views(image_path, settings):
    layout = settings.get("layout", "single")
    if layout not in _LAYOUTS:
        raise ValueError("Select a supported model sheet layout.")
    cols, rows = _LAYOUTS[layout]
    order = settings.get("views") or _VIEWS[:cols * rows]
    if isinstance(order, str):
        order = [s.strip().lower() for s in order.split(",")]
    if (not isinstance(order, (list, tuple)) or len(order) != cols * rows
            or any(k not in _VIEWS for k in order) or len(set(order)) != len(order)
            or "front" not in order):
        raise ValueError("Label each panel once and include a front view.")
    views = {}
    if not image_path:
        raise ValueError("Select a reference image or a model sheet.")
    with Image.open(image_path, formats=("JPEG", "PNG", "WEBP")) as f:
        if f.width * f.height > 44_000_000:
            raise ValueError("Choose a sheet below 44 megapixels.")
        sheet = ImageOps.exif_transpose(f).convert("RGBA")
    w, h = sheet.size
    if w < cols * 32 or h < rows * 32:
        raise ValueError("Each model view must measure at least 32 pixels on each side.")
    for i, name in enumerate(order):
        r, c = divmod(i, cols)
        panel = sheet.crop((w*c//cols, h*r//rows, w*(c+1)//cols, h*(r+1)//rows))
        try:
            views[name] = _foreground(panel)
        except ValueError as exc:
            raise ValueError(f"{name.title()} panel. {exc}") from exc
    return views


def _surface(field):
    """Dual-grid surface nets. Merge one vertex per boundary cell."""
    inside = field > 0
    corners = list(product((0, 1), repeat=3))
    count = np.zeros(tuple(np.array(field.shape) - 1), np.uint8)
    for corner in corners:
        count += inside[tuple(slice(k, k - 1 or None) for k in corner)]
    cells = np.column_stack(np.where((count > 0) & (count < 8))).astype(np.int32)
    if not len(cells):
        raise ValueError("The silhouettes do not overlap. Check panel labels and subject alignment.")
    # Each edge crosses the surface at most once. Accumulate intersections
    # for adjacent cells, then emit a consistently oriented quad for each edge.
    lookup = np.full(count.shape, -1, dtype=np.int32)
    lookup[tuple(cells.T)] = np.arange(len(cells))
    vertices = np.zeros((len(cells), 3), dtype=np.float32)
    hits = np.zeros(len(cells), dtype=np.int32)
    triangles = []
    axes = np.eye(3, dtype=np.int32)
    for axis, step in enumerate(axes):
        starts = np.column_stack(np.where(np.diff(inside, axis=axis))).astype(np.int32)
        v0, v1 = field[tuple(starts.T)], field[tuple((starts + step).T)]
        points = starts + step * (v0/(v0 - v1))[:, None]
        u, v = axes[(axis + 1) % 3], axes[(axis + 2) % 3]
        quad = np.stack([lookup[tuple((starts - offset).T)] for offset in (0, u, u+v, v)], axis=1)
        if (quad < 0).any():
            raise ValueError("The subject touches the volume boundary. Add a margin to the sheet.")
        for indices in quad.T:
            vertices[indices] += points
            hits[indices] += 1
        quad[v0 < 0] = quad[v0 < 0, ::-1]
        triangles.extend([quad[:, [0, 1, 2]], quad[:, [0, 2, 3]]])
    vertices /= hits[:, None]
    return vertices, np.concatenate(triangles)


def _geometry(views, resolution):
    from scipy import ndimage as ndi
    # World coordinates are Y-up, with the front view looking down -Z.
    # Each panel is normalized by height so varying page margins don't matter.
    ratios = {k: mask.shape[1]/mask.shape[0] for k, (mask, _) in views.items()}
    scale = (resolution-6) / max(1, *ratios.values())
    axis = (np.arange(resolution, dtype=np.float32) - (resolution-1)/2)
    planes = {}
    for name, (mask, _) in views.items():
        w = max(2, round(scale * ratios[name]))
        h = max(2, round(scale))
        bitmap = np.zeros((resolution, resolution), dtype=bool)
        off_x, off_y = (resolution-w)//2, (resolution-h)//2
        resized = np.asarray(Image.fromarray(mask.astype(np.uint8)*255).resize(
            (w, h), Image.Resampling.LANCZOS)) > 113
        bitmap[off_x:off_x+w, off_y:off_y+h] = resized[::-1, :].T
        if name in ("right", "back"):
            bitmap = bitmap[::-1]
        distance = ndi.distance_transform_edt(bitmap) - ndi.distance_transform_edt(~bitmap)
        dim = "x" if name in ("front", "back") else "z"
        planes[dim] = np.minimum(planes.get(dim, np.inf), distance.astype(np.float32))
    front = planes["x"][:, :, None]
    if "z" in planes:
        side = planes["z"].T[None, :, :]
        field = np.minimum(front, side)
        # Round the harsh right-angle seams where orthographic silhouettes meet.
        radius = max(1.4, .085 * min(np.max(front), np.max(side)) * 2)
        field -= np.maximum(0, radius - np.abs(front-side))**2 / (4*radius)
    else:
        # A single projection cannot identify concealed surfaces. Use a rounded
        # relief whose thickness tapers with the local distance to the outline.
        depth = max(2.0, min(.26 * resolution, .85 * np.max(front)))
        field = front - np.max(front) * (axis[None, None, :]/depth)**2
    field = ndi.gaussian_filter(field, .75)
    for ax in range(3):
        np.moveaxis(field, ax, 0)[[0, -1]] = -1
    vertices, faces = _surface(field)
    bbox_min = vertices.min(axis=0)
    bbox_max = vertices.max(axis=0)
    unit = (vertices - bbox_min) / np.maximum(bbox_max-bbox_min, 1e-6)
    # Place origin on the ground. Scale longest dimension to two scene units.
    center = (bbox_min + bbox_max) * .5
    center[1] = bbox_min[1]
    vertices = (vertices-center) * (2.0 / np.max(bbox_max-bbox_min))
    a, b, c = vertices[faces.T]
    tri = np.cross(b-a, c-a)
    normals = np.zeros_like(vertices)
    for corner in faces.T:
        np.add.at(normals, corner, tri)
    length = np.linalg.norm(normals, axis=1)
    normals /= np.maximum(length[:, None], 1e-9)
    normals[length < 1e-9] = [0, 1, 0]
    colors = np.zeros_like(vertices)
    total = np.zeros((len(vertices), 1), dtype=np.float32)
    for name, (_, rgb) in views.items():
        x, y, z = unit.T
        u = {"front": x, "back": 1-x, "left": z, "right": 1-z}[name]
        direction = {"front": (0,0,1), "back": (0,0,-1), "left": (-1,0,0), "right": (1,0,0)}[name]
        weight = (.01 + np.maximum(0, normals @ direction)**3)[:, None]
        iy = np.rint((1-y) * (rgb.shape[0]-1)).astype(int)
        ix = np.rint(u * (rgb.shape[1]-1)).astype(int)
        srgb = rgb[iy, ix].astype(np.float32)/255
        linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb+.055)/1.055)**2.4)
        colors += weight * linear
        total += weight
    return vertices, normals, np.clip(colors/total, 0, 1), faces


def _project_texture(vertices, normals, faces, pictures):
    """Choose one orthographic projection per triangle and split only UV seams."""
    names = list(pictures)
    directions = {'front': (0, 0, 1), 'back': (0, 0, -1), 'left': (-1, 0, 0), 'right': (1, 0, 0)}
    orientation = normals[faces].mean(axis=1)
    score = orientation @ np.array([directions[key] for key in names], dtype=np.float32).T
    # For hidden sides lacking a matching source, project the most parallel panel.
    panel = np.where(score.max(axis=1) > 0, score.argmax(axis=1), np.abs(score).argmax(axis=1))
    mapping, remapped = np.unique(faces + panel[:, None] * len(vertices), return_inverse=True)
    view_id, original = np.divmod(mapping, len(vertices))
    remapped = remapped.reshape(faces.shape)
    x, y, z = ((vertices[original] - vertices.min(axis=0)) / np.maximum(np.ptp(vertices, axis=0), 1e-6)).T
    edge = min(1280, max(128, max(max(rgb.shape[:2]) for _, rgb in pictures.values())))
    border = 6
    pitch = edge + 2 * border
    cols = min(2, len(names))
    rows = (len(names) + cols - 1) // cols
    atlas = Image.new('RGB', (cols * pitch, rows * pitch))
    uv = np.empty((len(original), 2), dtype=np.float32)
    for i, name in enumerate(names):
        u = {'front': x, 'back': 1-x, 'left': z, 'right': 1-z}[name]
        top, left = (v * pitch for v in divmod(i, cols))
        rgb = Image.fromarray(pictures[name][1]).resize((edge, edge), Image.Resampling.LANCZOS)
        padded = np.pad(np.asarray(rgb), ((border, border), (border, border), (0, 0)), mode='edge')
        atlas.paste(Image.fromarray(padded), (left, top))
        selected = view_id == i
        # glTF's texture origin is the upper left. Sample centers, not tile edges.
        uv[selected, 0] = (left + border + .5 + u[selected] * (edge-1)) / atlas.width
        uv[selected, 1] = (top + border + .5 + (1-y[selected]) * (edge-1)) / atlas.height
    stream = io.BytesIO()
    atlas.save(stream, format='PNG')
    return original, uv, remapped, stream.getvalue()


def _spine(vertices):
    """Smooth adjacent joint weights, leaving the lower third anchored."""
    height = max(float(vertices[:, 1].max()), 1.e-6)
    y = vertices[:, 1] / height
    def smooth(center):
        t = np.clip((y - center + .14) / .28, 0, 1)
        return t*t*(3 - 2*t)
    middle, upper = smooth(.36), smooth(.68)
    weights = np.column_stack([1-middle, middle-upper, upper, np.zeros_like(y)])
    joints = np.where(weights > 0, np.array([0, 1, 2, 0]), 0).astype(np.uint8)
    inverse = np.tile(np.eye(4, dtype=np.float32), (3, 1, 1))
    # glTF stores matrices in column-major order.
    inverse[:, 3, 1] = [0., -.36 * height, -.68 * height]
    return height, joints, weights, inverse


def _animation(kind, skinned, attribute):
    turn = kind == 'turn'
    duration = 6. if turn else 3.2
    time = np.linspace(0., duration, 65, dtype=np.float32)
    clock = attribute(time, 'SCALAR', target=None, bounds=True)
    phase = time * (2 * np.pi / duration)
    if turn:
        rotations = [(1 if skinned else 0, phase)]
    else:
        rotations = [(2, .10 * np.sin(phase)), (3, .058 * np.sin(phase - .46))]
    samplers, channels = [], []
    for node, angle in rotations:
        quat = np.zeros((len(time), 4), dtype=np.float32)
        quat[:, 1 if turn else 2] = np.sin(angle / 2)
        quat[:, 3] = np.cos(angle / 2)
        channels.append(dict(sampler=len(samplers), target=dict(node=node, path='rotation')))
        samplers.append(dict(input=clock, output=attribute(quat, 'VEC4', target=None), interpolation='LINEAR'))
    return dict(name='Turntable' if turn else 'Sway', samplers=samplers, channels=channels)


def _glb(vertices, normals, colors, faces, settings=None, pictures=None):
    """Serialize one indexed mesh. Images, skin and keyframes live inside the GLB."""
    s = settings or {}
    motion, rig = s.get('motion', 'still'), s.get('rig', 'none')
    finishes = {'matte': (0., .82), 'gloss': (0., .19), 'metal': (.94, .27)}
    finish = s.get('finish', 'matte')
    if motion not in ('still', 'turn', 'sway') or rig not in ('none', 'spine') or finish not in finishes:
        raise ValueError('Check the material, rig and animation options.')
    textured = s.get('texture') is True and bool(pictures)
    skinned = rig == 'spine' or motion == 'sway'
    if textured:
        indices, uv, faces, texture = _project_texture(vertices, normals, faces, pictures)
        vertices, normals = vertices[indices], normals[indices]
    payload = bytearray()
    views, accessors = [], []
    def store(raw, target=None):
        view = dict(buffer=0, byteLength=len(raw), byteOffset=len(payload))
        if target is not None:
            view['target'] = target
        views.append(view)
        payload.extend(raw)
        payload.extend(bytes(-len(payload) % 4))
        return len(views) - 1

    def attribute(array, kind, component=5126, target=34962, bounds=False):
        dtype = {5126: '<f4', 5125: '<u4', 5121: 'u1'}[component]
        block = store(array.astype(dtype, copy=False).tobytes(), target)
        accessor = dict(bufferView=block, componentType=component, count=len(array), type=kind)
        if bounds:
            accessor.update(min=np.atleast_1d(array.min(axis=0)).tolist(), max=np.atleast_1d(array.max(axis=0)).tolist())
        accessors.append(accessor)
        return len(accessors) - 1

    attrs = dict(POSITION=attribute(vertices, 'VEC3', bounds=True), NORMAL=attribute(normals, 'VEC3'))
    if textured:
        attrs['TEXCOORD_0'] = attribute(uv, 'VEC2')
    else:
        attrs['COLOR_0'] = attribute(colors, 'VEC3')
    primitive = dict(attributes=attrs, indices=attribute(faces.ravel(), 'SCALAR', 5125, 34963), material=0, mode=4)
    metallic, roughness = finishes[finish]
    pbr = dict(metallicFactor=metallic, roughnessFactor=roughness)
    method = {"triposr": "TripoSR", "triposg": "TripoSG"}.get(s.get("method"), "Silhouette")
    document = dict(asset=dict(version="2.0", generator="Video Gen • " + method),
                    scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0)],
                    meshes=[dict(name=method, primitives=[primitive])],
                    materials=[dict(name=finish.title(), pbrMetallicRoughness=pbr)],
                    bufferViews=views, accessors=accessors)
    if textured:
        document['images'] = [dict(name='Projected color', bufferView=store(texture), mimeType='image/png')]
        document['textures'] = [dict(source=0, sampler=0)]
        document['samplers'] = [dict(wrapS=33071, wrapT=33071, magFilter=9729, minFilter=9987)]
        pbr['baseColorTexture'] = dict(index=0)
    if skinned:
        height, joints, weights, inverse = _spine(vertices)
        attrs['JOINTS_0'] = attribute(joints, 'VEC4', 5121)
        attrs['WEIGHTS_0'] = attribute(weights, 'VEC4')
        document['scenes'][0]['nodes'].append(1)
        document['nodes'][0]['skin'] = 0
        document['nodes'].extend([dict(name='Root', children=[2]),
                                  dict(name='Spine', translation=[0, height*.36, 0], children=[3]),
                                  dict(name='Crown', translation=[0, height*.32, 0])])
        document['skins'] = [dict(name='Spine chain', joints=[1, 2, 3], skeleton=1,
                                  inverseBindMatrices=attribute(inverse, 'MAT4', target=None))]
    if motion != 'still':
        document['animations'] = [_animation(motion, skinned, attribute)]
    document['buffers'] = [dict(byteLength=len(payload))]
    header = json.dumps(document, separators=(",", ":"), allow_nan=False).encode()
    header += b" " * (-len(header) % 4)
    return (struct.pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(payload), len(header), b"JSON") +
            header + struct.pack("<I4s", len(payload), b"BIN\x00") + payload)


def _check_glb(raw):
    if len(raw) < 32 or raw[:4] != b"glTF" or raw[16:20] != b"JSON":
        raise RuntimeError("The model file is not a valid GLB.")
    version, total, n = struct.unpack_from("<III", raw, 4)
    if version != 2 or total != len(raw) or n > total - 28 or n % 4:
        raise RuntimeError("The GLB file was incomplete.")
    doc = json.loads(raw[20:20+n])
    primitive = doc["meshes"][0]["primitives"][0]
    if (doc["accessors"][primitive["attributes"]["POSITION"]]["count"] < 3
            or doc["accessors"][primitive["indices"]]["count"] < 3
            or any("uri" in item for item in doc.get("buffers", []) + doc.get("images", []))
            or raw[24+n:28+n] != b"BIN\x00" or struct.unpack_from("<I", raw, 20+n)[0] != total-n-28):
        raise RuntimeError("The GLB contains no standalone triangle mesh.")


def generate_tripo(app, settings, image_path, target, update, cancelled):
    """Prepare an isolated cutout, then package the worker's geometry as a local GLB."""
    import tripo
    key, detail = settings["method"], settings["detail"]
    if key not in tripo.SPECS or detail not in _DETAIL or settings.get("layout", "single") != "single":
        raise ValueError("Select a Tripo model, detail level and single cutout.")
    target = Path(target)
    if target.suffix.lower() != ".glb" or target.exists():
        raise ValueError("Choose an unused .glb output path.")
    target.parent.mkdir(exist_ok=True, parents=True)
    update(3, "Preparing a single cutout")
    _check(cancelled)
    mask, colors = read_views(image_path, settings)["front"]
    shade, extent = (128, 435) if key == "triposr" else (255, 426)
    panel = Image.fromarray(np.where(mask[..., None], colors, np.uint8(shade)))
    scale = extent/max(panel.size)
    panel = panel.resize(tuple(max(1, round(x*scale)) for x in panel.size), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (512, 512), (shade,)*3)
    canvas.paste(panel, ((512-panel.width)//2, (512-panel.height)//2))
    rel = tripo.SPECS[key]["weights"][0]["path"]
    folder = app.models.find(rel).parents[len(Path(rel).parts)-2]
    with tempfile.TemporaryDirectory(dir=app.cache) as workspace:
        job = Path(workspace)
        canvas.save(job / "input.png")
        tripo.run(app, key, folder, job, detail, settings.get("seed", 0), update, cancelled)
        _check(cancelled)
        update(93, "Packing the surface, material and motion")
        with np.load(job / "mesh.npz", allow_pickle=False) as result:
            points, normals, rgb, faces = (result[k] for k in ("points", "normals", "colors", "faces"))
        if (points.ndim != 2 or points.shape[1] != 3 or len(points) < 3 or
                any(a.shape != points.shape or not np.isfinite(a).all() for a in (points, normals, rgb)) or
                faces.ndim != 2 or faces.shape[1] != 3 or not len(faces) or faces.dtype.kind != "u" or
                faces.max() >= len(points)):
            raise RuntimeError("Invalid Tripo mesh. Try a clearer cutout.")
        raw = _glb(points, normals, rgb, faces, settings=settings)
    _check(cancelled)
    _check_glb(raw)
    with target.open("xb") as out:
        out.write(raw)
    update(100, "3D model saved")


def build_graph(uploaded, detail="standard", seed=0, method="hunyuan"):
    """Native ComfyUI Hunyuan3D 2 MV, 2.0 and 2.1 shape workflows."""
    if method not in _CHECKPOINTS or detail not in _DETAIL:
        raise ValueError("Choose a valid Hunyuan3D model and detail level.")
    multi = method == "hunyuan"
    if "front" not in uploaded or set(uploaded).difference(_VIEWS) or (not multi and len(uploaded) != 1):
        raise ValueError("Use a single front view or choose Hunyuan3D 2 MV for a model sheet.")
    _, resolution, steps = _DETAIL[detail]
    # Comfy's single-image templates use different latent lengths and guidance.
    # At High, match the full decoder resolution of the supplied workflows.
    if not multi:
        resolution = {"draft": 96, "standard": 192, "high": 256}[detail]
        if method == "hunyuan21":
            steps = {"draft": 15, "standard": 30, "high": 36}[detail]
    guidance = {"hunyuan": 7.5, "hunyuan2": 8.0, "hunyuan21": 5.0}[method]
    node = engine._node
    graph = {
        "54": node("ImageOnlyCheckpointLoader", ckpt_name=_CHECKPOINTS[method]),
        "70": node("ModelSamplingAuraFlow", model=["54", 0], shift=1.0),
        "66": node("EmptyLatentHunyuan3Dv2", resolution=4096 if method=="hunyuan21" else 3072, batch_size=1),
        "3": node("KSampler", model=["70", 0], positive=["65", 0], negative=["65", 1],
                  latent_image=["66", 0], seed=int(seed), steps=steps, cfg=guidance,
                  sampler_name="euler", scheduler="normal", denoise=1.0),
        "61": node("VAEDecodeHunyuan3D", samples=["3", 0], vae=["54", 2], num_chunks=6000 if multi else 8000,
                   octree_resolution=resolution),
        "82": node("VoxelToMesh", voxel=["61", 0], algorithm="surface net", threshold=.6),
        "83": node("SaveGLB", mesh=["82", 0], filename_prefix="VideoGen/" + uuid.uuid4().hex),
    }
    targets = {}
    for i, (name, item) in enumerate(uploaded.items()):
        load, encode = str(100+2*i), str(101+2*i)
        graph[load] = node("LoadImage", image=item)
        graph[encode] = node("CLIPVisionEncode", image=[load, 0], clip_vision=["54", 1],
                             crop="none" if multi else "center")
        targets[name] = [encode, 0]
    if multi:
        graph["65"] = node("Hunyuan3Dv2ConditioningMultiView", **targets)
    else:
        graph["65"] = node("Hunyuan3Dv2Conditioning", clip_vision_output=targets["front"])
    return graph


def _wait(client, job, sock, update, cancelled):
    end, poll = time.monotonic() + 3600, 0
    while True:
        if cancelled() or time.monotonic() > end:
            with suppress(Exception):
                client.interrupt(job)
            _check(cancelled)
            raise RuntimeError("3D generation timed out after one hour.")
        if time.monotonic() >= poll:
            record = client.request("/api/history/" + job, timeout=12).get(job)
            if record:
                if record.get("status", {}).get("status_str") == "error":
                    engine._output(record)  # Surface a specific ComfyUI exception.
                for item in record.get("outputs", {}).get("83", {}).get("3d", []):
                    filename = item.get("filename", "")
                    if (item.get("type") == "output" and item.get("subfolder") == "VideoGen"
                            and re.fullmatch(r"[0-9a-f]{32}_\d+_\.glb", filename)):
                        update(96, "Reading the GLB")
                        query = urlencode(dict(filename=filename, subfolder="VideoGen", type="output"))
                        return client.request("/api/view?" + query, timeout=120, raw=True)
                raise RuntimeError("No mesh came back. Try a closer crop and a simpler background.")
            poll = time.monotonic() + 1.5
        try:
            event = engine._event(sock)
        except ConnectionError:
            sock = None
            continue
        if event and event.get("data", {}).get("prompt_id") == job:
            data = event["data"]
            node = str(data.get("node"))
            if event["type"] == "progress" and node == "3" and data.get("max"):
                update(15 + 45*data["value"]/data["max"], "Inferring the shape")
            elif event["type"] == "executing" and node in ("61", "82", "83"):
                update(*{"61": (62, "Decoding the volume"), "82": (81, "Building the surface"),
                         "83": (93, "Writing geometry")}[node])


def _hunyuan(base_url, views, settings, target, update, cancelled):
    client = engine._Client(base_url)
    uploaded = {}
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        for side, (mask, colors) in views.items():
            _check(cancelled)
            panel = Image.fromarray(np.where(mask[..., None], colors, 255).astype(np.uint8))
            panel.thumbnail((460, 460), Image.Resampling.LANCZOS)
            canvas = Image.new("RGB", (512, 512), "white")
            canvas.paste(panel, ((512-panel.width)//2, (512-panel.height)//2))
            path = Path(tmp) / (side+".png")
            canvas.save(path)
            uploaded[side] = client.upload(path)
    graph = build_graph(uploaded, settings.get("detail", "standard"), settings.get("seed") or 0,
                        settings["method"])
    client_id = uuid.uuid4().hex
    sock = engine._open_progress(client, client_id)
    try:
        _check(cancelled)
        response = client.request("/api/prompt", {"prompt": graph, "client_id": client_id}, timeout=60)
        job = response.get("prompt_id")
        if not job or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", job):
            raise RuntimeError("ComfyUI did not accept the mesh job.")
        update(14, "Loading Hunyuan3D")
        return _wait(client, job, sock, update, cancelled)
    finally:
        if sock:
            with suppress(Exception):
                sock.close()


def generate(base_url, settings, image_path, target, update, cancelled):
    _check(cancelled)
    detail = settings.get("detail", "standard")
    method = settings.get("method", "silhouette")
    if detail not in _DETAIL or method not in ("silhouette", *_CHECKPOINTS):
        raise ValueError("Choose a valid mesh method and detail level.")
    if method in ("hunyuan2", "hunyuan21") and settings.get("layout", "single") != "single":
        raise ValueError("Choose Hunyuan3D 2 MV to use multiple views.")
    target = Path(target)
    if target.suffix.lower() != ".glb" or target.exists():
        raise ValueError("Choose an unused .glb output path.")
    target.parent.mkdir(exist_ok=True, parents=True)
    update(3, "Separating views")
    views = read_views(image_path, settings)
    _check(cancelled)
    if method == "silhouette":
        update(23, "Reconstructing the projected profiles")
        mesh = _geometry(views, _DETAIL[detail][0])
        _check(cancelled)
        update(85, "Packing the surface, material and motion")
        raw = _glb(*mesh, settings=settings, pictures=views)
    else:
        raw = _hunyuan(base_url, views, settings, target, update, cancelled)
    _check(cancelled)
    _check_glb(raw)
    with target.open("xb") as out:
        out.write(raw)
    update(100, "3D model saved")
