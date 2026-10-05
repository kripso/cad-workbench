from build123d import Align, BuildPart, Cylinder, Locations, Mode

from cad_cli import CADFeature, CADModel


def build_model() -> CADModel:
    """Build a six-bolt pump flange with a raised hub and separate seal ring."""
    bolt_locations = (
        (31, 0, 0),
        (15.5, 26.8468, 0),
        (-15.5, 26.8468, 0),
        (-31, 0, 0),
        (-15.5, -26.8468, 0),
        (15.5, -26.8468, 0),
    )

    with BuildPart() as flange:
        Cylinder(42, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))
        with Locations(*bolt_locations):
            Cylinder(4.2, 10, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)
        with Locations((0, 0, 10)):
            Cylinder(16, 12, align=(Align.CENTER, Align.CENTER, Align.MIN))
        with Locations((0, 0, 22)):
            Cylinder(11, 18, align=(Align.CENTER, Align.CENTER, Align.MIN))
        Cylinder(6, 40, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)

    with BuildPart() as seal:
        with Locations((0, 0, 22)):
            Cylinder(13, 2, align=(Align.CENTER, Align.CENTER, Align.MIN))
            Cylinder(10.8, 2, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)

    return CADModel(
        name="Pump flange · P-02",
        features=[
            CADFeature("Flange body", flange.part, "#718897", "six-bolt flange"),
            CADFeature("Seal ring", seal.part, "#d59658", "seal ring"),
        ],
    )
