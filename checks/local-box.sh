# shellcheck shell=bash
# Sourced by the checks that start on this Mac: the dashboard's server as a box runs it, at http://localhost:$port, with
# its files in $dir. A free port, unless $port is set. Needs `npm ci` in server/ and `pnpm build` in dashboard/.
start_local_box() {
  local_box_functions
  port=${port:-$(bun -e 'const { port } = Bun.serve({ port: 0, fetch: () => new Response() }); console.log(port); process.exit()')}
  ! curl -s -o /dev/null "http://localhost:$port" || { echo "something else is on port $port, maybe another run of this"; exit 1; }
  dir=$(mktemp -d /tmp/erf-local.XXXX)
  trap 'stop; rm -rf "$dir"' EXIT
  mkdir -p "$dir"/{etc,run/erf/requests,state,cache,lib/apply,site} "$dir/run/erf-dashboard"
  # The paths of a box, moved.
  [ -d "$repo/server/node_modules/better-auth" ] || { echo "run npm ci in server/ first"; exit 1; }
  cp -R "$repo/server" "$dir/server"
  sed -i.bak -e "s#\"/etc/erf/#\"$dir/etc/#" -e "s#\"/run/#\"$dir/run/#" -e "s#\"/var/lib/erf/#\"$dir/lib/#" "$dir"/server/*.ts
  cp -R "$repo/dashboard/dist/." "$repo/dashboard/mock/apps" "$dir/site/"
  # As on a box: one file, and nothing to get from npm.
  bun build "$dir/server/api.ts" --target=bun --outfile="$dir/server/api.js" >/dev/null; rm -r "$dir/server/node_modules"
  bun -e "import { handle } from '$repo/dashboard/mock/api.ts'; console.log(await handle('GET', '/api/apps').text())" |
    jq '{ ingress: { from: "lan" }, egress: { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] } } as $network
      | { version, hostName, names: [.hostName, "\(.hostName).local"], apps: (.apps | with_entries(.value += { target: "", slice: "", uid: 1, enabled: false, needs: {}, network: $network, standard: $network })) }' > "$dir/etc/apps.json"
  echo '{ "hostName": "maple", "dataDir": "", "uploadLimit": null, "places": {}, "apps": {}, "folders": {} }' > "$dir/etc/backup.json"
  start
  url=http://localhost:$port file=$dir/state/people.sqlite
  log() { cat "$dir/log"; }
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
  erf() { bun --no-install "$dir/server/erf.ts" "$@"; }
  sql() { sqlite3 "$dir/state/people.sqlite" "$(tr "\042" "\047" <<<"$1")"; }
}
