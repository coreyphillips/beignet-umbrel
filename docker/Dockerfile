# syntax=docker/dockerfile:1

# The Node release every stage builds on, pinned to the multi-arch index digest.
# tests.yml and build-image.yml read it from this line, so bump it here only.
# 24.22.1 carries the October 21, 2026 Node.js security fixes; Node 20 is end
# of life and gets none.
ARG NODE_IMAGE=node:24.22.1-bookworm-slim@sha256:1681862882da07ee5476fee047bcf34138833f1df42633bb25bcb0f438d5bf3d

# ---- UI build: compile the React/Vite dashboard to static assets ----
FROM ${NODE_IMAGE} AS ui
# Harden npm against flaky networks (arm64 emulation on CI is prone to resets).
ENV NPM_CONFIG_FETCH_RETRIES=6 NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000 NPM_CONFIG_FETCH_TIMEOUT=300000
WORKDIR /ui
COPY manager/ui/package.json manager/ui/package-lock.json ./
RUN npm install --no-audit --no-fund
COPY manager/ui/ ./
RUN npm run build
# Vite outputs to /public (outDir ../public)

# ---- server build: manager deps + the beignet daemon (compiles better-sqlite3) ----
FROM ${NODE_IMAGE} AS build
ARG BEIGNET_VERSION=latest
ENV NPM_CONFIG_FETCH_RETRIES=6 NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000 NPM_CONFIG_FETCH_TIMEOUT=300000
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY manager/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
# A local engine tarball (vendor/beignet-local.tgz, gitignored) wins over the
# published version: `npm pack` in an engine checkout and copy the tarball in
# to build an image against unreleased engine work. Release builds never have
# one, so they install exactly BEIGNET_VERSION from npm.
COPY vendor/ /vendor/
COPY scripts/check-engine-prefix.js /usr/local/lib/check-engine-prefix.js
# Taproot Assets (docs/ASSETS.md): the library, doberge, comes from the two
# tarballs committed under vendor/ (scripts/vendor-doberge.sh). They are held
# to the checksums committed beside them before anything installs them.
RUN cd /vendor && sha256sum -c SHA256SUMS
# better-sqlite3 needs its install script, which fetches a prebuilt binary (one
# that node-gyp made here would not match the sums below). The npm in node:24
# runs dependency install scripts that no `allowScripts` entry covers but warns
# about them, and skips them once strict-allow-scripts is on, so approve it by
# name before installing. The prefix has no lock file, so the version the sums
# below are for is held here.
RUN mkdir -p /opt/beignet && echo '{"private":true,"allowScripts":{"better-sqlite3":true},"overrides":{"better-sqlite3":"12.11.1"}}' > /opt/beignet/package.json
# One install for the engine and the assets packages, so npm resolves a single
# copy of the engine for both: the adapter takes values from the engine at run
# time, and a second copy would hand it a different one. An engine release
# outside the range the vendored adapter was built for fails here, on purpose.
RUN if [ -f /vendor/beignet-local.tgz ]; then ENGINE=/vendor/beignet-local.tgz; else ENGINE="beignet@${BEIGNET_VERSION}"; fi; \
    npm install --prefer-dedupe --omit=dev --no-audit --no-fund --prefix /opt/beignet "$ENGINE" $(awk '{ print "/vendor/" $2 }' /vendor/SHA256SUMS)
# npm checks what it downloads itself, not the binary that better-sqlite3's
# script takes from GitHub. These sums change with that package's version and
# with Node's major version.
RUN echo "$(node -p "({ arm64: '9205c98574900414ce2f9c74b1c3b77054c99e90eef1bd23e44a8854e347ce18', x64: '45cb92a176fb758533db6d9a343acdfc73e4de27ac4c20a0cb2a6fb5be3e84f2' })[process.arch]")  /opt/beignet/node_modules/better-sqlite3/build/Release/better_sqlite3.node" | sha256sum -c
# Iroh's addon is an optional package: npm leaves out one it cannot fetch and
# still ends with 0, and a wallet with a private node link would lose it.
RUN node -e "require('module').createRequire('/opt/beignet/node_modules/beignet/package.json')('@number0/iroh/index.js')"
# Fail the build, not the first wallet start, if the native module is missing,
# the prefix holds two of what must be one, or the assets packages do not load.
RUN node /usr/local/lib/check-engine-prefix.js /opt/beignet

# ---- runtime ----
FROM ${NODE_IMAGE}
# The app release this image is, from the git tag the build ran on. Nothing
# else in the container carries it (umbrel-app.yml is not copied in), and a
# backup archive records the version it came from.
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
# gosu drops privileges after the entrypoint fixes ownership of the data volume.
# Zombie reaping is handled by Docker's own init (compose `init: true`).
RUN apt-get update && apt-get install -y --no-install-recommends \
      openssl ca-certificates gosu && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
# The manager runs this with node when it ends in .js (see beignetSpawn()).
ENV BEIGNET_BIN=/opt/beignet/node_modules/beignet/dist/cli/cli.js
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /opt/beignet /opt/beignet
COPY manager/package.json ./package.json
COPY manager/server ./server
# Each wallet's daemon loads the assets host from here, and an asset exchange's
# its own module. The engine refuses one that its group or anyone else could
# write (its docs/EXTENSIONS.md). The modes a checkout carries depend on the
# umask it was made under, so they are set here and not left to the build machine.
RUN chmod -R go-w /app/server/assets-host /app/server/exchange /app/server/price
# Fail the build, not an asset exchange, if its module does not run on this engine.
COPY scripts/check-exchange-module.mjs /usr/local/lib/check-exchange-module.mjs
RUN node /usr/local/lib/check-exchange-module.mjs /opt/beignet /app/server/exchange/loader.js
COPY --from=ui /public ./public
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
