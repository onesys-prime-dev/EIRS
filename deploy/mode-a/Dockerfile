# EIRS Mode A images (execution-plan S8.4; security-baseline MA-1).
# Build from the repository root:
#   docker build -f deploy/mode-a/Dockerfile --target api    -t eirs-api .
# Targets: api, worker, web, backup, tools. The release workflow builds all five.
#
# Every base image is pinned by digest, in a plain FROM line so Dependabot (docker ecosystem) can
# propose new ones. Only these three lines name an outside image.
FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS node-base
FROM nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de AS nginx-base
FROM mysql:26.7@sha256:625f74ddf93652d9d0f8d4ea7d741b9189554a5e96d27bb770abd0902d89c6e3 AS mysql-base

# ---------------------------------------------------------------- build: compile everything once
FROM node-base AS build
ENV CI=true
# pnpm's own install step puts its real program in place of a launcher script; with scripts off, the
# launcher cannot start pnpm from inside pnpm ("Exec format error"). Pinned version, build stage only.
RUN npm install --global pnpm@12.11.2
WORKDIR /src
COPY . .
# "prisma generate" runs during install and its configuration insists on database settings, though
# it never connects. These placeholders are on this one command only, so they are not in the image.
RUN DB_NAME=build DB_MIGRATOR_USER=build DB_MIGRATOR_PASSWORD=build pnpm install --frozen-lockfile
RUN pnpm build
# Our licence public key (public, not secret) is built into the images, so a client cannot swap it.
ARG LICENSE_PUBLIC_KEY_B64
RUN test -n "$LICENSE_PUBLIC_KEY_B64" || { echo "LICENSE_PUBLIC_KEY_B64 build argument is required" >&2; exit 1; }
RUN mkdir -p /out && printf '%s' "$LICENSE_PUBLIC_KEY_B64" | base64 -d > /out/license-public.pem \
 && grep -q 'BEGIN PUBLIC KEY' /out/license-public.pem
# Production copies: only what each program needs. Scripts are off: the database client is already built.
RUN pnpm --filter @eirs/api    deploy --prod --ignore-scripts /out/api \
 && pnpm --filter @eirs/worker deploy --prod --ignore-scripts /out/worker \
 && pnpm --filter @eirs/backup deploy --prod --ignore-scripts /out/backup

# ---------------------------------------------------------------- node runtime base (no npm, no yarn)
FROM node-base AS node-runtime
ARG EIRS_VERSION=0.0.0
ARG EIRS_RELEASE=dev
ENV NODE_ENV=production TZ=UTC EIRS_VERSION=${EIRS_VERSION} EIRS_RELEASE=${EIRS_RELEASE}
# Nothing in a running container installs packages.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* \
 && mkdir -p /etc/eirs /data/documents /data/anchors \
 && chown node:node /data/documents /data/anchors
COPY --from=build /out/license-public.pem /etc/eirs/license-public.pem
ENV LICENSE_PUBLIC_KEY_FILE=/etc/eirs/license-public.pem
USER node

# ---------------------------------------------------------------- api
FROM node-runtime AS api
WORKDIR /app
COPY --from=build --chown=root:root /out/api /app
ENV API_PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

# ---------------------------------------------------------------- worker
FROM node-runtime AS worker
WORKDIR /app
COPY --from=build --chown=root:root /out/worker /app
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "process.exit(Date.now()-require('fs').statSync('/tmp/eirs-alive').mtimeMs<120000?0:1)"]
CMD ["node", "dist/main.js"]

# ---------------------------------------------------------------- web: Nginx with the built screens
FROM nginx-base AS web
COPY --from=build /src/apps/web/dist/app /usr/share/nginx/html
# The configuration is made by the installer (it holds the server's own name) and mounted.
RUN rm -f /etc/nginx/conf.d/default.conf && chmod -R a+rX /usr/share/nginx/html
USER nginx
EXPOSE 8080 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/healthz"]
CMD ["nginx", "-g", "daemon off;"]

# ---------------------------------------------------------------- MySQL programs (backup and restore)
# The server image has mysql and mysqldump but not mysqlbinlog, and its own client package conflicts
# with the server's files. This image does not need a server, so the server package is taken out and
# the full client package of the same release (8.4) is put in: mysql, mysqldump and mysqlbinlog.
# libatomic is a library the Node program (copied in below from the Debian image) needs.
FROM mysql-base AS mysql-tools
USER root
RUN rpm -e --nodeps mysql-community-server-minimal \
 && microdnf module enable -y mysql:8.4 \
 && microdnf install -y --nodocs mysql libatomic \
 && microdnf clean all \
 && command -v mysqldump && command -v mysqlbinlog && command -v mysql

# ---------------------------------------------------------------- backup: scheduler and restore tool
FROM mysql-tools AS backup
ARG EIRS_VERSION=0.0.0
ARG EIRS_RELEASE=dev
ENV NODE_ENV=production TZ=UTC EIRS_VERSION=${EIRS_VERSION} EIRS_RELEASE=${EIRS_RELEASE}
# The Node binary is copied from the pinned Node image; nothing else of it is needed.
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build --chown=root:root /out/backup /app
# An unprivileged account with no shell and no home of its own.
RUN groupadd --gid 10001 eirs && useradd --uid 10001 --gid 10001 --no-create-home --shell /sbin/nologin eirs \
 && mkdir -p /backups && chown 10001:10001 /backups
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "process.exit(Date.now()-require('fs').statSync('/tmp/eirs-alive').mtimeMs<120000?0:1)"]
ENTRYPOINT ["node", "dist/main.js"]
CMD ["schedule"]

# ---------------------------------------------------------------- tools: set-up, updates, first company
# The whole workspace with its development tools. Not a service: `docker compose run --rm tools ...`
# for database set-up, migrations, grants, reference data and creating a client's first company.
FROM build AS tools
# pnpm's "are the dependencies installed" check would try to write to the read-only file system.
ENV NODE_ENV=production HOME=/tmp pnpm_config_verify_deps_before_run=false
USER node
WORKDIR /src
CMD ["pnpm", "--version"]
