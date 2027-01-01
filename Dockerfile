# ── Stage 1: Build frontend + compile native deps ───────────────────
FROM node:26-alpine AS builder
WORKDIR /app

# Build tools for native modules (better-sqlite3)
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
# Optional dev/test build label (e.g. "v1.3.4b3"), injected into the frontend
# via Vite. Empty for production images. Passed as a build-arg by publish.yml.
ARG FRIRSS_DEV_VERSION=""
ENV FRIRSS_DEV_VERSION=$FRIRSS_DEV_VERSION
# Builds the frontend (Vite → dist/) AND compiles the TypeScript server
# (tsc → server-dist/, runnable Node ESM). tsc also compiles the tests kept
# next to their module (server/ai/*.test.ts…) and the test helper they share
# (server/test/): they are dropped here rather than excluded from
# server/tsconfig.json, which `npm run typecheck` uses.
RUN npm run build && find server-dist -name '*.test.js' -delete && rm -rf server-dist/test
# Compressed copies of the app's files, made once here and sent as they are by
# nginx (`gzip_static`): nothing to compute on the user's machine.
RUN find dist -type f -size +1000c \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' \) -exec gzip -9 -k {} +
# Drop dev dependencies — keeps the compiled better-sqlite3 binary
RUN npm prune --omit=dev
# Then what only the browser uses: Vite has already bundled it into dist/, and
# the server never loads it (server/test/imageContents.test.ts compares this list
# with its imports). i18next alone kept all of TypeScript. Their licences stay.
# Last, the SQLite sources, needed only to compile the binary. About 50 MB less.
RUN CLIENT="axios dompurify i18next react react-dom react-i18next zustand" \
 && for p in $CLIENT scheduler use-sync-external-store void-elements; do mkdir -p "licenses/$p" && cp node_modules/$p/LICENSE* "licenses/$p/"; done \
 && npm uninstall --no-save --omit=dev --ignore-scripts $CLIENT \
 && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src

# ── Stage 2: Production (nginx + Express) ───────────────────────────
FROM node:26-alpine
WORKDIR /app

# `apk upgrade` first: the base image is rebuilt on its own schedule, so the
# Alpine packages it ships (openssl in particular, which nginx links against)
# are as old as the last node:26-alpine build. Upgrading at build time pulls
# the patched versions from the branch the base image already pins — patch
# level only, never a distro jump. Without it the published image carries
# whatever CVEs the base picked up since its last rebuild.
#
# Then nginx (static + /api proxy), tzdata (so TZ works on Alpine), and the
# runtime lib for better-sqlite3.
#
# APK_REFRESH (the build day, set by publish.yml) re-runs this layer at least
# once a day. Without it the CI build cache kept the layer as long as the base
# image digest did not change: an image built on 2026-10-23 still carried
# nginx 1.30.4 (six advisories) although Alpine had shipped 1.30.6.
ARG APK_REFRESH=""
RUN echo "apk refresh: ${APK_REFRESH}" && apk upgrade --no-cache && apk add --no-cache nginx libstdc++ tzdata su-exec

# ── Unprivileged runtime ────────────────────────────────────────────
# Node used to run as root: any code execution inside it owned the container,
# including /app/data — which holds the JWT secret and the token-encryption
# key. docker-entrypoint.sh now runs it as PUID:PGID.
#
# nginx keeps the standard split instead: a root master that binds :80, and
# workers dropped to the unprivileged `nginx` user by the `user` directive.
# The workers are what touch request data; the master only supervises.
#
# This deliberately avoids granting cap_net_bind_service on the nginx binary to
# run the master unprivileged too. That works, but a file capability is refused
# under `no-new-privileges` or `cap_drop: ALL` — a failure mode this image never
# had before. Keeping the master's privileges exactly as they always were means
# the change cannot break a deployment that used to work.
RUN mkdir -p /run/nginx /var/lib/nginx /var/log/nginx \
 && chown -R nginx:nginx /var/lib/nginx /var/log/nginx

# The runtime only ever runs `node` (see docker-entrypoint.sh) — never npm. Drop
# the base image's bundled npm/npx/corepack: they ship their own dependencies
# (tar, brace-expansion, ip-address, undici, …) whose CVEs would be flagged even
# though nothing here executes them.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

ENV NODE_ENV=production
ENV FRIRSS_DATA_DIR=/app/data

# Production node_modules (with the already-compiled native binary) from the builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/licenses ./licenses
COPY --from=builder /app/dist ./dist
# Compiled server (TypeScript → JS) from the builder
COPY --from=builder /app/server-dist ./server-dist
COPY package.json ./
# Operator scripts (backup, password reset). Without these the recovery tools
# documented in the README simply are not in the image — `node
# scripts/backup-db.js` failed with MODULE_NOT_FOUND.
# Only those two and what they import: the test tools of scripts/ stay out.
COPY scripts/backup-db.js scripts/reset-password.js ./scripts/
COPY scripts/lib ./scripts/lib

# nginx config
COPY nginx.conf /etc/nginx/http.d/default.conf

# SQLite database on a volume so it survives container rebuilds
RUN mkdir -p /app/data
VOLUME /app/data

# Startup script: chown the data volume, then nginx (background) + Express
# (foreground, as the unprivileged PUID:PGID).
COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

# 80 by default; FRIRSS_PORT moves it (see docker-entrypoint.sh).
EXPOSE 80

# Use 127.0.0.1 (not localhost): inside the container localhost resolves to
# IPv6 ::1, where nginx doesn't listen → the check would always fail.
# The port follows FRIRSS_PORT, or a container on another port looks unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${FRIRSS_PORT:-80}/api/health" >/dev/null 2>&1 || exit 1

CMD ["/docker-entrypoint.sh"]
