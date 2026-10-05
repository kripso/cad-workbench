# FORM/CAD

An agent-driven CAD viewer for Python models built with build123d and Open Cascade. The browser is for inspecting models and sending selected geometry plus a change note to a CLI session.

## Docker deployment

The Compose stack lives in `../deployments/cad-workbench`. It builds the app and serves it privately over Tailscale HTTPS:

```sh
docker compose -f deployments/cad-workbench/compose.prod.yaml \
  -f deployments/cad-workbench/compose.tailscale.yaml \
  --env-file deployments/cad-workbench/.env.prod up -d --build
```

Open `https://cad-workbench.bee-justice.ts.net` from a device on the tailnet. The app container publishes no host port. The container's workspace bind mount is the project directory, so CLI model edits and rendered previews appear in the viewer.

The in-app terminal is a persistent shell inside that container. Its home directory is persistent; install the CLI agents you want there. Right-click a body or face to copy its task brief or paste it into the terminal. The task is pasted for review and is not run automatically.

## CLI modeling workflow

Each model lives in `models/<model-id>.py`. Its `build_model()` returns a `CADModel` containing named `CADFeature` BREP shapes.

```sh
uv run cad models
uv run cad validate tall-shoe-rack
uv run cad render tall-shoe-rack
```

The viewer refreshes from `public/generated/` after each render. Exports include STEP, BREP, STL, glTF, selectable body/face meshes, and a print-oriented `parts.zip`.

## Local UI development

```sh
uv sync
uv run cad render-all
npm ci
npm run dev -- --host 0.0.0.0 --port 5175
```

The local Vite preview does not include the container terminal. Use the Docker deployment for the complete workbench.
