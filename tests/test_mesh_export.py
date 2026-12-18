import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest

from build123d import Compound, Cylinder, Mesher, Pos, export_brep, export_stl

from cad_cli.mesh_export import export_mesh


class MeshExportTest(unittest.TestCase):
    def test_print_files_use_saved_solids_independently_of_preview(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            model = Compound(children=[Cylinder(8, 10), Pos(30, 0, 0) * Cylinder(6, 8)])
            export_brep(model, folder / "model.brep")
            export_stl(model, folder / "model.stl")
            original = {file: file.read_bytes() for file in folder.iterdir()}
            metadata = {
                "revision": "12",
                "solidCount": 2,
                "features": [{"name": "Pin", "solidCount": 2}],
            }
            (folder / "manifest.json").write_text(json.dumps(metadata))
            counts = []
            for quality in ("standard", "fine"):
                output = folder / f"{quality}.3mf"
                export_mesh(folder, "12", quality, output)
                result = Mesher()
                result.model.QueryReader("3mf").ReadFromFile(str(output))
                self.assertEqual(result.mesh_count, 2)
                self.assertEqual(result.model.GetBuildItems().Count(), 2)
                meshes = result.model.GetMeshObjects()
                count = 0
                while meshes.MoveNext():
                    part = meshes.GetCurrentMeshObject()
                    self.assertTrue(part.IsManifoldAndOriented())
                    count += part.GetTriangleCount()
                counts.append(count)
            self.assertGreater(counts[1], counts[0])
            stl = folder / "fine.stl"
            export_mesh(folder, "12", "fine", stl)
            self.assertEqual(struct.unpack_from("<I", stl.read_bytes(), 80)[0], counts[1])
            with self.assertRaises(ValueError):
                export_mesh(folder, "11", "fine", stl)
            for file, data in original.items():
                self.assertEqual(file.read_bytes(), data)

    def test_print_files_leave_out_parts_marked_not_printable(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            export_brep(Compound(children=[Cylinder(8, 10), Pos(30, 0, 0) * Cylinder(6, 8)]), folder / "model.brep")
            features = [{"name": "Body", "solidCount": 1}, {"name": "Bought hinge", "solidCount": 1, "printable": False}]
            (folder / "manifest.json").write_text(json.dumps({"revision": "1", "solidCount": 2, "features": features}))
            output = folder / "parts.3mf"
            export_mesh(folder, "1", "standard", output)
            result = Mesher()
            result.model.QueryReader("3mf").ReadFromFile(str(output))
            self.assertEqual(result.mesh_count, 1)
            features[0]["printable"] = False
            (folder / "manifest.json").write_text(json.dumps({"revision": "1", "solidCount": 2, "features": features}))
            with self.assertRaises(ValueError):
                export_mesh(folder, "1", "standard", output)

    def test_mesh_only_import_keeps_original_resolution(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            export_stl(Cylinder(5, 6), folder / "model.stl")
            (folder / "manifest.json").write_text(json.dumps({"meshOnly": True, "revision": "1"}))
            output = folder / "mesh.3mf"
            export_mesh(folder, "1", "standard", output)
            self.assertGreater(output.stat().st_size, 0)
            with self.assertRaises(ValueError):
                export_mesh(folder, "1", "fine", output)
