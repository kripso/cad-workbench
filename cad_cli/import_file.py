"""Publish an uploaded model, keeping the original as an agent input."""
import json
import math
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

from OCP.RWStl import RWStl

from .views import render_views


def read_mesh(path):
    return _mesh_bounds(RWStl.ReadFile_s(str(path)))


def _mesh_bounds(mesh):
    if not mesh or not mesh.NbTriangles():
        raise ValueError("No STL triangles")
    low, high = [math.inf] * 3, [-math.inf] * 3
    for i in range(1, mesh.NbNodes() + 1):
        for axis, value in enumerate(mesh.Node(i).Coord()):
            if not math.isfinite(value):
                raise ValueError("Invalid STL coordinate")
            low[axis] = min(low[axis], value)
            high[axis] = max(high[axis], value)
    return dict(min=low, max=high, size=[b - a for a, b in zip(low, high)])


def render_mesh(source, target, root):
    mesh = RWStl.ReadFile_s(str(source.path))
    bounds = _mesh_bounds(mesh)
    name = source.id.rsplit("-", 1)[0].replace("-", " ").title()
    feature = dict(id="mesh", name=name, kind="STL mesh · assumed mm", color="#89a8b8",
                   bounds=bounds, volume=None, solidCount=0, faceCount=0,
                   mesh=f"/generated/models/{source.id}/model.stl")
    metadata = dict(modelId=source.id, name=name, sourcePath=source.path.relative_to(root).as_posix(),
                    revision=str(time.time_ns()), generatedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    units="mm", bounds=bounds, features=[feature], faces=[], solidCount=0,
                    faceCount=0, volume=None, valid=False, meshOnly=True)
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target) as folder:
        staged = Path(folder)
        shutil.copyfile(source.path, staged / "model.stl")
        render_views(staged, metadata, mesh)
        (staged / "manifest.json").write_text(json.dumps(metadata))
        for filename in ("model.stl", *(f"{name}.png" for name in metadata["views"]), "manifest.json"):
            (staged / filename).replace(target / filename)
    return metadata


def publish(model_id, extension):
    from .cli import ROOT, MODELS_DIR, ModelSource, render_model

    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", model_id) or extension not in ("step", "stl"):
        raise ValueError("Invalid import")
    original = ROOT / "imports" / f"{model_id}.{extension}"
    if extension == "stl":
        render_model(ModelSource(model_id, original))
        return
    source = MODELS_DIR / f"{model_id}.py"
    name = model_id.rsplit("-", 1)[0].replace("-", " ").title()
    with source.open("x") as out:
        out.write(f'''from pathlib import Path

from build123d import import_step
from cad_cli import CADFeature, CADModel


def build_model():
    part = import_step(Path(__file__).parents[1] / "imports" / "{original.name}")
    return CADModel("{name}", [
        CADFeature(f"Solid {{i}}", solid, "#89a8b8", "Imported STEP")
        for i, solid in enumerate(part.solids(), 1)
    ])
''')
    try:
        render_model(ModelSource(model_id, source))
    except Exception:
        source.unlink()
        raise


if __name__ == "__main__":
    publish(*sys.argv[1:])
