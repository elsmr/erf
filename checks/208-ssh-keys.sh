#!/usr/bin/env bash
# SSH keys: whatever is wrong with the files of people's keys, the installer's still works. An Admin adds and removes keys;
# someone who may have none any more loses them, with what is open. It cuts the box's power. Not for lima:.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
[[ $target != lima:* ]] || { echo "FAIL: not on a Lima box"; exit 1; }
ok() { echo "ok: $1"; }
root() { on_box bash -euo pipefail -c "$realm_lib . /var/lib/erf-check/ssh/lib.sh; $1"; }

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1

on_box bash -euo pipefail -c 'mkdir -p /var/lib/erf-check/ssh; cat > /var/lib/erf-check/ssh/lib.sh' <<'BOX'
cd /var/lib/erf-check/ssh
keys=/var/lib/erf/ssh
trap 'echo "FAIL: $BASH_COMMAND"' ERR
fail() { echo "FAIL: $1"; exit 1; }
# Each time from another address: sshd refuses one for a while where keys are wrong.
login() {
  local n; n=$(($(cat from 2>/dev/null || echo 1) % 60000 + 1)); echo $n > from
  ssh -n -F none -b 127.0.$((n / 250)).$((n % 250 + 1)) -i $1 -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=20 admin@127.0.0.1 "${@:2}"
}
works() { local key; for key in "$@"; do [ "$(login $key sudo id -un 2>&1)" = root ] || fail "$key does not work${when:+ $when}"; done; }
refused() { local key; for key in "$@"; do [[ $(login $key echo in 2>&1) = *"Permission denied (publickey)"* ]] || fail "$key is not refused${when:+ $when}"; done; }
# Often, which systemd would refuse.
restarts() { systemctl reset-failed sshd; systemctl restart sshd; }
# opens <key>: a session that stays; is_open <key>.
opens() { login $1 "sleep 600; : open-$1" > /dev/null 2>&1 & local i; for i in $(seq 50); do ! is_open $1 || return 0; sleep 0.1; done; fail "no session of $1"; }
is_open() { pgrep -u admin -f "open-$1" > /dev/null; }
is_ended() { local i; for i in $(seq 30); do is_open $1 || return 0; sleep 0.1; done; fail "the session of $1 goes on"; }
good="correct horse battery"
asked() { curl -s -o body -w "%{http_code}" -b $1 -c $1 -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: $(cat proof)" -H "Content-Type: application/json" "${@:3}" localhost/api/$2; }
post() { local json=${3:-}; asked $1 $2 -d "${json:-"{}"}"; }
expect() { local got; got=$("${@:3}"); [ "$got" = "$1" ] || fail "$2: $got instead of $1: $(cat body)"; }
sure() { post ann.cookie password/confirm "{\"password\":\"$good\"}" > /dev/null; jq -r .proof body > proof; }
person() { asked ann.cookie people > /dev/null; jq -r ".[] | select(.name == \"$1\") | .id" body; }
key() { asked ann.cookie ssh-keys > /dev/null; jq -r ".[] | select(.name == \"$1\") | .id" body; }
adds() { sure; expect 200 "adding $2" post ann.cookie people/$(person $1)/ssh-key "$(jq -nc --arg key "$(cat $2.pub)" '{ $key }')"; }
# joins <name> <role>
joins() {
  sure; expect 200 "adding $1" post ann.cookie people/add "{\"name\":\"$1\",\"role\":\"$2\"}"
  expect 200 "$1" post $1.cookie codes/use "{\"code\":\"$(jq -r .code body)\",\"password\":\"$good\",\"device\":\"check\"}"
}
ask() { printf "%s\n" "$1" | runuser -u ${2:-erf} -- $(cat socat) -t 30 - UNIX-CONNECT:/run/erf-ssh-ask.sock 2>/dev/null; }
BOX

root '
rm -rf ./*.cookie installer* ann* ben* cas* new* $keys; echo > proof
echo $(nix build --no-link --print-out-paths nixpkgs#socat.out)/bin/socat > socat
for one in installer ann ben cas new; do ssh-keygen -q -t ed25519 -N "" -C $one@check -f $one; done
echo "$(head -c 52 new.pub) cut@check" > cut.pub
printf "{ erf.admin.authorizedKeys = [ \"%s\" \"%s\" ]; }\n" "$(cat cut.pub)" "$(cat installer.pub)" > /etc/nixos/check-208.nix
cd /etc/nixos; grep -q check-208 host.nix || sed -i "s|^    ./test-registry.nix|&\n    ./check-208.nix|" host.nix
git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "check 208" --allow-empty
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || fail "the switch: $(tail -n 5 /tmp/switch.log)"
cd - > /dev/null; restarts
works installer; refused ann

for when in "with garbage" "cut off" "unreadable" "open to all" "as a folder" "without its folder"; do
  rm -rf $keys; mkdir -p $keys
  case $when in
    "with garbage") for file in admin removed; do head -c 100000 /dev/urandom > $keys/$file; done ;;
    "cut off") for file in admin removed; do head -c 40 installer.pub > $keys/$file; done ;;
    unreadable) touch $keys/{admin,removed}; chmod 000 $keys/{admin,removed} ;;
    "open to all") cat ann.pub > $keys/admin; chmod 666 $keys/admin; refused ann ;;
    "as a folder") mkdir $keys/admin $keys/removed ;;
    *) rm -r $keys /run/erf-ssh ;;
  esac
  restarts; works installer
done
rm -rf $keys
'
ok "the installer gets in, whatever is wrong with the files"

root '
erf people remove --all --yes > /dev/null
code=$(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}")
expect 200 "an Admin" post ann.cookie codes/use "{\"code\":\"$code\",\"password\":\"$good\",\"name\":\"Ann\",\"device\":\"check\"}"
joins Ben member; joins Cas admin
line=$(cat ann.pub) ann=$(person Ann); url=people/$ann/ssh-key
expect 403 "a Member adding one" post Ben.cookie $url "{\"key\":\"$line\"}"
expect 403 "a Member looking" asked Ben.cookie ssh-keys
echo > proof; expect 403 "with only the cookie" post ann.cookie $url "{\"key\":\"$line\"}"
sure
for bad in "" "hello" "ssh-ed25519 AAAA" "command=\\\"id\\\" $line" "$line\n$(cat new.pub)" "ssh-rsa ${line#* }" "$(head -c 60 ann.pub)" "cert-authority $line"; do expect 400 "takes $bad" post ann.cookie $url "{\"key\":\"$bad\"}"; done
expect 409 "one of the installer" post ann.cookie $url "{\"key\":\"$(cat installer.pub)\"}"
expect 409 "for a Member" post ann.cookie people/$(person Ben)/ssh-key "{\"key\":\"$line\"}"
refused ann new
adds Ann ann; works ann installer
expect 409 "twice" post ann.cookie $url "{\"key\":\"$line\"}"
asked Cas.cookie apps > /dev/null; jq -e ".notices | any(.kind == \"ssh-key\" and .person == \"Ann\" and .canDismiss == false)" body > /dev/null || fail "the other Admin does not hear of it"
history() { grep -h "\"$1\"" /var/lib/erf/history/*.jsonl | jq -se "last | $2" > /dev/null || fail "not in the history: $1 $2"; }
history ssh-add ".by.name == \"Ann\" and .person == \"Ann\" and .key == \"ann@check\""
before=$(cat $keys/admin)
[ -z "$(ask "{\"do\":\"until\",\"person\":\"$ann\",\"until\":0}" nobody)" ] || fail "anyone may ask root"
add() { ask "$(jq -nc --arg key "$1" --arg id "${2:-$ann}" --argjson until "${3:-null}" "{ do: \"add\", person: { \$id, name: \"x\" }, \$until, \$key, by: null }")"; }
for bad in "x $(cat new.pub)" "$(cat new.pub)
$(cat cas.pub)" "ssh-ed25519 $(printf "\0\0\0\013ssh-ed25519\0\0\0\001x" | base64)"; do [ "$(add "$bad")" != done ] || fail "root takes $bad"; done
[ "$(add "$(cat new.pub)" "a b")" != done ] && [ "$(add "$(cat new.pub)" "$ann" "\"x\"")" != done ] || fail "root takes any person or day"
[ "$(cat $keys/admin)" = "$before" ] || fail "something changed"
opens ann; opens installer
id=$(key ann@check); echo > proof; expect 403 "removing with only the cookie" post ann.cookie ssh-keys/$id/remove
sure; (expect 200 "removing it" post ann.cookie ssh-keys/$id/remove) & removing=$!
sleep 1; systemd-run -q --collect --unit=late --uid=admin -p PAMName=sshd -p Type=exec "$(command -v bash)" -c "sleep 600; : open-late"
is_open late || fail "no session that opens meanwhile: $(journalctl -u late -o cat | tail -n 5; loginctl list-sessions --no-legend)"
wait $removing; is_ended late
refused ann; is_ended ann; is_open installer || fail "ends the session of someone else"
history ssh-remove ".person == \"Ann\""
'
ok "an Admin adds a key and removes it, and nobody else"

root '
change() { sure; expect 200 "changing $1" post ann.cookie people/$(person $1)/change "$2"; }
adds Cas cas; adds Ann ann; works cas
change Cas "{\"expiresAt\":$(($(date +%s) + 6))}"; opens cas; systemctl stop erf-dashboard; sleep 8; refused cas; works ann
systemctl start erf-dashboard; for _ in $(seq 60); do [ -z "$(person Cas)" ] || break; sleep 0.5; done
change Cas "{\"expiresAt\":$(($(date +%s) + 3600))}"; works cas
change Cas "{\"expiresAt\":$(($(date +%s) - 60))}"; is_ended cas; ! grep -q cas@check $keys/admin || fail "keeps a key after the last day"
change Cas "{\"expiresAt\":null}"; refused cas
adds Cas cas; opens cas; change Cas "{\"role\":\"member\"}"; is_ended cas; refused cas
change Cas "{\"role\":\"admin\"}"; refused cas
# Both wait for root, Ann first.
expect 200 "Cas again" post Cas.cookie sign-in "{\"name\":\"Cas\",\"password\":\"$good\",\"device\":\"check\"}"
adds Cas cas; cas=$(person Cas); sure
exec 8> /run/erf-ssh-ask.lock; flock 8
post ann.cookie people/$cas/change "{\"role\":\"member\"}" > /dev/null & first=$!; sleep 0.5
post Cas.cookie password/confirm "{\"password\":\"$good\"}" > /dev/null; jq -r .proof body > proof
post Cas.cookie people/$cas/change "{\"role\":\"admin\",\"expiresAt\":$(($(date +%s) + 3600))}" > /dev/null & second=$!; sleep 0.5
flock -u 8; wait $first $second; person Cas > /dev/null
jq -e ".[] | select(.name == \"Cas\") | .role == \"member\"" body > /dev/null || fail "a Member makes himself an Admin"
change Cas "{\"role\":\"admin\"}"
adds Cas cas; opens cas; opens ann; expect 200 "removing Cas" post ann.cookie people/$(person Cas)/remove; is_ended cas; refused cas
is_open ann && is_open installer || fail "ends the session of someone else"
# As when the dashboard stopped halfway.
[ "$(ask "$(jq -nc --arg key "$(cat cas.pub)" "{ do: \"add\", person: { id: \"00000000-0000-4000-8000-000000000000\", name: \"x\" }, until: null, \$key, by: null }")")" = done ] && works cas
for _ in $(seq 25); do grep -q cas@check $keys/admin || break; sleep 1; done; refused cas
'
ok "whoever is removed, a Member, or over their last day loses it at once"

root '
sure; expect 500 "removing one that is cut off" post ann.cookie ssh-keys/$(key cut@check)/remove
[ "$(jq -r .code body)" = key-stays ] && [ -n "$(key cut@check)" ] || fail "says that it is gone"
expect 200 "removing the installer" post ann.cookie ssh-keys/$(key installer@check)/remove
is_ended installer; refused installer; works ann; [ -z "$(key installer@check)" ] || fail "still listed"
sure; expect 400 "giving it to someone" post ann.cookie people/$(person Ann)/ssh-key "{\"key\":\"$(cat installer.pub)\"}"
sync
'
cut_power
root '
when="after a power cut"; refused installer; works ann
erf ssh-keys add "$(cat new.pub)" --person Ann | grep "^new@check is added. With it, Ann can do everything" > /dev/null; works new
erf ssh-keys add --person Ann < cas.pub > /dev/null; works cas
erf ssh-keys | grep "^new@check  Ann  Added " > /dev/null || fail "erf ssh-keys: $(erf ssh-keys)"
asks() { ! erf "$@" < /dev/null > asked 2>&1 && grep -e "$wanted" asked | grep -e --yes > /dev/null || fail "$*: $(cat asked)"; }
wanted="new@check of Ann" asks ssh-keys remove new@check; works new; wanted="no Admin" asks people change Ann --role member; wanted="no Admin" asks people change Ann --last-day 2020-01-31
opens new; erf ssh-keys remove new@check --yes > /dev/null; is_ended new; refused new; works ann cas
# The other keys of host.nix are the ones that this check itself comes in with.
echo nonsense >> $keys/removed; restarts; when="with a mistake in what was removed"; works ann
erf people remove --all --yes > /dev/null; when=; refused ann
rm -rf $keys; restarts
'
ok "the installer's key is removed, for good"
echo PASS
