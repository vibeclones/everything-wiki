#!/usr/bin/env bash
# Turn the built folder of an app from https://github.com/HeyPuter/everything into a copy that needs no account.
# Safe to run twice. Usage: localize.sh <built folder> <app>
set -euo pipefail
site="$1"; app="$2"
here="$(cd "$(dirname "$0")" && pwd)"

find "$site" -name '*.map' -delete
cp "$here/puter-local.js" "$site/puter-local.js"

# 1. Pages load the stand-in, which saves in this browser, instead of Puter's SDK.
while IFS= read -r page; do
  rel="${page#"$site"/}"
  up="$(printf '%s' "$rel" | tr -cd '/' | sed 's#/#../#g')"
  sed -i -E "s#src=([\"'])https://js\.puter\.com/v2/?\1#src=\1${up:-./}puter-local.js\1 data-app=\1${app}\1#g" "$page"
done < <(grep -rlE "src=[\"']https://js\.puter\.com/v2/?[\"']" "$site" --include='*.html' || true)

# 2. Some apps ask for their own pictures at the site root; the copy lives in a subfolder, so point them into it.
while IFS= read -r file; do
  name="$(printf '%s' "$file" | sed 's/[.]/\\./g')"
  while IFS= read -r user; do
    sed -i -E "s|([\"'\`])/(${name})([\"'\`?#])|\1./\2\3|g" "$user"
  done < <(grep -rlE "[\"'\`]/${name}[\"'\`?#]" "$site" --include='*.js' --include='*.html' --include='*.webmanifest' || true)
done < <(cd "$site" && find . -path ./assets -prune -o -type f \( -name '*.png' -o -name '*.svg' -o -name '*.ico' -o -name '*.jpg' -o -name '*.jpeg' -o -name '*.webp' -o -name '*.webmanifest' \) -print | sed 's|^\./||')

grep -rqE "src=[\"'][./]*puter-local\.js" "$site" --include='*.html' || { echo "$app: no page loads the stand-in" >&2; exit 1; }
