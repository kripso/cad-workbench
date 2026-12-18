FROM node:24-bookworm-slim AS web-build

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential python3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim

ARG CAD_UID=1000
ARG CAD_GID=1000

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git gh gosu jq passwd ripgrep \
    libegl1 libgl1 libglib2.0-0 libsm6 libstdc++6 libxext6 libxrender1 \
  && rm -rf /var/lib/apt/lists/*
RUN if ! getent group "${CAD_GID}" >/dev/null; then groupadd --gid "${CAD_GID}" cad; fi \
  && if ! getent passwd "${CAD_UID}" >/dev/null; then useradd --uid "${CAD_UID}" --gid "${CAD_GID}" --create-home --home-dir /home/cad --shell /bin/bash cad; fi

COPY --from=ghcr.io/astral-sh/uv:0.10.4 /uv /uvx /usr/local/bin/

ENV HOME=/home/cad \
    PATH=/home/cad/.npm-global/bin:/home/cad/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NPM_CONFIG_PREFIX=/home/cad/.npm-global \
    UV_PYTHON_INSTALL_DIR=/opt/uv/python \
    UV_PROJECT_ENVIRONMENT=/workspace/.venv \
    SHELL=/bin/bash \
    WORKSPACE_DIR=/workspace \
    PORT=8000

WORKDIR /workspace
COPY pyproject.toml uv.lock README.md ./
COPY cad_cli ./cad_cli
COPY models ./models
COPY public ./public
RUN mkdir -p /workspace/public/generated /home/cad/.local/bin /home/cad/.npm-global \
  && uv python install 3.14 \
  && uv sync --locked --no-dev \
  && chown -R "${CAD_UID}:${CAD_GID}" /workspace/.venv /home/cad

COPY --from=web-build /app/node_modules /app/node_modules
COPY --from=web-build /app/dist /app/dist
# The older binary is used only for the Landlock sandbox, never for model discovery.
RUN npm install --prefix /opt/cad-sandbox --no-fund --no-audit @openai/codex@0.125.0
ARG CODEX_VERSION=latest
RUN npm install --prefix /opt/codex --no-fund --no-audit "@openai/codex@${CODEX_VERSION}" \
  && /opt/codex/node_modules/.bin/codex --version
COPY server.mjs preview-assets.mjs preview-geometry.mjs codex.mjs projects.mjs codex-release.mjs cad-tool.mjs public_reference.py cad-views.mjs workbench-skills.mjs chat-photos.mjs versions.mjs /app/

USER ${CAD_UID}:${CAD_GID}
EXPOSE 8000
CMD ["node", "/app/server.mjs"]
