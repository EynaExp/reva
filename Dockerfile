FROM docker:29-cli AS dockercli

FROM node:22-bookworm-slim AS assets
WORKDIR /build
COPY package*.json ./
RUN npm ci
COPY styles ./styles
COPY public ./public
COPY scripts/build-vendor.mjs ./scripts/build-vendor.mjs
RUN npm run build:assets

FROM node:22-bookworm-slim

# Archive inspection/extraction for password-free ZIP and RAR uploads.
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends p7zip-full \
    && rm -rf /var/lib/apt/lists/*

# Matching Docker CLI (static binary) so the app can create sibling containers
# through the mounted Docker socket on modern daemons.
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
COPY --from=assets /build/public/vendor ./public/vendor

ENV PORT=3000
EXPOSE 3000

CMD ["node", "bin/reva.js", "web"]
