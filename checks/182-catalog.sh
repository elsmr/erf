#!/usr/bin/env bash
# 182-catalog.sh <app>: installs an app of the catalog, puts something in it as its own page would, and looks whether that
# is still there after a restart of the box, after restoring a backup, and after restoring it to a box without its data.
# A new app needs two functions here: <app>_fill and <app>_has. One with [inputs] three more: <app>_chooses and
# <app>_replaces print what is entered when installing and after it, as JSON, and <app>_replaced looks whether it has that.
# One with [account]: <app>_changes, if people can, gives it another password as someone does in the app, and <app>_has signs in.
# One with [needs.https] is installed by Ann, on a box that gets an address for it, and she signs in with the box.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
app=${1:?usage: 182-catalog.sh <app>}
grep -q "^${app}_fill()" "$0" || { echo "FAIL: no ${app}_fill in $0" >&2; exit 1; }
. "$repo/checks/target.sh"
start=$(date +%s)
ok() { echo "ok: $1 ($((($(date +%s) - start) / 60)) min)"; }

out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; exit 1; }

lib="app=$app; $realm_lib$story_lib$own_address_lib"'
S=/var/lib/erf/secrets SOCK="--unix-socket /run/erf-dashboard/admin.sock"
fail() { echo "FAIL: $1"; systemctl --no-pager -n 0 status erf-app-$app | head -n 5; journalctl -u erf-apply -u erf-backup -n 20 --no-pager -o cat; exit 1; }
idle() { for _ in $(seq 1200); do [ -z "$(ls /run/erf/requests)" ] && [ ! -e /var/lib/erf/inflight.json ] && return; sleep 0.5; done; fail "erf-apply does not finish"; }
backups() { curl -sf $SOCK localhost/api/backups | jq -e "$1" > /dev/null; }
port=$(jq -r ".apps.$app | .port // first(.ports[].port)" /etc/erf/apps.json) uid=$(id -u erf-$app)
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
# Of the account that the box made: name, password or key
account() { curl -sf $SOCK -d "{}" localhost/api/apps/$app/account | jq -er ".$1"; }
has_account() { [ "$(jq -r .apps.$app.hasAccount /etc/erf/apps.json)" = true ]; }
password() { cat /var/lib/check-182-password; }
has_inputs() { declare -F ${app}_chooses > /dev/null; }

needs_https() { jq -e .apps.$app.needsHttps /etc/erf/apps.json > /dev/null; }
# lives_at <address or null> <name>: the name is what apps know the box by, as they would refuse our certificate.
lives_at() {
  jq --argjson address "$1" ".address = \$address" /etc/nixos/state.json > /root/state.json; cp /root/state.json /etc/nixos/state.json
  echo "{ imports = [ ./host-182.nix ]; erf.oauth.address = \"http://$2\"; erf.extraNames = [ \"other.local\" ]; }" > /etc/nixos/host.nix
  switch; until_true sees apps true
}
# at_home [curl option]...: as a browser there
at_home() { ip netns exec check-home curl -sS --max-time 30 --cacert $ca --resolve "$app.$domain:443:$me" --resolve "$(hostname).local:80:$me" --resolve "other.local:80:$me" -b /root/check-182-cookies -c /root/check-182-cookies "$@"; }
leads_to() { at_home -o /dev/null -w "%{redirect_url}" "$@"; }
# enters_box <person>: at the name by which apps know it now
enters_box() {
  local at; at=$(jq -r .oauth.address /etc/erf/apps.json); rm -f /root/check-182-cookies
  at_home -f -o /dev/null -H "Origin: $at" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"$1\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" $at/api/sign-in
}

hermes_sign_in() { post /auth/password-login "{\"provider\":\"basic\",\"username\":\"admin\",\"password\":\"$(password)\"}" -c /root/check-182-cookies > /dev/null; }
hermes_fill() {
  rm -rf /root/check-182-*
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
audiobookshelf_sign_in() { token=$(post /login "{\"username\":\"admin\",\"password\":\"$(password)\"}" | jq -r .user.accessToken); }
audiobookshelf_fill() {
  audiobookshelf_sign_in
  local library; library=$(post /api/libraries "{\"name\":\"Books\",\"mediaType\":\"book\",\"provider\":\"google\",\"folders\":[{\"fullPath\":\"/audiobooks\"}]}")
  d $app exec $app-audiobookshelf-1 ffmpeg -loglevel error -y -f lavfi -i "sine=duration=5" /tmp/book.mp3
  d $app exec $app-audiobookshelf-1 cat /tmp/book.mp3 > /root/check-182-file
  json /api/upload -F title=Emma -F author=Austen -F "library=$(jq -r .id <<<"$library")" -F "folder=$(jq -r ".folders[0].id" <<<"$library")" -F "0=@/root/check-182-file;filename=emma.mp3" > /dev/null
}
audiobookshelf_changes() { audiobookshelf_sign_in; json /api/me/password -X PATCH -H "Content-Type: application/json" -d "{\"password\":\"$(password)\",\"newPassword\":\"$1\"}" > /dev/null; }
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
  forgejo_register ann > /dev/null
  forgejo_sign_in ann; json /api/v1/user | jq -e .is_admin > /dev/null || { echo "the first does not manage it"; return 1; }
  forgejo_push || return
  [ "$(jq -r .clone_url /root/check-182-repo)" = "http://$(hostname).local:$port/ann/garden.git" ] || { echo "shows another address"; return 1; }
}
# With a key over SSH, as whoever is signed in. Gitea has the same API.
forgejo_push() {
  ssh-keygen -q -t ed25519 -N "" -f /root/check-182-key
  post /api/v1/user/keys "{\"title\":\"laptop\",\"key\":\"$(cat /root/check-182-key.pub)\"}" > /dev/null
  post /api/v1/user/repos "{\"name\":\"garden\"}" > /root/check-182-repo
  head -c 300000 /dev/urandom > /root/check-182-file
  git init -q -b main /root/check-182-work; cp /root/check-182-file /root/check-182-work/plan
  forgejo_git -C /root/check-182-work add plan; forgejo_git -C /root/check-182-work commit -qm plan
  forgejo_git -C /root/check-182-work push -q "$(jq -r .ssh_url /root/check-182-repo)" main
}
forgejo_has() { forgejo_sign_in ann; forgejo_pull ann; }
# forgejo_pull <whose>
forgejo_pull() {
  rm -rf /root/check-182-clone
  forgejo_git clone -q "$(jq -r .ssh_url /root/check-182-repo)" /root/check-182-clone && cmp /root/check-182-clone/plan /root/check-182-file &&
    json /$1/garden/raw/branch/main/plan | cmp - /root/check-182-file
}

gitea_sign_in() { scheme=Basic token=$(printf "admin:%s" "$(password)" | base64); json /api/v1/user | jq -e .is_admin > /dev/null; }
gitea_fill() {
  rm -rf /root/check-182-*
  page /user/sign_up | grep "name=\"retype\"" > /dev/null && { echo "lets anyone make an account"; return 1; }
  gitea_sign_in; forgejo_push
}
gitea_changes() { gitea_sign_in; post /api/v1/admin/users/admin "{\"password\":\"$1\",\"must_change_password\":false}" -X PATCH > /dev/null; }
gitea_has() { gitea_sign_in && forgejo_pull admin; }

karakeep_chooses() { echo "{\"OPENAI_API_KEY\":\"check-182-no-key\"}"; }
karakeep_replaces() {
  karakeep_config .inference.isConfigured && echo "{\"OPENAI_API_KEY\":null}"
}
karakeep_replaced() {
  karakeep_config "(.inference.isConfigured | not)" || { echo "does not have what was chosen"; return 1; }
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

# What Jellyfin wants to know of every device, before someone signs in on it too.
jellyfin_as() { scheme=MediaBrowser token="Client=\"check\", Device=\"check\", DeviceId=\"check\", Version=\"1\"${1:+, Token=\"$1\"}"; }
jellyfin_sign_in() { jellyfin_as; jellyfin_as "$(post /Users/AuthenticateByName "{\"Username\":\"admin\",\"Pw\":\"$(password)\"}" | jq -er .AccessToken)"; }
# Not by its name: it takes that from the internet, of a film with one like it.
jellyfin_film() { json "/Items?recursive=true&includeItemTypes=Movie" | jq -er ".Items[0].Id"; }
jellyfin_fill() {
  ! json /Startup/User > /dev/null 2>&1 || { echo "lets anyone set it up"; return 1; }
  jellyfin_sign_in
  d $app exec $app-$app-1 sh -c "mkdir -p \"/films/Garden (2020)\" && /usr/lib/jellyfin-ffmpeg/ffmpeg -loglevel error -y -f lavfi -i testsrc=duration=2 \"/films/Garden (2020)/Garden (2020).mp4\"" || return
  d $app exec $app-$app-1 cat "/films/Garden (2020)/Garden (2020).mp4" > /root/check-182-file
  post "/Library/VirtualFolders?name=Films&collectionType=movies&paths=/films&refreshLibrary=true" "{\"LibraryOptions\":{}}"
  until_ 120 jellyfin_film || { json "/Items?recursive=true" | head -c 1000; return 1; }
}
jellyfin_changes() { jellyfin_sign_in; post /Users/Password "{\"CurrentPw\":\"$(password)\",\"NewPw\":\"$1\"}"; }
jellyfin_has() { jellyfin_sign_in; json /Items/$(jellyfin_film)/Download | cmp - /root/check-182-file; }

navidrome_asks() { json "/rest/$1?u=admin&p=$(password)&v=1.16.1&c=check&f=json${2:-}"; }
navidrome_song() { navidrome_asks search3 "&query=Garden" | jq -er ".\"subsonic-response\".searchResult3.song[0].id"; }
navidrome_fill() {
  d $app exec $app-$app-1 ffmpeg -loglevel error -y -f lavfi -i "sine=duration=5" -metadata title=Garden -metadata artist=Ann -metadata album=Green /music/garden.mp3 || return
  d $app exec $app-$app-1 cat /music/garden.mp3 > /root/check-182-file
  navidrome_asks startScan > /dev/null
  until_ 60 navidrome_song
}
navidrome_changes() {
  local me; me=$(post /auth/login "{\"username\":\"admin\",\"password\":\"$(password)\"}")
  json "/api/user/$(jq -r .id <<<"$me")" -X PUT -H "X-ND-Authorization: Bearer $(jq -r .token <<<"$me")" -H "Content-Type: application/json" -d "$(jq -c --arg old "$(password)" --arg new "$1" "{ id, userName: .username, name, isAdmin, changePassword: true, currentPassword: \$old, password: \$new }" <<<"$me")" > /dev/null
}
navidrome_has() { navidrome_asks download "&id=$(navidrome_song)" | cmp - /root/check-182-file; }

# arr <path> [curl option]...: of Sonarr, Radarr, Lidarr and Prowlarr, with the key that the page shows
arr() { json "$@" -H "Content-Type: application/json" -H "X-Api-Key: $(account key)"; }
# Its page has the key, for who signed in.
arr_sign_in() {
  scheme=None; rm -f /root/check-182-cookies
  ! page /initialize.json | jq -e .apiKey > /dev/null 2>&1 || { echo "open to anyone"; return 1; }
  page /login -d username=admin -d "password=$(password)" > /dev/null; page /initialize.json | jq -e --arg key "$(account key)" ".apiKey == \$key" > /dev/null
}
arr_changes() { arr $1/config/host | jq --arg new "$2" ".password = \$new | .passwordConfirmation = \$new" | arr $1/config/host/1 -X PUT -d @- > /dev/null; }
sonarr_changes() { arr_changes /api/v3 "$1"; }
radarr_changes() { arr_changes /api/v3 "$1"; }
prowlarr_changes() { arr_changes /api/v1 "$1"; }
lidarr_changes() { arr_changes /api/v1 "$1"; }
sonarr_fill() { arr /api/v3/rootfolder -d "{\"path\":\"/series\"}" > /dev/null; }
sonarr_has() { arr_sign_in && arr /api/v3/rootfolder | jq -e ".[0] | (.path | startswith(\"/series\")) and .accessible" > /dev/null; }
radarr_fill() { arr /api/v3/rootfolder -d "{\"path\":\"/films\"}" > /dev/null; }
radarr_has() { arr_sign_in && arr /api/v3/rootfolder | jq -e ".[0] | (.path | startswith(\"/films\")) and .accessible" > /dev/null; }
lidarr_fill() { arr /api/v1/rootfolder -d "{\"name\":\"Music\",\"path\":\"/music\",\"defaultQualityProfileId\":1,\"defaultMetadataProfileId\":1}" > /dev/null; }
lidarr_has() { arr_sign_in && arr /api/v1/rootfolder | jq -e ".[0] | (.path | startswith(\"/music\")) and .accessible" > /dev/null; }
prowlarr_fill() { arr /api/v1/tag -d "{\"label\":\"garden\"}" > /dev/null; }
prowlarr_has() { arr_sign_in && arr /api/v1/tag | jq -e ".[0].label == \"garden\"" > /dev/null; }

# bazarr_asks <path> [curl option]...: with the key that the page has for who signed in
bazarr_asks() { json "$@" -H "X-API-KEY: $(account key)"; }
bazarr_page_key() { page / | grep -oP "\"apiKey\": ?\"\K[^\"]+"; }
bazarr_sign_in() {
  scheme=None; rm -f /root/check-182-cookies
  ! bazarr_page_key > /dev/null || { echo "open to anyone"; return 1; }
  page /api/system/account -d action=login -d username=admin -d "password=$(password)" && [ "$(bazarr_page_key)" = "$(account key)" ]
}
bazarr_changes() { bazarr_asks /api/system/settings -d "settings-auth-password=$1"; }
bazarr_fill() { bazarr_asks /api/system/settings -d settings-general-instance_name=Garden; }
bazarr_has() { bazarr_sign_in && bazarr_asks /api/system/settings | jq -e ".general.instance_name == \"Garden\" and .auth.type == \"form\" and .sonarr.ip == \"sonarr\" and .analytics.enabled == false" > /dev/null; }

qbittorrent_sign_in() {
  # An empty Bearer is a wrong key.
  scheme=None; rm -f /root/check-182-cookies
  page /api/v2/auth/login -d username=admin --data-urlencode "password=$(password)" > /dev/null && page /api/v2/app/version > /dev/null
}
qbittorrent_fill() {
  qbittorrent_sign_in
  page /api/v2/torrents/createCategory -d category=garden -d savePath=/downloads/garden > /dev/null
}
qbittorrent_has() { qbittorrent_sign_in; page /api/v2/torrents/categories | jq -e .garden > /dev/null; }
qbittorrent_changes() { qbittorrent_sign_in; page /api/v2/app/setPreferences --data-urlencode "json={\"web_ui_password\":\"$1\"}" > /dev/null; }

# Its first page asks for a Jellyfin to sign in with.
seerr_key() { d $app exec $app-$app-1 cat /app/config/settings.json | jq -er .main.apiKey; }
seerr_fill() { seerr_key > /root/check-182-file; }
seerr_has() { json /api/v1/settings/public | jq -e "has(\"initialized\")" > /dev/null && seerr_key | cmp - /root/check-182-file; }

syncthing_asks() { json "$@" -H "Content-Type: application/json" -H "X-API-Key: $(d $app exec $app-$app-1 cat /config/config.xml | grep -oP "<apikey>\K[^<]+")"; }
syncthing_sign_in() { post /rest/noauth/auth/password "{\"username\":\"admin\",\"password\":\"$(password)\"}"; }
syncthing_fill() {
  ! json /rest/config > /dev/null 2>&1 || { echo "open to anyone"; return 1; }
  syncthing_asks /rest/config/folders/garden -X PUT -d "{\"id\":\"garden\",\"label\":\"Garden\",\"path\":\"/var/syncthing/Garden\"}"
}
syncthing_has() { syncthing_sign_in && syncthing_asks /rest/config/folders/garden | jq -e ".label == \"Garden\"" > /dev/null; }
syncthing_changes() { syncthing_asks /rest/config/gui -X PATCH -d "{\"password\":\"$1\"}"; }

jackett_sign_in() {
  scheme=None; rm -f /root/check-182-cookies; page "/UI/Login?cookiesChecked=1" > /dev/null
  [ "$(curl -s -o /dev/null -w "%{http_code}" -b /root/check-182-cookies localhost:$port/api/v2.0/server/config)" != 200 ] || { echo "open to anyone"; return 1; }
  page /UI/Dashboard -d "password=$(password)" > /dev/null; page /api/v2.0/server/config | jq -e --arg key "$(account key)" ".api_key == \$key" > /dev/null
}
jackett_changes() { jackett_sign_in; page /api/v2.0/server/adminpassword -H "Content-Type: application/json" -d "\"$1\"" > /dev/null; }
jackett_fill() { jackett_sign_in; }
jackett_has() { jackett_sign_in; }

n8n_sign_in() { rm -f /root/check-182-cookies; page /rest/login -H "Content-Type: application/json" -d "{\"emailOrLdapLoginId\":\"admin@people.invalid\",\"password\":\"$(password)\"}" > /dev/null; }
n8n_fill() {
  n8n_sign_in
  page /rest/workflows -H "Content-Type: application/json" -d "{\"name\":\"Garden\",\"nodes\":[],\"connections\":{},\"settings\":{}}" > /dev/null
}
n8n_changes() { n8n_sign_in; page /rest/me/password -X PATCH -H "Content-Type: application/json" -d "{\"currentPassword\":\"$(password)\",\"newPassword\":\"$1\"}" > /dev/null; }
n8n_has() { n8n_sign_in; page /rest/workflows | jq -e ".data[] | select(.name == \"Garden\")" > /dev/null; }

mealie_sign_in() { token=$(json /api/auth/token -d username=admin -d "password=$(grep -oP "^PASSWORD=\K.*" $S/apps/$app.env)" | jq -er .access_token); }
mealie_fill() {
  ! json /api/auth/token -d username=changeme@example.com -d password=MyPassword > /dev/null 2>&1 || { echo "lets in with the usual password"; return 1; }
  mealie_sign_in; post /api/recipes "{\"name\":\"Garden soup\"}" > /dev/null
}
mealie_has() { mealie_sign_in; json /api/recipes/garden-soup | jq -e ".name == \"Garden soup\"" > /dev/null; }

kavita_sign_in() { token=; token=$(post /api/account/login "{\"username\":\"admin\",\"password\":\"$(password)\"}" | jq -er .token); }
kavita_fill() { kavita_sign_in; }
kavita_changes() { kavita_sign_in; post /api/account/reset-password "{\"userName\":\"admin\",\"oldPassword\":\"$(password)\",\"password\":\"$1\"}" > /dev/null; }
kavita_has() { kavita_sign_in; }

# uptimekuma_does <JavaScript>: over its socket, the only way in
uptimekuma_does() {
  d $app exec $app-$app-1 timeout 60 node -e "
const socket = require(\"socket.io-client\").io(\"ws://localhost:3001\");
const ask = (...args) => new Promise((done, no) => socket.emit(...args, (answer) => (answer.ok ? done(answer) : no(new Error(JSON.stringify(answer))))));
const login = () => ask(\"login\", { username: \"admin\", password: \"$(password)\", token: \"\" });
(async () => { $1 })().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); });"
}
uptimekuma_changes() { uptimekuma_does "await login(); await ask(\"changePassword\", { currentPassword: \"$(password)\", newPassword: \"$1\", repeatNewPassword: \"$1\" });"; }
uptimekuma_fill() { uptimekuma_does "await login(); await ask(\"addTag\", { name: \"Garden\", color: \"#059669\" });"; }
uptimekuma_has() { uptimekuma_does "await login(); if ((await ask(\"getTags\")).tags[0].name !== \"Garden\") throw new Error(\"no tag\");"; }

# It keeps nothing: whether it still turns a page.
stirlingpdf_fill() {
  printf "%%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n" > /root/check-182-file
}
stirlingpdf_has() { json /api/v1/general/rotate-pdf -F "fileInput=@/root/check-182-file;filename=garden.pdf;type=application/pdf" -F angle=90 | head -c 5 | grep -q "%PDF-"; }

radicale_sign_in() {
  [ "$(curl -s -o /dev/null -w "%{http_code}" -X PROPFIND localhost:$port/admin/)" = 401 ] || { echo "open to anyone"; return 1; }
  scheme=Basic token=$(printf "admin:%s" "$(password)" | base64)
}
radicale_fill() {
  radicale_sign_in
  json /admin/garden/ -X MKCALENDAR
  printf "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:check\r\nBEGIN:VEVENT\r\nUID:plant\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260401T080000Z\r\nSUMMARY:Plant beans\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n" > /root/check-182-file
  json /admin/garden/plant.ics -X PUT -H "Content-Type: text/calendar" --data-binary @/root/check-182-file
}
# As a phone looks for calendars that are new to it.
radicale_has() { radicale_sign_in && json /admin/ -X PROPFIND -H "Depth: 1" | grep "/admin/garden/" > /dev/null && json /admin/garden/plant.ics | grep "SUMMARY:Plant beans" > /dev/null; }

# It keeps only its settings. Not a search: that depends on what others answer.
searxng_fill() {
  printf "general:\n  instance_name: Garden\n" | d $app exec -i $app-$app-1 sh -c "cat >> /etc/searxng/settings.yml"
  d $app restart $app-$app-1 > /dev/null
}
searxng_has() { json /config | jq -e ".instance_name == \"Garden\"" > /dev/null; }

# Its settings show the key for the rest, to who signed in.
changedetection_key() { page /settings | grep -oP "id=\"api-key\"[^>]*>\K[^<]+"; }
changedetection_sign_in() {
  scheme=None; rm -f /root/check-182-cookies
  ! changedetection_key > /dev/null || { echo "open to anyone"; return 1; }
  page /login -d "csrf_token=$(page /login | grep -oP "name=\"csrf_token\" value=\"\K[^\"]+" | head -n 1)" -d "password=$(password)" > /dev/null
  key=$(changedetection_key)
}
changedetection_fill() { changedetection_sign_in; post /api/v1/watch "{\"url\":\"https://nixos.org/\"}" -H "x-api-key: $key" > /dev/null; }
changedetection_has() { changedetection_sign_in && json /api/v1/watch -H "x-api-key: $key" | jq -e "any(.[]; .url == \"https://nixos.org/\")" > /dev/null; }

# Browsers that signed up for messages need the same key.
ntfy_key() { json /config.js | grep -oP "web_push_public_key\": ?\"\K[^\"]+"; }
ntfy_sign_in() {
  [ "$(curl -s -o /dev/null -w "%{http_code}" -d hello localhost:$port/garden)$(curl -s -o /dev/null -w "%{http_code}" "localhost:$port/garden/json?poll=1")" = 403403 ] || { echo "open to anyone"; return 1; }
  scheme=Basic token=$(printf "admin:%s" "$(password)" | base64); json /v1/account | jq -e ".role == \"admin\"" > /dev/null
}
ntfy_fill() {
  ntfy_sign_in; ntfy_key > /root/check-182-file
  json /garden -d "The beans are up" > /dev/null
  json "/garden/json?poll=1" | jq -e ".message == \"The beans are up\"" > /dev/null || { echo "no message"; return 1; }
  post /v1/account/subscription "{\"base_url\":\"http://localhost\",\"topic\":\"garden\"}" > /dev/null
}
ntfy_changes() { ntfy_sign_in; post /v1/account/password "{\"password\":\"$(password)\",\"new_password\":\"$1\"}" > /dev/null; }
ntfy_has() { ntfy_sign_in && ntfy_key | cmp - /root/check-182-file && json /v1/account | jq -e ".subscriptions[0].topic == \"garden\"" > /dev/null && json "/garden/json?poll=1" | jq -e ".message == \"The beans are up\"" > /dev/null; }

openwebui_sign_in() { token=$(post /api/v1/auths/signin "{\"email\":\"ann@example.com\",\"password\":\"correct horse\"}" | jq -er .token); }
openwebui_fill() {
  post /api/v1/auths/signup "{\"name\":\"Ann\",\"email\":\"ann@example.com\",\"password\":\"correct horse\"}" | jq -e ".role == \"admin\"" > /dev/null || { echo "the first does not manage it"; return 1; }
  openwebui_sign_in
  # Broken JSON in compose.yml only gives a line in its log.
  json /ollama/config | jq -e ".ENABLE_OLLAMA_API and .OLLAMA_BASE_URLS == [\"http://ollama:11434\"]" > /dev/null &&
    json /openai/config | jq -e ".OPENAI_API_BASE_URLS[1] == \"http://llamacpp/v1\" and .OPENAI_API_CONFIGS[\"1\"].provider == \"llama.cpp\"" > /dev/null || { echo "does not look for Ollama and llama.cpp"; return 1; }
  post /api/v1/chats/new "{\"chat\":{\"title\":\"Garden\",\"messages\":[]}}" > /dev/null
}
openwebui_has() { openwebui_sign_in; json /api/v1/chats/ | jq -e ".[] | select(.title == \"Garden\")" > /dev/null; }

# Models can be downloaded again, so the box only backs them up for who wants that. `restored` below does.
models_stay_out() { backups ".apps.$app.folders.models | .policy == \"optional\" and .on == false" || { echo "backs up models by itself"; return 1; }; }
ollama_fill() {
  models_stay_out || return
  post /api/pull "{\"model\":\"smollm2:135m\",\"stream\":false}" --max-time 900 | jq -e ".status == \"success\"" > /dev/null
}
# It downloads nothing by itself.
ollama_has() { post /api/generate "{\"model\":\"smollm2:135m\",\"prompt\":\"Name a colour.\",\"stream\":false,\"options\":{\"num_predict\":20}}" | jq -e ".response | length > 0" > /dev/null; }

llamacpp_models() { d $app exec $app-$app-1 sh -c "cd /models && find . -type f -size +1M -exec sha256sum {} + | sort"; }
llamacpp_answers() { post /v1/chat/completions "{\"model\":\"Small and fast\",\"max_tokens\":20,\"messages\":[{\"role\":\"user\",\"content\":\"Name a colour.\"}]}" "$@" | jq -e ".usage.completion_tokens > 0" > /dev/null; }
llamacpp_fill() {
  models_stay_out || return
  [ "$(curl -s -o /dev/null -w "%{http_code}" -H "Origin: https://example.com" localhost:$port/v1/models)" = 403 ] || { echo "other websites can use it"; return 1; }
  # Downloads it first.
  llamacpp_answers --max-time 900 || return
  llamacpp_models > /root/check-182-file; [ -s /root/check-182-file ]
}
# First whether the file is there: it would download it again.
llamacpp_has() { llamacpp_models | cmp - /root/check-182-file && llamacpp_answers; }

# For what answers DNS. looks_up [dig option]... <name>...: at its own port, where only the box gets; home_asks: as a device at home
dig() { echo "$(nix build --no-link --print-out-paths nixpkgs#dig.dnsutils)/bin/dig +short +tries=1 +time=5"; }
looks_up() { $(dig) -p "$(jq -r ".apps.$app.ports[] | select(.type == \"dns\").port" /etc/erf/apps.json)" @127.0.0.1 "$@"; }
home_asks() { ip netns exec check-home $(dig) @$me "$@"; }
is_blocked() { [ "$("$@")" = 0.0.0.0 ]; }
is_found() { "$@" | grep -E "^[0-9.]+$" | grep -vx 0.0.0.0 > /dev/null; }
# blocks_garden <name>: by a rule of its own, an ad by its list, and not that name, which it may reach itself
blocks_garden() {
  local over
  for over in +notcp +tcp; do is_blocked looks_up $over garden.example.com && is_found looks_up $over $1 || return; done
  is_blocked looks_up ad.doubleclick.net
}
# In the place of the box: also names that the app may not reach itself, IPv6, and the name of the box.
answers_home() {
  until_ 120 blocks_garden $1 || { echo "does not block"; return 1; }
  [ "$(looks_up $(printf "garden.example.com %.0s" $(seq 1100)) | grep -cx 0.0.0.0)" = 1100 ] || { echo "limits how much a device asks"; return 1; }
  is_home; claims; does home-dns/on "{}"; until_true sees home-dns ".isOn and .busy == null"
  confirms; does home-dns/app "{\"app\":\"$app\"}"; until_true sees home-dns ".app == \"$app\" and .busy == null"
  until_ 60 is_blocked home_asks garden.example.com && is_blocked home_asks +tcp garden.example.com || { echo "does not answer the home"; return 1; }
  is_found home_asks example.org && is_found home_asks +tcp example.org || { echo "only knows what it may reach"; return 1; }
  home_asks example.com AAAA | grep : > /dev/null || { echo "leaves out IPv6"; return 1; }
  is_found home_asks $(hostname).internal || { echo "does not know the box"; return 1; }
}
# logs_home <path> [curl option]...: it shows what devices asked, and not what the box asks to see whether it answers
logs_home() {
  # Pi-hole waits 30 seconds with that.
  until_ 90 logs_example "$@" || { echo "its log lacks what devices ask"; return 1; }
  confirms; does home-dns/off "{}"; until_true sees home-dns "(.isOn | not) and .busy == null"
  ! grep elsmr.github.io /root/check-182-log > /dev/null || { echo "its log is of the box"; return 1; }
}

logs_example() { json "$@" > /root/check-182-log && grep example.org /root/check-182-log; }

adguard_sign_in() {
  [ "$(curl -s -o /dev/null -w "%{http_code}" localhost:$port/control/status)" = 401 ] || { echo "open to anyone"; return 1; }
  scheme=Basic token=$(printf "admin:%s" "$(password)" | base64); json /control/status > /dev/null
}
adguard_fill() {
  adguard_sign_in || return
  post /control/filtering/set_rules "{\"rules\":[\"||garden.example.com^\"]}" > /dev/null
  answers_home adguardteam.github.io && logs_home "/control/querylog?limit=500" || return
  json /control/stats > /root/check-182-log
  grep garden.example.com /root/check-182-log > /dev/null && ! grep elsmr.github.io /root/check-182-log > /dev/null || { echo "it counts what the box asks"; return 1; }
}
adguard_has() { blocks_garden adguardteam.github.io && adguard_sign_in; }

pihole_sign_in() {
  [ "$(curl -s -o /dev/null -w "%{http_code}" localhost:$port/api/queries)" = 401 ] || { echo "open to anyone"; return 1; }
  sid=$(post /api/auth "{\"password\":\"$(password)\"}" | jq -er .session.sid)
}
pihole_fill() {
  pihole_sign_in || return
  curl -sf -o /dev/null "localhost:$port$(jq -r .apps.$app.path /etc/erf/apps.json)" || { echo "has no page"; return 1; }
  d $app exec $app-$app-1 grep -x "server=/home.arpa/10.0.2.3" /etc/pihole/dnsmasq.conf || { echo "keeps names at home to itself"; return 1; }
  post /api/domains/deny/exact "{\"domain\":\"garden.example.com\"}" -H "X-FTL-SID: $sid" > /dev/null
  answers_home raw.githubusercontent.com && logs_home "/api/queries?length=500" -H "X-FTL-SID: $sid"
}
pihole_has() { blocks_garden raw.githubusercontent.com && pihole_sign_in; }

# It only answers to names that it knows.
skoop_asks() { json "$@" -H "Host: 127.0.0.1:$port" -b /root/check-182-cookies -c /root/check-182-cookies; }
skoop_enters() { skoop_asks $1 -H "Sec-Fetch-Site: same-origin" -H "Content-Type: application/json" -d "$2"; }
skoop_sign_in() {
  local proof_key challenge back at=http://127.0.0.1:$port; proof_key=$(printf "a%.0s" $(seq 50)) token=
  rm -f /root/check-182-cookies
  [ "$(curl -s -o /dev/null -w "%{http_code}" -H "Host: 127.0.0.1:$port" localhost:$port/api/library)" = 401 ] || { echo "open to anyone"; return 1; }
  challenge=$(printf %s $proof_key | sha256sum | cut -c 1-64 | tr a-f A-F | basenc --base16 -d | basenc --base64url | tr -d =)
  skoop_enters /oauth/login "{\"name\":\"ann\",\"password\":\"correct horse\"}" > /dev/null
  back=$(skoop_asks "/oauth/authorize?response_type=code&client_id=skoop-web&redirect_uri=$at/callback&scope=library:read%20media:read&state=s&code_challenge=$challenge&code_challenge_method=S256" -o /dev/null -w "%{redirect_url}")
  token=$(skoop_asks /oauth/token -d grant_type=authorization_code -d client_id=skoop-web -d "code=$(grep -oP "[?&]code=\K[^&]+" <<<"$back")" -d "redirect_uri=$at/callback" -d code_verifier=$proof_key | jq -er .access_token)
}
skoop_fill() {
  local film="/data/apps/$app/media/Movies/Night of the Living Dead (1968) [imdbid-tt0063350]"
  ! skoop_enters /oauth/claim "{\"token\":\"0000-0000\",\"name\":\"eve\",\"password\":\"correct horse\"}" > /dev/null 2>&1 || { echo "lets anyone claim it"; return 1; }
  skoop_enters /oauth/claim "{\"token\":\"$(cat /data/apps/$app/config/setup.code)\",\"name\":\"ann\",\"password\":\"correct horse\"}" > /dev/null || return
  # Without -p: the app has to make Movies itself.
  mkdir "$film" && chown $uid:$uid "$film" || return
  d $app exec $app-$app-1 ffmpeg -loglevel error -y -f lavfi -i testsrc=duration=2 -c:v libx264 -pix_fmt yuv420p "/media/${film#*/media/}/film.mp4" || return
  cp "$film/film.mp4" /root/check-182-file
}
skoop_has() {
  skoop_sign_in
  skoop_asks /api/library | grep tt0063350 > /dev/null && skoop_asks /media/tt0063350/movie/file | cmp - /root/check-182-file
}

# A virtual machine. First its page only says that the rest is being downloaded.
homeassistant_gets_token() { token=$(json /auth/token -d grant_type=authorization_code -d "code=$1" -d client_id=http://localhost/ | jq -er .access_token); }
homeassistant_sign_in() {
  local flow; token=; flow=$(post /auth/login_flow "{\"client_id\":\"http://localhost/\",\"handler\":[\"homeassistant\",null],\"redirect_uri\":\"http://localhost/\"}" | jq -er .flow_id)
  homeassistant_gets_token "$(post /auth/login_flow/$flow "{\"client_id\":\"http://localhost/\",\"username\":\"ann\",\"password\":\"correct horse\"}" | jq -er .result)"
}
homeassistant_is_there() { json /api/onboarding | jq -e "any(.[]; .step == \"user\")"; }
homeassistant_finds() { json /api/config/config_entries/entry | jq -e "any(.[]; .domain == \"cast\")"; }
homeassistant_answers() { avahi-resolve -4 -n homeassistant.local 2> /dev/null | grep .; }
homeassistant_fill() {
  until_ 1200 homeassistant_is_there || { echo "only says that it is getting ready"; return 1; }
  homeassistant_gets_token "$(post /api/onboarding/users "{\"client_id\":\"http://localhost/\",\"name\":\"Ann\",\"username\":\"ann\",\"password\":\"correct horse\",\"language\":\"en\"}" | jq -er .auth_code)"
  post /api/config/automation/config/garden "{\"alias\":\"Water the garden\",\"triggers\":[],\"actions\":[]}" > /dev/null
  # Before someone is done with its first pages it adds what it finds by itself.
  until_ 120 homeassistant_finds || { echo "does not find a Chromecast"; return 1; }
  ! homeassistant_answers || { echo "announces itself"; return 1; }
  asks announce "{\"mdns\":{\"query\":true,\"respond\":true}}"
  until_ 60 homeassistant_answers || { echo "does not announce itself when it may"; return 1; }
  asks standard "{\"mdns\":null}"
}
homeassistant_has() { homeassistant_sign_in && json /api/config/automation/config/garden | jq -e ".alias == \"Water the garden\"" > /dev/null; }

vikunja_sign_in() { token=$(post /api/v1/login "{\"username\":\"ann\",\"password\":\"correct horse\"}" | jq -er .token); }
vikunja_fill() {
  post /api/v1/register "{\"username\":\"ann\",\"email\":\"ann@example.com\",\"password\":\"correct horse\"}" > /dev/null
  vikunja_sign_in; post /api/v1/projects "{\"title\":\"Garden\"}" -X PUT > /dev/null
}
vikunja_has() { vikunja_sign_in; json /api/v1/projects | jq -e ".[] | select(.title == \"Garden\")" > /dev/null; }

vaultwarden_sign_in() {
  local proof_key challenge to; proof_key=$(printf "a%.0s" $(seq 50))
  challenge=$(printf %s $proof_key | sha256sum | cut -c 1-64 | tr a-f A-F | basenc --base16 -d | basenc --base64url | tr -d =)
  to=$(leads_to "https://$app.$domain/identity/connect/authorize?client_id=web&redirect_uri=web&state=check&code_challenge=$challenge&code_challenge_method=S256")
  # Through the box, back to the app, and to its page.
  to=$(leads_to "$to"); to=$(leads_to "$to")
  at_home -H "Bitwarden-Client-Version: 2026.11.5" -d grant_type=authorization_code -d client_id=web -d "scope=api offline_access" -d "code=$(grep -oP "[?&]code=\K[^&]+" <<<"$to")" -d code_verifier=$proof_key \
    -d device_identifier=5b0c6c1e-0000-4000-8000-000000000182 -d device_name=check -d device_type=9 https://$app.$domain/identity/connect/token > /root/check-182-token
  jq -e .access_token /root/check-182-token > /dev/null || { cat /root/check-182-token; return 1; }
}
# vaultwarden_vault <fill|has>: as the Bitwarden apps, which never send the master password or what someone keeps.
vaultwarden_vault() {
  PORT=$port $(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun run - $1 <<"JS"
import { createCipheriv, createDecipheriv, createHmac, generateKeyPairSync, pbkdf2Sync, randomBytes } from "node:crypto";
const { access_token: token } = await Bun.file("/root/check-182-token").json();
const { email } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
const [password, iterations] = ["garden shed purple 42", 600_000];
const master = pbkdf2Sync(password, email, iterations, 32, "sha256");
const wrapping = Buffer.concat(["enc", "mac"].map((what) => createHmac("sha256", master).update(`${what}\x01`).digest()));
const sign = (key, iv, data) => createHmac("sha256", key.subarray(32)).update(iv).update(data).digest("base64");
const lock = (key, text) => {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), iv);
  const data = Buffer.concat([cipher.update(text), cipher.final()]);
  return `2.${iv.toString("base64")}|${data.toString("base64")}|${sign(key, iv, data)}`;
};
const unlock = (key, locked) => {
  const [iv, data, mac] = locked.slice(2).split("|").map((part) => Buffer.from(part, "base64"));
  if (sign(key, iv, data) !== mac.toString("base64")) throw new Error("another key");
  const cipher = createDecipheriv("aes-256-cbc", key.subarray(0, 32), iv);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};
const ask = async (path, body) => {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const answer = await fetch(`http://localhost:${process.env.PORT}/api/${path}`, { headers, ...(body && { method: "POST", body: JSON.stringify(body) }) });
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
  return answer.json();
};
if (process.argv.at(-1) === "fill") {
  const key = randomBytes(64);
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "der" } });
  await ask("accounts/set-password", {
    masterPasswordHash: pbkdf2Sync(master, password, 1, 32, "sha256").toString("base64"),
    key: lock(wrapping, key),
    keys: { publicKey: pair.publicKey.toString("base64"), encryptedPrivateKey: lock(key, pair.privateKey) },
    kdf: 0,
    kdfIterations: iterations,
  });
  await ask("ciphers", { type: 1, name: lock(key, "Garden"), login: { username: lock(key, "ann"), password: lock(key, "tomatoes") } });
} else {
  const { profile, ciphers } = await ask("sync");
  const saved = unlock(unlock(wrapping, profile.key), ciphers[0].login.password).toString();
  if (saved !== "tomatoes") throw new Error(`it has ${saved}`);
}
JS
}
vaultwarden_fill() {
  curl -s -H "Content-Type: application/json" -d "{\"email\":\"eve@example.com\",\"name\":\"Eve\"}" localhost:$port/identity/accounts/register/send-verification-email | grep "Registration not allowed" > /dev/null || { echo "lets anyone make an account"; return 1; }
  curl -s localhost:$port/admin | grep "admin panel is disabled" > /dev/null || { echo "has a page to manage it"; return 1; }
  # Of the command that gives people another address of the box.
  [ "$(d $app exec $app-$app-1 curl -s -o /dev/null -w "%{http_code}" 127.0.0.1:8099/alive)" = 000 ] || { echo "a second one still runs"; return 1; }
  # With everyone gone the key of the box ended. It makes the next while it signs, and this one asked for its keys just before.
  enters_box Ann && { vaultwarden_sign_in > /dev/null || vaultwarden_sign_in; } && vaultwarden_vault fill
}
vaultwarden_has() { vaultwarden_sign_in && vaultwarden_vault has; }

actual_sign_in() {
  local to; to=$(at_home -H "Content-Type: application/json" -d "{\"loginMethod\":\"openid\",\"returnUrl\":\"https://$app.$domain\"}" https://$app.$domain/account/login | jq -r .data.returnUrl)
  # Through the box, back to the app, and to its page.
  to=$(leads_to "$to"); to=$(leads_to "$to"); actual=${to#*token=}
}
actual_asks() { json "$@" -H "X-Actual-Token: $actual"; }
# actual_is <person> <role>
actual_is() { enters_box $1; actual_sign_in; actual_asks /account/validate | jq -e --arg role $2 ".data.permission == \$role" > /dev/null || { echo "$1 is not $2"; return 1; }; }
actual_fill() {
  curl -s -H "Content-Type: application/json" -d "{\"password\":\"eve\"}" localhost:$port/account/bootstrap | grep already-bootstrapped > /dev/null || { echo "lets anyone choose a password"; return 1; }
  # Another app has the same name, at its own port.
  ! curl -s -H "Content-Type: application/json" -d "{\"loginMethod\":\"openid\",\"returnUrl\":\"http://$app.$domain:8123\"}" localhost:$port/account/login | grep authorize > /dev/null || { echo "gives a session to another app"; return 1; }
  # He comes first, and still does not manage it.
  confirms; does people/add "{\"name\":\"Bob\",\"role\":\"member\"}"
  curl -sf -o /dev/null -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$(jq -r .code /tmp/body)\",\"password\":\"correct horse battery\",\"device\":\"laptop\"}" localhost/api/codes/use
  actual_is Bob BASIC || return; local bob=$actual; actual_is Ann ADMIN || return
  head -c 300000 /dev/urandom > /root/check-182-file
  actual_asks /sync/upload-user-file -H "Content-Type: application/encrypted-file" -H "X-Actual-File-Id: garden" -H "X-Actual-Name: Garden" -H "X-Actual-Format: 2" --data-binary @/root/check-182-file > /dev/null
  [ "$(curl -s -o /dev/null -w "%{http_code}" -H "X-Actual-Token: $bob" -H "X-Actual-File-Id: garden" localhost:$port/sync/download-user-file)" = 403 ] || { echo "Bob opens the budget of Ann"; return 1; }
}
actual_has() { actual_sign_in && actual_asks /sync/download-user-file -H "X-Actual-File-Id: garden" | cmp - /root/check-182-file; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
idle; ! jq -e ".apps.$app.enabled" /etc/nixos/state.json > /dev/null || set_enabled false
systemctl stop "user@$uid.service" 2>/dev/null || true
systemctl stop erf-backup erf-backup-config 2>/dev/null || true
# A box that was never backed up, or it misses the backups it had.
rm -rf /data/apps/$app /data/.backup /var/cache/erf-backup /var/lib/erf/backup/* /var/lib/check-182 $S/apps/$app.env $S/recovery-code* $S/.recovery* $S/*-backup-*; mkdir -p /var/lib/check-182/box
echo key:secret > $S/$(hostname)-backup-s3; chmod 600 $S/$(hostname)-backup-s3
cd /etc/nixos; cp host.nix host-base.nix; jq "del(.address, .apps.$app.backup)" state.json > /root/state.json; cp /root/state.json state.json
cat > host.nix <<'NIX'
{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  systemd.services.check-s3 = {
    wantedBy = [ "multi-user.target" ];
    script = "exec ${pkgs.rclone}/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-182";
  };
  erf.backup.places.s3.repository = "s3:http://127.0.0.1:9024/box";
  # For Home Assistant to find.
  services.avahi.extraServiceFiles.cast = ''
    <service-group><name>Television</name><service><type>_googlecast._tcp</type><port>8009</port>
      <txt-record>id=0123456789abcdef0123456789abcdef</txt-record><txt-record>fn=Television</txt-record></service></service-group>
  '';
}
NIX
git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: check 182"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch 2>&1 || { tail -n 20 /tmp/switch; fail "the switch failed"; }
EOF
ok "a box with a backup place"

box <<'EOF'
if needs_https; then
  claims; [ "$(ann apps/$app/install "{}")" = 409 ] || fail "installs without an address"
  cp /etc/nixos/host.nix /etc/nixos/host-182.nix; is_home; certifies; lives_at "\"$domain\"" $(hostname).local
fi
# As one that was there before it had the box's accounts: checks/209-sign-in.sh is about those.
[ "$(jq -c .apps.$app.signIn /etc/erf/apps.json)" = null ] || needs_https || btrfs subvolume create /data/apps/$app > /dev/null
if needs_https; then does apps/$app/install "{}"; until_true sees apps ".apps.$app | .busy == null and .healthy"
elif has_inputs; then asks install "{\"enabled\":true,\"inputs\":$(${app}_chooses)}"; else set_enabled true; fi
systemctl is-active -q erf-app-$app || fail "$app does not run"
if has_account; then
  [[ $(account name) =~ ^(admin(@.*)?|)$ ]] || fail "another name than who installed it"
  account password > /var/lib/check-182-password
fi
${app}_fill || fail "cannot fill $app"
until_ 120 ${app}_has || fail "$app does not have what was put in it"
jq -e .apps.$app.devices /etc/erf/apps.json > /dev/null || d $app ps --format "{{.Names}} {{.Status}}"
# In Hermes, Radicale, changedetection.io, AdGuard Home and Pi-hole nobody can change it.
if has_account && declare -F ${app}_changes > /dev/null; then
  ${app}_changes "Second-horse-2" || fail "cannot change the password"
  echo "Second-horse-2" > /var/lib/check-182-password
  systemctl restart erf-app-$app || fail "$app does not start again"
  until_ 60 ${app}_has || fail "another password than someone chose"
fi
if needs_https; then
  for to in "other.brabo.test other.local" "$domain $(hostname).local"; do
    domain=${to% *}; certifies; lives_at "\"$domain\"" ${to#* }; until_true sees apps ".apps.$app.healthy"
    enters_box Ann; until_ 60 ${app}_has || fail "gone when the box moved to $to"
  done
fi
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
! needs_https || is_home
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
# It can answer before it has started.
until_ 60 systemctl is-active -q erf-app-$app
systemctl stop erf-app-$app.target "user@$uid.service"
rm -rf /data/apps/$app
erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore to a box without its data"; }
until_ 300 ${app}_has || fail "gone after restoring to a box without its data"
set_enabled false
! needs_https || lives_at null $(hostname).local
EOF
ok "restored to a box without its data"
echo PASS
