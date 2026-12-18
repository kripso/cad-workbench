from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from build123d import Shape


SurfaceFinish = Literal["smooth", "pebbled", "cork"]


@dataclass(frozen=True)
class CADFeature:
    """A named BREP feature included in the exported model."""

    name: str
    shape: Shape
    color: str = "#7890a0"
    kind: str = "solid"
    print_rotation: tuple[float, float, float] | None = None
    opacity: float = 1.0
    finish: SurfaceFinish = "smooth"
    printable: bool = True

    @property
    def id(self) -> str:
        return re.sub(r"[^a-z0-9]+", "-", self.name.lower()).strip("-")


@dataclass(frozen=True)
class CADModel:
    """Model contract consumed by the CAD CLI."""

    name: str
    features: tuple[CADFeature, ...] | list[CADFeature]
    units: str = "mm"
    print_notes: str = ""
    preview_angular_tolerance: float = 0.12
