#!/usr/bin/env bash
# Backups of a test box to an SFTP server, an S3 server and a disk, all inside that box: the box's settings after a change,
# the apps' data, what is left out, restoring both (onto a box that is as good as new), the recovery code, a place that
# fails, an old backup, and a power cut during one. Wipes the box's apps. See checks/README.md for which box.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -euo pipefail; $realm_lib"'
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#sqlite.bin)/bin
S=/var/lib/erf/secrets D=/data/apps/jackett/config
fail() { echo "FAIL: $1"; journalctl -u "erf-backup*" -u erf-apply -n 40 --no-pager -o cat; exit 1; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
SOCK="--unix-socket /run/erf-dashboard/admin.sock"
api() { curl -sf $SOCK localhost/api/backups | jq -r "$1"; }
is() { [ "$(api "$1")" = true ] || fail "not so: $1 $(api .)"; }
# post <path> <body>
post() { curl -s $SOCK -o /tmp/body -w "%{http_code}" -d "$2" "localhost/api/$1"; }
# ann <path> [body]: as an Admin on the network; the cookie stays in /root/ann. Prints the status code
ann() { curl -s -o /tmp/body -w "%{http_code}" -b /root/ann -c /root/ann -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" ${2:+-d "$2"} "localhost/api/$1"; }
idle() { for _ in $(seq 1200); do [ -z "$(ls /run/erf/requests)" ] && [ ! -e /var/lib/erf/inflight.json ] && return; sleep 0.5; done; fail "erf-apply does not finish"; }
busy() { [ "$(systemctl show -p ActiveState --value $1)" = activating ]; }
settle() { idle; sleep 2; while busy erf-backup-config; do sleep 1; done; }
backed_up() { while [ "$(api .running)" = true ]; do sleep 1; done; }
act() { [ "$(post apps/$1/$2 "{}")" = 202 ] || fail "$2 $1: $(cat /tmp/body)"; settle; }
# up [port]
up() { for _ in $(seq 60); do curl -s -o /dev/null localhost:${1:-9117} && return; sleep 2; done; fail ":${1:-9117} is not up"; }
token() { d checkbak exec checkbak-web-1 printenv TOKEN; }
started() { d jackett inspect -f "{{.State.StartedAt}}" jackett-jackett-1; d checkbak inspect -f "{{.State.StartedAt}}" checkbak-web-1; }
# r <place> <restic arguments>: restic as someone with only the recovery sheet and the sign-in would use it
r() {
  local to=$1; shift
  local place sftp=()
  place=$(jq -r ".places.$to.repository" /etc/erf/backup.json)
  [ $to != offsite ] || sftp=(-o "sftp.args=-F none -i $S/$(hostname)-backup-offsite -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null")
  AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=${CODE:-$(cat $S/recovery-code)} \
    $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r "$place" "${sftp[@]}" "$@"
}
count() { r $1 snapshots --json --tag $2 | jq length; }
'
box() { on_box bash -c "$lib$(cat)"; }
start=$(date +%s)
ok() { echo "ok: $1 ($((($(date +%s) - start) / 60)) min)"; }

PATH=$PATH:/nix/var/nix/profiles/default/bin
RESTIC_BIN=$(nix --extra-experimental-features "nix-command flakes" build --no-link --print-out-paths --inputs-from "$repo" 'nixpkgs#restic^out')/bin \
  bun test "$repo/checks/24-restore.test.mts" 2>&1 | grep -E '^\(fail\)|error:|^ +[0-9]+ (pass|fail)' || { echo "FAIL: checks/24-restore.test.mts"; exit 1; }
ok "restores that are killed at every step, on this computer"

# Its app would be unknown to a new copy of the platform.
box <<'EOF'
idle; [ ! -e /etc/nixos/state.json ] || ! jq -e .apps.checkbak /etc/nixos/state.json >/dev/null || {
  jq 'del(.apps.checkbak, .apps.checkgone)' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; git commit -qam "box: drop the app of checks/24"
}
EOF
out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; exit 1; }

# As a box that was never backed up, with new backup places.
box <<'EOF'
idle
systemctl stop 'erf-app-*.target' 'user@[345]????.service' erf-backup.service erf-backup-config.service 2>/dev/null || true
umount -l /mnt/backup-usb 2>/dev/null || true
for loop in $(losetup -j /var/lib/check-24/usb.img -O NAME -n); do losetup -d $loop; done
rm -rf /var/lib/check-24 /home/vault/* /var/lib/erf/backup/* $S/recovery-code* $S/.recovery* $S/*-backup-* /data/.backup /data/apps/* /var/cache/erf-backup
mkdir -p /var/lib/check-24/s3/box
ssh-keygen -q -t ed25519 -N '' -f $S/$(hostname)-backup-offsite
echo key:secret > $S/$(hostname)-backup-s3; chmod 600 $S/*
truncate -s 2G /var/lib/check-24/usb.img
mkfs.ext4 -q -U 24242424-2424-2424-2424-242424242424 /var/lib/check-24/usb.img
cp /etc/nixos/host.nix /etc/nixos/host-base.nix
cat > /etc/nixos/host.nix <<NIX
{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  users.users.vault = {
    isNormalUser = true;
    password = "letmein";
    openssh.authorizedKeys.keys = [ "$(cat $S/$(hostname)-backup-offsite.pub)" ];
  };
  users.users.mallory = { isNormalUser = true; password = "theirs"; };
  services.openssh.extraConfig = "Match User vault\nPasswordAuthentication yes";
  security.pam.services.sshd.unixAuth = pkgs.lib.mkForce true;
  systemd.services.check-s3 = {
    wantedBy = [ "multi-user.target" ];
    script = "exec \${pkgs.rclone}/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-24/s3";
  };
  systemd.services.check-usb = {
    wantedBy = [ "multi-user.target" ];
    serviceConfig.RemainAfterExit = true;
    script = "\${pkgs.util-linux}/bin/losetup -f /var/lib/check-24/usb.img";
  };
  erf.backup.places = {
    offsite.repository = "sftp://vault@127.0.0.1:22/backups";
    s3.repository = "s3:http://127.0.0.1:9024/box";
    usb.disk = "24242424-2424-2424-2424-242424242424";
  };
}
NIX
rm $S/*.pub
# Always writes a before b, and has a password that the box made and a folder that is not backed up.
mkdir -p /var/lib/erf-src/apps/checkbak; cp /var/lib/erf-src/apps/jackett/icon.png /var/lib/erf-src/apps/checkbak/
cat > /var/lib/erf-src/apps/checkbak/compose.yml <<YML
name: checkbak
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    stop_grace_period: 1s
    ports: ["9990:9990"]
    volumes: ["./files:/files"]
    environment: { TOKEN: "\${TOKEN}" }
    command: ["sh", "-c", "httpd -p 9990 -h /etc; n=0; while :; do n=\$\$((n + 1)); for to in a b; do echo \$\$n > /files/.x; mv /files/.x /files/\$\$to; done; sleep 0.01; done"]
YML
cat > /var/lib/erf-src/apps/checkbak/app.toml <<TOML
format = 1
name = "checkbak"
port = 9990
secrets.TOKEN = "hex"
folders."files/big".kind = "media"
TOML
nix flake update erf --flake /etc/nixos 2>/dev/null
jq '.apps = { jackett: { enabled: true }, checkbak: { enabled: true } }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
git add -A; git commit -qm "box: check 24"
# An app without its image fails to start; erf-apply gets that, below.
{ nixos-rebuild switch --flake /etc/nixos#box 2>&1 || true; } | tail -n 1
systemctl restart erf-dashboard
# Jackett's registry can be too busy for a moment, and by itself erf-apply tries again only after 10 minutes.
for _ in $(seq 5); do systemctl start erf-apply; settle; ! systemctl is-active -q erf-app-jackett || break; sleep 30; done
up; up 9990
erf people remove --all; rm -f /root/ann
code=$(erf claim-code | grep -oE "[0-9A-Z]{4}-[0-9A-Z]{4}")
[ "$(ann codes/use "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"name\":\"Ann\",\"device\":\"checks/24\"}")" = 200 ] || fail "cannot sign in"
EOF
ok "a box with three backup places"

box <<'EOF'
systemctl start erf-backup-config
[ "$(stat -c %U:%a $S/recovery-code)" = root:600 ] || fail "the recovery code is not a secret"
grep -qE '^([0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$' $S/recovery-code || fail "odd code"
for to in offsite s3 usb; do [ $(count $to config) -ge 1 ] || fail "no settings at $to"; done
before=$(count s3 config)
is '(.config.backups | length) >= 3 and .config.warning == null'
is '.apps.jackett.warning.code == "never"'
act jackett stop
[ $(count s3 config) -gt $before ] || fail "a change was not backed up"
rm -rf /tmp/r; mkdir /tmp/r; r s3 restore latest --tag config --target /tmp/r --quiet
[ "$(command git -C /tmp/r/etc/nixos rev-parse HEAD)" = "$(git rev-parse HEAD)" ] || fail "not the newest settings"
cmp /tmp/r$S/$(hostname)-backup-offsite $S/$(hostname)-backup-offsite || fail "the secrets are not in it"
[ -z "$(find /tmp/r -name '*recovery-code*')" ] || fail "the recovery code is in it"
rm -rf /tmp/r
act jackett start; up

code=$(cat $S/recovery-code)
system=$(realpath /run/current-system)
! grep -rqsF -e "$code" $(nix-store -qR $system) || fail "the code is in the store"
! git log -p --all | grep -qF "$code" || fail "the code is in git"
! journalctl -b --no-pager | grep -qF "$code" || fail "the code is in the logs"
! grep -rqF "$code" /var/lib/erf/backup /etc/erf || fail "the dashboard can read the code"
! journalctl -b --no-pager -u erf-backup-config -o cat | grep "this version does not know them" || fail "decide what of the new tables goes into the backup (PEOPLE_TABLES)"
mkdir /data/apps/evil; echo 'preload = ["./evil.ts"]' > /data/apps/evil/bunfig.toml; echo 'require("fs").writeFileSync("/tmp/evil", "")' > /data/apps/evil/evil.ts
(cd /data/apps/evil; erf-backup status > /dev/null || true); [ ! -e /tmp/evil ] || fail "an app's folder can run code as root"; rm -r /data/apps/evil
echo "ok: settings backed up after a change; the recovery code stays secret"
EOF
ok settings

box <<'EOF'
# The code in the dashboard. sheet <show|replace> [curl option]...: as Ann, with $proof
sheet() { local what=$1; shift; curl -s "$@" -D /tmp/head -o /tmp/body -w "%{http_code}" -b /root/ann -c /root/ann -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: ${proof-}" -H "Content-Type: application/json" -d "{\"code\":\"${given-$(cat $S/recovery-code)}\"}" localhost/api/backup-code/$what || true; }
sure() { [ "$(ann password/confirm '{"password":"correct horse battery"}')" = 200 ] || fail "cannot confirm"; proof=$(jq -r .proof /tmp/body); }
unseen() { curl -sf $SOCK localhost/api/apps | jq 'any(.notices[]; .id == "backup-code-unseen")'; }
old=$(cat $S/recovery-code)
for who in nobody erf-jackett; do ! runuser -u $who -- test -w /run/erf-recovery-code.sock || fail "$who can ask for the code"; done
runuser -u erf -- test -w /run/erf-recovery-code.sock || fail "the dashboard cannot ask for the code"
[ "$(unseen)" = true ] || fail "says nothing about a code that nobody has seen"
proof=; for what in show replace; do [ "$(sheet $what)" = 403 ] && [ "$(jq -r .code /tmp/body)" = password-needed ] || fail "$what works with only the cookie"; done
[ "$(cat $S/recovery-code)" = "$old" ] && [ "$(unseen)" = true ] || fail "a refused request did something"
sure; [ "$(sheet show)" = 200 ] && [ "$(jq -r .code /tmp/body)" = "$old" ] && [ "$(jq '.places | length' /tmp/body)" = 3 ] || fail "does not show the code"
grep -qi "^cache-control: no-store" /tmp/head || fail "the code can end up in a cache"
[ "$(unseen)" = false ] || fail "still says that nobody has seen it"; is '.sheetShown != null'
# As from an hour later on; the dashboard's user can ask root itself, without a password.
rm /run/erf-recovery-code-open; sure
[ "$(sheet show)" = 409 ] && [ "$(jq -r .code /tmp/body)" = code-shown-before ] || fail "shows the code again and again"
[ "$(given=AAAA sheet replace)" = 409 ] && [ "$(cat $S/recovery-code)" = "$old" ] || fail "replaced the code without the one of now"
for ask in show replace "replace AAAA"; do ! runuser -u erf -- curl -s -m 20 "telnet://x" --unix-socket /run/erf-recovery-code.sock <<< "$ask" | grep -qF "$old" || fail "gives the code for: $ask"; done
erf-backup code > /dev/null; [ "$(sheet show)" = 200 ] || fail "not even after the admin showed it"
rm /run/erf-recovery-code-open; login=$(systemctl cat getty@tty2 | grep -o '/nix/store/[^ ]*-erf-login')
{ sleep 3; printf "\n"; sleep 3; printf "\n"; sleep 2; } | timeout 20 script -qc "$login code" /dev/null | grep "see the recovery code" > /dev/null || fail "the screen says nothing about the recovery code"
sure; [ "$(sheet show)" = 200 ] || fail "not even for someone at the box's screen"
sleep 31; [ "$(sheet show)" = 403 ] || fail "a password from a while ago is enough"
sure; exec 8>/run/erf-backup.lock; flock 8
[ "$(sheet replace)" = 409 ] && [ "$(jq -r .code /tmp/body)" = backup-running ] || fail "replaced the code during a backup"
exec 8>&-; sure; [ "$(sheet replace)" = 200 ] || fail "cannot replace the code: $(jq -r .error /tmp/body)"
new=$(cat $S/recovery-code); [ "$new" != "$old" ] && [ "$(jq -r .code /tmp/body)" = "$new" ] || fail "does not show the new code"
for to in offsite s3 usb; do
  CODE=$new r $to cat config > /dev/null || fail "the new code does not open $to"
  ! CODE=$old r $to cat config > /dev/null 2>&1 || fail "the old code still opens $to"
done
[ "$(unseen)" = false ] || fail "nobody has seen the new code, it says"
# The page goes away halfway.
sure; sheet replace -m 1 > /dev/null
for _ in $(seq 120); do [ -n "$(systemctl list-units --no-legend 'erf-recovery-code@*')" ] || break; sleep 1; done
last=$(cat $S/recovery-code); [ "$last" != "$new" ] || fail "the new code was not finished"
sleep 1; [ "$(unseen)" = true ] || fail "a code that nobody saw counts as shown"
rm /tmp/body /tmp/head; journalctl --sync
for code in "$old" "$new" "$last"; do
  ! { journalctl -b --no-pager; journalctl -b --no-pager --namespace="*"; } | grep -F "$code" > /dev/null || fail "the code is in the logs"
  ! grep -rqsF "$code" /var/lib/erf/backup /var/lib/erf/people /var/lib/erf/apply /var/cache /run/erf /run/erf-dashboard /tmp || fail "the code is in a file"
done
journalctl -b --no-pager -u erf-dashboard -o cat | grep "^Ann .* was shown the recovery code" > /dev/null || fail "does not say who saw it"
EOF
ok "the recovery code in the dashboard"

box <<'EOF'
sqlite3 $D/check.db "create table t (n); insert into t values (1)"
head -c 20000000 /dev/urandom > $D/big; chown -R 39117:39117 $D; mkdir /data/apps/checkbak/files/big; echo kept > /data/apps/checkbak/files/big/x; before=$(started); stat -c '%u:%g %a' $D/check.db > /tmp/owner
[ "$(post backups "{}")" = 202 ] || fail "cannot start a backup: $(cat /tmp/body)"
is .running
backed_up
up
is '[.apps.jackett, .config] | all((.backups | length) >= 3 and .warning == null)'
is '.apps.jackett.backups[0].size > 20000000 and .apps.jackett.folders["."].size > 20000000 and .next > now and (.running | not)'
is '.places | all(.warning == null and .used > 20000000)'
for to in offsite s3 usb; do [ $(count $to app=jackett) = 1 ] || fail "jackett is not at $to"; done
[ -z "$(ls -A /data/.backup/snapshot)" ] || fail "left its snapshot behind"
[ "$(started)" = "$before" ] || fail "an app was restarted for its backup"
journalctl -b -u erf-backup -o cat --no-pager | grep "stood still for"
rm -rf /tmp/r; mkdir /tmp/r; r s3 restore latest --tag app=checkbak --target /tmp/r --quiet
a=$(cat /tmp/r/data/files/a) b=$(cat /tmp/r/data/files/b); [ $a = $b ] || [ $a = $((b + 1)) ] || fail "not from one moment: $a, $b"
[ ! -e /tmp/r/data/files/big ] || fail "a folder that is off was backed up"
cmp /tmp/r/secrets.env $S/apps/checkbak.env || fail "its password is not with its data"; rm -r /tmp/r
erf-backup status || fail "status says something is wrong"
[ "$(post backups/apps/jackett/off '{"folder":"."}')" = 409 ] && grep -q "gone for good" /tmp/body || fail "no warning: $(cat /tmp/body)"
[ "$(post backups/apps/jackett/off '{"folder":"nope","understood":true}')" = 404 ] || fail "took an unknown folder"
server=$(systemctl show -p InvocationID --value erf-app-jackett)
[ "$(post backups/apps/jackett/off '{"folder":".","understood":true}')" = 202 ] || fail "cannot switch it off: $(cat /tmp/body)"
is .apps.jackett.busy
settle
is '.apps.jackett.warning.code == "off" and (.apps.jackett.folders["."].on | not)'
[ "$(systemctl show -p InvocationID --value erf-app-jackett)" = "$server" ] || fail "that restarted jackett"
[ "$(curl -s $SOCK localhost/api/apps | jq -r .apps.jackett.failure)" = null ] || fail "shows up as a failure of the app"
[ "$(post backups/apps/jackett/on '{"folder":"."}')" = 202 ]; settle
is '.apps.jackett.folders["."].on and .apps.jackett.warning == null'
[ "$(curl -s -o /dev/null -w "%{http_code}" -d '{}' localhost/api/backups)" = 403 ] || fail "another website can start a backup"
[ "$(ann backups)" = 200 ] || fail "an Admin cannot see the backups"
[ "$(ann backups/places/x/save '{"place":{"kind":"ssh","host":"h","user":"u"},"secret":"x"}')" = 403 ] && grep -q password-needed /tmp/body || fail "a cookie is enough to send the backups elsewhere"
EOF
ok "data, and which folders"

# The dashboard adds a place, with a password, and removes it; then one that is in host.nix.
box <<'EOF'
place='{"kind":"ssh","host":"127.0.0.1","user":"vault","path":"extra/box"}'
save() { [ "$(post backups/places/extra/save "$1")" = 202 ] || fail "$(cat /tmp/body)"; done_setup; }
done_setup() { for _ in $(seq 300); do case $(api .setup.state) in done | failed) return ;; esac; sleep 1; done; fail "setting up does not finish"; }
save "{\"place\":$place,\"secret\":\"wrong\"}"
is '.setup.state == "failed" and .setup.warning.code == "sign-in-refused" and .places.extra == null'
[ -z "$(ls -A $S | grep extra)" ] || fail "kept a sign-in that does not work"
save "{\"place\":$place,\"secret\":\"letmein\"}"
is '(.setup | .name == "extra" and .state == "done" and .warning == null and now - .time < 600) and (.places.extra | .preset | not) and .places.extra.place.user == "vault"'
[ "$(git show HEAD:state.json | jq -r .backup.places.extra.repository)" = sftp://vault@127.0.0.1:22/extra/box ] || fail "not in state.json"
[ "$(stat -c %U:%a $S/$(hostname)-backup-extra)" = root:600 ] || fail "the password can be read"
settle; backed_up; up
is '.apps.jackett.backups | any(.place == "extra")'
! grep -rqF letmein /var/lib/erf/apply /var/lib/erf/backup /etc/nixos/state.json || fail "the password is where it does not belong"
! journalctl -b --no-pager -u "erf-*" | grep -qF letmein || fail "the password is in the logs"
# What is kept goes nowhere else, also not when someone in the dashboard's process writes the requests.
cat > /tmp/sshd <<SSHD
Port 2222
HostKey /tmp/hostkey
UsePAM yes
PasswordAuthentication yes
Subsystem sftp internal-sftp
PidFile none
Banner /tmp/banner
SSHD
# Another computer, as far as ssh can tell.
other_sshd() { systemctl stop check-sshd 2>/dev/null || true; rm -f /tmp/hostkey*; ssh-keygen -q -t ed25519 -N "" -f /tmp/hostkey; systemd-run -q --collect --unit=check-sshd "$(systemctl cat sshd | grep -oE '/nix/store/[^ ]*/bin/sshd' | head -n 1)" -D -f /tmp/sshd; sleep 1; }
tried() { journalctl --sync; journalctl -b --no-pager -o cat -u check-sshd | grep -cE "^(Accepted|Failed) " || true; }
# ask <request>: to root, past the checks of the dashboard
ask() { runuser -u erf -- bash -c 'f=/run/erf/backup-setup/check; cat > $f.tmp; mv $f.tmp $f.json' <<< "$1"; sleep 2; done_setup; settle; }
# go_to <address>: to erf-apply, which only changes the configuration
go_to() { runuser -u erf -- bash -c 'f=/run/erf/requests/check; cat > $f.tmp; mv $f.tmp $f.json' <<< "{\"app\":\"backup:extra\",\"place\":{\"repository\":\"$1\"}}"; sleep 1; settle; systemctl start erf-backup-config; }
other_sshd; before=$(tried)
for to in {sftp://vault@LOCALHOST:22,sftp://vault@127.0.0.1:2222,sftp://ann@127.0.0.1:22}/extra/box sftp://vault@127.0.0.1:22/evil s3:http://127.0.0.1:9024/box; do
  ask "{\"name\":\"extra\",\"setting\":{\"repository\":\"$to\"}}"
  is '.setup.state == "failed" and .setup.warning.code == "sign-in-elsewhere"'
done
ask '{"name":"offsite","setting":{"repository":"sftp://vault@127.0.0.1:2222/backups"}}'
is '.setup.state == "failed" and .setup.warning.code == "sign-in-elsewhere" and .places.offsite.preset'
go_to sftp://vault@127.0.0.1:2222/extra/box
is '.places.extra.warning.code == "sign-in-elsewhere" and .places.offsite.warning == null'
[ "$(tried)" = "$before" ] || fail "sent the password that is kept to another server"
go_to sftp://vault@127.0.0.1:22/extra/box; is '.places.extra.warning == null'
there='{"kind":"ssh","host":"127.0.0.1","port":2222,"user":"vault","path":"extra/box"}'
[ "$(post backups/places/extra/save "{\"place\":$there}")" = 400 ] || fail "does not ask for the password of another address"
save "{\"place\":$there,\"secret\":\"letmein\"}"; settle; is '.setup.state == "done" and .places.extra.warning == null'
[ "$(tried)" -gt "$before" ] || fail "control: does not see who signs in there"
# Nor to a server that waits with asking for it until a change is refused. sshd reads its banner first, which can be a pipe.
mallory=sftp://mallory@127.0.0.1:2222/box
go_to $mallory; is '.places.extra.warning.code == "sign-in-elsewhere"'
before=$(tried) since=$(date +%s); systemctl stop erf-apply.path
runuser -u erf -- bash -c 'f=/run/erf/backup-setup/check; cat > $f.tmp; mv $f.tmp $f.json' <<< "{\"name\":\"extra\",\"setting\":{\"repository\":\"$mallory\"},\"secret\":\"theirs\"}"
for _ in $(seq 60); do ! compgen -G "/run/erf/requests/*.json" > /dev/null || break; sleep 1; done
[ "$(tried)" -gt "$before" ] || fail "control: her own password does not work there"
sleep 2; while busy erf-backup-config; do sleep 1; done
mkfifo /tmp/banner; systemctl start --no-block erf-backup-config; sleep 10
runuser -u erf -- bash -c 'for f in /run/erf/requests/*.json; do echo nonsense > $f.tmp; mv $f.tmp $f; done'
systemctl start erf-apply.path; done_setup; is '.setup.state == "failed"'
sleep 5 <> /tmp/banner; rm /tmp/banner; settle; journalctl --sync
! journalctl --since "@$since" --no-pager -o cat -u check-sshd | grep "^Failed .* mallory" || fail "sent the password that is kept to a server that asked for it late"
go_to sftp://vault@127.0.0.1:2222/extra/box; is '.places.extra.warning == null'
# Nor to another computer at the same address, when it is trusted for another place.
other_sshd
ask '{"name":"decoy","setting":{"repository":"sftp://vault@127.0.0.1:2222/decoy"},"secret":"letmein\n","trustNewHost":true}'
is '.setup.state == "done" and .places.decoy.warning == null and .places.extra.warning.code == "other-host"'
save '{"secret":"letmein","trustNewHost":true}'; settle; is '.setup.state == "done" and .places.extra.warning == null'
[ "$(post backups/places/decoy/remove '{"understood":true}')" = 202 ]; sleep 2; done_setup; settle
save "{\"place\":$place,\"secret\":\"letmein\"}"; settle; is '.setup.state == "done" and .places.extra.warning == null'
systemctl stop check-sshd; rm /tmp/sshd /tmp/hostkey*
[ "$(post backups/places/extra/remove '{}')" = 409 ] || fail "removed without asking"
[ "$(post backups/places/extra/remove '{"understood":true}')" = 202 ]; sleep 2; done_setup; settle
is '.setup.state == "done" and .places.extra == null'
[ ! -e $S/$(hostname)-backup-extra ] && [ -e /home/vault/extra/box/config ] || fail "wrong things removed"
[ "$(post backups/places/usb/remove '{"understood":true}')" = 202 ]; sleep 2; done_setup; settle
is '.places.usb == null'
for disk in $(blkid -o value -s UUID $(findmnt -no SOURCE /data)) 24242424-2424-2424-2424-242424242424; do
  [ "$(post backups/places/usb/save "{\"place\":{\"kind\":\"disk\",\"disk\":\"$disk\"}}")" = 202 ]; sleep 2; done_setup
  is '.setup.state == "failed" and .setup.warning.code == "unplugged" and .places.usb == null' # neither is on USB
done
jq 'del(.backup)' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; git commit -qam "box: the places in host.nix again"
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 1; settle
is '.places.usb.preset'; systemctl start erf-backup; up
curl -sf $SOCK localhost/api/backups/disks | jq -e 'type == "array"' > /dev/null || fail "cannot list disks"
EOF
ok "places from the dashboard"

box <<'EOF'
sqlite3 $D/check.db "insert into t values (2)"; echo x > $D/new
erf-backup restore jackett
up
[ "$(sqlite3 $D/check.db "select group_concat(n) from t")" = 1 ] || fail "not the old data"
[ "$(stat -c '%u:%g %a' $D/check.db)" = "$(cat /tmp/owner)" ] && [ ! -e $D/new ] || fail "not as it was"
[ -e /data/.backup/replaced/jackett-*/config/new ] || fail "what was replaced is gone"
# Data that the app cannot live with.
cp -a $D /tmp/good; systemctl stop erf-app-jackett.target user@39117
rm -rf $D; echo "not a directory" > $D; systemctl start erf-backup; rm $D; cp -a /tmp/good $D; rm -rf /tmp/good
systemctl stop erf-app-jackett.target; systemctl reset-failed erf-app-jackett; systemctl start erf-app-jackett.target; up
! erf-backup restore jackett > /tmp/out 2>&1 || fail "kept data that jackett does not work with"
up; [ "$(sqlite3 $D/check.db "select count(*) from t")" = 1 ] || fail "did not go back: $(cat /tmp/out)"
systemctl start erf-backup
echo "ok: restored data"
before=$(token); echo new > /data/apps/checkbak/files/big/y; touch /data/apps/checkbak/files/big/z; chattr +C /data/apps/checkbak/files/big/z; echo nocow > /data/apps/checkbak/files/big/z; echo TOKEN=other > $S/apps/checkbak.env
erf-backup restore checkbak; up 9990
[ "$(token)" = "$before" ] || fail "the app has another password than its data"
[ "$(cat /data/apps/checkbak/files/big/{x,y,z} | paste -sd" ")" = "kept new nocow" ] || fail "restoring emptied a folder that is not backed up"
[ "$(ls -A $S/apps | grep -cE "new|old")" = 0 ] && [ "$(stat -c %U:%a $S/apps/checkbak.env)" = root:600 ] || fail "secrets: $(ls -lA $S/apps)"
# counts <app> <directory>: towards the limit of the app
counts() { btrfs qgroup show -p /data > /tmp/groups; grep -qE "^0/$(btrfs inspect-internal rootid $2) .* 1/$(id -u erf-$1)( |$)" /tmp/groups; }
counts checkbak /data/apps/checkbak && counts jackett /data/apps/jackett || fail "restored data does not count for the app: $(cat /tmp/groups)"
! counts jackett "$(ls -d /data/.backup/replaced/jackett-* | tail -n 1)" || fail "what was replaced still counts for the app"
# An app with more than half of what it may have.
head -c 60000000 /dev/urandom > $D/half; systemctl start erf-backup; sync -f /data
btrfs qgroup limit $(($(btrfs qgroup show --raw /data | awk '$1 == "1/39117" { print $2 }') + 30000000)) 1/39117 /data
erf-backup restore jackett; up; [ $(stat -c %s $D/half) = 60000000 ] || fail "not restored within the limit"; rm $D/half
btrfs subvolume create /data/apps/checkbak/own > /dev/null; systemctl start erf-backup; is '.apps.checkbak.warning.code == "incomplete"'
btrfs subvolume delete /data/apps/checkbak/own > /dev/null; systemctl start erf-backup; is '.apps.checkbak.warning == null'
echo "ok: passwords, and folders that are off, after restoring"
# Killed while an app stands still.
slice=$(slice jackett); echo 1 > $slice/cgroup.freeze; ! curl -s -m 3 -o /dev/null localhost:9117 || fail "control: jackett was not frozen"
echo 0 > $slice/cgroup.freeze
for _ in $(seq 5); do
  systemctl start --no-block erf-backup
  until grep -q "frozen 1" $slice/cgroup.events || [ -e /data/.backup/snapshot/jackett/data ]; do :; done
  systemctl kill -s KILL erf-backup || true
  while busy erf-backup || [ "$(systemctl show -p ActiveState --value erf-backup)" = deactivating ]; do sleep 0.1; done
  systemctl reset-failed erf-backup 2>/dev/null || true
  grep -q "frozen 0" $slice/cgroup.events && [ -z "$(ls -A /data/.backup/snapshot)" ] || fail "a killed backup leaves jackett frozen, or its snapshot"
done
up
# And during a check, whose lock keeps everyone else out.
systemctl start --no-block erf-backup-check
for _ in $(seq 600); do ls /home/vault/backups/locks | grep -vq tmp && busy erf-backup-check && break; sleep 0.1; done
systemctl kill -s KILL erf-backup-check; systemctl reset-failed erf-backup-check erf-backup
timeout 300 systemctl start erf-backup || fail "a check that was cut off blocks the backups"
is '.places | all(.warning == null)'
EOF
ok "restoring data"

# Power cuts: one while uploading, one while a restore moves folders.
{ box || true; } <<'EOF' | cut_power_on_cue
head -c 600000000 /dev/urandom > $D/huge; sync
systemctl start --no-block erf-backup
for _ in $(seq 600); do [ -e /data/.backup/snapshot/jackett/data/config/huge ] && break; sleep 0.1; done
sleep 3; busy erf-backup || fail "the backup was too quick to interrupt"
# The servers are on this box here, but elsewhere in the world they would keep their power, and what they said they have.
# The backup stands still meanwhile, or it renames files that are being looked at.
systemctl kill -s STOP erf-backup; sleep 1
find /home/vault/backups /var/lib/check-24/s3 -type f -mmin -5 -exec sync {} +
echo cue
EOF
{ box || true; } <<'EOF' | cut_power_on_cue
up; systemctl start erf-backup
rm $D/huge; is '.apps.jackett.warning == null and .apps.jackett.backups[0].size > 600000000'
systemctl start erf-backup-check
is '[.places[] | .checked != null and .warning == null] | all'
r s3 check --read-data --quiet || fail "damaged backups after a power cut"
systemctl start erf-backup
# As if the power went out between the two renames.
mkdir -p /data/.backup/restore/jackett
echo '{"app":"jackett","moves":[["/data/apps/jackett","/data/.backup/replaced/jackett-1"],["/data/.backup/restore/jackett/next","/data/apps/jackett"]]}' > /var/lib/erf/backup/moving.json
systemctl stop erf-app-jackett.target user@39117
btrfs subvolume create /data/.backup/restore/jackett/next; mv /data/apps/jackett /data/.backup/replaced/jackett-1; sync
echo cue
EOF
# While a restore swaps, at different moments. Whatever it became, the app has the passwords that its data has.
for moment in 0 0.05 0.2 1; do
  { echo "moment=$moment"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
up 9990; before=$(token)
if [ $moment = 0 ]; then
  echo made-by-the-backup > /data/apps/checkbak/files/token; echo "TOKEN=made-by-the-backup" > $S/apps/checkbak.env; systemctl restart erf-app-checkbak; up 9990; systemctl start erf-backup
fi
# The settings are backed up after a start: a server elsewhere would not lose what it just got, so it has to be in the sync.
systemctl start erf-backup-config
echo later > /data/apps/checkbak/files/token; echo TOKEN=later > $S/apps/checkbak.env; sync
{ erf-backup restore checkbak > /tmp/out 2>&1; } &
until [ -e /var/lib/erf/backup/moving.json ]; do :; done
sleep $moment; echo cue; sleep 30
EOF
  box <<'EOF'
up 9990; [ ! -e /var/lib/erf/backup/moving.json ] || fail "not undone, nor done"
[ "$(cat /data/apps/checkbak/files/token)" = "$(token)" ] || fail "data of $(cat /data/apps/checkbak/files/token), password $(token)"
echo "after the cut: $(token)"
EOF
done
box <<'EOF'
up; [ -e $D/check.db ] && [ ! -e /var/lib/erf/backup/moving.json ] || fail "a restore that was cut off is not undone"
EOF
ok "power cuts"

box <<'EOF'
old=$(cat $S/recovery-code)
erf-backup replace-code > /tmp/sheet
new=$(cat $S/recovery-code); [ "$new" != "$old" ] && grep -qF "$new" /tmp/sheet || fail "no new code on the sheet"; rm /tmp/sheet
for to in offsite s3 usb; do
  CODE=$new r $to cat config > /dev/null || fail "the new code does not open $to"
  ! CODE=$old r $to cat config > /dev/null 2>&1 || fail "the old code still opens $to"
done
! journalctl -b --no-pager | grep -qF "$new" || fail "the new code is in the logs"
systemctl start erf-backup; is '[.places[].warning] | all(. == null)'
echo "ok: a new recovery code"
# A place that fails, and backups that are too old.
systemctl stop check-s3
systemctl start erf-backup
is '.places.s3.warning.code == "unreachable" and .places.offsite.warning == null and .apps.jackett.warning == null'
losetup -D; systemctl stop mnt-backup\\x2dusb.mount 2>/dev/null || true; udevadm settle
systemctl start erf-backup-config
is '.places.usb.warning.code == "unplugged"'
[ ! -e /mnt/backup-usb/$(hostname) ] || fail "made backups onto the box itself"
systemctl start check-s3; systemctl restart check-usb; udevadm settle
jq '(.. | .time? // empty) -= 260000' /var/lib/erf/backup/data.json > /tmp/data.json; cp /tmp/data.json /var/lib/erf/backup/data.json
is '.apps.jackett.warning.code == "old"'
! erf-backup status > /dev/null || fail "status is fine with an old backup"
systemctl start erf-backup; is '.apps.jackett.warning == null'
mv /home/vault/backups /home/vault/gone; systemctl start erf-backup-config
is '.places.offsite.warning.code == "gone"'
mv /home/vault/gone /home/vault/backups; systemctl start erf-backup-config
is '.places.offsite.warning == null'
EOF
ok "a new recovery code, failing places, old backups"

# The machine is replaced: a new installation knows the places and their sign-ins, nothing else.
box <<'EOF'
settle; cd /etc/nixos
# With an app that the catalog drops afterwards.
cp -r /var/lib/erf-src/apps/checkbak /var/lib/erf-src/apps/checkgone; sed -i 's/^port = 9990/port = 9989/' /var/lib/erf-src/apps/checkgone/app.toml; sed -i 's/checkbak/checkgone/; s/9990/9989/g' /var/lib/erf-src/apps/checkgone/compose.yml
nix flake update erf --flake /etc/nixos 2>/dev/null; jq '.apps.checkgone = { enabled: true, running: false }' state.json > /tmp/state.json; cp /tmp/state.json state.json
git commit -qam "box: an app that will go"
# The vault user's last session may be ending, which fails too.
{ nixos-rebuild switch --flake /etc/nixos#box 2>&1 || true; } | tail -n 1; settle; [ -e /var/lib/erf-src/apps/checkgone ] && jq -e '.apps | has("checkgone")' /etc/erf/backup.json > /dev/null || fail "no such app"
systemctl start erf-backup-config
is '.config.warning == null'
rm -r /var/lib/erf-src/apps/checkgone
cp $S/recovery-code /root/sheet; git log -1 --format=%H > /root/head
systemctl stop 'erf-app-*.target' 'user@[345]????.service'
systemctl stop erf-dashboard; rm -rf /var/lib/erf/people
rm -rf /etc/nixos/.git /var/lib/erf/backup/* $S/recovery-code /data/apps/* /data/.backup /var/cache/erf-backup
# As if the app had already run here.
cp $S/apps/checkbak.env /root/token; echo TOKEN=other > $S/apps/checkbak.env
echo '{ "version": 1, "apps": {} }' > /etc/nixos/state.json
sha256sum /etc/nixos/flake.lock > /root/lock-backup; nix flake update erf --flake /etc/nixos 2>/dev/null; ! sha256sum --status -c /root/lock-backup || fail "control: the new installation has the same erf"
sha256sum /etc/nixos/flake.lock > /root/lock
git init -q; git add -A; git commit -qm "box: install"
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 1; settle
is '.places | all(.warning.code == "wrong-code")'
systemctl start erf-dashboard; [ "$(ann backups)" = 401 ] || fail "the old cookie works on a new box"
[ ! -e $S/recovery-code ] || fail "made a new code next to existing backups"
# Also not for a place that is empty, or its backups would need another code than the rest.
mv /var/lib/check-24/s3/box /var/lib/check-24/box; mkdir /var/lib/check-24/s3/box; systemctl restart check-s3; sleep 1
systemctl start erf-backup-config
is '.places | all(.warning.code == "wrong-code")'
[ ! -e $S/recovery-code ] && [ -z "$(ls -A /var/lib/check-24/s3/box)" ] || fail "made a new code next to existing backups"
rm -r /var/lib/check-24/s3/box; mv /var/lib/check-24/box /var/lib/check-24/s3/box; systemctl restart check-s3; sleep 1
before=$(CODE=$(cat /root/sheet) count offsite config)

erf-backup restore-config < /root/sheet > /tmp/restored || fail "does not restore: $(cat /tmp/restored)"
grep -q "doesn't have them.*: checkgone$" /tmp/restored || fail "does not say which app is gone: $(cat /tmp/restored)"
cd /etc/nixos; git pull -q --ff-only /var/lib/erf/deploy HEAD
sha256sum --status -c /root/lock || fail "restoring the settings brought back an old erf"
[ "$(jq -c .apps.checkgone state.json)" = '{"enabled":false,"running":false}' ] || fail "the app that is gone: $(jq -c .apps state.json)"
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 1
[ "$(CODE=$(cat /root/sheet) count offsite config)" = $before ] || fail "the empty box added to the backups"
systemctl start --no-block erf-backup-config; sleep 0.7; erf-backup finish-restore > /tmp/out; settle
grep -q "Ann (admin)" /tmp/out || fail "does not say who is back: $(cat /tmp/out)"
for _ in $(seq 30); do curl -sf -o /dev/null localhost/api/session && break; sleep 1; done
[ "$(ann backups)" = 401 ] || fail "a restore brings back sessions"
[ "$(ann sign-in '{"name":"Ann","password":"correct horse battery","device":"checks/24"}')" = 200 ] && [ "$(ann backups)" = 200 ] || fail "Ann cannot sign in on the restored box: $(cat /tmp/body)"
is '.places | all(.warning == null)'
git merge-base --is-ancestor $(cat /root/head) HEAD || fail "the history is gone"
[ "$(curl -s $SOCK localhost/api/apps | jq -c '.apps.jackett | [.enabled, .running]')" = "[true,false]" ] || fail "jackett is not listed, or it runs"
is .apps.jackett.waiting
systemctl start erf-backup
[ ! -e /data/apps/jackett ] && is '.config.warning == null' || fail "an app that waits was started"
erf-backup restore jackett; up
[ "$(sqlite3 $D/check.db "select group_concat(n) from t")" = 1 ] || fail "not its data"
is '.apps.jackett.waiting | not'
[ "$(git show HEAD:state.json | jq .apps.jackett.running)" = true ] || fail "jackett will not start again after a reboot"
erf-backup restore checkbak; up 9990; [ "TOKEN=$(token)" = "$(cat /root/token)" ] || fail "not the password that its data has"
systemctl start erf-backup; is '[.apps.jackett, .apps.checkbak] | all(.warning == null)'
act checkbak remove
rm /root/sheet /root/lock /root/lock-backup /root/head /root/token /root/ann; erf people remove --all
EOF
ok "a new box: settings first, then data"
echo PASS
