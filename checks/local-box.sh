# shellcheck shell=bash
# Sourced by the checks that start on this Mac: the dashboard's server as a box runs it, at http://localhost:$port, with
# its files in $dir. A free port, unless $port is set. Needs `pnpm install`, and
# `pnpm build` in packages/dashboard/.
start_local_box() {
  local_box_functions
  port=${port:-$(bun -e 'const { port } = Bun.serve({ port: 0, fetch: () => new Response() }); console.log(port); process.exit()')}
  ! curl -s -o /dev/null "http://localhost:$port" || { echo "something else is on port $port, maybe another run of this"; exit 1; }
  dir=$(mktemp -d /tmp/erf-local.XXXX)
  trap 'stop; rm -rf "$dir"' EXIT
  mkdir -p "$dir"/{etc,run/erf/requests,state,cache,lib/apply,site} "$dir/run/erf-dashboard"
  # The paths of a box, moved.
  [ -d "$repo/packages/server/node_modules/better-auth" ] || { echo "run pnpm install first"; exit 1; }
  move_paths "$dir" "$dir"
  cp -R "$repo/packages/dashboard/dist/." "$repo/packages/dashboard/mock/apps" "$dir/site/"
  # As on a box: one file, and nothing to get from npm.
  bundle "$dir"
  bun -e "import { handle } from '$repo/packages/dashboard/mock/api.ts'; console.log(await handle('GET', '/api/apps').text())" |
    jq '{ ingress: { from: "lan" }, egress: { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] }, mdns: { query: false, respond: false } } as $network
      | { version, hostName, names: [.hostName, "\(.hostName).local"], apps: (.apps | with_entries(.value += { target: "", slice: "", uid: 1, enabled: false, needs: {}, network: $network, standard: $network })) }' > "$dir/etc/apps.json"
  echo '{ "hostName": "maple", "dataDir": "", "uploadLimit": null, "places": {}, "apps": {}, "folders": {} }' > "$dir/etc/backup.json"
  start
  url=http://localhost:$port file=$dir/state/people.sqlite
  log() { cat "$dir/log"; }
}
# move_paths <directory> <where it will be>: the programs, with the paths of a box in there.
move_paths() {
  local part
  for part in contract common box server; do
    mkdir -p "$1/packages/$part"; cp "$repo/packages/$part"/*.ts "$repo/packages/$part/tsconfig.json" "$1/packages/$part/"
  done
  cp -R "$repo/packages/box/commands" "$1/packages/box/"
  cp "$repo/packages/tsconfig.json" "$1/packages/"
  perl -pi -e "s#([\"\`])/etc/erf/#\$1$2/etc/#; s#([\"\`])/run/#\$1$2/run/#; s#([\"\`])/var/lib/erf/#\$1$2/lib/#" "$1"/packages/*/*.ts "$1"/packages/box/commands/*.ts
}
bundle() {
  ln -s "$repo/packages/server/node_modules" "$1/packages/server/node_modules"
  bun build "$1/packages/server/api.ts" --target=bun --outfile="$1/server/api.js" > /dev/null
  rm "$1/packages/server/node_modules"
}
# On the server in $dir.
local_box_functions() {
  # By file: a restart happens in a subshell.
  stop() { kill "$(cat "$dir/pid")" 2>/dev/null || true; while kill -0 "$(cat "$dir/pid")" 2>/dev/null; do sleep 0.1; done; }
  start() {
    STATE_DIRECTORY=$dir/state CACHE_DIRECTORY=$dir/cache RUNTIME_DIRECTORY=$dir/run/erf-dashboard bun --no-install "$dir/server/api.js" $port "$dir/site" >> "$dir/log" 2>&1 &
    echo $! > "$dir/pid"; disown
    curl -s --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null http://localhost:$port/api/session
  }
  restart() { stop; rm -f "$dir/run/erf-dashboard/admin.sock"; start; }
  erf() { bun --no-install "$dir/packages/box/erf.ts" "$@"; }
  sql() { sqlite3 "$dir/state/people.sqlite" "$(tr "\042" "\047" <<<"$1")"; }
}
