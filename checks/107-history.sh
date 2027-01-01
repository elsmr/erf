#!/usr/bin/env bash
# Ann (Admin) and Tom (Member) use a box, and read in its history who did what: over the dashboard's API, after a restart, a
# power cut in the middle of a line and a year. Takes a few minutes, and the internet for the backup's tools.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -u erf-apply -u "erf-run*" -u "erf-backup*" -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
H=/var/lib/erf/history
until_true() { for _ in $(seq 600); do ! "$@" || return 0; sleep 0.3; done; fail "never: $*"; }
settled() { [ ! -e /var/lib/erf/inflight.json ] && [ ! -e /var/lib/erf/update ] && [ -z "$(ls /run/erf/requests)" ]; }
# as <person> <path> [JSON]: prints the status code; the answer is in /tmp/body.
as() { curl -s -m 60 -o /tmp/body -w "%{http_code}" -b /root/check-$1 -c /root/check-$1 -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: ${proof-}" -H "Content-Type: application/json" ${3:+-d "$3"} "localhost/api/$2"; }
does() { local code; code=$(as "$@"); [[ $code = 20[02] ]] || fail "$1: $2 returned $code: $(cat /tmp/body)"; }
confirms() { does ann password/confirm "{\"password\":\"correct horse battery\"}"; proof=$(jq -r .proof /tmp/body); }
is_idle() { as ann apps > /dev/null; [ "$(jq ".apps.checkpast.busy" /tmp/body)" = null ]; }
idle() { until_true settled; until_true is_idle; }
# reads <person> <jq condition on .lines>
reads() { [ "$(as $1 history)" = 200 ] && [ "$(jq -r ".lines | $2" /tmp/body)" = true ]; }
sees() { for _ in $(seq 60); do ! reads "$@" || return 0; sleep 0.5; done; fail "$1 does not read $2: $(jq -c ".lines[:6]" /tmp/body)"; }
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
until_true settled; systemctl stop check-s3 2>/dev/null || true
rm -rf /etc/nixos/apps/checkpast /var/lib/check-s3 /root/check-*; cd /etc/nixos
jq '.apps |= del(.checkpast) | del(.backup)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git -c user.name=erf -c user.email=erf@localhost commit -qm "box: drop own apps"
erf people remove --all --yes
rm -rf /var/lib/erf/secrets/{recovery-code,*-backup-away}* /var/lib/erf/backup/*.json /var/cache/erf-backup
EOF
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<<'for dir in /data/{apps,realms}/checkpast; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done; rm -f /var/lib/erf/secrets/apps/checkpast.env'
}
on_box test -e /etc/nixos/.git || "$repo/checks/01-skeleton.sh" | tail -n 1
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
mkdir -p /etc/nixos/apps/checkpast; cd /etc/nixos/apps/checkpast
cat > app.toml <<'TOML'
manifestVersion = 1
version = "1.0-1"
name = "Jellyfin"
uid = 50017
ports.web.port = 9987
[inputs]
PASSWORD = { kind = "secret", name = "Password" }
TOML
cat > compose.yml <<YAML
name: checkpast
services:
  web:
    image: "$(image busybox)"
    restart: unless-stopped
    stop_grace_period: 1s
    command: [sh, -c, 'case "\$\$PASSWORD" in *bad) exit 1;; esac; exec httpd -f -p 9987 -h /etc']
    ports: ["9987:9987"]
    volumes: ["./data:/data"]
    environment: { PASSWORD: "\${PASSWORD}" }
YAML
cd /etc/nixos; git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: a check"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }
erf people remove --all --yes; rm -rf $H/* /root/check-*

joins() { does $1 codes/use "{\"code\":\"$2\",\"password\":\"correct horse battery\",\"device\":\"$1's phone\"$3}"; }
joins ann $(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}") ',"name":"Ann"'
sees ann '.[0] | .what == "claim" and .by.name == "Ann" and .device == "ann'"'"'s phone"'
confirms; does ann people/add '{"name":"Tom"}'; joins tom $(jq -r .code /tmp/body) ""
sees ann '[.[].what] == ["sign-in", "person-add", "claim"] and .[0].by.name == "Tom" and .[1].by.name == "Ann" and .[1].person == "Tom"'
rm /root/check-tom; does tom sign-in '{"name":"tom","password":"correct horse battery","device":"laptop"}'
sees tom '.[0] | .what == "sign-in" and .device == "laptop"'
does tom sign-in '{"name":"tom","password":"correct horse battery","device":"laptop"}'
ok "Ann and Tom sign in, each on a new device"

does ann apps/checkpast/install '{"network":{"egress":{"internet":{"mode":"listed","names":["example.com"]}}}}'; idle
sees ann '.[0] | .what == "install" and .app == "Jellyfin" and .by.name == "Ann" and [.more[].name] == ["example.com"] and .failure == null and (now - .time) < 60'
does tom apps/checkpast/restart '{}'; sees ann '.[0] | .what == "restart" and .by.name == "Tom"'
until_true curl -sf -o /dev/null localhost:9987/hostname
does ann apps/checkpast/network '{"egress":{"internet":{"mode":"open","names":[]}}}'; idle
sees ann '.[0] | .what == "network" and [.more[] | .to, .id] == ["internet", "*"] and .less == null'
does ann apps/checkpast/network '{"egress":{"internet":{"mode":"listed","names":["example.org"]}}}'; idle
sees ann '.[0] | .what == "network" and [.more[].id] == ["example.org"] and [.less[].id] == ["*"]'
does ann apps/checkpast/stop '{}'; sees ann '.[0] | .what == "stop" and .by.name == "Ann"'
does ann apps/checkpast/start '{}'; sees ann '.[0].what == "start"'
until_true curl -sf -o /dev/null localhost:9987/hostname
confirms; does ann apps/checkpast/inputs '{"PASSWORD":"zebra"}'; idle; sees ann '.[0] | .what == "inputs" and .inputs == ["Password"] and .failure == null'
confirms; does ann apps/checkpast/inputs '{"PASSWORD":"zebrabad"}'; idle; sees ann '.[0] | .what == "inputs" and .failure.reverted and .failure.reason == "the app keeps crashing"'
! grep -r zebra $H || fail "the history has what someone entered"
[ $(as tom apps/checkpast/stop '{}') = 403 ]
ok "what they do with an app, what it reaches, and what was undone; never what someone entered"

mkdir -p /var/lib/check-s3/box
systemd-run -q --collect --unit=check-s3 $(nix build --no-link --print-out-paths nixpkgs#rclone.out)/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-s3
until_true curl -s -o /dev/null localhost:9024
place='"place":{"kind":"s3","endpoint":"http://127.0.0.1:9024","bucket":"box"}'
confirms; does ann backups/places/away/save "{$place,\"secret\":\"key:wrong\"}"
sees ann '.[0] | .what == "place-add" and .by.name == "Ann" and .place.bucket == "box" and .failure != null'
does ann backups/places/away/save "{$place,\"secret\":\"key:secret\"}"
until_true reads ann '.[0] | .what == "place-add" and .failure == null'
until_true settled
saved() { systemctl is-active -q erf-backup-config && return 1; as ann backups >/dev/null; [ "$(jq '(.running | not) and (.config.backups | length) > 0' /tmp/body)" = true ]; }
until_true saved
confirms; does ann backup-code/show '{}'; sees ann '.[0] | .what == "code-show" and .by.name == "Ann"'
! grep -rF "$(cat /var/lib/erf/secrets/recovery-code)" $H || fail "the history has the recovery code"
systemctl start erf-backup-config
AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat /var/lib/erf/secrets/recovery-code) \
  $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box dump latest --tag config $H/$(date -u +%Y-%m).jsonl | cmp - $H/$(date -u +%Y-%m).jsonl
systemctl start erf-backup; erf-backup restore checkpast > /tmp/out 2>&1 || { cat /tmp/out; fail "restore"; }
sees ann '.[0] | .what == "restore" and .app == "Jellyfin" and .by == "root" and .failure == null'
does ann backups/places/away/remove '{"understood":true}'; until_true reads ann '.[0].what == "place-remove"'
ok "backup places, the recovery code and a restore; and the history is in the backup of the settings"

confirms; does ann people/add '{"name":"Ben"}'; ben=$(jq -r .id /tmp/body)
does ann people/$ben/change '{"role":"admin"}'; sees ann '.[0] | .what == "person-change" and .person == "Ben" and .role == "admin" and .name == null'
erf people change Ben --name Benno; sees ann '.[0] | .by == "root" and .person == "Ben" and .name == "Benno"'
does ann people/$ben/remove '{}'; sees ann '.[0] | .what == "person-remove" and .person == "Benno"'
echo '{"version":"9.9.9","url":"https://example.invalid/erf.tar.gz","narHash":"sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","by":{"id":"x","name":"Ann"}}' > /var/lib/erf/.update; mv /var/lib/erf/.update /var/lib/erf/update
until_true settled; sees ann '.[0] | .what == "update" and .version == "9.9.9" and .by.name == "Ann" and .failure.reverted == false'
erf deployed; sees ann '.[0] | .what == "deploy" and .by == "root"'
ok "people, an update that did not work, and what root does"

mine=$(as tom history >/dev/null; jq -c '[.lines[] | .by.name] | unique' /tmp/body)
[ "$mine" = '["Tom"]' ] || fail "Tom reads lines of $mine"
does tom history; [ $(jq '[.lines[].what] == ["restart", "sign-in", "sign-in"]' /tmp/body) = true ] || fail "Tom reads $(cat /tmp/body)"
[ $(curl -s -o /dev/null -w '%{http_code}' -H 'X-Erf: 1' localhost/api/history) = 401 ]
ok "Tom reads only his own lines, and nobody without signing in"

file=$H/$(date -u +%Y-%m).jsonl; before=$(sha256sum < $file)
erf() { runuser -u erf -- "$@" 2>/dev/null; }
erf cat $file > /dev/null || fail "control: the dashboard can't read it"
! erf sh -c ": > $file" || fail "the dashboard empties it"
! erf rm -f $file || [ -e $file ] || fail "the dashboard removes it"
! erf mv $H $H.away || fail "the dashboard moves it"
says() { erf $(command -v python3 || echo $(nix build --no-link --print-out-paths nixpkgs#python3Minimal)/bin/python3) -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.connect("/run/erf-run.sock"); s.sendall((sys.argv[1]+"\n").encode()); s.settimeout(20); s.recv(9)' "$1"; }
says 'note {"what":"update","version":"6.6.6","by":"root"}'; says 'note nonsense'
[ "$(sha256sum < $file)" = "$before" ] || fail "the dashboard changes it: $(tail -n 1 $file)"
says 'note {"what":"restart","app":"Fake","by":{"id":"x","name":"Tom"}}'
sees ann '.[0].app == "Fake"'
[ "$(head -c $(($(stat -c %s $file) - $(tail -n 1 $file | wc -c) - 1)) $file | sha256sum)" = "$before" ] || fail "more than one line is different"
ok "whoever has the dashboard can add a line about an app, but not take one away or make up an update"

mount -t tmpfs -o size=4k,mode=0755 tmpfs $H; head -c 4096 /dev/zero > $H/full
does ann apps/checkpast/stop '{}'; does ann apps; [ $(jq .apps.checkpast.running /tmp/body) = false ] || fail "with no space for a line, stopping does not work"
[ ! -s $file ] || fail "control: there was space"
umount $H; ok "with no space left for the history, changes still work"

printf '\n{"time":1,"by":{"id' >> $file
does ann apps/checkpast/start '{}'; sees ann '.[0].what == "start" and .[1].app == "Fake"'
old() { echo $(($(date +%s) - $1 * 86400)); }
line() { printf '\n{"time":%s,"what":"restart","app":"%s","by":null}' $(old $1) $2 >> $H/$(date -u -d @$(old $1) +%Y-%m).jsonl; }
line 364 Almost; line 366 Over; line 430 Long
[ $(ls $H | wc -l) -ge 3 ]
sees ann 'any(.app == "Almost") and all(.app != "Over" and .app != "Long")'
# Two things in one millisecond, and more of those around the end of a page.
now=$(($(date +%s) - 1)); for n in $(seq 120); do printf '\n{"time":%s,"what":"restart","app":"Once%s","by":null}' $now $n >> $file; done
sees ann '[.[].app] | index("Once120") + 1 == index("Once119") and index("Once2") + 1 == index("Once1")'
sed -i '/"app":"Once/d' $file
until_true [ -e /run/systemd/timesync/synchronized ]
# While it starts, a restart is nothing new.
idle; does tom apps/checkpast/restart '{}'; sees ann '.[0].by.name == "Tom"'
! grep -r Long $H || fail "what is far too old is still on the disk"
ok "half a line does not take others along, and a line that is a year old goes"

tom=$(as ann people >/dev/null; jq -r '.[] | select(.name == "Tom").id' /tmp/body); confirms; does ann people/$tom/remove '{}'; [ $(as tom history) = 401 ]
sees ann '.[0].what == "person-remove"'; as ann history > /dev/null; jq -c .lines /tmp/body > /root/check-lines; sync
EOF

reboot_box
box <<'EOF'
until_true curl -sf -o /dev/null localhost/api/session
sees ann '[.[] | select(.by.name? == "Tom")] | length >= 5'
does ann history; jq -c .lines /tmp/body | cmp - /root/check-lines || fail "other lines after the restart"
echo "ok: after a restart of the box it is all there, also what Tom did, who is gone"
EOF
echo PASS
