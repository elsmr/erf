#!/usr/bin/env bash
# erf boxes pull, erf boxes deploy and what goes to a box's own erf, with two git repos on this computer: no box, no network, seconds instead of checks/13's
# minutes. ssh, sudo and nix are stand-ins, and trying the new system out is left out: checks/13 has the real ones.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(cd "$(mktemp -d)" && pwd -P)
cli=$root/packages/cli/.box-first-$$.ts
trap 'rm -rf "$work" "$cli"' EXIT
only=${1:-}
failed=0

export HOME=$work/home ERF_KEY=$work/home/key ERF_SECRETS=$work/home/secrets GIT_CONFIG_GLOBAL=$work/home/gitconfig GIT_CONFIG_SYSTEM=/dev/null
mkdir -p "$HOME/secrets" "$work/bin"
git config --global user.name test; git config --global user.email test@localhost; git config --global init.defaultBranch master
git config --global core.excludesFile "$HOME/ignore"; echo '*.local' > "$HOME/ignore"

cat > "$work/bin/ssh" <<'SH'
#!/bin/bash
asked "$*"
[ ! -e "$HOME/another-box" ] || { cat "$HOME/another-box" >&2; exit 255; }
script=${*: -1}
script=${script//\/etc\/nixos/$BOX/etc/nixos}
exec bash -c "${script//\/var\/lib\/erf/$BOX/var/lib/erf}"
SH
printf '#!/bin/bash\nexec "$@"\n' > "$work/bin/sudo"
printf '#!/bin/bash\nexit 1\n' > "$work/bin/gh"
cat > "$work/bin/nix" <<'SH'
#!/bin/bash
[[ $* != *ssh-ng* ]] || asked "$NIX_SSHOPTS $*"
case "$1 $2 ${4:-}" in
  build*) [ ! -e "$HOME/build-fails" ] && ln -sfn "$PWD" "$3" ;;
  "flake lock --override-input") printf '{"nodes":{"erf":{"locked":{"url":"%s"}},"root":{}}}\n' "$6" > "${3#path:}/flake.lock" ;;
esac
SH
# Whom, and by which key.
cat > "$work/bin/asked" <<'SH'
#!/bin/bash
tr '\n' ' ' <<< "$1" | grep -oE 'HostKeyAlias=[^ ]+|admin@[^ :/]+' | paste -sd' ' - >> "$HOME/asked"
SH
chmod +x "$work/bin/"*
sed -e "s|PATH: \`/usr/bin:|PATH: \`$work/bin:/usr/bin:|" \
  -e 's|^  await tryOut(box, target, direct);$|  must("git", ["-C", `${process.env.BOX}/etc/nixos`, "pull", "-q", "--ff-only", `${process.env.BOX}/var/lib/erf/deploy`, "HEAD"]);|' \
  "$root/packages/cli/erf.ts" > "$cli"
grep -q "$work/bin" "$cli" && grep -q 'process.env.BOX' "$cli" || { echo "FAIL: erf.ts changed, the stand-ins do not fit any more" >&2; exit 1; }

boxes() { bun "$cli" boxes "$1" b --target box "${@:2}" < /dev/null > "$work/out" 2>&1; }
on_box() { git -C "$BOX/etc/nixos" "$@"; }
in_fleet() { git -C "$ERF_FLEET" "$@"; }
box_commit() { on_box add -Af && on_box commit -qm "${1:-on the box}"; }
# lock <rev> [source]
lock() { printf '{"nodes":{"erf":{"locked":{%s,"rev":"%s"}},"root":{}}}\n' "${2:-\"type\":\"github\",\"repo\":\"erf\"}" "$1"; }
# As Nix writes it: released <url> [more in locked] [more beside it]
released() { printf '{"nodes":{"erf":{"locked":{"lastModified":1,"narHash":"sha256-x","type":"tarball","url":"%s"%s}%s},"root":{}}}\n' "$1" "${2:-}" "${3:-}"; }
# Makes a box and a fleet that are in step.
fresh() {
  rm -rf "$work/box" "$work/fleet" "$HOME/ran" "$HOME/build-fails" "$HOME/another-box" "$HOME/asked" "$work/bin/git"
  export BOX=$work/box ERF_FLEET=$work/fleet
  mkdir -p "$BOX/etc/nixos" "$BOX/var/lib/erf" "$ERF_FLEET/boxes"
  git init -q "$BOX/etc/nixos"
  (cd "$BOX/etc/nixos" && echo '{ }' > flake.nix && printf '%s\n' a b c d e f g h > host.nix && lock 1 > flake.lock &&
    echo old > extra.nix && echo '{"version":1,"apps":{}}' > state.json)
  box_commit install
  cp -R "$root/templates/fleet/." "$ERF_FLEET"
  git init -q "$ERF_FLEET"; cp -R "$BOX/etc/nixos" "$ERF_FLEET/boxes/b"; rm -rf "$ERF_FLEET/boxes/b/.git"
  dir=$ERF_FLEET/boxes/b
  on_box rev-parse HEAD > "$dir/.pulled"
  in_fleet add -A; in_fleet commit -qm start
}
# A tree that git add would not make: <mode> <type> <path in one directory> <content>
plant() {
  local blob; blob=$(printf %s "$4" | on_box hash-object -w --stdin)
  local tree; tree=$({ on_box ls-tree HEAD; printf '%s %s %s\t%s\n' "$1" "$2" "$blob" "$3"; } | on_box mktree) || return 1
  on_box reset -q --soft "$(on_box commit-tree -p HEAD -m planted "$tree")"
}
# A second entry with the name of another, at the end, which git mktree would not make.
twice() {
  local blob; blob=$(printf %s "$2" | on_box hash-object -w --stdin)
  local tree; tree=$({ on_box cat-file tree HEAD^{tree}; printf '100644 %s\0' "$1"; printf %s "$blob" | xxd -r -p; } | on_box hash-object -t tree -w --stdin --literally)
  on_box reset -q --soft "$(on_box commit-tree -p HEAD -m twice "$tree")"
}
check() {
  [[ -z $only || $1 == "$only" ]] || return 0
  fresh
  if why=$("t_$1" 2>&1); then echo "ok    $1"; else echo "FAIL  $1: $why"; failed=1; fi
}
no() { echo "$*"; [ ! -s "$work/out" ] || sed 's/^/        | /' "$work/out" | head -5 | cat -v; exit 1; }

t_both_sides_merge() {
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; perl -pi -e 's/^h$/box/' "$BOX/etc/nixos/host.nix"
  echo '{"version":1,"apps":{"x":{"enabled":true}}}' > "$BOX/etc/nixos/state.json"; box_commit
  boxes deploy || no "deploy failed"
  grep -q fleet "$BOX/etc/nixos/host.nix" && grep -q box "$BOX/etc/nixos/host.nix" || no "a change got lost"
  grep -q '"x"' "$BOX/etc/nixos/state.json" && grep -q '"x"' "$dir/state.json" || no "the box's apps got lost"
}
own_app() { mkdir -p "$dir/apps/$1"; printf '%s\n' 'manifestVersion = 1' "name = \"$1\"" 'ports.web.port = 3100' "${2:-}" > "$dir/apps/$1/app.toml"; echo 'services: {}' > "$dir/apps/$1/compose.yml"; }
t_an_app_with_a_mistake_is_refused() {
  own_app own 'color = "red"'; own_app other 'name = "Other'; own_app slash 'folders.x = "/etc/hostname"'; own_app my-app
  local before; before=$(on_box rev-parse HEAD; in_fleet rev-parse HEAD)
  for _ in first second; do
    ! boxes deploy || no "deployed it"
    for words in "own can't run: apps/own/app.toml, line 4: color: there is no such field" "apps/other/app.toml, line 4: " 'apps/slash/app.toml, line 4: folders.x: it has to be a table, not "/etc/hostname"' "apps/my-app: the name of this folder" "Nothing was changed on the box"; do
      grep -qF "$words" "$work/out" || no "does not say: $words"
    done
    [ "$(on_box rev-parse HEAD; in_fleet rev-parse HEAD)" = "$before" ] && [ -z "$(on_box status --short)" ] && [ ! -e "$BOX/var/lib/erf/deploy" ] || no "got something onto the box"
  done
  own_app own; rm -r "$dir/apps/"{other,slash,my-app}; boxes deploy || no "refuses it when it is right"
  [ -e "$BOX/etc/nixos/apps/own/app.toml" ] || no "did not deploy it"
}
t_own_apps_get_a_uid() {
  own_app own; own_app wish "uid = 50001"
  echo '{"version":1,"apps":{"x":{"enabled":true}},"uids":{"gone":55000}}' > "$BOX/etc/nixos/state.json"; box_commit
  boxes deploy || no "deploy failed"
  [ "$(bun -p 'const { apps, uids } = require(process.argv[1]); JSON.stringify([apps, uids])' "$BOX/etc/nixos/state.json")" = '[{"x":{"enabled":true}},{"gone":55000,"own":55001,"wish":50001}]' ] || no "the box has $(cat "$BOX/etc/nixos/state.json")"
  cmp -s "$BOX/etc/nixos/state.json" "$dir/state.json" || no "the fleet has others"
}
t_a_pushed_app_stays_when_something_else_is_deployed() {
  own_app hello; mkdir "$BOX/etc/nixos/apps"; mv "$dir/apps/hello" "$BOX/etc/nixos/apps"; echo '{"version":1,"apps":{"hello":{"enabled":true}},"uids":{"hello":55000}}' > "$BOX/etc/nixos/state.json"; box_commit "box: app hello"
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "deploy failed"
  on_box diff --quiet HEAD~1 -- apps state.json && grep -q fleet "$BOX/etc/nixos/host.nix" || no "the app is not as it was pushed"
  [ -e "$dir/apps/hello/compose.yml" ] || no "the fleet does not have it"
}
t_newer_lock_stays() {
  lock 2 > "$BOX/etc/nixos/flake.lock"; box_commit
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"
  boxes deploy || no "deploy failed"
  [ "$(cat "$BOX/etc/nixos/flake.lock")" = "$(lock 2)" ] || no "the box went back to the old version"
}
t_the_lock_is_the_boxs() {
  lock 3 > "$dir/flake.lock"; boxes deploy || no "deploy failed"
  [ "$(cat "$BOX/etc/nixos/flake.lock" "$dir/flake.lock")" = "$(lock 1; lock 1)" ] || no "an old lock in the fleet changed the box"
  lock 2 > "$BOX/etc/nixos/flake.lock"; box_commit; lock 3 > "$dir/flake.lock"; boxes deploy || no "deploy failed when both changed it"
  [ "$(cat "$BOX/etc/nixos/flake.lock" "$dir/flake.lock")" = "$(lock 2; lock 2)" ] || no "the box lost its lock"
}
t_the_versions_of_apps_are_the_boxs() {
  echo '{"mine":1}' > "$dir/apps.lock"; perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "deploy failed"
  [ ! -e "$BOX/etc/nixos/apps.lock" ] && [ ! -e "$dir/apps.lock" ] || no "the fleet gave the box one"
  echo '{"box":1}' > "$BOX/etc/nixos/apps.lock"; box_commit; echo '{"mine":1}' > "$dir/apps.lock"; perl -pi -e 's/^b$/fleet/' "$dir/host.nix"; boxes deploy || no "deploy failed when both have one"
  [ "$(cat "$BOX/etc/nixos/apps.lock" "$dir/apps.lock")" = $'{"box":1}\n{"box":1}' ] || no "the box lost its versions"
}
t_another_version_only_when_asked() {
  boxes deploy --version 0.4.1 || no "deploy failed"
  grep -q '"https://github.com/elsmr/erf/releases/download/v0.4.1/erf.tar.gz"' "$BOX/etc/nixos/flake.lock" || no "the box has another version: $(cat "$BOX/etc/nixos/flake.lock")"
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "does not deploy after that"
  grep -q v0.4.1 "$BOX/etc/nixos/flake.lock" || no "a next deploy changed the version"
  boxes deploy --version feat/x || no "deploying a branch failed"
  grep -q '"github:elsmr/erf?ref=feat/x"' "$BOX/etc/nixos/flake.lock" || no "not the branch: $(cat "$BOX/etc/nixos/flake.lock")"
  ! boxes deploy --version '../../x y' || no "takes anything for a version"
}
t_a_version_that_does_not_build_is_forgotten() {
  touch "$HOME/build-fails"; ! boxes deploy --version 0.4.1 || no "says that it worked"
  [ "$(cat "$BOX/etc/nixos/flake.lock")" = "$(lock 1)" ] || no "the box has the version that does not build"
  rm "$HOME/build-fails"; perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "does not deploy after that"
  [ "$(cat "$BOX/etc/nixos/flake.lock" "$dir/flake.lock")" = "$(lock 1; lock 1)" ] || no "a next deploy still brings that version"
}
t_a_version_is_only_for_deploy_and_install() {
  for command in pull check; do
    boxes $command --version 0.4.1; grep -q "^There is no --version here" "$work/out" || no "$command ignores --version"
  done
}
t_state_is_the_boxs_when_the_box_did_not_change() {
  echo '{"version":1,"apps":{"mine":{}}}' > "$dir/state.json"
  boxes deploy || no "deploy failed"
  cmp -s "$dir/state.json" "$BOX/etc/nixos/state.json" || no "the fleet keeps its own state.json: $(cat "$dir/state.json")"
}
t_removed_on_the_box_changed_here_stops() {
  on_box rm -q extra.nix; box_commit; echo mine > "$dir/extra.nix"
  ! boxes deploy || no "deployed over a conflict"
  ! boxes deploy || no "the second deploy goes on, though nobody chose"
}
t_binary_changed_on_both_sides_stops() {
  printf 'a\0base' > "$BOX/etc/nixos/logo"; box_commit; boxes pull || no "pull failed"
  printf 'a\0box' > "$BOX/etc/nixos/logo"; box_commit; printf 'a\0fleet' > "$dir/logo"
  ! boxes deploy || no "deployed over a conflict"
  ! boxes deploy || no "the second deploy goes on, though nobody chose"
}
t_a_choice_deploys() {
  perl -pi -e 's/^a$/box/' "$BOX/etc/nixos/host.nix"; box_commit; perl -pi -e 's/^a$/fleet/' "$dir/host.nix"
  ! boxes deploy || no "deployed over a conflict"
  perl -0pi -e 's/<<<<<<<.*?\n(.*?)=======\n.*?>>>>>>>.*?\n/$1/s' "$dir/host.nix"; in_fleet commit -qam chose
  boxes deploy || no "does not deploy the choice"
  grep -q fleet "$BOX/etc/nixos/host.nix" || no "the choice is not on the box"
}
t_a_file_git_ignores_here_stays_on_the_box() {
  echo keep > "$BOX/etc/nixos/notes.local"; box_commit
  boxes pull || no "pull failed"
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "deploy failed"
  [ -e "$BOX/etc/nixos/notes.local" ] || no "deploy removed the box's file"
}
t_export_ignore_does_not_remove_files() {
  echo 'extra.nix export-ignore' > "$dir/.gitattributes"; boxes deploy || no "refuses the admin's .gitattributes"
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "deploy failed"
  [ -e "$BOX/etc/nixos/extra.nix" ] || no "deploy removed the box's file"
}
# A box must not get further than its own directory in the fleet.
t_file_names_are_not_options() {
  mkdir -p "$BOX/etc/nixos/--use-compress-program=touch $HOME"; : > "$BOX/etc/nixos/--use-compress-program=touch $HOME/ran"; box_commit
  boxes pull; boxes deploy
  [ ! -e "$HOME/ran" ] || no "a file name from the box ran a command here"
}
t_the_box_does_not_choose_what_is_fetched_here() {
  lock 1 '"type":"path","path":"/private"' > "$BOX/etc/nixos/flake.lock"; box_commit
  ! boxes deploy || no "fetches a directory of this computer for the box"
  cmp -s "$dir/flake.lock" <(lock 1) || no "the box's lock is in the fleet"
  on_box reset -q --hard HEAD^; echo '{ inputs.x.url = "path:/private"; }' > "$BOX/etc/nixos/flake.nix"; box_commit
  ! boxes deploy || no "fetches a new input for the box"
  cp "$BOX/etc/nixos/flake.nix" "$dir"; in_fleet commit -qam "it is right"
  boxes deploy || no "refuses what the admin has looked at"
}
t_a_box_that_updated_itself_is_pulled() {
  for version in 0.4.1 0.4.2 1.10.0; do
    released "https://github.com/elsmr/erf/releases/download/v$version/erf.tar.gz" > "$BOX/etc/nixos/flake.lock"; box_commit
    boxes pull || no "refuses $version"
    cmp -s "$dir/flake.lock" "$BOX/etc/nixos/flake.lock" || no "the fleet does not have $version"
  done
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; boxes deploy || no "does not deploy after that"
  grep -q v1.10.0 "$BOX/etc/nixos/flake.lock" || no "deploy changed the version"
}
t_only_releases_of_erf_are_trusted() {
  local releases=https://github.com/elsmr/erf/releases/download good
  good=$releases/v0.4.2/erf.tar.gz
  released "$releases/v0.4.1/erf.tar.gz" > "$BOX/etc/nixos/flake.lock"; box_commit; boxes pull || no "refuses a release"
  refuses() {
    echo "$1" > "$BOX/etc/nixos/flake.lock"; box_commit
    ! boxes pull || no "takes $1"
    grep -q "changed where its software comes from" "$work/out" || no "stops for another reason at $1"
    on_box reset -q --hard HEAD^
  }
  for url in https://github.com/{other/erf,elsmr/other,elsmr/erf/../../other/erf,Elsmr/erf}/releases/download/v0.4.2/erf.tar.gz \
    "$releases"/v0.4.2/{other.tar.gz,erf.tar.gz.zip,erf-tar.gz,x/erf.tar.gz,erf.tar.gz\?x=1,erf.tar.gz#x,erf.tar.gz\\n} \
    "$releases"/{0.4.2,v0.4,v0.4.2.1,v0.4.2-rc1,v0..2,v,v../v0.4.2,v0.4.%32,latest}/erf.tar.gz \
    http://github.com/elsmr/erf/releases/download/v0.4.2/erf.tar.gz {https://github.com.example.org,https://x@github.com,https://githubxcom,file://}/elsmr/erf/releases/download/v0.4.2/erf.tar.gz \
    "https://example.org/?$good" " $good"; do
    refuses "$(released "$url")"
  done
  refuses "$(released "$good" ',"dir":"x"')"
  refuses "$(released "$good" ',"type":"git"')"
  # Nix takes what is in "info" over what is in "locked".
  refuses "$(released "$good" '' ',"info":{"url":"file:///private/x.tar.gz"}')"
  refuses "$(released "$releases/v0.4.1/erf.tar.gz" '' ',"info":{"url":"file:///private/x.tar.gz"}')"
  refuses "$(released "$good" '' ',"unknown":1')"
  for locked in null '{}' '[]'; do
    refuses '{"nodes":{"erf":{"locked":'"$locked"',"info":{"type":"path","path":"/private"}},"root":{}}}'
  done
  refuses '{"nodes":{"erf":{"original":{"type":"path","path":"/private"}},"root":{}}}'
  refuses '{"nodes":{"root":{}},"unknown":1}'
}
t_nix_reads_here_what_was_checked() {
  local evil='{"nodes":{"erf":{"locked":{"type":"path","path":"/private"}},"root":{}}}' before; before=$(in_fleet rev-parse HEAD)
  refuses() {
    for _ in first second; do
      ! boxes deploy || no "takes $1"
      [ "$(in_fleet rev-parse HEAD)" = "$before" ] && [ -z "$(in_fleet status --short)" ] || no "$1 changed the fleet"
    done
    grep -q "$2" "$work/out" || no "stops for another reason at $1"
    on_box reset -q --hard "$(cat "$dir/.pulled")"
  }
  # To macOS these are flake.lock and flake.nix: with the Kelvin sign, and fl as one letter.
  plant 100644 blob $'flake.loc\xe2\x84\xaa' "$evil"; refuses "another flake.lock" "would replace another file"
  plant 100644 blob $'\xef\xac\x82ake.nix' '{ inputs.x.url = "path:/private"; }'; refuses "another flake.nix" "would replace another file"
  plant 100644 blob FLAKE.LOCK "$evil"; refuses "capitals" "would replace another file"
  plant 100644 blob .PULLED x; refuses "another .pulled" "would replace another file"
  mkdir "$BOX/etc/nixos/.pulled"; : > "$BOX/etc/nixos/.pulled/x"; box_commit; refuses "a directory .pulled" "would replace another file"
  on_box rm -q flake.nix; on_box commit -qm "no flake.nix"; refuses "no flake.nix" "changed where its software comes from"
  twice flake.lock "$evil"; refuses "a second flake.lock" "fsck error"
  twice flake.nix '{ inputs.x.url = "path:/private"; }'; refuses "a second flake.nix" "fsck error"
  # One that is in the fleet's repo already, from an erf that did not look: git only looks at what comes in,
  # and a newer git when it merges.
  twice flake.lock "$evil"; in_fleet fetch -q "$BOX/etc/nixos" HEAD; refuses "a second flake.lock from before" "changed where its software comes from\|cannot merge the box's changes"
  # In this encoding a yen sign is a backslash, so that Nix would read a second "locked".
  for file in .gitattributes .GitAttributes $'.gitattribute\xc5\xbf' apps/x/.gitattributes; do
    mkdir -p "$BOX/etc/nixos/apps/x"; echo '* working-tree-encoding=SHIFT_JIS' > "$BOX/etc/nixos/$file"; box_commit
    refuses "$file" "changed where its software comes from"
  done
}
t_only_names_that_clash_are_refused() {
  echo '{ }' > "$dir/café.nix"; boxes deploy || no "refuses an accent"
  echo '{ }' > "$BOX/etc/nixos/größe.nix"; box_commit; boxes pull && [ -e "$dir/größe.nix" ] || no "refuses an accent from the box"
  echo fleet > "$dir/Notes.md"; echo box > "$BOX/etc/nixos/notes.md"; box_commit
  ! boxes deploy || no "takes two names that are one file here"
  [ -z "$(in_fleet status --short)" ] && [ "$(cat "$dir/Notes.md")" = fleet ] || no "left half a pull behind"
}
t_a_new_history_is_not_trusted() {
  in_fleet rm -q boxes/b/.pulled; in_fleet commit -qm "from before .pulled"
  boxes pull || no "refuses a box from before .pulled"
  in_fleet rm -q boxes/b/.pulled; in_fleet commit -qm "from before .pulled"
  lock 1 '"type":"path","path":"/private"' > "$BOX/etc/nixos/flake.lock"; on_box commit -qa --amend -m install
  ! boxes pull || no "a box's first commit decides what is trusted"
  grep -q "changed where its software comes from" "$work/out" || no "stops for another reason"
  # What it tells the admin to do.
  eval "$(sed -n 's/.*Look at it: //p' "$work/out")" | grep -q '^+.*/private' || no "does not show the difference"
  cp "$BOX/etc/nixos/flake.lock" "$dir"; in_fleet commit -qam "it is right"; boxes pull || no "refuses what the admin has looked at"
}
t_links_do_not_lead_out() {
  echo precious > "$HOME/file"; ln -s "$HOME/file" "$BOX/etc/nixos/.pulled"; box_commit
  boxes pull
  [ "$(cat "$HOME/file")" = precious ] || no "pull wrote to a file outside the fleet: $(cat "$HOME/file")"
}
t_no_git_directory_from_the_box() {
  local config sub
  config=$(printf '[core]\n\trepositoryformatversion = 0\n\tfsmonitor = "touch %s/ran; false"\n' "$HOME" | on_box hash-object -w --stdin)
  head=$(printf 'ref: refs/heads/master\n' | on_box hash-object -w --stdin)
  keep=$(printf '' | on_box hash-object -w --stdin)
  empty=$(printf '100644 blob %s\tkeep\n' "$keep" | on_box mktree)
  sub=$(printf '100644 blob %s\tconfig\n100644 blob %s\tHEAD\n040000 tree %s\tobjects\n040000 tree %s\trefs\n' "$config" "$head" "$empty" "$empty" | on_box mktree)
  tree=$({ on_box ls-tree HEAD; printf '040000 tree %s\t.git\n' "$sub"; } | on_box mktree) || no "cannot make the tree"
  on_box update-ref HEAD "$(on_box commit-tree -p HEAD -m planted "$tree")"
  boxes pull; boxes deploy
  [ ! -e "$HOME/ran" ] || no "a git config from the box ran a command here"
  [ ! -e "$dir/.git" ] || no "the box's .git is in the fleet"
  [ -e "$dir/host.nix" ] || no "the fleet's copy is gone"
}
t_no_hook_from_the_box() {
  in_fleet config core.hooksPath hooks
  mkdir "$BOX/etc/nixos/hooks"
  for hook in post-index-change post-checkout pre-commit reference-transaction; do
    printf '#!/bin/sh\necho %s >> "%s/ran"\n' "$hook" "$HOME" > "$BOX/etc/nixos/hooks/$hook"; chmod +x "$BOX/etc/nixos/hooks/$hook"
  done
  box_commit; boxes pull || no "pull failed"
  echo x > "$dir/x"; boxes deploy || no "deploy failed"
  [ ! -e "$HOME/ran" ] || no "a hook from the box ran here: $(sort -u "$HOME/ran")"
}
t_messages_cannot_redraw_the_screen() {
  echo x > "$BOX/etc/nixos/x"; box_commit "$(printf 'fine\033[2K\033[1A')"
  boxes pull || no "pull failed"
  ! LC_ALL=C grep -q "$(printf '\033')" "$work/out" || no "control characters from the box reach the terminal"
}
t_a_pull_that_cannot_unpack_changes_nothing() {
  plant 100644 blob .GIT x || no "cannot make the tree"
  boxes pull
  [ -e "$dir/host.nix" ] || no "the fleet's copy is gone"
  [ -z "$(in_fleet status --short)" ] || no "left half a pull behind: $(in_fleet status --short)"
}
t_changes_nobody_committed_on_the_box_stop() {
  perl -pi -e 's/^h$/by hand/' "$BOX/etc/nixos/host.nix"; echo new > "$dir/new.nix"
  ! boxes deploy || no "deploys past a change that nobody committed"
  grep -q "without committing" "$work/out" || no "does not say why"
}
t_another_history_stops() {
  rm -rf "$BOX/etc/nixos/.git"; git init -q "$BOX/etc/nixos"; box_commit "installed again"
  ! boxes pull || no "went on from another box's repo"
  [ -z "$(in_fleet status --short)" ] || no "changed the fleet"
}
t_a_git_that_is_too_old_stops_first() {
  is() { printf '#!/bin/bash\n[ "$1" != version ] || exec echo "git version %s"\nexec /usr/bin/git "$@"\n' "$1" > "$work/bin/git"; chmod +x "$work/bin/git"; }
  echo x > "$BOX/etc/nixos/x"; box_commit; echo mine > "$dir/new.nix"
  local before; before=$(in_fleet rev-parse HEAD; in_fleet status --short)
  for version in 1.99.0 2.39.5 "2.44.9 (Apple Git-1)"; do
    is "$version"
    for command in pull deploy handover restore; do
      ! boxes $command || no "$command goes on with $version"
      grep -q "needs git 2.45" "$work/out" || no "$command does not say which git it needs, with $version"
    done
    [ "$(in_fleet rev-parse HEAD; in_fleet status --short)" = "$before" ] || no "$version changed the fleet"
  done
  in_fleet add -A; in_fleet commit -qm mine
  for version in 2.45.0 "2.50.1 (Apple Git-155)" 2.100.0 3.0.0; do is "$version"; boxes pull || no "refuses $version"; done
}
# By the name it has at home, but known by the key of its directory: another home can have a box with that name.
at_home() { bun "$cli" "$@" < /dev/null > "$work/out" 2>&1; }
only_asked() { [ "$(sort -u "$HOME/asked")" = "HostKeyAlias=b.local admin@$1" ] || no "asked another one than $1: $(cat "$HOME/asked")"; }
t_new_with_another_name_at_home() {
  touch "$ERF_KEY.pub"
  at_home boxes add parents --name home-13 || no "new failed"
  grep -q 'hostName = "home-13"' "$ERF_FLEET/boxes/parents/host.nix" || no "it has another name at home"
  at_home boxes add cabin && grep -q 'hostName = "cabin"' "$ERF_FLEET/boxes/cabin/host.nix" || no "without --name it is not the box's"
  at_home boxes add other --name home-13 || no "two homes can't both have a home-13"
  for name in erf-installer 'x"y' ''; do ! at_home boxes add wrong --name "$name" && [ ! -e "$ERF_FLEET/boxes/wrong" ] || no "takes the name '$name'"; done
  ! at_home boxes pull b --name x && grep -q "^There is no --name here" "$work/out" || no "pull ignores --name"
  # Its name is never the first word, so it can be any.
  own_erf; at_home boxes add wifi && at_home wifi --box b && grep -q "^<wifi>" "$work/out" || no "a box called wifi is in the way of erf wifi: $(cat "$work/out")"
}
t_found_by_its_name_at_home() {
  echo '  networking.hostName = "home-13";' >> "$BOX/etc/nixos/host.nix"; box_commit; boxes pull || no "pull failed"
  rm "$HOME/asked"; perl -pi -e 's/^a$/fleet/' "$dir/host.nix"
  at_home boxes deploy b || no "deploy failed"
  grep -q fleet "$BOX/etc/nixos/host.nix" || no "the change is not on the box"
  only_asked home-13.local
}
t_found_by_its_directory_otherwise() {
  at_home boxes pull b || no "pull failed"
  printf '  networking = { hostName = "b"; };\n  containers.x.config = {\n    networking.hostName = "container";\n  };\n' >> "$BOX/etc/nixos/host.nix"; box_commit
  at_home boxes pull b && at_home boxes pull b || no "pull failed"
  only_asked b.local
  printf '  networking.hostName = "%s";\n' one other >> "$dir/host.nix"; in_fleet commit -qam "which is it"
  ! at_home boxes pull b && grep -q "more than one networking.hostName" "$work/out" || no "guesses"
  boxes pull || no "--target does not help"
}
t_another_box_with_that_name_is_refused() {
  echo '  networking.hostName = "home-13";' >> "$BOX/etc/nixos/host.nix"; box_commit; boxes pull || no "pull failed"
  local before; before=$(in_fleet rev-parse HEAD)
  refuses() {
    for command in "boxes check b" "boxes pull b" "boxes deploy b" "boxes handover b" "boxes restore b" "boxes restore b --list" "wifi --box b" "backup code"; do
      rm -f "$HOME/asked"
      at_home $command; [ $? = 4 ] || no "$command goes on, or does not say with its exit code that it is not the box"
      grep -q "$1" "$work/out" || no "$command does not say why"
      only_asked home-13.local
      # The box's own first try, and then why not.
      [ "$(wc -l < "$HOME/asked")" -le "$([[ $command = boxes\ * ]] && echo 1 || echo 2)" ] || no "$command tries again: $(cat "$HOME/asked")"
    done
  }
  echo "Host key verification failed." > "$HOME/another-box"; refuses "home-13.local is not b"
  printf 'No ED25519 host key is known for b.local and you have requested strict checking.\nHost key verification failed.\n' > "$HOME/another-box"
  refuses "has no key for b"
  [ "$(in_fleet rev-parse HEAD)" = "$before" ] || no "changed the fleet"
}
# The box's own erf: which commands it has is in $HOME/knows, and it says what it got.
own_erf() {
  cat > "$work/bin/erf" <<'SH'
#!/bin/bash
if [ "$1" = help ]; then
  [ "$2" != --json ] || { [ ! -e "$HOME/is-old" ] || exit 1; sed 's/.*/{"name":"erf &"}/' "$HOME/knows" | paste -sd, - | sed 's/.*/{"commands":[&]}/'; exit; }
  [ ! -e "$HOME/is-old" ] && grep -qx "${*:2}" "$HOME/knows"; exit
fi
[ $# -gt 0 ] || { sed 's/.*/erf & <name>   what it does/' "$HOME/knows"; exit 1; }
printf '<%s>' "$@"; cat; echo "on stderr" >&2
exit "$(cat "$HOME/code")"
SH
  chmod +x "$work/bin/erf"; printf '%s\n' wifi "wifi add" people > "$HOME/knows"; echo 0 > "$HOME/code"; rm -f "$HOME/is-old"
}
t_what_is_behind_a_box_goes_to_its_own_erf() {
  own_erf
  local odd=$'O\'ur "h$HOME `id`\n*\\x '
  for code in 0 1 2; do
    echo $code > "$HOME/code"
    printf 'from a pipe' | bun "$cli" wifi --target box add "$odd" --box b "" --json -- --target y > "$work/out" 2> "$work/err"
    [ $? = $code ] || no "ends with something else than $code"
    [ "$(cat "$work/out")" = "<wifi><add><$odd><><--json><--><--target><y>from a pipe" ] || no "the box gets something else"
    [ "$(cat "$work/err")" = "on stderr" ] || no "stderr has something else: $(cat "$work/err")"
  done
  echo 2 > "$HOME/code"; at_home wifi ad --box b; grep -q "^<wifi><ad>" "$work/out" || no "the box does not say itself what is wrong"
}
t_an_older_erf_needs_an_update() {
  own_erf
  for age in new old; do
    [ $age = new ] || touch "$HOME/is-old"
    at_home wifi add Home || no "$age: does not do what it knows"
    at_home wifi remove Home; [ $? = 1 ] && grep -q "older erf, without erf wifi remove.*erf boxes deploy b" "$work/out" || no "$age: does not say that it needs an update"
    at_home nonsense --box b && grep -q "^<nonsense>" "$work/out" || no "$age: what nobody knows is for the box to say"
  done
}
t_a_copy_of_the_recovery_code_stays_here() {
  own_erf; printf '%s\n' "backup code" "backup replace-code" >> "$HOME/knows"
  local file=$HOME/secrets/b-recovery-code
  says() { printf '#!/bin/bash\n[ "$1" = help ] || printf %%s\\\\n %q\n' "$1" > "$work/bin/erf"; }
  says $'Recovery sheet\n\nRecovery code:   ABCD-1234'; at_home backup code || no "fails"
  [ "$(cat "$file")" = ABCD-1234 ] && grep -q "^Recovery sheet" "$work/out" || no "keeps no copy"
  says '{"code":"EFGH-5678","places":[]}'; at_home backup replace-code --yes --json || no "fails"
  [ "$(cat "$file")" = EFGH-5678 ] && [ "$(cat "$file".*)" = ABCD-1234 ] || no "does not keep both the new and the old one"
  [ "$(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file")" = 600 ] || no "others can read it"
}
t_what_someone_may_have_meant() {
  says() { at_home "${@:2}"; [ $? = 2 ] && grep -qF "$1" "$work/out" || no "${*:2} does not say: $1"; }
  says "erf wifi add Home --box b" b wifi add Home
  says "erf apps settings photos --set KEY --box b" b inputs photos KEY
  says "erf --box b" b
  says "erf apps --box b --target x" --target x b apps
  says "erf apps shell photos --box b -- rm x" b apps shell photos -- rm x
  says "erf boxes install b --target x" install b --target x
  ! { at_home b wifi add Home --password=hunter2; grep -q hunter2 "$work/out"; } || no "repeats what can be a password"
  says "What is missing: --box <box>" apps push --box ""
  says "That is now: erf boxes check b" check b
  says "That is now: erf apps push --box b" app push b
  says "That is now: erf apps install jellyfin" install jellyfin
  says "That is now: erf people" devices
  says "Did you mean erf boxes?" boxs
  says "There is no erf nonsense" nonsense
  says "What is missing: --box <box>" wifi --box
  mkdir "$ERF_FLEET/boxes/c"; touch "$ERF_FLEET/boxes/c/host.nix"
  says "Your boxes: b, c" wifi
  says "Your boxes: b, c" apps push
  at_home boxes && [ "$(head -n 2 "$work/out" | paste -sd" " -)" = "b c" ] || no "does not list them"
  at_home wifi --help && grep -q "^  erf wifi add <name>" "$work/out" || no "help takes a box"
  ERF_BOX=b at_home apps --box nope; [ $? = 1 ] && grep -q "no box called nope" "$work/out" || no "--box does not go before ERF_BOX"
}
t_secrets_are_refused() {
  echo "a secret of this computer" > "$HOME/secrets/token"; cp "$HOME/secrets/token" "$BOX/etc/nixos/oops"; box_commit
  ! boxes pull || no "committed a known secret"
  ! in_fleet grep -q "a secret of this computer" HEAD || no "committed a known secret"
  perl -pi -e 's/^a$/fleet/' "$dir/host.nix"; ! boxes deploy || no "deploy committed it"
}

for name in $(declare -F | sed -n 's/^declare -f t_//p'); do check "$name"; done
[ $failed = 0 ] && echo PASS
exit $failed
