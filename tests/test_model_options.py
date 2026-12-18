import unittest

from build123d import Box

from cad_cli import CADFeature, CADModel
from cad_cli.cli import _validate_model


class ModelOptionsTest(unittest.TestCase):
    def test_part_and_preview_options_are_checked(self):
        def model(tolerance=0.12, **options):
            return CADModel("Case", [CADFeature("Lid", Box(10, 10, 2), **options)], preview_angular_tolerance=tolerance)

        _validate_model(model(0.09, opacity=0.2, finish="cork", printable=False))
        for bad in (model(opacity=1.5), model(opacity=-0.1), model(finish="glossy"), model(0), model(1.5)):
            with self.assertRaises(ValueError):
                _validate_model(bad)


if __name__ == "__main__":
    unittest.main()
