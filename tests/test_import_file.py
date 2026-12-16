import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from build123d import Box, export_step, export_stl

from cad_cli import cli
from cad_cli.import_file import publish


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
        return json.loads((self.previews / key / "manifest.json").read_text())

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
