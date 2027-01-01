#!/usr/bin/env bash
# Renders every DunneLens icon file (desktop, web, iOS, Android) from the generator.
#   tools/icon/render-icons.sh            write the files and sync src-tauri/gen/{apple,android}
#   tools/icon/render-icons.sh --check    fail if a committed icon is not the current render
# Run it again after `tauri ios init` or `tauri android init`: they install Tauri's own icon.
# Needs rsvg-convert (macOS: brew install librsvg) and the Baskerville font (bundled with macOS).
set -euo pipefail
cd "$(dirname "$0")/../.."
node tools/icon/build-icon-svg.mjs >/dev/null
exec node tools/icon/render-icons.mjs "$@"
