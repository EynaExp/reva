#!/usr/bin/env bash
# Build the Windows x64 desktop client package (reva-client.exe + WebView2Loader.dll).
# Produces dist/reva-<version>-windows-x64.zip.
# Cross-compiling from Linux requires the Rust x86_64-pc-windows-gnu target and
# MinGW-w64 (gcc-mingw-w64-x86-64). Override the target with REVA_WINDOWS_TARGET.
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
ROOT=$PWD
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")
TARGET=${REVA_WINDOWS_TARGET:-x86_64-pc-windows-gnu}
DIST="$ROOT/dist"
PACKAGE_NAME="reva-$VERSION-windows-x64"
STAGE="$DIST/stage/$PACKAGE_NAME"
ZIP="$DIST/$PACKAGE_NAME.zip"
rm -rf "$STAGE" "$ZIP"
mkdir -p "$STAGE/docs"

step() { printf '==> %s\n' "$*"; }

step "Building the Windows REVA client"
if [[ ${REVA_SKIP_CLIENT_BUILD:-0} == 1 && -f "client/target/$TARGET/release/reva-client.exe" ]]; then
  echo "Using existing client/target/$TARGET/release/reva-client.exe"
else
  command -v cargo >/dev/null 2>&1 || {
    echo 'Rust and Cargo are required to build the Windows client. Install them from https://rustup.rs.' >&2
    exit 1
  }
  cargo build --locked --manifest-path client/Cargo.toml --release --target "$TARGET"
fi

EXE="client/target/$TARGET/release/reva-client.exe"
[[ -f $EXE ]] || {
  echo "Windows client binary not found: $EXE" >&2
  exit 1
}
cp "$EXE" "$STAGE/reva-client.exe"

step "Locating WebView2Loader.dll"
shopt -s nullglob
candidates=(
  "client/target/$TARGET/release/WebView2Loader.dll"
  "client/target/$TARGET/release/x64/WebView2Loader.dll"
  client/target/"$TARGET"/release/build/webview2-com-sys-*/out/x64/WebView2Loader.dll
  client/target/"$TARGET"/release/build/webview2-com-sys-*/out/WebView2Loader.dll
  "$HOME"/.cargo/registry/src/*/webview2-com-sys-*/x64/WebView2Loader.dll
)
shopt -u nullglob
DLL=""
for candidate in "${candidates[@]}"; do
  if [[ -f $candidate ]]; then
    DLL=$candidate
    break
  fi
done
[[ -n $DLL ]] || {
  echo 'WebView2Loader.dll (x64) was not found. Build the client once so Cargo fetches webview2-com-sys.' >&2
  exit 1
}
cp "$DLL" "$STAGE/WebView2Loader.dll"

step "Staging documentation"
cp README.md LICENSE "$STAGE/"
cp docs/GUIDE.md docs/API.md docs/SECURITY-REVIEW.md "$STAGE/docs/"
cat > "$STAGE/README-WINDOWS.txt" <<'EOF'
REVA Client for Windows (x64)
=============================

Run reva-client.exe and keep WebView2Loader.dll in the same folder. The client
connects to a REVA team server started with `reva web` or `reva server` on
another machine, for example http://192.168.1.10:3000.

Requirements
- Windows 10 or 11 with the Microsoft Edge WebView2 Runtime. It is included
  with current Windows releases; if the client reports that WebView2 is
  missing, install the Evergreen WebView2 Runtime from Microsoft.

First run
- Enter the server address, username and password, then choose Sign in.
- Tick "Save login on this computer" to store the login config in
  %APPDATA%\reva-client\config.json, falling back to
  %USERPROFILE%\AppData\Roaming\reva-client\config.json.
- Import config / Export config move the JSON login config between computers.
- Pass --server <url>, --config <file>, or set REVA_CLIENT_CONFIG to override
  the config file. Pass --debug to enable the web inspector.
- Downloads from the web UI open a Save dialog so you can choose the folder
  and filename; it starts in %USERPROFILE%\Downloads.
- Closing the window hides REVA in the notification area (system tray).
  Left-click the tray icon to reopen it, or right-click for Open REVA / Quit REVA.

REVA_CLIENT_CONFIG and REVA_CLIENT_DOWNLOADS_DIR are optional overrides.
The browser web mode keeps its normal login and captcha unchanged.
See docs/GUIDE.md for team-server setup and full documentation.
EOF

step "Creating $ZIP"
if command -v zip >/dev/null 2>&1; then
  (cd "$DIST/stage" && zip -qr "$ZIP" "$PACKAGE_NAME")
else
  python3 - "$STAGE" "$ZIP" <<'PY'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, _, files in os.walk(stage):
        for name in files:
            path = os.path.join(root, name)
            zf.write(path, os.path.relpath(path, os.path.dirname(stage)))
PY
fi
rm -rf "$STAGE"
printf '\nBuilt package:\n'
ls -lh "$ZIP"
