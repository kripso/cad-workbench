from build123d import Align, Box, BuildPart, Cylinder, Locations, Mode

from cad_cli import CADFeature, CADModel


def build_model() -> CADModel:
    """Build a bracket body and a separate pivot bushing with OCCT BREP solids."""
    with BuildPart() as frame:
        Box(84, 56, 8, align=(Align.CENTER, Align.CENTER, Align.MIN))

        with Locations((-30, 18, 0), (30, 18, 0)):
            Cylinder(4.2, 8, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)

        with Locations((-37, 0, 31)):
            Box(10, 42, 46)

        with Locations((-8, 13, 52)):
            Box(60, 30, 8)

    with BuildPart() as pivot:
        with Locations((13, 27, 52)):
            Cylinder(10, 18, rotation=(90, 0, 0))
            Cylinder(4.3, 20, rotation=(90, 0, 0), mode=Mode.SUBTRACT)

    return CADModel(
        name="Linkage bracket · M-04",
        features=[
            CADFeature("Bracket frame", frame.part, "#7890a0", "machined body"),
            CADFeature("Pivot bushing", pivot.part, "#d59658", "bushing"),
        ],
    )
