#!/usr/bin/env bash
# 182-catalog.sh <app>: installs an app of the catalog, puts something in it as its own page would, and looks whether that
# is still there after a restart of the box, after restoring a backup, and after restoring it to a box without its data.
# A new app needs two functions here: <app>_fill and <app>_has. One with [inputs] three more: <app>_chooses and
# <app>_replaces print what is entered when installing and after it, as JSON, and <app>_replaced looks whether it has that.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
app=${1:?usage: 182-catalog.sh <app>}
grep -q "^${app}_fill()" "$0" || { echo "FAIL: no ${app}_fill in $0" >&2; exit 1; }
. "$repo/checks/target.sh"
start=$(date +%s)
ok() { echo "ok: $1 ($((($(date +%s) - start) / 60)) min)"; }

out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; exit 1; }

lib="set -euo pipefail; app=$app; $realm_lib"'
S=/var/lib/erf/secrets SOCK="--unix-socket /run/erf-dashboard/admin.sock"
fail() { echo "FAIL: $1"; systemctl --no-pager -n 0 status erf-app-$app | head -n 5; journalctl -u erf-apply -u erf-backup -n 20 --no-pager -o cat; exit 1; }
idle() { for _ in $(seq 1200); do [ -z "$(ls /run/erf/requests)" ] && [ ! -e /var/lib/erf/inflight.json ] && return; sleep 0.5; done; fail "erf-apply does not finish"; }
backups() { curl -sf $SOCK localhost/api/backups | jq -e "$1" > /dev/null; }
port=$(jq -r .apps.$app.port /etc/erf/apps.json) uid=$(id -u erf-$app)
# json <path> [curl option]...: of the app, signed in once there is a $token
scheme=Bearer token=
json() { local path=$1; shift; curl -sSf --max-time 120 -H "Authorization: $scheme $token" "$@" "localhost:$port$path"; }
post() { local path=$1 body=$2; shift 2; json "$path" -H "Content-Type: application/json" -d "$body" "$@"; }
# until_ <seconds> <command>...
until_() { local n=$1; shift; for _ in $(seq $n); do ! "$@" > /dev/null 2>&1 || return 0; sleep 1; done; return 1; }
# asks <name> <JSON>: of erf-apply, as the dashboard does
asks() {
  local id=check-182-$1 status=/var/lib/erf/apply/check-182-$1.json; rm -f $status
  jq -c --arg app $app "{ app: \$app } + ." <<<"$2" > /run/erf/requests/.$id; mv /run/erf/requests/.$id /run/erf/requests/$id.json
  until grep -qE "\"state\": \"(applied|failed|reverted|rejected)\"" $status 2>/dev/null; do sleep 1; done
  grep -q "\"state\": \"applied\"" $status || { cat $status; fail "$app $1"; }
}
set_enabled() { asks $1 "{\"enabled\":$1}"; }
has_inputs() { declare -F ${app}_chooses > /dev/null; }

hermes_chooses() { echo "{\"PASSWORD\":\"first horse\"}"; }
# With the last one, unless it says which.
hermes_sign_in() { post /auth/password-login "{\"provider\":\"basic\",\"username\":\"hermes\",\"password\":\"${1:-$(cat /root/check-182-password)}\"}" -c /root/check-182-cookies > /dev/null; }
hermes_fill() {
  rm -rf /root/check-182-*; echo "first horse" > /root/check-182-password
  hermes_sign_in; local as="-b /root/check-182-cookies"
  post /api/profiles/default/soul "{\"content\":\"You are Emma.\"}" -X PUT $as > /dev/null
  post /api/env "{\"key\":\"OPENROUTER_API_KEY\",\"value\":\"check-182-no-key\"}" -X PUT $as > /dev/null
  # The page must not depend on a file that Hermes itself writes.
  post /api/config "{\"config\":{\"webapp\":{\"enabled\":false}}}" -X PUT $as > /dev/null
}
# hermes_code [curl option]...: what someone gets who asks for the keys
hermes_code() { curl -s -o /dev/null -w "%{http_code}" "$@" localhost:$port/api/env; }
hermes_has() {
  [ "$(hermes_code)" = 401 ] || return 1
  hermes_sign_in; local as="-b /root/check-182-cookies"
  json /api/profiles/default/soul $as | jq -e ".content == \"You are Emma.\"" > /dev/null || return 1
  json /api/env $as | jq -e ".OPENROUTER_API_KEY.is_set" > /dev/null
}
hermes_replaces() {
  hermes_sign_in; cp /root/check-182-cookies /root/check-182-before; echo "second horse" > /root/check-182-password
  [ "$(hermes_code -b /root/check-182-before)" = 200 ] && echo "{\"PASSWORD\":\"second horse\"}"
}
hermes_replaced() {
  [ "$(hermes_code -b /root/check-182-before)" = 401 ] || { echo "who was signed in still is"; return 1; }
  ! hermes_sign_in "first horse" 2> /dev/null || { echo "lets in with the old password"; return 1; }
}

audiobookshelf_sign_in() { token=$(post /login "{\"username\":\"ann\",\"password\":\"correct horse\"}" | jq -r .user.accessToken); }
audiobookshelf_fill() {
  post /init "{\"newRoot\":{\"username\":\"ann\",\"password\":\"correct horse\"}}" > /dev/null; audiobookshelf_sign_in
  local library; library=$(post /api/libraries "{\"name\":\"Books\",\"mediaType\":\"book\",\"provider\":\"google\",\"folders\":[{\"fullPath\":\"/audiobooks\"}]}")
  d $app exec $app-audiobookshelf-1 ffmpeg -loglevel error -y -f lavfi -i "sine=duration=5" /tmp/book.mp3
  d $app exec $app-audiobookshelf-1 cat /tmp/book.mp3 > /root/check-182-file
  json /api/upload -F title=Emma -F author=Austen -F "library=$(jq -r .id <<<"$library")" -F "folder=$(jq -r ".folders[0].id" <<<"$library")" -F "0=@/root/check-182-file;filename=emma.mp3" > /dev/null
}
audiobookshelf_has() {
  audiobookshelf_sign_in
  local library book; library=$(json /api/libraries | jq -er ".libraries[0].id")
  book=$(json /api/libraries/$library/items | jq -er ".results[] | select(.media.metadata.title == \"Emma\") | .id")
  json /api/items/$book/file/$(json "/api/items/$book?expanded=1" | jq -er ".libraryFiles[0].ino") | cmp - /root/check-182-file
}

immich_sign_in() { token=$(post /api/auth/login "{\"email\":\"ann@example.com\",\"password\":\"correct horse\"}" | jq -r .accessToken); }
immich_fill() {
  post /api/auth/admin-sign-up "{\"email\":\"ann@example.com\",\"password\":\"correct horse\",\"name\":\"Ann\"}" > /dev/null; immich_sign_in
  d $app exec $app-immich-server-1 ffmpeg -loglevel error -y -f lavfi -i testsrc=size=1600x1200 -frames:v 1 /tmp/photo.jpg
  d $app exec $app-immich-server-1 cat /tmp/photo.jpg > /root/check-182-file
  json /api/assets -F "assetData=@/root/check-182-file;filename=photo.jpg" -F deviceAssetId=1 -F deviceId=check -F fileCreatedAt=2026-01-01T00:00:00Z -F fileModifiedAt=2026-01-01T00:00:00Z | jq -er .id > /root/check-182-photo
  # Downloads a model first.
  until_ 600 immich_finds || { post /api/search/smart "{\"query\":\"stripes\"}"; return 1; }
}
immich_finds() { post /api/search/smart "{\"query\":\"stripes\"}" | jq -e ".assets.items | length == 1"; }
immich_has() {
  immich_sign_in
  json /api/assets/$(cat /root/check-182-photo)/thumbnail > /dev/null
  json /api/assets/$(cat /root/check-182-photo)/original | cmp - /root/check-182-file
}

# page <path> [curl option]...: for apps without an API to sign in to, with cookies as a browser has them
page() { json "$@" -L -b /root/check-182-cookies -c /root/check-182-cookies; }

paperless_chooses() { echo "{\"LANGUAGES\":\"nld eng\"}"; }
paperless_replaces() { echo "{\"LANGUAGES\":\"nld pol\"}"; }
# With letters that English does not have.
paperless_replaced() {
  paperless_scan "Zażółć gęślą jaźń" > /root/check-182-pol.png
  json /api/documents/post_document/ -F "document=@/root/check-182-pol.png" > /dev/null
  until_ 120 paperless_read "Zażółć"
}
paperless_read() { json "/api/documents/?query=$(jq -rn --arg word "$1" "\$word | @uri")" | jq -e --arg word "$1" ".results | length == 1 and (.[0].content | contains(\$word))" > /dev/null; }
paperless_sign_in() { scheme=Bearer; token=$(post /api/token/ "{\"username\":\"ann\",\"password\":\"correct horse\"}" | jq -r .token); scheme=Token; }
paperless_fill() {
  rm -f /root/check-182-cookies
  local csrf; csrf=$(page /accounts/signup/ | grep -oP "csrfmiddlewaretoken\" value=\"\K[^\"]+" | head -n 1)
  page /accounts/signup/ -d "csrfmiddlewaretoken=$csrf" -d username=ann -d email=ann@example.com --data-urlencode "password1=correct horse" --data-urlencode "password2=correct horse" > /dev/null
  paperless_sign_in
  paperless_scan "Invoice from the plumber" > /root/check-182-file
  json /api/documents/post_document/ -F "document=@/root/check-182-file;filename=plumber.png" > /dev/null
  paperless_scan "Eén patiënt, geïnd" > /root/check-182-nld.png
  json /api/documents/post_document/ -F "document=@/root/check-182-nld.png" > /dev/null
  paperless_scan "Letter from the school" | d $app exec -i $app-webserver-1 sh -c "cat > /tmp/school.png; chown paperless: /tmp/school.png; mv /tmp/school.png ../consume/"
}
paperless_scan() {
  d $app exec $app-webserver-1 python3 -c "
import sys; from PIL import Image, ImageDraw, ImageFont
page = Image.new(\"RGB\", (1240, 1754), \"white\"); ImageDraw.Draw(page).text((100, 200), sys.argv[1], \"black\", ImageFont.truetype(\"LiberationSerif-Regular.ttf\", 60)); page.save(sys.stdout.buffer, \"PNG\", dpi=(150, 150))" "$1"
}
paperless_has() {
  paperless_sign_in
  json "/api/documents/?query=school" | jq -e ".count == 1" > /dev/null && paperless_read "patiënt" &&
    json /api/documents/$(json "/api/documents/?query=plumber" | jq -er ".results[0].id")/download/?original=true | cmp - /root/check-182-file
}

freshrss_csrf() { grep -oP "csrf\":\"\K[^\"]+"; }
freshrss_sign_in() {
  rm -f /root/check-182-cookies; csrf=$(page "/i/?c=auth&a=login" | freshrss_csrf)
  csrf=$(page "/i/?c=auth&a=login" -d "_csrf=$csrf" -d username=ann --data-urlencode "passwordPlain=correct horse" | freshrss_csrf)
}
freshrss_fill() {
  rm -f /root/check-182-cookies; page /i/ > /dev/null
  page "/i/?step=0" -d language=en > /dev/null
  page "/i/?step=2" -d type=sqlite > /dev/null
  page "/i/?step=3" -d default_user=ann -d auth_type=form --data-urlencode "passwordPlain=correct horse" > /dev/null
  page "/i/?step=5" > /dev/null
  freshrss_sign_in
  page "/i/?c=feed&a=add" -d "_csrf=$csrf" --data-urlencode url_rss=https://nixos.org/blog/announcements-rss.xml > /dev/null
}
freshrss_has() { freshrss_sign_in; page "/i/?a=normal&get=a&state=3" | grep "NixOS [0-9.]* released" > /dev/null; }

forgejo_git() { GIT_SSH_COMMAND="ssh -i /root/check-182-key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/root/check-182-known" git -c user.name=ann -c user.email=ann@example.com "$@"; }
forgejo_register() { page /user/sign_up -d user_name=$1 -d email=$1@example.com --data-urlencode "password=correct horse" --data-urlencode "retype=correct horse"; }
forgejo_sign_in() { scheme=Basic token=$(printf "%s:correct horse" $1 | base64); }
forgejo_fill() {
  rm -rf /root/check-182-*
  forgejo_register ann > /dev/null; rm -f /root/check-182-cookies; forgejo_register bob > /dev/null
  forgejo_sign_in bob; ! json /api/v1/user > /dev/null 2>&1 || { echo "lets in who comes second"; return 1; }
  forgejo_sign_in ann; json /api/v1/user | jq -e .is_admin > /dev/null || { echo "the first does not manage it"; return 1; }
  ssh-keygen -q -t ed25519 -N "" -f /root/check-182-key
  post /api/v1/user/keys "{\"title\":\"laptop\",\"key\":\"$(cat /root/check-182-key.pub)\"}" > /dev/null
  post /api/v1/user/repos "{\"name\":\"garden\"}" > /root/check-182-repo
  [ "$(jq -r .clone_url /root/check-182-repo)" = "http://$(hostname).local:$port/ann/garden.git" ] || { echo "shows another address"; return 1; }
  head -c 300000 /dev/urandom > /root/check-182-file
  git init -q -b main /root/check-182-work; cp /root/check-182-file /root/check-182-work/plan
  forgejo_git -C /root/check-182-work add plan; forgejo_git -C /root/check-182-work commit -qm plan
  forgejo_git -C /root/check-182-work push -q "$(jq -r .ssh_url /root/check-182-repo)" main
}
forgejo_has() {
  rm -rf /root/check-182-clone; forgejo_sign_in ann
  forgejo_git clone -q "$(jq -r .ssh_url /root/check-182-repo)" /root/check-182-clone && cmp /root/check-182-clone/plan /root/check-182-file &&
    json /ann/garden/raw/branch/main/plan | cmp - /root/check-182-file
}

karakeep_chooses() { echo "{\"OPENAI_API_KEY\":\"check-182-no-key\"}"; }
karakeep_replaces() {
  karakeep_config ".inference.isConfigured and (.auth.disableSignups | not)" && echo "{\"OPENAI_API_KEY\":null,\"DISABLE_SIGNUPS\":\"true\"}"
}
karakeep_replaced() {
  karakeep_config "(.inference.isConfigured | not) and .auth.disableSignups" || { echo "does not have what was chosen"; return 1; }
  ! karakeep_sign_up bob > /dev/null 2>&1 || { echo "lets others make an account"; return 1; }
}
karakeep_config() { json /api/trpc/config.clientConfig | jq -e ".result.data.json | $1" > /dev/null; }
karakeep_sign_up() { post /api/auth/sign-up/email "{\"name\":\"$1\",\"email\":\"$1@example.com\",\"password\":\"correct horse\"}"; }
karakeep_sign_in() {
  # A name can be used once.
  token=$(post /api/trpc/apiKeys.exchange "{\"json\":{\"keyName\":\"$(date +%s%N)\",\"email\":\"ann@example.com\",\"password\":\"correct horse\"}}" | jq -er .result.data.json.key)
}
karakeep_fill() {
  rm -rf /root/check-182-*
  karakeep_sign_up ann | jq -e ".user.role == \"admin\"" > /dev/null || { echo "the first does not manage it"; return 1; }
  karakeep_sign_in
  post /api/v1/bookmarks "{\"type\":\"link\",\"url\":\"https://nixos.org/\"}" | jq -er .id > /root/check-182-page
  until_ 180 karakeep_saved || { json /api/v1/bookmarks/$(cat /root/check-182-page); return 1; }
  json /api/assets/$(cat /root/check-182-picture) > /root/check-182-file
}
# With a picture of it, which takes its browser.
karakeep_saved() { json /api/v1/bookmarks/$(cat /root/check-182-page) | jq -er ".content | select(.crawlStatus == \"success\") | .screenshotAssetId // empty" > /root/check-182-picture; }
karakeep_has() {
  karakeep_sign_in
  json "/api/v1/bookmarks/search?q=reproducible" | jq -e ".bookmarks | length == 1" > /dev/null &&
    json /api/assets/$(cat /root/check-182-picture) | cmp - /root/check-182-file
}

romm_chooses() { echo "{\"IGDB_CLIENT_ID\":\"check182\",\"IGDB_CLIENT_SECRET\":\"check-182-no-key\",\"STEAMGRIDDB_API_KEY\":\"check-182-no-key\"}"; }
romm_replaces() {
  romm_uses "[true,true,false,false,true]" && echo "{\"IGDB_CLIENT_ID\":null,\"IGDB_CLIENT_SECRET\":null,\"SCREENSCRAPER_USER\":\"check182\",\"SCREENSCRAPER_PASSWORD\":\"check-182-no-key\",\"RETROACHIEVEMENTS_API_KEY\":\"check-182-no-key\"}"
}
romm_replaced() { romm_uses "[false,true,true,true,true]"; }
romm_uses() {
  local now; now=$(json /api/heartbeat | jq -c ".METADATA_SOURCES | [.IGDB_API_ENABLED, .STEAMGRIDDB_API_ENABLED, .SS_API_ENABLED, .RA_API_ENABLED, .HASHEOUS_API_ENABLED]")
  [ "$now" = "$1" ] || { echo "uses $now" >&2; return 1; }
}
romm_sign_in() { scheme=Basic token=$(printf "ann:correct horse" | base64); json /api/users/me; }
romm_user() { post /api/users "{\"username\":\"$1\",\"email\":\"$1@example.com\",\"password\":\"correct horse\",\"role\":\"admin\"}"; }
romm_fill() {
  rm -rf /root/check-182-*
  romm_user ann > /dev/null; ! romm_user bob > /dev/null 2>&1 || { echo "lets in who comes second"; return 1; }
  romm_sign_in > /dev/null
  json /api/setup/platforms -H "Content-Type: application/json" -d "[\"gb\"]" > /dev/null
  local platform upload; platform=$(post /api/platforms "{\"fs_slug\":\"gb\"}" | jq -er .id)
  head -c 32768 /dev/urandom > /root/check-182-file
  upload=$(json /api/roms/upload/start -X POST -H "x-upload-platform: $platform" -H "x-upload-filename: garden.gb" -H "x-upload-total-size: 32768" -H "x-upload-total-chunks: 1" | jq -er .upload_id)
  json /api/roms/upload/$upload -X PUT -H "x-chunk-index: 0" -H "Content-Type: application/octet-stream" --data-binary @/root/check-182-file > /dev/null
  json /api/roms/upload/$upload/complete -X POST > /dev/null
  # As its page does after an upload.
  post /api/tasks/scan "{\"type\":\"quick\"}" > /dev/null
  until_ 60 romm_game .id || return
  d $app exec $app-romm-1 python3 -c "import sys; from PIL import Image; Image.new(\"RGB\", (600, 800), \"green\").save(sys.stdout.buffer, \"PNG\")" > /root/check-182-cover.png
  json /api/roms/$(romm_game .id) -X PUT -F "artwork=@/root/check-182-cover.png" > /dev/null
  json $(romm_game .path_cover_large) > /root/check-182-cover
}
romm_game() { json /api/roms | jq -er ".items[] | select(.fs_name == \"garden.gb\") | $1 | select(. != \"\")" | cut -d "?" -f 1; }
romm_has() {
  romm_sign_in > /dev/null
  json /api/roms/$(romm_game .id)/content/garden.gb | cmp - /root/check-182-file &&
    json $(romm_game .path_cover_large) | cmp - /root/check-182-cover
}
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
idle; ! jq -e ".apps.$app.enabled" /etc/nixos/state.json > /dev/null || set_enabled false
systemctl stop "user@$uid.service" 2>/dev/null || true
systemctl stop erf-backup erf-backup-config 2>/dev/null || true
# A box that was never backed up, or it misses the backups it had.
rm -rf /data/apps/$app /data/.backup /var/cache/erf-backup /var/lib/erf/backup/* /var/lib/check-182 $S/apps/$app.env $S/recovery-code* $S/.recovery* $S/*-backup-*; mkdir -p /var/lib/check-182/box
echo key:secret > $S/$(hostname)-backup-s3; chmod 600 $S/$(hostname)-backup-s3
cd /etc/nixos; cp host.nix host-base.nix
cat > host.nix <<'NIX'
{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  systemd.services.check-s3 = {
    wantedBy = [ "multi-user.target" ];
    script = "exec ${pkgs.rclone}/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-182";
  };
  erf.backup.places.s3.repository = "s3:http://127.0.0.1:9024/box";
}
NIX
git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: check 182"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch 2>&1 || { tail -n 20 /tmp/switch; fail "the switch failed"; }
EOF
ok "a box with a backup place"

box <<'EOF'
if has_inputs; then asks install "{\"enabled\":true,\"inputs\":$(${app}_chooses)}"; else set_enabled true; fi
systemctl is-active -q erf-app-$app || fail "$app does not run"
${app}_fill || fail "cannot fill $app"
until_ 120 ${app}_has || fail "$app does not have what was put in it"
d $app ps --format "{{.Names}} {{.Status}}"
echo "memory: $(($(cat $(slice $app)/memory.peak) / 1048576)) MB at most"
if has_inputs; then
  new=$(${app}_replaces) || fail "$app does not have what was chosen when installing"
  before=$(date +%s); asks replace "{\"inputs\":$new}"; echo "replaced in $(($(date +%s) - before)) s"
  ${app}_replaced || fail "$app does not have what replaces it"
  until_ 60 ${app}_has || fail "gone after replacing what was chosen"
fi
EOF
ok "installed, with something in it"

reboot_box
box <<'EOF'
until_ 600 systemctl is-active -q erf-app-$app || fail "$app does not start with the box"
until_ 60 ${app}_has || fail "gone after a restart"
EOF
ok "still there after a restart of the box"

box <<'EOF'
# Also what people have to choose.
for folder in $(curl -sf $SOCK localhost/api/backups | jq -r ".apps.$app.folders | to_entries[] | select(.value.on == false and .value.policy == \"optional\") | .key"); do
  curl -sf $SOCK -d "{\"folder\":\"$folder\"}" localhost/api/backups/apps/$app/on > /dev/null || fail "cannot back up $folder"; sleep 2; idle
done
until_ 300 ${app}_has || fail "gone after changing what is backed up"
systemctl start erf-backup-config; systemctl start erf-backup
backups ".apps.$app | .warning == null and (.backups | length) >= 1" || fail "no backup: $(curl -s $SOCK localhost/api/backups | jq -c ".apps.$app")"
erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore"; }
until_ 300 ${app}_has || fail "gone after restoring"
EOF
ok "restored"

box <<'EOF'
systemctl stop erf-app-$app.target "user@$uid.service"
rm -rf /data/apps/$app
erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore to a box without its data"; }
until_ 300 ${app}_has || fail "gone after restoring to a box without its data"
set_enabled false
EOF
ok "restored to a box without its data"
echo PASS
