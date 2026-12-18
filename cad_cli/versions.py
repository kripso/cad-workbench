"""Keep earlier copies of a model source so an edit can be rolled back."""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

KEEP = 50
# IDs are nanosecond timestamps, so names sort chronologically.
VERSION_ID = re.compile(r"\d{19}")


def list_versions(folder: Path) -> list[str]:
    """Version IDs in `folder`, oldest first."""
    if not folder.is_dir():
        return []
    return sorted(path.stem for path in folder.glob("*.py") if VERSION_ID.fullmatch(path.stem))


def copy_colors(origin: Path, destination: Path) -> None:
    """Make `destination` match `origin`, including when there are no colours."""
    if origin.is_file():
        shutil.copyfile(origin, destination)
    else:
        destination.unlink(missing_ok=True)


def _read(path: Path) -> bytes | None:
    return path.read_bytes() if path.is_file() else None


def snapshot(folder: Path, source: Path, version: str, thumbnail: Path | None = None,
             content: bytes | None = None) -> bool:
    """Save `source` and its colours as `version` unless the newest version already matches them.

    `content` is the source that was rendered, when it was read before a long render.
    """
    if content is None:
        content = source.read_bytes()
    colors = source.with_suffix(".appearance.json")
    versions = list_versions(folder)
    # The viewer records its colour changes on the current version. Different
    # colours here come from a rollback or a hand edit and deserve their own version.
    if (versions and (folder / f"{versions[-1]}.py").read_bytes() == content
            and _read(folder / f"{versions[-1]}.json") == _read(colors)):
        # A version saved before a request gets its picture once it is rendered.
        picture = folder / f"{versions[-1]}.png"
        if thumbnail and thumbnail.is_file() and not picture.exists():
            shutil.copyfile(thumbnail, picture)
        return False
    folder.mkdir(parents=True, exist_ok=True)
    copy_colors(colors, folder / f"{version}.json")
    if thumbnail and thumbnail.is_file():
        shutil.copyfile(thumbnail, folder / f"{version}.png")
    # The source goes last: a version is listed only once it is complete.
    temporary = folder / f"{version}.tmp"
    temporary.write_bytes(content)
    os.replace(temporary, folder / f"{version}.py")
    for expired in list_versions(folder)[:-KEEP]:
        for suffix in (".py", ".png", ".json"):
            (folder / f"{expired}{suffix}").unlink(missing_ok=True)
    return True
