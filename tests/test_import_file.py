from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from build123d import Box, export_step, export_stl
import numpy as np
from PIL import Image

from cad_cli import cli
from cad_cli.import_file import publish
from cad_cli.views import _scan


class ImportTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.inputs = self.root / "imports"
        self.inputs.mkdir()
        self.models = self.root / "models"
        self.models.mkdir()
        generated = self.root / "public/generated"
        self.previews = generated / "models"
        self.catalog = generated / "catalog.json"
        self.enterContext(patch.multiple(cli, ROOT=self.root, MODELS_DIR=self.models,
                                        GENERATED_DIR=generated, PREVIEW_MODELS_DIR=self.previews,
                                        CATALOG_FILE=self.catalog))

    def manifest(self, key):
        self.assertEqual(json.loads(self.catalog.read_text())["activeModelId"], key)
        metadata = json.loads((self.previews / key / "manifest.json").read_text())
        self.assertEqual(set(metadata["views"]), {"front", "top", "iso"})
        for name, view in metadata["views"].items():
            png = self.previews / key / f"{name}.png"
            self.assertEqual(view["url"], f"/generated/models/{key}/{name}.png")
            self.assertEqual(sha256(png.read_bytes()).hexdigest(), view["sha256"])
            with Image.open(png) as image:
                self.assertEqual(image.format, "PNG")
                self.assertEqual(max(image.size), 768)
                self.assertNotEqual(image.getpixel((0, 0)), image.getpixel((image.width // 2, image.height // 2)))
                if name == "front":  # Box(2, 3, 5) projects to 2 x 5
                    self.assertLess(image.width / image.height, 0.5)
                if name == "top":  # 2 x 3
                    self.assertGreater(image.width / image.height, 0.6)
        return metadata

    def test_depth_across_multiple_scan_batches(self):
        # The nearest triangle is in the second batch, which has just one entry.
        triangles = np.tile([[1., 1., 0.], [7., 1., 0.], [1., 7., 0.]], (513, 1, 1))
        triangles[-1, :, 2] = 4
        depth, owner = _scan(triangles, 8, 8)
        self.assertEqual(depth[2, 2], 4)
        self.assertEqual(owner[2, 2], 512)
        self.assertEqual(owner[7, 7], -1)

    def test_solid_round_trip(self):
        original = self.inputs / "sample-a.step"
        export_step(Box(2, 3, 5), original)
        before = original.read_bytes()
        publish("sample-a", "step")
        manifest = self.manifest("sample-a")
        self.assertEqual(manifest["faceCount"], 6)
        self.assertTrue((self.models / "sample-a.py").exists())
        self.assertEqual(original.read_bytes(), before)

    def test_mesh_then_rebuilt_model(self):
        original = self.inputs / "sample-b.stl"
        export_stl(Box(2, 3, 5), original)
        publish("sample-b", "stl")
        manifest = self.manifest("sample-b")
        self.assertTrue(manifest["meshOnly"])
        self.assertEqual(manifest["bounds"]["size"], [2, 3, 5])
        self.assertEqual(cli._find_model("sample-b").path, original)
        source = self.models / "sample-b.py"
        source.touch()
        self.assertEqual(cli._discover_models(), [cli.ModelSource("sample-b", source)])

    def test_bad_mesh_does_not_publish(self):
        (self.inputs / "broken-test.stl").write_bytes(b"not an STL")
        with self.assertRaises(ValueError):
            publish("broken-test", "stl")
        self.assertFalse(self.catalog.exists())
