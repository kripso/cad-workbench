# Agent instructions

This project is driven by any CLI coding agent. The browser is a viewer; model sources live in `models/<model-id>.py` and use build123d on the Open Cascade Technology (OCCT) kernel.

## Workflow

1. Run `uv run cad models` and inspect the chosen model source plus its preview.
2. Edit `models/<model-id>.py`; its `build_model()` function must return a `cad_cli.CADModel` with named `CADFeature` objects. Add a new model by creating another Python file in `models/` with a lowercase hyphenated filename.
3. Use build123d for all exact geometry and boolean operations. Keep feature shapes valid and use millimetres.
4. Run `uv run cad validate <model-id>` to check the BREP geometry.
5. Run `uv run cad render <model-id>` to regenerate STEP, native BREP, STL, glTF, per-face meshes, and the viewer manifest. Run `uv run cad render-all` after adding a new model.
6. Each render that changes `models/<model-id>.py` saves a copy in `versions/<model-id>/`. Run `uv run cad versions <model-id>` to list them and `uv run cad restore <model-id> <version-id>` to roll back and re-render. Leave the `versions/` folder to the CLI.
7. The browser picker switches among rendered models. Body/Face mode chooses whether viewport clicks select an entire feature or one BREP face. Free orbit includes the underside; standard camera views are available from the viewport toolbar.
8. Right-click a selected body or face to copy a task brief or paste it into the embedded terminal. The terminal runs inside the Docker container in `/workspace`; the user installs and signs in to whichever CLI agents they want there. Pasted tasks are not executed automatically.

The `tall-shoe-rack` example is a single angled, stackable module. Keep its model as one module; users stack identical copies vertically. The source parameters are at the top of `models/tall-shoe-rack.py`.

## iOS Home Screen display

- Use `viewport-fit=cover`, `apple-mobile-web-app-status-bar-style=default`, solid inline `<html>`/`<body>` backgrounds, a fixed top anchor with height `max(env(safe-area-inset-top), 2px)`, and an opaque header inset below the safe area. Never use `black-translucent`.
- Provide a standalone web manifest and Home Screen icons. Verify by launching the installed Home Screen app, not a Safari tab; after changing PWA metadata, remove and re-add the icon because iOS saves Web Clip settings.

## Model API

- Import `CADFeature` and `CADModel` from `cad_cli`.
- Each `CADFeature` has `name`, `shape`, `color`, and `kind` fields. Names must be unique because they produce stable IDs and preview filenames. Optional `print_rotation` is an XYZ rotation in degrees applied to its STL in `parts.zip`; assembled previews retain their original placement.
- `CADModel` has `name`, `features`, and `units`; this starter currently supports millimetres. Optional `print_notes` is included as `PRINTING.md` in the parts ZIP.
- Exported STEP/BREP geometry is the source of truth for downstream CAD. STL and glTF files are display/mesh outputs.
- Keep each model’s geometry in its own Python source file. Avoid adding hand-built mesh approximations or a provider-specific LLM integration to the viewer.
