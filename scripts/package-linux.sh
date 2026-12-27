#!/usr/bin/env bash
# Build a self-contained Linux package with the server, web UI and native client.
# Produces dist/reva-<version>-linux-<arch>.tar.gz and, when dpkg-deb is
# available, dist/reva_<version>_<arch>.deb.
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
ROOT=$PWD
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")
ARCH=$(uname -m)
case $ARCH in
  x86_64) DEB_ARCH=amd64 ;;
  aarch64|arm64) DEB_ARCH=arm64 ;;
  *) DEB_ARCH=$ARCH ;;
esac

PACKAGE_NAME="reva-$VERSION-linux-$ARCH"
DIST="$ROOT/dist"
STAGE="$DIST/stage/$PACKAGE_NAME"
SYSTEM="$DIST/stage/system"
rm -rf "$DIST/stage" "$DIST/$PACKAGE_NAME.tar.gz" "$DIST/reva_${VERSION}_${DEB_ARCH}.deb"
mkdir -p "$STAGE" "$SYSTEM"

step() { printf '==> %s\n' "$*"; }

step "Building the native REVA client"
if [[ ${REVA_SKIP_CLIENT_BUILD:-0} == 1 && -x client/target/release/reva-client ]]; then
  echo "Using existing client/target/release/reva-client"
else
  command -v cargo >/dev/null 2>&1 || {
    echo 'Rust and Cargo are required to build the native client. Install them from https://rustup.rs.' >&2
    exit 1
  }
  cargo build --locked --manifest-path client/Cargo.toml --release
fi

step "Preparing web assets and production dependencies"
if [[ ${REVA_SKIP_ASSETS:-0} != 1 ]]; then
  npm run build:assets >/dev/null
fi
PROD_DEPS="$DIST/stage/node_modules-prod"
mkdir -p "$PROD_DEPS"
cp package.json package-lock.json "$PROD_DEPS/"
(cd "$PROD_DEPS" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
rm -f "$PROD_DEPS/package.json" "$PROD_DEPS/package-lock.json"

step "Staging the application"
mkdir -p "$STAGE/bin" "$STAGE/cli" "$STAGE/server" "$STAGE/public" "$STAGE/docs"
cp bin/reva.js "$STAGE/bin/reva.js"
cp client/target/release/reva-client "$STAGE/bin/reva-client"
chmod 755 "$STAGE/bin/reva.js" "$STAGE/bin/reva-client"
cp cli/reva.js "$STAGE/cli/reva.js"
cp -R server/. "$STAGE/server/"
cp -R public/. "$STAGE/public/"
find "$STAGE/public" -name '*.map' -delete
cp docs/GUIDE.md docs/API.md docs/SECURITY-REVIEW.md "$STAGE/docs/"
cp README.md LICENSE package.json package-lock.json "$STAGE/"
mv "$PROD_DEPS/node_modules" "$STAGE/node_modules"
rm -rf "$PROD_DEPS"
mkdir -p "$STAGE/share/icons"
cp client/assets/reva-client.svg "$STAGE/share/reva-client.svg"

cat > "$STAGE/reva" <<'EOF'
#!/bin/sh
SELF=$0
if command -v readlink >/dev/null 2>&1; then
  SELF=$(readlink -f "$0" 2>/dev/null || printf '%s' "$0")
fi
DIR="$(CDPATH= cd -- "$(dirname -- "$SELF")" && pwd)"
exec node "$DIR/bin/reva.js" "$@"
EOF
chmod 755 "$STAGE/reva"

cat > "$STAGE/install.sh" <<'EOF'
#!/usr/bin/env bash
# Install the extracted REVA package for the current user (or PREFIX=/usr/local with sudo).
set -euo pipefail
SRC=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PREFIX=${PREFIX:-$HOME/.local}
APP_DIR="$PREFIX/lib/reva"
BIN_DIR="$PREFIX/bin"
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}

command -v node >/dev/null 2>&1 || { echo 'Node.js 18 or newer is required.' >&2; exit 1; }
command -v docker >/dev/null 2>&1 || echo 'Note: Docker is required for sandboxed analysis in web/server mode; the desktop client still connects to a remote server.' >&2
if ! ldconfig -p 2>/dev/null | grep -E 'libwebkit2gtk-4\.[01]\.so\.0|libwebkit2gtk-4\.[01]\.so ' >/dev/null; then
  echo 'Note: install WebKit2GTK 4.0/4.1 (libwebkit2gtk-4.1-0 or libwebkit2gtk-4.0-37) and GTK 3 to use the desktop client.' >&2
fi

mkdir -p "$APP_DIR" "$BIN_DIR" "$DATA_HOME/applications" "$DATA_HOME/icons/hicolor/scalable/apps"
for item in bin cli server public docs share node_modules package.json package-lock.json README.md LICENSE reva; do
  rm -rf "$APP_DIR/$item"
  cp -R "$SRC/$item" "$APP_DIR/$item"
done
ln -sfn "$APP_DIR/reva" "$BIN_DIR/reva"
ln -sfn "$APP_DIR/bin/reva-client" "$BIN_DIR/reva-client"
cp "$APP_DIR/share/reva-client.svg" "$DATA_HOME/icons/hicolor/scalable/apps/reva-client.svg"
cat > "$DATA_HOME/applications/reva-client.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=REVA Client
Comment=Connect to a REVA team server
Exec=$APP_DIR/bin/reva-client %U
Icon=reva-client
Terminal=false
StartupNotify=true
Categories=Development;Security;
DESKTOP

cat <<INFO
Installed REVA to $APP_DIR
  Web + team server:  $BIN_DIR/reva web
  Team server:        $BIN_DIR/reva server
  Desktop client:     $BIN_DIR/reva client   (or REVA Client in your app menu)
Add $BIN_DIR to PATH if it is not already there.
INFO
EOF
chmod 755 "$STAGE/install.sh"

step "Building Linux tarball"
tar -C "$DIST/stage" -czf "$DIST/$PACKAGE_NAME.tar.gz" "$PACKAGE_NAME"

if command -v dpkg-deb >/dev/null 2>&1; then
  step "Building Debian package"
  mkdir -p "$SYSTEM/DEBIAN" "$SYSTEM/opt" "$SYSTEM/usr/bin" \
    "$SYSTEM/usr/share/applications" "$SYSTEM/usr/share/icons/hicolor/scalable/apps" \
    "$SYSTEM/usr/share/doc/reva"
  cp -R "$STAGE" "$SYSTEM/opt/reva"
  rm -f "$SYSTEM/opt/reva/install.sh" "$SYSTEM/opt/reva/reva"
  cat > "$SYSTEM/usr/bin/reva" <<'EOF'
#!/bin/sh
exec node /opt/reva/bin/reva.js "$@"
EOF
  chmod 755 "$SYSTEM/usr/bin/reva"
  ln -sfn /opt/reva/bin/reva-client "$SYSTEM/usr/bin/reva-client"
  cp client/assets/reva-client.svg "$SYSTEM/usr/share/icons/hicolor/scalable/apps/reva-client.svg"
  cat > "$SYSTEM/usr/share/applications/reva-client.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=REVA Client
Comment=Connect to a REVA team server
Exec=/opt/reva/bin/reva-client %U
Icon=reva-client
Terminal=false
StartupNotify=true
Categories=Development;Security;
EOF
  cp README.md LICENSE "$SYSTEM/usr/share/doc/reva/"
  INSTALLED_KB=$(du -sk "$SYSTEM" | cut -f1)
  cat > "$SYSTEM/DEBIAN/control" <<EOF
Package: reva
Version: $VERSION
Section: utils
Priority: optional
Architecture: $DEB_ARCH
Installed-Size: $INSTALLED_KB
Depends: nodejs (>= 18), libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0 | libwebkit2gtk-4.0-37
Recommends: docker.io | docker-ce
Maintainer: EynaExp <EynaExp@users.noreply.github.com>
Description: REVA - Reverse Anything
 Per-file Docker sandbox and REA MCP reverse engineering with an AI analyst.
 Includes the web interface, team server and native desktop client.
EOF
  dpkg-deb --build --root-owner-group "$SYSTEM" "$DIST/reva_${VERSION}_${DEB_ARCH}.deb" >/dev/null
fi

printf '\nBuilt packages in %s:\n' "$DIST"
ls -lh "$DIST/$PACKAGE_NAME.tar.gz" "$DIST/reva_${VERSION}_${DEB_ARCH}.deb" 2>/dev/null || true
