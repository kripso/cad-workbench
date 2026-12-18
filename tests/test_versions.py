from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

from cad_cli import cli, versions


class VersionsTest(unittest.TestCase):
    def test_snapshots_changed_source_once_and_prunes_oldest(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp) / "versions"
            source = Path(temp) / "model.py"
            thumbnail = Path(temp) / "iso.png"
            thumbnail.write_bytes(b"png")
            colors = Path(temp) / "model.appearance.json"
            source.write_text("a")
            self.assertTrue(versions.snapshot(folder, source, f"{1:019d}", thumbnail))
            self.assertFalse(versions.snapshot(folder, source, f"{2:019d}", thumbnail))
            source.write_text("b")
            self.assertTrue(versions.snapshot(folder, source, f"{3:019d}"))
            self.assertFalse(versions.snapshot(folder, source, f"{5:019d}", thumbnail))
            (folder / f"{3:019d}.png").unlink()
            self.assertEqual(versions.list_versions(folder), [f"{1:019d}", f"{3:019d}"])
            self.assertEqual(sorted(path.name for path in folder.iterdir()),
                             [f"{1:019d}.png", f"{1:019d}.py", f"{3:019d}.py"])
            with mock.patch.object(versions, "KEEP", 1):
                source.write_text("c")
                versions.snapshot(folder, source, f"{4:019d}")
            self.assertEqual([path.name for path in folder.iterdir()], [f"{4:019d}.py"])

    def test_restore_keeps_unrendered_edits_and_reverts_a_failed_render(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = cli.ModelSource("part", root / "part.py")
            folder = root / "versions" / "part"
            colors = root / "part.appearance.json"
            source.path.write_text("old")
            colors.write_text("red")
            versions.snapshot(folder, source.path, f"{1:019d}")
            source.path.write_text("unrendered")
            colors.write_text("blue")
            rendered = []

            def render(model):
                rendered.append(model.path.read_text())
                versions.snapshot(folder, model.path, str(len(rendered) + 1).rjust(19, "9"))
                return {}

            with mock.patch.object(cli, "VERSIONS_DIR", root / "versions"):
                with mock.patch.object(cli, "render_model", render):
                    cli.restore_model(source, f"{1:019d}")
                self.assertEqual(rendered, ["old"])
                self.assertEqual(source.path.read_text(), "old")
                self.assertEqual(colors.read_text(), "red")
                saved = versions.list_versions(folder)
                self.assertEqual([(folder / f"{item}.py").read_text() for item in saved], ["old", "unrendered", "old"])
                self.assertEqual((folder / f"{saved[1]}.json").read_text(), "blue")

                # Same source, different colours: both colour states stay in history.
                colors.write_text("green")
                versions.copy_colors(colors, folder / f"{saved[-1]}.json")
                with mock.patch.object(cli, "render_model", render):
                    cli.restore_model(source, saved[0])
                self.assertEqual(colors.read_text(), "red")
                saved = versions.list_versions(folder)
                self.assertEqual([(folder / f"{item}.json").read_text() for item in saved], ["red", "blue", "green", "red"])

                with mock.patch.object(cli, "render_model", side_effect=ValueError("invalid")):
                    with self.assertRaises(ValueError):
                        cli.restore_model(source, saved[1])
                self.assertEqual(source.path.read_text(), "old")
                self.assertEqual(colors.read_text(), "red")
                with self.assertRaises(ValueError):
                    cli.restore_model(source, "../part")


if __name__ == "__main__":
    unittest.main()
