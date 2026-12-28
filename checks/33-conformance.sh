#!/usr/bin/env bash
# Runs the OpenID Foundation's conformance suite against the box's sign-in for apps: before each new version of Better Auth,
# and after changes to server/oauth*.ts. PLAN=<name> runs one of the plans in 33-conformance.mjs.
#   ERF_TARGET=lab:<vm> PLAYWRIGHT=<node_modules that have playwright-core> checks/33-conformance.sh
# The suite and a server of this worktree run on that box, next to its own dashboard; the browser runs here. The standard
# asks for HTTPS, so that server gets a certificate made up for this. Results go to $OUT, by default a new directory.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
: "${PLAYWRIGHT:?}" "${ERF_TARGET:?needs a disposable box}"
. "$repo/checks/target.sh"
out=${OUT:-$(mktemp -d /tmp/erf-conformance.XXXX)}; mkdir -p "$out"
dir=/var/tmp/erf-33
work=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$work"' EXIT

# As local-box.sh does, but for over there.
cp -R "$repo/server" "$work/server"
perl -pi -e "s#\"/etc/erf/#\"$dir/etc/#; s#\"/run/#\"$dir/run/#; s#\"/var/lib/erf/#\"$dir/lib/#" "$work"/server/*.ts
bun build "$work/server/api.ts" --target=bun --outfile="$work/server/api.js" >/dev/null; rm -r "$work/server/node_modules"
mkdir -p "$work"/{etc,run/erf/requests,run/erf-dashboard,state,cache,lib/apply}; cp -R "$repo/dashboard/dist" "$work/site"
echo '{ "version": 1, "hostName": "box", "names": ["box.test"], "apps": {}, "oauth": { "address": "https://box.test:9443" } }' > "$work/etc/apps.json"
# The server itself knows nothing of this: whatever is in front of it will do the encryption.
echo 'const { serve } = Bun; const read = (name: string) => Bun.file(`${import.meta.dir}/${name}`);
Bun.serve = ((options: any) => serve("unix" in options ? options : { ...options, tls: { cert: read("cert.pem"), key: read("key.pem") } })) as typeof serve;' > "$work/tls.ts"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=box.test -addext subjectAltName=DNS:box.test -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
COPYFILE_DISABLE=1 tar --no-xattrs -C "$work" -cf - . | on_box bash -c "$unpack" "$dir"

on_box bash -s "$dir" <<'BOX'
set -euo pipefail
dir=$1
bun=$(grep -o '/nix/store/[^ ]*/bin/bun' "$(readlink -f "$(command -v erf)")" | head -n 1)
suite=registry.gitlab.com/openid/conformance-suite
# release-v5.3.6
server=$suite@sha256:d138e9c6001468a676446ae817573203f824788b85cda968b7a998428f887510
nginx=$suite/nginx@sha256:71628b8fe29dabad0cb27ca73ba0a20689d9d0ffd56bf02b050fbff802e9cbe1
name=localhost.emobix.co.uk
if ! podman pod exists erf-33; then
  podman pod create --name erf-33 -p 127.0.0.1:8443:8443 --add-host server:127.0.0.1 --add-host mongodb:127.0.0.1 --add-host $name:127.0.0.1 --add-host box.test:host-gateway >/dev/null
  podman run -q -d --pod erf-33 --name erf-33-db docker.io/library/mongo:6.0.13 >/dev/null
  podman run -q -d --pod erf-33 --name erf-33-suite -e BASE_URL=https://$name:8443 -e BASE_MTLS_URL=https://$name:8444 -e MONGODB_HOST=mongodb \
    -e SPRING_PROFILES_ACTIVE=dev -e JAVA_EXTRA_ARGS=-Xmx900m \
    -e OIDC_GOOGLE_CLIENTID=none -e OIDC_GOOGLE_SECRET=none -e OIDC_GITLAB_CLIENTID=none -e OIDC_GITLAB_SECRET=none $server >/dev/null
  podman run -q -d --pod erf-33 --name erf-33-nginx $nginx >/dev/null
fi
rule=(nixos-fw -i podman+ -p tcp --dport 9443 -j nixos-fw-accept)
iptables -w -C "${rule[@]}" 2>/dev/null || iptables -w -I "${rule[@]}"
systemctl stop erf-33 2>/dev/null || true
# It has to reach the suite, which made up its own certificate too.
systemd-run -q --collect --unit erf-33 -p WorkingDirectory=/ -E STATE_DIRECTORY=$dir/state -E CACHE_DIRECTORY=$dir/cache -E RUNTIME_DIRECTORY=$dir/run/erf-dashboard -E NODE_TLS_REJECT_UNAUTHORIZED=0 \
  $bun --no-install --preload $dir/tls.ts $dir/server/api.js 9443 $dir/site
box() { curl -sk --resolve box.test:9443:127.0.0.1 "$@"; }
box --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null https://box.test:9443/api/session
code=$(cd /; $bun --no-install $dir/server/erf.ts claim-code | grep -oE '[0-9A-Z]{4,5}-[0-9A-Z]{4,5}')
box -f -o /dev/null -H "Origin: https://box.test:9443" -H "X-Erf: 1" -H "Content-Type: application/json" \
  -d "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"name\":\"Ann Smith\",\"device\":\"x\"}" https://box.test:9443/api/codes/use
cat > $dir/clients.ts <<'TS'
import { Database } from "bun:sqlite";
const db = new Database(`${import.meta.dir}/state/people.sqlite`);
const suite = "https://localhost.emobix.co.uk:8443/test/a/erf";
const secret = new Bun.CryptoHasher("sha256").update("the secret of the suite, a long one").digest("base64url");
for (const [id, method] of [["one", "client_secret_basic"], ["two", "client_secret_basic"], ["told", "client_secret_basic"], ["post", "client_secret_post"]]) {
  const row = { id, clientId: id, clientSecret: secret, name: id, redirectUris: [`${suite}/callback`, `${suite}/callback?dummy1=lorem&dummy2=ipsum`], postLogoutRedirectUris: [`${suite}/post_logout_redirect`],
    tokenEndpointAuthMethod: method, applicationType: "web", grantTypes: ["authorization_code", "refresh_token"], responseTypes: ["code"], requirePKCE: 0, skipConsent: 1, enableEndSession: 1,
    createdAt: new Date().toISOString(),
    // The tests of other plans fail when they are told.
    ...(id === "told" && { backchannelLogoutUri: `${suite}/backchannel_logout` }) };
  db.query(`insert into oauthClient (${Object.keys(row).join(", ")}) values (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row).map((value) => (typeof value === "object" ? JSON.stringify(value) : value)));
}
TS
$bun --no-install $dir/clients.ts
box --retry 90 --retry-delay 2 --retry-all-errors -f -o /dev/null https://localhost.emobix.co.uk:8443/api/runner/available || { podman logs --tail 20 erf-33-suite; exit 1; }
echo "the suite is up: $(podman pod stats --no-stream --format '{{.MemUsage}}' erf-33 | paste -sd' ' -)"
BOX

"${ssh_keyed[@]}" "${target_ssh[@]}" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ExitOnForwardFailure=yes -N \
  -L 8443:127.0.0.1:8443 -L 9443:127.0.0.1:9443 "admin@$target_host" &
sleep 3
OUT=$out NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 node "$repo/checks/33-conformance.mjs" "${PLAN:-}"
