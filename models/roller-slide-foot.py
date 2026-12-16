"""Inward-facing foot for a bottom-mounted Walteco 550 mm runner."""

from build123d import Align, Axis, Box, Cone, Cylinder, Plane, Polygon, Pos, extrude, fillet

from cad_cli import CADFeature, CADModel

LENGTH, DEPTH, HEIGHT = 54, 32, 37
BASE, WALL = 5, 8
NUT_FLATS, NUT_DEPTH = 7.4, 3.6  # clearance for a standard M4 hex nut
BORE = 4.5
HEAD = 9  # 90 degree countersink


SCREW_WALL = 6
BOSS_DEPTH, BOSS_RADIUS = 18, 7
PILOT_DIAMETER, PILOT_DEPTH = 4, 16
RAIL_HOLE_HEIGHT = 25  # trial centre above wood, measure with runner shimmed


def bracket(wall, bore, head):
    # The rail sits against Y=0, above the foot on the negative Y side.
    # Keep the inside corner clear for the full travel of the runner.
    corner = (Align.CENTER, Align.MIN, Align.MIN)
    foot = Pos(0, -DEPTH, 0) * Box(LENGTH, DEPTH, BASE, align=corner)
    foot += Box(LENGTH, wall, HEIGHT, align=corner)

    # Inboard of the 12.5 mm runner so a driver can reach with drawer removed.
    for x in (-14, 14):
        foot -= Pos(x, -22, BASE / 2) * Cylinder(bore / 2, BASE + 2)
        depth = (head - bore) / 2
        foot -= Pos(x, -22, BASE - depth / 2) * Cone(bore / 2, head / 2, depth)

    toe = [e for e in foot.edges().filter_by(Axis.Z) if e.center().Y < -DEPTH + 0.1]
    return fillet(toe, radius=9)


def round_profile(body, back):
    # Curve the shoulders over the fastener while keeping the rail face flat.
    outline = Plane.XZ * Polygon(
        (-LENGTH / 2, 0), (LENGTH / 2, 0), (LENGTH / 2, BASE),
        (11, HEIGHT), (-11, HEIGHT), (-LENGTH / 2, BASE), align=None,
    )
    envelope = extrude(outline, amount=DEPTH + 1, both=True)
    crown = [e for e in envelope.edges().filter_by(Axis.Y) if e.center().Z > HEIGHT - 0.1]
    body &= fillet(crown, radius=13)
    # Ease the perimeter without rounding the underside or screw seats.
    rim = [e for e in body.edges() if e.center().Z > HEIGHT - 0.1
           and abs(e.center().Y - back) < 0.01]
    body = fillet(rim, radius=1.5)
    toe_rim = [e for e in body.edges() if abs(e.center().Z - BASE) < 0.01
               and e.center().Y < -DEPTH + 0.1]
    body = fillet(toe_rim, radius=1.5)
    return body


def build_model() -> CADModel:
    foot = round_profile(bracket(WALL, BORE, HEAD), WALL)
    foot -= Pos(0, WALL / 2, RAIL_HOLE_HEIGHT) * Cylinder(
        BORE / 2, WALL + 2, rotation=(90, 0, 0)
    )
    # Flat roof for printing. Plane.XZ extrudes inward from the outside face.
    r = NUT_FLATS / 3**0.5
    h = NUT_FLATS / 2
    pocket = Plane.XZ * Polygon(
        (r, 0), (r / 2, h), (-r / 2, h), (-r, 0), (-r / 2, -h), (r / 2, -h)
    )
    foot -= Pos(0, WALL, RAIL_HOLE_HEIGHT) * extrude(pocket, amount=NUT_DEPTH)

    # Sweep the back of the web into a narrow screw spine.
    screw_foot = bracket(SCREW_WALL, 5.5, 11)
    screw_foot += Box(2 * BOSS_RADIUS, BOSS_DEPTH, HEIGHT,
                      align=(Align.CENTER, Align.MIN, Align.MIN))
    for y, radius in ((BOSS_DEPTH, 6), (SCREW_WALL, 8)):
        corners = [e for e in screw_foot.edges().filter_by(Axis.Z)
                   if abs(e.center().Y - y) < 0.01 and abs(e.center().X) < 8]
        screw_foot = fillet(corners, radius=radius)

    screw_foot = round_profile(screw_foot, BOSS_DEPTH)
    # Start outside the runner face and leave 2 mm of material at the back.
    screw_foot -= Pos(0, (PILOT_DEPTH - 1) / 2, RAIL_HOLE_HEIGHT) * Cylinder(
        PILOT_DIAMETER / 2, PILOT_DEPTH + 1, rotation=(90, 0, 0)
    )

    return CADModel(
        name="Walteco 550 · under-drawer mount",
        features=[
            CADFeature("Inboard foot", foot, "#547b91", "Fixed M4 bracket"),
            CADFeature("5x16 screw foot", Pos(LENGTH + 10, 0, 0) * screw_foot,
                       "#d58b48", "Direct screw bracket"),
        ],
        print_notes="""Choose ONE variant. Print one PETG foot flat for a trial fit, then five more.
Use three per fixed rail at available front, middle and rear holes.
Rotate the opposite set 180 degrees about vertical. Both feet point inward.

5x16 screw foot (orange)
Use two 5 x 16 mm countersunk screws into wood per foot. Check board thickness
for about 11 mm penetration. The base assumes 90 degree heads up to 11 mm.
With the rail shimmed 1 mm above the foot, measure from wood to hole centre.
Set RAIL_HOLE_HEIGHT before printing if different from 25 mm. Check the
5 mm screw passes through the metal and the head clears the moving runner.
Drive one screw through the rail into the 4 mm pilot by hand. Test thread
grip on one print and stop if the plastic splits or strips. No nut required.

Inboard foot (blue)
Use two 4 mm countersunk wood screws per foot, sized for the board thickness.
Check that a low-profile M4 bolt fits the rail and clears the roller.
Seat a standard M4 hex nut (7 mm across flats, 3.2 mm thick) in the rear
pocket without a washer. Check fit on one print and verify the bolt engages
the full nut. The fixed bolt centre is 25 mm above the wood.

Both variants
Keep the entire runner above the 5 mm foot. Start with a 1 mm
shim on the foot, tighten, remove the shim and check full travel under load.
Check drawer removal and screw head clearance before drilling the wood.
Check both rails are level and parallel. Test gradually with light loads.
The printed mounts have no verified load rating.
""",
    )
