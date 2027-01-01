#!/usr/bin/env bash
# Ann (Admin) makes a shared folder "Films": the download app may change it, the shelf may read it, and one app doesn't work
# without. She takes it away from each, also with a file open and with a box that can't build, and in the end deletes it.
# Also when the box starts an older system, which gave it to an app. Over the dashboard's API and with `erf folders`.
# What the folder itself keeps apart: checks/183-shared.sh. About 10 minutes.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -u erf-apply -u "erf-run*" -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
since=$SECONDS
ok() { echo "ok: $1 ($((SECONDS - since)) s)"; since=$SECONDS; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
system() { readlink -f /run/current-system; }
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 0.2; done; }
# as <person> <path> [JSON]: prints the status code; the answer is in /tmp/body.
as() { curl -s -m 60 -o /tmp/body -w "%{http_code}" -b /root/check-$1 -c /root/check-$1 -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: ${proof-}" -H "Content-Type: application/json" ${3:+-d "$3"} "localhost/api/$2"; }
refuses() { local code; code=$(as "${@:2}"); [ "$code" = $1 ] || fail "$2: $3 ${4-} returned $code instead of $1: $(cat /tmp/body)"; }
asks() { local code; code=$(as "$@"); [[ $code = 20[02] ]] || fail "$1: $2 returned $code: $(cat /tmp/body)"; }
does() { asks "$@"; settled; }
confirms() { asks ann password/confirm "{\"password\":\"correct horse battery\"}"; proof=$(jq -r .proof /tmp/body); }
# app <app> <jq condition>, folder <jq condition on the list>
app() { asks ann apps; [ "$(jq ".apps.$1 | $2" /tmp/body)" = true ] || fail "$1 is not $2: $(jq -c ".apps.$1" /tmp/body)"; }
works() { local id; for id; do app $id ".healthy and .failure == null"; done; }
folder() { asks ann folders; [ "$(jq "$1" /tmp/body)" = true ] || fail "the folders are not $1: $(cat /tmp/body)"; }
tells() { asks ann history; [ "$(jq ".lines | $1" /tmp/body)" = true ] || fail "the history does not have $1: $(jq -c ".lines[:4]" /tmp/body)"; }
in_app() { d $1 exec $1-web-1 sh -c "$2" 2>&1; }
can() { in_app "$@" >/tmp/out || fail "$1 can not: $2: $(cat /tmp/out)"; }
cannot() { ! in_app "$@" >/tmp/out || fail "$1 can: $2"; }
started() { d $1 inspect -f "{{.State.StartedAt}}" $1-web-1; }
access() { jq -c ".apps.$1.folders" /etc/nixos/state.json; }
# As whoever controls its Docker, which is more than the app itself gets.
sees() { d $1 run --rm -v /data/given/$1:/x "$(image busybox)" grep -q film /x/films/heat 2>/dev/null; }
n=0
# As someone who broke into the dashboard could: past it.
spools() {
  local name=check-183-$((n += 1))-$(date +%s); printf %s "$1" > /tmp/check-request
  runuser -u erf -- sh -c "cat > /run/erf/requests/.$name && mv /run/erf/requests/.$name /run/erf/requests/$name.json" < /tmp/check-request
  until [ -e /var/lib/erf/apply/$name.json ] && [ "$(jq -r .state /var/lib/erf/apply/$name.json)" != applying ]; do sleep 0.2; done
  jq -r ".state + \": \" + .reason" /var/lib/erf/apply/$name.json
}
no_way_in() {
  [ -z "$(findmnt -rno TARGET | grep "^/data/given/$1/" || true)" ] || fail "it is still mounted for $1"
  ! sees $1 || fail "whoever controls its Docker still gets there: $1"
}
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
settled; git checkout -q HEAD -- .
rm -rf apps/check{loader,shelf,picky} /root/check-*; jq '.apps |= del(.checkloader, .checkshelf, .checkpicky) | del(.folders)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
! command -v erf >/dev/null || erf people remove --all --yes
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<'EOF'
btrfs subvolume set-default 5 /data
for dir in /data/{apps,realms}/check{loader,shelf,picky} /data/folders/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
rm -f /var/lib/erf/stopped/check* /var/lib/erf/history/*
# Or the list has them until the next time.
systemctl start erf-disk-usage
EOF
}
on_box test -e /etc/nixos/.git || "$repo/checks/01-skeleton.sh" | tail -n 1
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
busybox=$(image busybox)
# own <app> <port> <name> <what it runs>
own() {
  mkdir -p apps/$1
  printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' "name = \"$3\"" "uid = $((40040 + $2))" "ports.web.port = $2" '[folders.films]' 'kind = "media"' 'name = "Films to use"' 'share = "useful"' > apps/$1/app.toml
  cat > apps/$1/compose.yml <<YML
name: $1
services:
  web:
    image: $busybox
    restart: unless-stopped
    stop_grace_period: 1s
    command: [sh, -c, '$4 exec httpd -f -p $2']
    ports: ["$2:$2"]
    volumes: ["./films:/films", "./config:/config"]
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "$2"], interval: 2s }
YML
}
own checkloader 9981 Loader ''
own checkshelf 9982 Shelf '[ ! -e /films/bad ] || exit 1;'
own checkpicky 9983 Picky '[ -e /films/heat ] || exit 1;'
git add -A; git commit -qm "box: own apps"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }
joins() { asks $1 codes/use "{\"code\":\"$2\",\"password\":\"correct horse battery\",\"device\":\"phone\"$3}"; }
joins ann $(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}") ',"name":"Ann"'
confirms; asks ann people/add '{"name":"Tom"}'; joins tom $(jq -r .code /tmp/body) ""
asks ann apps/checkloader/install '{}'; does ann apps/checkshelf/install '{}'; works checkloader checkshelf
can checkloader "echo mine > /films/own-file"
ok "Ann has a download app and a shelf, each with its own files"

proof=
for bad in '{"name":"a/b"}' '{"name":".."}' '{"name":"Films","limit":"0G"}' '{"name":"Films","limit":"1G;reboot"}' '{}'; do refuses 400 ann folders/add "$bad"; done
refuses 403 tom folders/add '{"name":"Films"}'; refuses 403 tom folders
asks ann folders/add '{"name":"Films","kind":"media","limit":"300M"}'; id=$(jq -r .id /tmp/body)
folder "any(.id == \"$id\" and .busy == \"add\")"; settled
folder ". == [{ id: \"$id\", name: \"Films\", kind: \"media\", limit: \"300M\", used: null, uses: [], busy: null, failure: null }]"
ok "she makes a shared folder"

films="{\"films\":{\"use\":\"$id\",\"can\":\"change\"}}"
refuses 403 ann apps/checkloader/folders "$films"; [ "$(jq -r .code /tmp/body)" = password-needed ] || fail "giving does not ask for the password"
refuses 403 ann apps/checkpicky/install "{\"folders\":$films}"
confirms; refuses 403 tom apps/checkloader/folders "$films"
for bad in '{"other":{"use":"'$id'","can":"read"}}' '{"films":{"use":"nothere","can":"read"}}' '{"films":{"use":"'$id'/../x","can":"read"}}' '{"films":{"use":"'$id'","can":"all"}}' '{}'; do refuses 400 ann apps/checkloader/folders "$bad"; done
refuses 409 ann apps/checkpicky/folders "$films"
does ann apps/checkloader/folders "$films"; works checkloader
can checkloader "echo film > /films/heat; mkdir -p /films/Broken; echo x > /films/Broken/bad"; cannot checkloader "cat /films/own-file"
sees checkloader || fail "control: its Docker does not get there either"
does ann apps/checkshelf/folders "{\"films\":{\"use\":\"$id/Broken\",\"can\":\"read\"}}"
app checkshelf '.failure.action == "folders" and .failure.reverted and .running'; [ "$(access checkshelf)" = null ] || fail "it kept what does not work"
until in_app checkshelf true >/dev/null; do sleep 1; done; cannot checkshelf "cat /films/bad"
ok "the download app may change it; a part that the shelf can't work with is undone"

before=$(started checkloader)
asks ann apps/checkshelf/folders "{\"films\":{\"use\":\"$id\",\"can\":\"read\"}}"; asks ann apps/checkpicky/install "{\"folders\":{\"films\":{\"use\":\"$id\",\"can\":\"read\"}}}"
folder "[.[0].uses[].app] == [\"checkloader\", \"checkpicky\", \"checkshelf\"]"; settled
works checkloader checkshelf checkpicky; [ "$(started checkloader)" = "$before" ] || fail "giving a folder restarts who has it already"
can checkshelf "grep film /films/heat"; cannot checkshelf "echo x > /films/new"
folder '.[0].uses | map([.app, .folder, .folderName, .can]) == [["checkloader", "films", "Films to use", "change"], ["checkpicky", "films", "Films to use", "read"], ["checkshelf", "films", "Films to use", "read"]]'
asks ann apps/checkshelf; jq -e '.sharing | (.isChanging | not) and [.folders[] | [.path, .share, .now.can]] == [["config", null, null], ["films", "useful", "read"]]' /tmp/body >/dev/null || fail "its page has $(jq -c .sharing /tmp/body)"
mkdir -p /data/folders/$id/Kids; systemctl start erf-disk-usage; folder '.[0].used > 0'; folder '.[0].inside | index("Kids") != null'
erf folders | tee /tmp/out; grep -q "  Loader can read and change: as its Films to use" /tmp/out
refuses 409 ann folders/$id/remove '{"understood":true}'
ok "two at once: the shelf reads it, and an app is installed with it; she sees who can do what"

head=$(git rev-parse HEAD)
for bad in '"app":"checkloader","folders":{"films":{"use":"../../etc","can":"change"}}' '"app":"checkloader","folders":{"films":{"use":"'$id'/a\tb","can":"change"}}' \
  '"app":"checkloader","folders":{"../checkshelf/config":{"use":"'$id'","can":"read"}}' '"app":"checkloader","folders":{"nothere":{"use":"'$id'","can":"read"}}' \
  '"app":"checkloader","folders":{"films/in":{"use":"'$id'","can":"read"}}' '"app":"checkloader","folders":{"config":{"use":"gone1234","can":"read"}}' \
  '"app":"folder:'$id'","sharedFolder":null' '"app":"folder:'$id'","sharedFolder":{"name":"Mine","limit":"90%"}' '"app":"folder:../../apps","sharedFolder":null'; do
  result=$(spools "{$bad}"); [[ $result = rejected:* || $result = failed:* ]] || fail "root takes $bad: $result"
done
[ "$(git rev-parse HEAD)" = $head ] || fail "something of it is in git"; [ -s /data/folders/$id/heat ] || fail "the files are gone"
ok "root judges it all again"

proof=
d checkloader exec -d checkloader-web-1 sh -c 'exec 3>> /films/log; while :; do echo x >&3; sleep 0.1; done'; log=/data/folders/$id/log
sleep 1; [ -s $log ] || fail "control: no open file"
before=$(started checkshelf)
asks ann apps/checkloader/folders '{"films":null}'
folder '.[0].leaving == ["checkloader"] and (.[0].uses | all(.app != "checkloader"))'
while [ "$(asks ann apps; jq '.apps.checkloader.busy == null' /tmp/body)" = false ]; do sleep 0.1; done
size=$(stat -c %s $log); no_way_in checkloader; sleep 1; [ $(stat -c %s $log) = $size ] || fail "it goes on writing after it was reported as done"
settled; works checkloader checkshelf; can checkloader "grep mine /films/own-file"; [ "$(access checkloader)" = null ]
[ "$(started checkshelf)" != "$before" ] || fail "the shelf goes on, with whatever the download app handed it open"
tells '.[0] | .what == "folders" and .app == "Loader" and .by.name == "Ann" and .failure == null and .folders == [{ folder: "Films", of: "Films to use", before: "change", after: null }]'
ok "taken away without a password: once that is done, a file that was open is closed, and the app has its own files again"

does ann apps/checkpicky/folders '{"films":null}'; no_way_in checkpicky
app checkpicky '.enabled and (.running | not) and .failure.action == "folders" and (.failure.reverted | not) and (.failure.reason | contains("stays stopped, without its access to \"Films\""))'
asks tom apps; jq -r .apps.checkpicky.failure.reason /tmp/body | tee /tmp/out; grep -q "without its access to a shared folder" /tmp/out || fail "Tom reads which folder"
[ "$(access checkpicky)" = null ] || fail "it got it back"
tells '.[0].what == "stop" and .[0].by == "box" and .[1].by.name == "Ann" and .[1].app == "Picky" and .[1].folders[0].after == null and .[1].failure == null'
asks ann apps/checkpicky/start '{}'; sleep 5; no_way_in checkpicky; asks ann apps/checkpicky/stop '{}'
ok "an app that doesn't work without stays stopped, and says which folder it misses"

erf folders share Films --app checkloader --as films; works checkloader; system > /root/check-older; echo $id > /root/check-id
cp host.nix /root/check-host.nix
printf '{ imports = [ /etc/nixos/none ]; }\n' > host.nix; git add -A; git commit -qm "box: a mistake"
does ann apps/checkloader/folders '{"films":null}'
app checkloader '(.running | not) and (.failure.reverted | not) and (.failure.reason | contains("stays stopped"))'
[ "$(access checkloader)" = null ] || fail "a box that can't build gives it back"
asks ann apps/checkloader/start '{}'; sleep 8; no_way_in checkloader
! d checkloader ps -q 2>/dev/null | grep -q . || fail "it runs again with what was taken away"
app checkloader '.healthy != true and (.failure.reason | contains("take it away once more"))'
tells 'map(select(.what == "folders" and .app == "Loader"))[0].failure.reverted == false'
proof=; refuses 403 ann apps/checkloader/folders "$films"
confirms; does ann apps/checkloader/folders "$films"; app checkloader '.failure.action == "folders"'; [ "$(access checkloader)" = null ] || fail "giving back was not undone"
asks ann apps/checkloader/start '{}'; sleep 8; no_way_in checkloader; app checkloader '.healthy != true'
proof=
cp /root/check-host.nix host.nix; git add -A; git commit -qm "box: without the mistake"
does ann apps/checkloader/folders '{"films":null}'; tells '.[0].what == "folders" and .[0].folders[0].after == null and .[0].failure == null'
asks ann apps/checkloader/start '{}'
for _ in $(seq 60); do asks ann apps; [ "$(jq .apps.checkloader.healthy /tmp/body)" != true ] || break; sleep 1; done
works checkloader; can checkloader "grep mine /films/own-file"; no_way_in checkloader; [ -z "$(ls /var/lib/erf/taken)" ] || fail "left: $(ls /var/lib/erf/taken)"
ok "with a box that can't build, the app stays off until it can; neither Start nor giving it back without success gives it back"
EOF

[[ $target = lima:* ]] || {
  box <<'EOF'
entry=$(basename "$(grep -l "init=$(cat /root/check-older)/" /boot/loader/entries/*.conf | head -n 1)"); bootctl set-oneshot "${entry/+*/.conf}"
EOF
  reboot_box
  box <<'EOF'
until systemctl is-active -q multi-user.target && as ann apps >/dev/null; do sleep 1; done
[ "$(system)" = "$(cat /root/check-older)" ] && jq -e .apps.checkloader.access.films /etc/erf/apps.json >/dev/null || fail "control: this system does not give it"
for _ in $(seq 60); do asks ann apps; [ "$(jq .apps.checkshelf.healthy /tmp/body)" != true ] || break; sleep 1; done
works checkshelf; no_way_in checkloader; asks ann apps/checkloader/start '{}'; sleep 8; no_way_in checkloader
app checkloader '.healthy != true and (.failure.reason | contains("take it away once more"))'
does ann apps/checkloader/folders '{"films":null}'; works checkloader; can checkloader "grep mine /films/own-file"; no_way_in checkloader
[ "$(system)" != "$(cat /root/check-older)" ] && [ -z "$(ls /var/lib/erf/taken)" ] || fail "left: $(ls /var/lib/erf/taken)"
ok "started with an older system, which gives it: the app stays off until it is taken away there too"
EOF
}

box <<'EOF'
id=$(cat /root/check-id) proof=
asks ann folders/add '{"name":"Notes"}'; notes=$(jq -r .id /tmp/body); settled
erf folders unshare Films --app checkshelf --as films; erf folders share Notes --app checkshelf --as config --read-only; confirms
does ann apps/checkshelf/folders "{\"config\":null,\"films\":{\"use\":\"$id/Broken\",\"can\":\"read\"}}"
app checkshelf '(.running | not) and (.failure.reason | contains("without its access to"))'; no_way_in checkshelf
tells '.[0].what == "stop" and (.[1] | .failure.reverted and (.folders | map([.folder, .after]) == [["Films/Broken", "read"]])) and (.[2] | .failure == null and (.folders | map([.folder, .after]) == [["Notes", null]]))'
asks ann apps/checkshelf/start '{}'
ok "giving one and taking another in one go, and it fails: the history has what did happen"

cat > /tmp/as-now.ts <<'TS'
import { foldersAsNow } from "/var/lib/erf-src/packages/contract/request.ts";
const [films, kids] = [{ use: "k3f9", can: "change" }, { use: "k3f9/Kids", can: "read" }];
const old = { apps: { a: { enabled: true, folders: { x: films, y: films } }, b: { enabled: true, folders: { x: films } } }, folders: { k3f9: { name: "Films" }, gone: {} } };
const now = { apps: { a: { enabled: true, folders: { x: kids } }, b: { enabled: false, folders: { x: films } } }, folders: { k3f9: { name: "Films" }, made: {} } };
console.log(JSON.stringify(foldersAsNow(old, now)));
TS
nix run nixpkgs#bun -- /tmp/as-now.ts > /tmp/out
jq -e '.state == { apps: { a: { enabled: true, folders: { x: { use: "k3f9/Kids", can: "read" } } }, b: { enabled: true } }, folders: { k3f9: { name: "Films" }, made: {} } } and .leftOut == ["a: Films", "a: Films", "b: Films"]' /tmp/out >/dev/null || fail "settings from a backup bring back $(cat /tmp/out)"
ok "settings from a backup of this box: the shared folders of now, and no more access than now"

jq --arg use "$id/ Kids" '.apps.checkshelf.folders.films = { use: $use, can: "read" }' state.json > /tmp/state.json; cp /tmp/state.json state.json; git commit -qam "box: by hand"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }
findmnt -rno TARGET | grep -q "^/data/given/checkshelf/" || fail "control: it is not mounted"
folder 'any(.id == "'$id'" and (.uses | map(.app) == ["checkshelf"]))'; refuses 409 ann folders/$id/remove '{"understood":true}'
erf folders unshare Films --app checkshelf --as films; no_way_in checkshelf; [ -s /data/folders/$id/heat ]; erf folders remove Notes --yes
erf folders share Films --app checkshelf --as films --read-only; works checkshelf
ok "written in state.json by hand, in a way that nobody can ask for: it counts too"

does ann apps/checkshelf/remove '{}'; [ "$(jq -c .apps.checkshelf state.json)" = '{"enabled":false}' ] || fail "left: $(jq -c .apps.checkshelf state.json)"
tells '.[0].what == "remove" and .[0].folders[0].after == null'; folder '.[0].uses == []'
does ann apps/checkshelf/install '{}'; works checkshelf; cannot checkshelf "cat /films/heat"
ok "removing an app ends its access, also when it is installed again"

confirms; asks ann apps/checkshelf/folders "{\"films\":{\"use\":\"$id\",\"can\":\"read\"}}"
result=$(spools '{"app":"folder:'$id'","sharedFolder":null}'); [[ $result = failed:*Shelf* ]] || fail "deleted while someone gave it: $result"
settled; works checkshelf; can checkshelf "grep film /films/heat"
erf folders unshare Films --app checkshelf --as films
proof=; refuses 409 ann folders/$id/remove '{}'; jq -e '.warning | contains("All files in Films go")' /tmp/body >/dev/null || fail "it does not say what goes"
refuses 403 ann folders/$id/remove '{"understood":true}'
! erf folders remove Films <<< Films 2>/dev/null || fail "it does not ask for --yes without a terminal"
[ -s /data/folders/$id/heat ] || fail "the files went before she said so"
# Linux doesn't delete the one that the disk opens with.
btrfs subvolume set-default /data/folders/$id
! erf folders remove Films --yes 2>/dev/null || fail "it says that the files are gone"
folder '.[0] | .name == "Films" and .gone == "files-left"'; refuses 400 ann apps/checkloader/folders "{\"films\":{\"use\":\"$id\",\"can\":\"read\"}}"
btrfs subvolume set-default 5 /data
erf folders remove Films --yes; [ ! -e /data/folders/$id ] || fail "the files are still there"
folder '. == []'; tells '.[0].what == "folder-remove" and .[0].by == "root" and .[0].failure == null and .[1].what == "folder-remove" and .[1].folder == "Films" and .[1].failure != null'
erf folders add "Our notes" --limit 10%; folder 'map([.name, .limit, .kind]) == [["Our notes", "10%", null]]'
asks tom history; ! grep -q Films /tmp/body || fail "Tom reads what Ann did"
ok "nobody deletes it while an app is given it; after her yes it goes, with its files"
EOF
echo PASS
