"""Generate print files from a saved CAD revision in an isolated process."""

import json
from pathlib import Path
import sys

from build123d import Mesher, import_brep
from OCP.BRepTools import BRepTools


# Same meshing parameters as cad render for Standard, with a tighter Fine option.
SETTINGS = {"standard": (0.04, 0.12), "fine": (0.02, 0.09)}


def export_mesh(directory: Path, revision: str, quality: str, output: Path) -> None:
    if quality not in SETTINGS or output.suffix not in {".stl", ".3mf"}:
        raise ValueError("Invalid export settings")
    metadata = json.loads((directory / "manifest.json").read_text())
    if metadata["revision"] != revision:
        raise ValueError("Model changed")

    mesher = Mesher()
    if metadata.get("meshOnly"):
        if quality != "standard" or output.suffix != ".3mf":
            raise ValueError("An imported STL has one mesh resolution")
        mesher.model.QueryReader("stl").ReadFromFile(str(directory / "model.stl"))
    else:
        assembly = import_brep(directory / "model.brep")
        # Work only on this in-memory copy. Discard triangulation saved by a prior render.
        BRepTools.Clean_s(assembly.wrapped)
        linear, angular = SETTINGS[quality]
        solids = list(assembly.solids())
        if len(solids) != metadata["solidCount"]:
            raise ValueError("Incomplete CAD assembly")
        # A part marked as not printable, such as a purchased one, has no name here.
        names = [
            None if not feature.get("printable", True)
            else feature["name"] if feature["solidCount"] == 1 else f"{feature['name']} {number + 1}"
            for feature in metadata["features"]
            for number in range(feature["solidCount"])
        ]
        for solid, name in zip(solids, names, strict=True):
            if name is None:
                continue
            solid.label = name
            mesher.add_shape(solid, linear_deflection=linear, angular_deflection=angular)
        if len(mesher.meshes) != len(names) - names.count(None):
            raise ValueError("Missing solid in print mesh")
    if not mesher.mesh_count:
        raise ValueError("Empty print mesh")
    mesher.write(output)


if __name__ == "__main__":
    export_mesh(Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]))
