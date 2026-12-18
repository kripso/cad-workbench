from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

from OCP.BRepTools import BRepTools
from build123d import Color, Compound, Pos, Rot, Unit, export_brep, export_gltf, export_step, export_stl

from .model import CADModel
from .versions import VERSION_ID, list_versions, snapshot
from .views import render_views

ROOT = Path(__file__).resolve().parents[1]
MODELS_DIR = ROOT / "models"
GENERATED_DIR = ROOT / "public" / "generated"
PREVIEW_MODELS_DIR = GENERATED_DIR / "models"
CATALOG_FILE = GENERATED_DIR / "catalog.json"
VERSIONS_DIR = ROOT / "versions"


@dataclass(frozen=True)
class ModelSource:
    id: str
    path: Path


def _discover_models() -> list[ModelSource]:
    sources = [
        ModelSource(path.stem, path)
        for path in MODELS_DIR.glob("*.py")
        if path.name != "__init__.py" and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", path.stem)
    ]
    # An agent can replace a mesh preview by creating its matching Python model.
    python_ids = {source.id for source in sources}
    sources.extend(ModelSource(path.stem, path) for path in (ROOT / "imports").glob("*.stl")
                   if path.stem not in python_ids and re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", path.stem))
    return sorted(sources, key=lambda source: source.id)


def _find_model(model_id: str | None) -> ModelSource:
    sources = _discover_models()
    if not sources:
        raise FileNotFoundError(f"No model sources found in {MODELS_DIR}")
    chosen_id = model_id or _active_model_id(sources)
    for source in sources:
        if source.id == chosen_id:
            return source
    raise ValueError(f"Unknown model {chosen_id!r}. Available models: {', '.join(source.id for source in sources)}")


def _active_model_id(sources: list[ModelSource]) -> str:
    source_ids = {source.id for source in sources}
    if CATALOG_FILE.exists():
        current = json.loads(CATALOG_FILE.read_text(encoding="utf-8")).get("activeModelId")
        if current in source_ids:
            return current
    return sources[0].id if sources else ""


def _load_model_module(source: ModelSource) -> ModuleType:
    module_name = f"agent_cad_model_{source.id.replace('-', '_')}"
    spec = importlib.util.spec_from_file_location(module_name, source.path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load model source: {source.path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _build_model(source: ModelSource) -> CADModel:
    module = _load_model_module(source)
    build_model = getattr(module, "build_model", None)
    if not callable(build_model):
        raise ValueError(f"{source.path} must define build_model() returning CADModel")
    model = build_model()
    if not isinstance(model, CADModel):
        raise TypeError(f"{source.path}: build_model() must return cad_cli.CADModel")
    _validate_model(model)
    return model


def _validate_model(model: CADModel) -> None:
    if not model.name.strip():
        raise ValueError("The model needs a non-empty name")
    if model.units != "mm":
        raise ValueError("This project currently exports models in millimetres")
    if not 0 < model.preview_angular_tolerance <= 1:
        raise ValueError("Preview angular tolerance must be in (0, 1] radians")
    if not model.features:
        raise ValueError("The model needs at least one CADFeature")
    if not any(feature.printable for feature in model.features):
        raise ValueError("The model needs at least one printable CADFeature")

    seen_ids: set[str] = set()
    for feature in model.features:
        if not feature.name.strip():
            raise ValueError("Each feature needs a non-empty name")
        if not feature.id or feature.id in seen_ids:
            raise ValueError(f"Feature names must create unique ids: {feature.name!r}")
        seen_ids.add(feature.id)
        if not 0 < feature.opacity <= 1:
            raise ValueError(f"Feature {feature.name!r} opacity must be above 0 and at most 1")
        if feature.finish not in {"smooth", "pebbled", "cork"}:
            raise ValueError(f"Feature {feature.name!r} finish must be smooth, pebbled, or cork")
        if not feature.shape.is_valid:
            raise ValueError(f"Open Cascade reports invalid geometry for {feature.name!r}")
        if feature.shape.volume <= 0:
            raise ValueError(f"Feature {feature.name!r} must have positive volume")


def _bounds(shape) -> dict[str, list[float]]:
    box = shape.bounding_box()
    return {
        "min": [box.min.X, box.min.Y, box.min.Z],
        "max": [box.max.X, box.max.Y, box.max.Z],
        "size": [box.size.X, box.size.Y, box.size.Z],
    }


def _assembly(model: CADModel) -> Compound:
    shapes = []
    for feature in model.features:
        feature.shape.label = feature.name
        feature.shape.color = Color(feature.color, feature.opacity)
        shapes.append(feature.shape)
    return Compound(children=shapes, label=model.name)


def _feature_faces(feature, model_id: str) -> list[tuple[object, dict]]:
    result = []
    for index, face in enumerate(feature.shape.faces(), start=1):
        face_id = f"{feature.id}-face-{index:03d}"
        geom_type = face.geom_type
        surface_type = getattr(geom_type, "name", str(geom_type).split(".")[-1]).replace("_", " ").title()
        result.append((face, {
            "id": face_id,
            "featureId": feature.id,
            "index": index,
            "name": f"Face {index}",
            "surfaceType": surface_type,
            "color": feature.color,
            "opacity": feature.opacity,
            "finish": feature.finish,
            "area": face.area,
            "bounds": _bounds(face),
            "edges": [
                {
                    "id": f"{face_id}-edge-{edge_index:03d}",
                    "index": edge_index,
                    "length": edge.length,
                    "curveType": edge.geom_type.name,
                    "points": [list(edge.position_at(step / samples)) for step in range(samples + 1)],
                }
                for edge_index, edge in enumerate(face.edges(), start=1)
                if edge.length > 0.001
                for samples in [1 if edge.geom_type.name == "LINE" else 32]
            ],
            "mesh": f"/generated/models/{model_id}/faces/{face_id}.stl",
        }))
    return result


def _metadata(source: ModelSource, model: CADModel, assembly: Compound, revision: str, face_records: dict[str, list[tuple[object, dict]]]) -> dict:
    features = []
    faces = []
    for feature in model.features:
        serialized_faces = [record for _, record in face_records[feature.id]]
        faces.extend(serialized_faces)
        features.append({
            "id": feature.id,
            "name": feature.name,
            "kind": feature.kind,
            "color": feature.color,
            "opacity": feature.opacity,
            "finish": feature.finish,
            "printable": feature.printable,
            "volume": feature.shape.volume,
            "solidCount": len(feature.shape.solids()),
            "faceCount": len(serialized_faces),
            "bounds": _bounds(feature.shape),
            "mesh": f"/generated/models/{source.id}/features/{feature.id}.stl",
        })
    return {
        "modelId": source.id,
        "sourcePath": source.path.relative_to(ROOT).as_posix(),
        "name": model.name,
        "units": model.units,
        "revision": revision,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "valid": all(feature.shape.is_valid for feature in model.features),
        "bounds": _bounds(assembly),
        "volume": sum(feature.shape.volume for feature in model.features),
        "solidCount": sum(len(feature.shape.solids()) for feature in model.features),
        "faceCount": len(faces),
        "faces": faces,
        "features": features,
        "partsArchive": f"/generated/models/{source.id}/parts.zip",
    }


def _commit_files(model_id: str, staged: Path, files: list[Path]) -> None:
    target_dir = PREVIEW_MODELS_DIR / model_id
    target_dir.mkdir(parents=True, exist_ok=True)
    preview_features = target_dir / "features"
    preview_faces = target_dir / "faces"
    for folder in (preview_features, preview_faces):
        if folder.exists():
            shutil.rmtree(folder)
    preview_features.mkdir(parents=True)
    preview_faces.mkdir(parents=True)

    for source in files:
        if source.parent.name == "features":
            destination = preview_features / source.name
        elif source.parent.name == "faces":
            destination = preview_faces / source.name
        elif source.suffix in {".stl", ".glb", ".step", ".brep", ".zip", ".png"}:
            destination = target_dir / source.name
        else:
            continue
        os.replace(source, destination)

    os.replace(staged / "manifest.json", target_dir / "manifest.json")


def _write_catalog(active_model_id: str) -> dict:
    # Serialize the short read/replace step so concurrent renders don't
    # overwrite one another's revisions. Geometry work stays parallel.
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    with (GENERATED_DIR / ".catalog.lock").open("a") as lock:
        if os.name == "posix":
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        return _publish_catalog(active_model_id)


def _publish_catalog(active_model_id: str) -> dict:
    sources = _discover_models()
    models = []
    for source in sources:
        manifest_path = PREVIEW_MODELS_DIR / source.id / "manifest.json"
        metadata = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else None
        models.append({
            "id": source.id,
            "name": metadata["name"] if metadata else source.id.replace("-", " ").title(),
            "sourcePath": source.path.relative_to(ROOT).as_posix(),
            "manifest": f"/generated/models/{source.id}/manifest.json" if metadata else None,
            "revision": metadata["revision"] if metadata else None,
            "rendered": metadata is not None,
        })

    rendered_ids = {model["id"] for model in models if model["rendered"]}
    if active_model_id not in rendered_ids:
        active_model_id = next((model["id"] for model in models if model["rendered"]), models[0]["id"] if models else "")
    catalog = {"activeModelId": active_model_id, "models": models}
    temporary_catalog = GENERATED_DIR / f"catalog-{os.getpid()}.tmp"
    temporary_catalog.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary_catalog, CATALOG_FILE)
    return catalog


def render_model(source: ModelSource, *, update_catalog: bool = True) -> dict:
    if source.path.suffix == ".stl":
        from .import_file import render_mesh
        metadata = render_mesh(source, PREVIEW_MODELS_DIR / source.id, ROOT)
        if update_catalog:
            _write_catalog(source.id)
        return metadata
    # An edit during a long render belongs to the next version, not this one.
    content = source.path.read_bytes()
    model = _build_model(source)
    assembly = _assembly(model)
    if not assembly.is_valid:
        raise ValueError("Open Cascade reports invalid assembly geometry")
    revision = str(time.time_ns())
    face_records = {feature.id: _feature_faces(feature, source.id) for feature in model.features}
    target_dir = PREVIEW_MODELS_DIR / source.id

    with tempfile.TemporaryDirectory(prefix=f"form-cad-{source.id}-", dir=ROOT) as temporary_dir:
        staged = Path(temporary_dir)
        staged_features = staged / "features"
        staged_faces = staged / "faces"
        staged_parts = staged / "parts"
        staged_features.mkdir()
        staged_faces.mkdir()
        staged_parts.mkdir()
        export_step(assembly, staged / "model.step", unit=Unit.MM)
        export_brep(assembly, staged / "model.brep")
        # OCCT reuses a shape's first triangulation, so the viewer meshes are
        # discarded before the print files are meshed at their own angle.
        angle = model.preview_angular_tolerance
        export_gltf(assembly, staged / "model.glb", unit=Unit.MM, binary=True, linear_deflection=0.04, angular_deflection=angle)
        for feature_faces in face_records.values():
            for face, metadata in feature_faces:
                export_stl(face, staged_faces / f"{metadata['id']}.stl", tolerance=0.04, angular_tolerance=angle)
        for feature in model.features:
            export_stl(feature.shape, staged_features / f"{feature.id}.stl", tolerance=0.04, angular_tolerance=angle)
        BRepTools.Clean_s(assembly.wrapped)
        printable = Compound([feature.shape for feature in model.features if feature.printable])
        export_stl(printable, staged / "model.stl", tolerance=0.04, angular_tolerance=0.12)
        for feature in model.features:
            if not feature.printable:
                continue
            print_shape = Rot(*(feature.print_rotation or (0, 0, 0))) * feature.shape
            minimum = print_shape.bounding_box().min
            print_shape = Pos(-minimum.X, -minimum.Y, -minimum.Z) * print_shape
            export_stl(print_shape, staged_parts / f"{feature.id}.stl", tolerance=0.04, angular_tolerance=0.12)

        with zipfile.ZipFile(staged / "parts.zip", "w", zipfile.ZIP_DEFLATED) as archive:
            for part_file in sorted(staged_parts.iterdir()):
                archive.write(part_file, part_file.name)
            if model.print_notes:
                archive.writestr("PRINTING.md", model.print_notes)

        metadata = _metadata(source, model, assembly, revision, face_records)
        render_views(staged, metadata)
        files = [*staged.glob("*.png"), *staged_features.iterdir(), *staged_faces.iterdir(), staged / "model.step", staged / "model.brep", staged / "model.stl", staged / "model.glb", staged / "parts.zip"]
        (staged / "manifest.json").write_text(json.dumps(metadata, separators=(",", ":")) + "\n", encoding="utf-8")
        _commit_files(source.id, staged, files)

    snapshot(VERSIONS_DIR / source.id, source.path, revision, target_dir / "iso.png", content)
    if update_catalog:
        _write_catalog(source.id)
    return metadata


def restore_model(source: ModelSource, version: str) -> dict:
    folder = VERSIONS_DIR / source.id
    saved = folder / f"{version}.py"
    if source.path.suffix != ".py" or not VERSION_ID.fullmatch(version) or not saved.is_file():
        raise ValueError(f"Model {source.id!r} has no version {version!r}. Run `uv run cad versions {source.id}`.")
    colors = source.path.with_suffix(".appearance.json")
    current = source.path.read_bytes()
    current_colors = colors.read_bytes() if colors.is_file() else None
    # Saving the current state below can prune the version being restored.
    restored = saved.read_bytes()
    saved_colors = folder / f"{version}.json"
    restored_colors = saved_colors.read_bytes() if saved_colors.is_file() else None
    # Unrendered edits and the latest colours stay recoverable after the rollback.
    snapshot(folder, source.path, str(time.time_ns()))
    try:
        temporary = source.path.with_suffix(".py.tmp")
        temporary.write_bytes(restored)
        os.replace(temporary, source.path)
        if restored_colors is None:
            colors.unlink(missing_ok=True)
        else:
            colors.write_bytes(restored_colors)
        return render_model(source)
    except BaseException:
        source.path.write_bytes(current)
        if current_colors is None:
            colors.unlink(missing_ok=True)
        else:
            colors.write_bytes(current_colors)
        raise


def _print_manifest(metadata: dict) -> None:
    if metadata.get("views"):
        print(f"Views: public/generated/models/{metadata['modelId']}/ · front.png · top.png · iso.png")
    if metadata.get("meshOnly"):
        print(f"{metadata['name']} · STL reference mesh · assumed mm")
        return
    sizes = " × ".join(f"{value:.2f}" for value in metadata["bounds"]["size"])
    print(f"{metadata['name']} · {len(metadata['features'])} features · {metadata['faceCount']} BREP faces · {metadata['solidCount']} solids")
    print(f"Bounds: {sizes} {metadata['units']} · Volume: {metadata['volume']:.2f} mm³")
    print(f"Exports: public/generated/models/{metadata['modelId']}/model.step · model.brep · model.stl · model.glb · parts.zip")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="cad", description="Generate and inspect agent-authored BREP CAD models.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("models", help="list Python model sources and rendered previews")
    validate = commands.add_parser("validate", help="build a source model and check its BREP geometry")
    validate.add_argument("model_id", nargs="?")
    render = commands.add_parser("render", help="export one model as STEP, BREP, STL, glTF and PNG views")
    render.add_argument("model_id", nargs="?")
    commands.add_parser("render-all", help="render every Python model source")
    info = commands.add_parser("info", help="show information from a rendered model")
    info.add_argument("model_id", nargs="?")
    versions = commands.add_parser("versions", help="list the saved source versions of a model, newest first")
    versions.add_argument("model_id", nargs="?")
    restore = commands.add_parser("restore", help="roll a model source back to a saved version and render it")
    restore.add_argument("model_id")
    restore.add_argument("version")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)

    try:
        sources = _discover_models()
        if args.command == "models":
            rendered = {model["id"]: model for model in _write_catalog(_active_model_id(sources))["models"]}
            for source in sources:
                entry = rendered[source.id]
                state = "rendered" if entry["rendered"] else "not rendered"
                print(f"{source.id:<24} {entry['name']} · {state}")
            return 0

        if args.command == "render-all":
            active_model = _active_model_id(sources)
            for source in sources:
                _print_manifest(render_model(source, update_catalog=False))
            _write_catalog(active_model)
            return 0

        source = _find_model(getattr(args, "model_id", None))
        if args.command == "validate" and source.path.suffix == ".stl":
            from .import_file import read_mesh
            print("STL mesh bounds (mm)", read_mesh(source.path))
            return 0
        if args.command == "validate":
            model = _build_model(source)
            compound = _assembly(model)
            if not compound.is_valid:
                raise ValueError("Open Cascade reports invalid assembly geometry")
            print(f"Valid BREP · {len(model.features)} features · {sum(len(feature.shape.solids()) for feature in model.features)} solids")
            print(f"Model: {model.name} ({source.id})")
            return 0

        if args.command == "info":
            manifest = PREVIEW_MODELS_DIR / source.id / "manifest.json"
            if not manifest.exists():
                raise FileNotFoundError(f"Model {source.id!r} has not been rendered. Run `uv run cad render {source.id}` first.")
            _print_manifest(json.loads(manifest.read_text(encoding="utf-8")))
            return 0

        if args.command == "versions":
            for version in reversed(list_versions(VERSIONS_DIR / source.id)):
                saved = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(version) / 1e9))
                print(f"{version}  {saved}")
            return 0

        if args.command == "restore":
            _print_manifest(restore_model(source, args.version))
            print(f"Restored version {args.version}. Viewer catalog refreshed.")
            return 0

        _print_manifest(render_model(source))
        print("Viewer catalog refreshed.")
        return 0
    except Exception as error:
        print(f"cad: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
