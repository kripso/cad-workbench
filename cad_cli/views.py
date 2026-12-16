"""Orthographic inspection views from the workbench's assembled OCCT meshes."""

from hashlib import sha256
from pathlib import Path

import numpy as np
from PIL import Image, ImageColor

# Camera right, up and toward the eye. Front looks from -Y, top from +Z.
VIEWS = {
    "front": ((1, 0, 0), (0, 0, 1), (0, -1, 0)),
    "top": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "iso": ((1, 1, 0), (-1, 1, 2), (1, -1, 1)),
}
STL_RECORD = np.dtype([("normal", "<3f4"), ("points", "<f4", (3, 3)), ("attribute", "<u2")])
SIDE = 1536  # render at double resolution for clean silhouettes and small holes


def _scan(triangles, width, height):
    """Sample horizontal spans, keeping the nearest triangle at each pixel."""
    depth = np.full((height, width), -np.inf, dtype=np.float32)
    owner = np.full((height, width), -1, dtype=np.int32)
    order = triangles[:, :, 1].argsort(axis=1)
    a, b, c = np.take_along_axis(triangles, order[:, :, None], axis=1).transpose(1, 0, 2)
    top, bottom = a[:, 1].copy(), c[:, 1].copy()
    for y in range(height):
        ids = np.flatnonzero((top <= y) & (bottom > y))
        if not ids.size:
            continue
        # Bound temporary pixel arrays for high-overlap or duplicated STL triangles.
        for offset in range(0, len(ids), 512):
            batch = ids[offset:offset + 512]
            # The long edge AC and either AB or BC intersect this scan line.
            start, middle, end = a[batch], b[batch], c[batch]
            other = np.where(middle[:, 1:2] > y, start, end)
            p = start + (end - start) * ((y - start[:, 1:2]) / (end[:, 1:2] - start[:, 1:2]))
            q = other + (middle - other) * ((y - other[:, 1:2]) / (middle[:, 1:2] - other[:, 1:2]))
            left = np.ceil(np.minimum(p[:, 0], q[:, 0])).astype(int)
            right = np.ceil(np.maximum(p[:, 0], q[:, 0])).astype(int)
            counts = right - left
            span = np.repeat(np.arange(len(batch)), counts)
            x = np.arange(len(span)) + (right - counts.cumsum())[span]
            z = p[span, 2] + (x - p[span, 0]) * (q[span, 2] - p[span, 2]) / (q[span, 0] - p[span, 0])
            z = z.astype(np.float32)
            np.maximum.at(depth[y], x, z)
            visible = z == depth[y, x]
            owner[y, x[visible]] = batch[span[visible]]
    return depth, owner


def _view(points, bodies, colors, opacity, axes):
    basis = np.asarray(axes, dtype=float)
    basis /= np.linalg.norm(basis, axis=1, keepdims=True)
    basis[1] *= -1  # image Y increases downwards
    projected = points @ basis.T
    low = projected.min(axis=(0, 1))
    extent = projected.max(axis=(0, 1)) - low
    scale = SIDE * 0.90 / max(*extent[:2], 1e-9)
    width, height = (np.ceil(extent[:2] * scale / 2 + SIDE * 0.05).astype(int) * 2).clip(384, SIDE)
    projected = (projected - low - extent / 2) * scale + (width / 2, height / 2, 0)
    normal = np.cross(projected[:, 1] - projected[:, 0], projected[:, 2] - projected[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-15)
    normal[normal[:, 2] < 0] *= -1
    light = np.maximum(0, normal @ np.array([-0.38, -0.55, 0.74]))
    shades = (colors[bodies] * (0.53 + 0.57 * light[:, None]) + 13 * light[:, None]).clip(0, 255)
    image = np.full((height, width, 3), (243, 246, 248), dtype=np.uint8)
    # Draw opaque geometry first, then the nearest transparent cover.
    surface = np.full((height, width), -np.inf, dtype=np.float32)
    for mask in (opacity[bodies] == 1, opacity[bodies] < 1):
        ids = np.flatnonzero(mask & (np.abs(normal[:, 2]) > 1e-9))
        if not len(ids):
            continue
        depth, owner = _scan(projected[ids], width, height)
        visible = depth > surface
        triangles = ids[owner[visible]]
        alpha = opacity[bodies[triangles], None]
        image[visible] = shades[triangles] * alpha + image[visible] * (1 - alpha)
        surface[visible] = depth[visible]
        # Outline silhouettes, part boundaries and sharp creases, not STL seams.
        for axis in (0, 1):
            adjacent = np.roll(owner, 1, axis=axis)
            y, x = np.nonzero(visible & (owner != adjacent))
            here, there = ids[owner[y, x]], ids[adjacent[y, x]]
            edge = (adjacent[y, x] < 0) | (bodies[here] != bodies[there])
            edge |= (normal[here] * normal[there]).sum(axis=1) < 0.78
            # A blind bore can have the same normal and colour as its rim.
            jump = np.abs(depth[y, x] - np.roll(depth, 1, axis=axis)[y, x])
            edge |= (jump > 3) & (np.abs(normal[here, 2]) > 0.35)
            image[y[edge], x[edge]] //= 2
    return Image.fromarray(image).resize((width // 2, height // 2), Image.Resampling.LANCZOS)


def render_views(staged: Path, metadata: dict, mesh=None) -> None:
    features = metadata["features"]
    if mesh is None:
        # The CLI writes binary STL in assembly coordinates for every feature.
        parts = [np.fromfile(staged / "features" / (f["id"] + ".stl"), dtype=STL_RECORD, offset=84)["points"]
                 for f in features]
    else:
        # Imported STL can also be ASCII. Use the already parsed OCCT triangulation.
        nodes = np.array([mesh.Node(i).Coord() for i in range(1, mesh.NbNodes() + 1)])
        indices = np.array([mesh.Triangle(i).Get() for i in range(1, mesh.NbTriangles() + 1)])
        parts = [nodes[indices - 1]]
    points = np.concatenate(parts)
    bodies = np.repeat(np.arange(len(parts)), [len(part) for part in parts])
    colors = np.array([ImageColor.getrgb(f["color"])[:3] for f in features])
    opacity = np.array([f.get("opacity", 1) for f in features])
    metadata["views"] = {}
    for name, axes in VIEWS.items():
        image = _view(points, bodies, colors, opacity, axes)
        file = staged / f"{name}.png"
        image.save(file)
        metadata["views"][name] = {
            "url": f"/generated/models/{metadata['modelId']}/{file.name}",
            "sha256": sha256(file.read_bytes()).hexdigest(),
        }
