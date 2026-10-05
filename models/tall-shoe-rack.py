"""Four flat PETG prints: two one-piece sides and two captured tray grids."""

from math import radians, tan

from build123d import Align, Box, Cylinder, Plane, Polygon, Pos, Rot, extrude, fillet

from cad_cli import CADFeature, CADModel


WIDTH = 250
DEPTH = 240
STACK_PITCH = 240
SHELF_ANGLE = 45
BORDER = 10
SIDE_THICKNESS = 10
GUIDE_THICKNESS = 14
CORNER_THICKNESS = SIDE_THICKNESS
CORNER_STARTS = (0, DEPTH - 18)
TRAY_X = 9.7
TRAY_WIDTH = WIDTH - 2 * TRAY_X
TRAY_START = 14
TRAY_LENGTH = 320
TILE_LENGTH = TRAY_LENGTH / 2 - 0.2
RIB_HEIGHT = 8
EDGE_HEIGHT = 10
EDGE_WIDTH = 12
SPINE_WIDTH = 6
RIB_WIDTH = 8
TRAY_DETENTS = (74, 234)
RAIL_KEY_DEPTH = 4.3


def box(x, y, z, sx, sy, sz):
    return Pos(x, y, z) * Box(sx, sy, sz, align=(Align.MIN, Align.MIN, Align.MIN))


def shelf_basis(x=0, station=0):
    return Pos(x, 10, -4) * Rot(SHELF_ANGLE, 0, 0) * Pos(0, station, 0)


def tray_channel():
    profile = Plane.XZ * Polygon(
        (9.7, RAIL_KEY_DEPTH - 0.1), (9.7, 7.2),
        (14.2, 7.2), (14.2, -0.3), align=None,
    )
    return shelf_basis(0, -40) * extrude(profile, amount=TRAY_LENGTH + 80, dir=(0, 1, 0))


def make_side_frame():
    outer = box(0, 0, 0, SIDE_THICKNESS, DEPTH, STACK_PITCH)
    opening = box(-1, BORDER, BORDER, SIDE_THICKNESS + 2,
                  DEPTH - 2 * BORDER, STACK_PITCH - 2 * BORDER)
    opening_through_edges = [edge for edge in opening.edges()
                             if abs(edge.length - (SIDE_THICKNESS + 2)) < 1e-6]
    opening = fillet(opening_through_edges, radius=3)
    side = outer - opening
    # This brace also carries the continuous, captured tray guide.
    low_z = -4 - 10 * tan(radians(SHELF_ANGLE))
    high_z = -4 + (DEPTH - 10) * tan(radians(SHELF_ANGLE))
    diagonal = extrude(Plane.YZ * Polygon(
        (0, low_z - 3), (DEPTH, high_z - 3),
        (DEPTH, high_z + 17), (0, low_z + 17), align=None,
    ), amount=GUIDE_THICKNESS, dir=(1, 0, 0))
    side += diagonal & box(0, 0, 0, GUIDE_THICKNESS, DEPTH, STACK_PITCH)

    for y in CORNER_STARTS:
        # Keep all four stacking corners flush with the perimeter frame.
        side += box(0, y, 0, CORNER_THICKNESS, 18, 12)
        # Repeat the same paired cantilever and receiving ledge at every corner.
        at_front = y == 0
        for gap_y in (y + 2, y + 6):
            if not at_front:
                gap_y = y + 18 - (gap_y - y + 2)
            side -= box(-0.1, gap_y, STACK_PITCH - 20, 7.2, 2, 25)
            side -= Pos(-0.1, gap_y + 1, STACK_PITCH - 20) * Rot(0, 90, 0) * Cylinder(
                1, 7.2, align=(Align.CENTER, Align.CENTER, Align.MIN),
            )
        root_gap_y = y + 3.7 if at_front else y + 18 - (3.7 + 2.6)
        tongue_y = y + 4 if at_front else y + 18 - (4 + 2)
        side -= box(6, root_gap_y, STACK_PITCH - 20, 1.1, 2.6, 25)
        side += box(0, tongue_y, STACK_PITCH - 22, 6, 2, 26)
        hook_y = lambda offset: y + offset if at_front else y + 18 - offset
        hook = extrude(Plane.YZ * Polygon(
            (hook_y(5.8), STACK_PITCH + 2), (hook_y(7.4), STACK_PITCH + 2),
            (hook_y(6), STACK_PITCH + 4), (hook_y(5.8), STACK_PITCH + 4), align=None,
        ), amount=6, dir=(1, 0, 0))
        side += hook
        receiver_y = y + 2.6 if at_front else y + 18 - (2.6 + 3.7)
        ledge_y = y + 6.3 if at_front else y + 18 - (6.3 + 1.9)
        side -= box(-0.1, receiver_y, -0.1, 6.4, 3.7, 4.4)
        side -= box(-0.1, ledge_y, 1.8, 6.4, 1.9, 2.5)

    # Corner snap geometry is outside the guide's 9.7 mm outer boundary.
    side -= tray_channel()
    for station, front in zip(TRAY_DETENTS, (True, False)):
        flex_y = station - 16 if front else station - 1.2
        side -= shelf_basis() * box(9.7, flex_y, -0.3,
                                   GUIDE_THICKNESS - 9.7 + 0.5, 17.2,
                                   EDGE_HEIGHT + 0.6)
        y0 = station - 4.3 if front else station - 0.3
        side -= shelf_basis() * box(-1, y0, -0.3, 11.3, 4.6, EDGE_HEIGHT + 0.6)
    return side


def make_tray(front):
    start = TRAY_START if front else TRAY_START + TRAY_LENGTH / 2 + 0.2
    length = TILE_LENGTH
    tray = box(0, 0, 0, TRAY_WIDTH, length, RIB_HEIGHT)
    for x in (0, TRAY_WIDTH - EDGE_WIDTH):
        tray += box(x, 0, 0, EDGE_WIDTH, length, EDGE_HEIGHT)
    tray += box((TRAY_WIDTH - SPINE_WIDTH) / 2, 0, 0,
                SPINE_WIDTH, length, EDGE_HEIGHT)

    opening = (length - 5 * RIB_WIDTH) / 4
    for index in range(4):
        y0 = RIB_WIDTH + index * (opening + RIB_WIDTH)
        for x0, x1 in ((EDGE_WIDTH, (TRAY_WIDTH - SPINE_WIDTH) / 2),
                       ((TRAY_WIDTH + SPINE_WIDTH) / 2, TRAY_WIDTH - EDGE_WIDTH)):
            tray -= box(x0, y0, -1, x1 - x0, opening, RIB_HEIGHT + 2)

    # The 45-degree underside grows from the tray plate into the key each layer,
    # so the retaining shoulder has no floating bottom face.
    bottom_profile = Plane.XZ * Polygon(
        (0, -1), (RAIL_KEY_DEPTH + 1, -1), (0, RAIL_KEY_DEPTH), align=None,
    )
    bottom_notch = extrude(bottom_profile, amount=length, dir=(0, 1, 0))
    top_notch = box(0, 0, 7.2, RAIL_KEY_DEPTH, length, 3.8)
    notches = bottom_notch + top_notch
    tray -= notches + Pos(TRAY_WIDTH, 0, 0) * notches.mirror(Plane.YZ)

    station = TRAY_DETENTS[0 if front else 1] - start
    if front:
        relief = box(2, station - 16, -1, 2.5, 17.2, EDGE_HEIGHT + 2)
        relief += box(-1, station, -1, 5.5, 1.2, EDGE_HEIGHT + 2)
        points = ((0.2, station - 4), (-0.3, station - 4),
                  (0, station), (0.2, station))
    else:
        relief = box(2, station - 1.2, -1, 2.5, 17.2, EDGE_HEIGHT + 2)
        relief += box(-1, station - 1.2, -1, 5.5, 1.2, EDGE_HEIGHT + 2)
        points = ((0.2, station), (0, station),
                  (-0.3, station + 4), (0.2, station + 4))
    catch = extrude(Polygon(*points, align=None),
                    amount=EDGE_HEIGHT, dir=(0, 0, 1))
    tray -= relief + Pos(TRAY_WIDTH, 0, 0) * relief.mirror(Plane.YZ)
    tray += catch + Pos(TRAY_WIDTH, 0, 0) * catch.mirror(Plane.YZ)
    if front:
        tray += box(EDGE_WIDTH, 0, RIB_HEIGHT - 0.2,
                    TRAY_WIDTH - 2 * EDGE_WIDTH, 5, 16.2)
    return shelf_basis(TRAY_X, start) * tray


def build_model():
    left = make_side_frame()
    right = Pos(WIDTH, 0, 0) * make_side_frame().mirror(Plane.YZ)
    return CADModel(
        name="Flat-print snap shoe-rack module · 45° · S-04",
        features=[
            CADFeature("Left side frame", left, "#72898e", "side frame", print_rotation=(0, -90, 0)),
            CADFeature("Right side frame", right, "#72898e", "side frame", print_rotation=(0, 90, 0)),
            CADFeature("Toe tray grid", make_tray(True), "#d59658", "tray", print_rotation=(-SHELF_ANGLE, 0, 0)),
            CADFeature("Heel tray grid", make_tray(False), "#c4a078", "tray", print_rotation=(-SHELF_ANGLE, 0, 0)),
        ],
        print_notes=PRINT_NOTES,
    )


PRINT_NOTES = """# Four flat-print snap shoe-rack parts

Two complete side frames and two flat tray grids. PETG, 45-degree shelf,
250 x 240 mm frame footprint and 240 mm stack pitch. The 320 mm support grid
allows the heel of a longer shoe to overhang. It is an open rack, not a shoe box.

## Printing

The Parts ZIP contains four individually oriented STLs. Print each on its own
plate: frames flat on their outer faces and trays flat on their undersides. Side frames fit approximately 245 x 240 x 14 mm. Tray grids fit
approximately 231 x 160 x 24 mm. These leave space on a 256 mm bed.
There are no tall printed tray columns or large transverse rib bridges.
Keep clearance slots clear. The tray keys have supported 45-degree undersides.
The matching side-frame slots have a 4.5 mm bridge and a 45-degree lead-in;
snap receiver ledges bridge short spans. The rib lines run in the
printing plane for strength. No filament rivets, heat-staking or loose clips.

## Assembly

1. Lay the left frame on its outer face. Slide the toe grid into its guide
   from the low end. Slide the right frame along the opposite toe-grid edge
   from the high end until its detent engages. Seat both frame faces against
   the raised grid shoulders; these establish repeatable frame spacing.
2. Slide the heel grid from the high end through both frame guides until both
   detents engage. Each grid is retained on both sides, preventing either frame
   sliding independently. All joints are integral.
3. Lower another module onto the flat perimeter posts. All four paired snaps
   engage their receiving ledges and resist lifting.
4. To unstack, press the four hook faces toward their relief slots and
   lift. To remove a grid, press its two detents through the frame windows and
   slide it out. There is no separate side-frame seam to assemble.

## Fit

Tray guides have clearance around their captured profiles. The detents move
about 0.3 mm during insertion, with open guide reliefs allowing 0.5 mm travel.
Corner tongues have rounded roots, 2 mm thickness,
24 mm free length and about 1.1 mm insertion movement. Every corner uses the
same paired tongue and open relief. A 1.1 mm backing gap
keeps the bridge behind a tongue from bonding it to the rigid corner wall. The
four locks and receiving ledges are integrated into the continuous frame rails,
outside the tray guide.
Check a PETG corner-fit sample before committing to full frames. CAD checks
cover fit and engagement; physical load capacity and fatigue are not rated.
"""
