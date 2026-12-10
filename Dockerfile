# syntax=docker/dockerfile:1
# The `viz` CLI in a container. Run it in the folder that holds your .viz files:
#   docker run --rm -v "$PWD:/work" vizlang/viz check service.viz component.viz
# On Linux, add --user "$(id -u):$(id -g)" when a command writes files (viz gen --out).

# Build the package from this commit, the same way the npm release does.
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/vizlang/package.json packages/vizlang/
RUN npm ci --no-audit --no-fund
COPY packages/vizlang packages/vizlang
RUN npm run build && mkdir /out && npm pack --workspace vizlang --pack-destination /out

# Install the packed tarball, as `npm i -g vizlang` would.
FROM node:22-alpine
RUN --mount=type=bind,from=build,source=/out,target=/out \
    npm install -g --no-audit --no-fund /out/vizlang-*.tgz && npm cache clean --force
LABEL org.opencontainers.image.title="viz" \
      org.opencontainers.image.description="VIZ: a low-code language for AI agents, built on finite-state systems. The viz CLI." \
      org.opencontainers.image.source="https://github.com/VIZlang/viz" \
      org.opencontainers.image.licenses="Apache-2.0"
USER node
WORKDIR /work
ENTRYPOINT ["viz"]
CMD ["--help"]
