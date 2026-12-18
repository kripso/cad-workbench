from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest import mock
import zipfile

from build123d import Box

from cad_cli import CADFeature, CADModel
from cad_cli import cli
from cad_cli.cli import _validate_model


class ModelOptionsTest(unittest.TestCase):
    def test_part_and_preview_options_are_checked(self):
        def model(tolerance=0.12, **options):
            return CADModel("Case", [CADFeature("Lid", Box(10, 10, 2), **options)], preview_angular_tolerance=tolerance)

        _validate_model(model(0.09, opacity=0.2, finish="cork"))
        for bad in (model(opacity=1.5), model(opacity=0), model(finish="glossy"), model(printable=False), model(0), model(1.5)):
            with self.assertRaises(ValueError):
                _validate_model(bad)

    def test_preview_angle_leaves_print_files_alone(self):
        def triangles(file):
            return struct.unpack_from("<I", file.read_bytes(), 80)[0]

        counts = []
        for angle in (0.6, 0.12):
            with TemporaryDirectory() as temp:
                root = Path(temp)
                source = cli.ModelSource("pin", root / "models" / "pin.py")
                source.path.parent.mkdir()
                source.path.write_text(
                    "from build123d import Cylinder, Pos, Sphere\nfrom cad_cli import CADFeature, CADModel\n"
                    f"def build_model():\n    return CADModel('Pin', [CADFeature('Pin', Cylinder(10, 20)), CADFeature('Bought ball', Pos(40, 0, 0) * Sphere(8), printable=False)], preview_angular_tolerance={angle})\n")
                with mock.patch.multiple(cli, ROOT=root, PREVIEW_MODELS_DIR=root / "out", VERSIONS_DIR=root / "versions"):
                    cli.render_model(source, update_catalog=False)
                with zipfile.ZipFile(root / "out/pin/parts.zip") as parts:
                    parts.extract("pin.stl", root)
                counts.append((triangles(root / "out/pin/features/pin.stl"), triangles(root / "out/pin/model.stl"), triangles(root / "pin.stl")))
        (coarse, coarse_model, coarse_part), (preview, model, part) = counts
        self.assertLess(coarse, preview)
        self.assertEqual((coarse_model, coarse_part), (model, part))
        self.assertEqual(model, part)


if __name__ == "__main__":
    unittest.main()
