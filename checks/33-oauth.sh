#!/usr/bin/env bash
# Signing in to apps with the box, as an OAuth 2.1 and OpenID Connect provider: on this Mac, over plain http. Whether it
# follows the standards to the letter is for the conformance tests. PLAYWRIGHT=<node_modules that have playwright-core> also
# signs in to an app in three browsers.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
export checks=$repo/checks
export port=8033
. "$repo/checks/local-box.sh"
start_local_box
jq ".oauth = { address: \"$url\", port: 8034, tools: true }" "$dir/etc/apps.json" > "$dir/etc/new"; mv "$dir/etc/new" "$dir/etc/apps.json"; restart
cp "$repo/checks/33-oauth.mts" "$dir/"; ln -s "$repo/node_modules/.pnpm/node_modules" "$dir/node_modules"
export dir; bun "$dir/33-oauth.mts" || { tail -n 30 "$dir/log"; exit 1; }
if [ -n "${PLAYWRIGHT:-}" ]; then
  for browser in chromium webkit firefox; do erf people remove --all --yes; restart; SERVER=$dir node "$repo/checks/33-browsers.mjs" $browser; done
fi
echo PASS
