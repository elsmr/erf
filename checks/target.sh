# shellcheck shell=bash
# Sourced by the checks: which box they run on, from ERF_TARGET. See README.md.
target=${ERF_TARGET:?set it to lab:<name>, see checks/README.md}
target_name=${target#*:}
repo=${repo:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}

# Apple's ssh: macOS keeps other programs off the local network when a background process started them.
ssh_keyed=(/usr/bin/ssh -F none -i "${ERF_KEY:-$HOME/.ssh/erf_admin}" -o IdentityAgent=none -o IdentitiesOnly=yes -o LogLevel=ERROR)
lab_ssh=("${ssh_keyed[@]}" -o BatchMode=yes -o ConnectTimeout=10
  -o "UserKnownHostsFile=${ERF_FLEET:-$HOME/projects/github/elsmr/erf-fleet}/known_hosts")
lab_host=${ERF_LAB:-admin@lab.local}

# ssh hands its arguments to a shell on the other side.
quoted() { printf '%q ' "$@"; }
# ERF_LAB=localhost: this machine does what lab does otherwise.
lab() {
  if [ "$lab_host" = localhost ]; then sudo env "PATH=$PATH" "$@"; else "${lab_ssh[@]}" "$lab_host" "$(quoted sudo "$@")"; fi
}

# target_host and target_ssh are how to get to the box's sshd, for checks that log in themselves.
case $target in
  lima:*)
    host_config=dev/lima-host.nix
    target_host=127.0.0.1
    target_ssh=(-p "$(limactl list --format '{{.SSHLocalPort}}' "$target_name")")
    on_box() { limactl shell --workdir / "$target_name" -- sudo "$@"; }
    ;;
  # For dev/lab-vm.sh: lab itself.
  lab:) ;;
  lab:*)
    host_config=dev/test-vm.nix
    target_host=127.0.0.1
    target_port=$(lab cat "/var/lib/erf-test/$target_name.port") || { echo "no test VM $target_name on lab; see dev/lab-vm.sh" >&2; exit 1; }
    # Every VM has a new host key; the way there is through lab, whose key is known.
    target_ssh=(-p "$target_port")
    [ "$lab_host" = localhost ] ||
      target_ssh+=(-o "ProxyCommand=$(quoted "${lab_ssh[@]}" -W "127.0.0.1:$target_port" "$lab_host")")
    on_box() {
      "${ssh_keyed[@]}" "${target_ssh[@]}" -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8 \
        -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        "admin@$target_host" "$(quoted sudo "$@")"
    }
    ;;
  ssh:*)
    host_config=dev/test-vm.nix
    target_host=${target_name#*@}
    target_ssh=()
    on_box() { /usr/bin/ssh -o ConnectTimeout=10 -o ServerAliveInterval=5 "$target_name" "$(quoted sudo "$@")"; }
    # The checks replace what is in /etc/nixos.
    on_box bash -c '[ -z "$(ls -A /etc/nixos 2>/dev/null)" ] || grep -qs path:/var/lib/erf-src /etc/nixos/flake.nix' ||
      { echo "$target_name is not a test box (or not reachable): its /etc/nixos is not from checks/01" >&2; exit 1; }
    ;;
  *) echo "ERF_TARGET is lima:<vm>, lab:<vm> or ssh:<user@host>, not $target" >&2; exit 1 ;;
esac

boot_id() { on_box cat /proc/sys/kernel/random/boot_id 2>/dev/null </dev/null; }
# wait_for_box [boot id it had before]
wait_for_box() {
  local id
  for _ in $(seq 100); do
    id=$(boot_id) && [ "$id" != "${1:-}" ] && return
    sleep 2
  done
  echo "FAIL: $target does not come back" >&2; return 1
}

reboot_box() {
  local before
  case $target in
    lima:*) limactl stop "$target_name" >/dev/null 2>&1; limactl start "$target_name" >/dev/null 2>&1 ;;
    # A moment later: when it goes down before this session has closed, ssh waits two minutes for it.
    *) before=$(boot_id); on_box systemd-run -q --on-active=1 --timer-property=AccuracySec=100ms systemctl reboot; wait_for_box "$before" ;;
  esac
}

# Drops whatever the box has not written out yet.
cut_power() {
  case $target in
    lima:*) limactl stop -f "$target_name" >/dev/null 2>&1; limactl start "$target_name" >/dev/null 2>&1 ;;
    lab:*) lab systemctl kill -s KILL "erf-test-$target_name"; wait_for_box ;;
    ssh:*) on_box bash -c 'echo b > /proc/sysrq-trigger' >/dev/null 2>&1 || true; wait_for_box ;;
  esac
}

# <command on the box> | cut_power_on_cue: cuts when it prints "cue". Waiting for it to end would take too long: a box in
# the middle of a switch needs a second to close a session.
cut_power_on_cue() {
  local line
  while IFS= read -r line; do
    [ "$line" != cue ] || { cut_power; return; }
    echo "$line"
  done
  return 1
}

# Skoop is no app of the catalog but one of lab's own, in the private fleet repo. For checks/01 to install with the rest.
fleet_skoop=${ERF_FLEET:-$HOME/projects/github/elsmr/erf-fleet}/boxes/lab/apps/skoop
give_skoop() {
  [ -d "$fleet_skoop" ] || { echo "no $fleet_skoop" >&2; return 1; }
  COPYFILE_DISABLE=1 tar --no-xattrs -cf - -C "${fleet_skoop%/*}" skoop |
    on_box bash -c 'mkdir -p /etc/nixos/apps && tar --no-same-owner -xf - -C /etc/nixos/apps'
}

# source_tar: this worktree as it is, without what git ignores. With ERF_FILE, a release's erf.tar.gz: that, and from the
# worktree only what a release leaves out and the checks need.
source_tar() (
  cd "$repo"
  if [ -n "${ERF_FILE:-}" ]; then
    dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
    chmod 755 "$dir"
    tar -xzf "$ERF_FILE" --strip-components=1 -C "$dir" && cp -r checks dev "$dir" && COPYFILE_DISABLE=1 tar --no-xattrs -C "$dir" -cf - .
    exit
  fi
  git ls-files -zco --exclude-standard | while IFS= read -r -d '' file; do [ ! -e "$file" ] || printf '%s\0' "$file"; done |
    COPYFILE_DISABLE=1 tar --no-xattrs --null -T - -cf -
)
# unpack <directory>: replaces it, on the other side.
unpack='set -e; rm -rf "$0.new"; mkdir -p "$0.new"; tar --no-same-owner -xf - -C "$0.new"; rm -rf "$0"; mv "$0.new" "$0"'
sync_source() { source_tar | on_box bash -c "$unpack" /var/lib/erf-src; }

# For scripts on the box. d <app> <docker arguments>: as whoever controls the app's Docker, so without what compose.ts
# refuses.
realm_lib='
export NIX_CONFIG="experimental-features = nix-command flakes"
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#{jq.bin,nftables,docker-client,btrfs-progs.out} | sed "s|$|/bin|" | paste -sd:)
d() {
  local user=erf-$1 uid; uid=$(id -u $user); shift
  runuser -u $user -- env DOCKER_HOST=unix:///run/user/$uid/docker.sock DOCKER_CONFIG=/var/empty docker "$@"
}
# ask_update <version> <url> <narHash>: tells erf-apply to go there.
ask_update() {
  printf "{ \"version\": \"%s\", \"url\": \"%s\", \"narHash\": \"%s\" }" "$@" > /var/lib/erf/.update
  mv /var/lib/erf/.update /var/lib/erf/update
}
slice() { echo /sys/fs/cgroup/user.slice/user-$(id -u erf-$1).slice; }
# image <busybox|older|jackett>: from dev/test-registry.nix, which gets it from the internet the first time.
image() {
  local digest=/var/lib/erf-check/$1 from copy="docker://localhost:5999/check/$1:1" skopeo
  if [ ! -s $digest ]; then
    case $1 in
      busybox) from=docker.io/library/busybox:1.37 ;;
      older) from=docker.io/library/busybox:1.36 ;;
      jackett) from=$(sed -n "s/.*image: \(lscr.io[^:]*\):[^@]*\(@.*\)/\1\2/p" /var/lib/erf-src/apps/jackett/compose.yml) ;;
    esac
    skopeo=$(nix build --no-link --print-out-paths nixpkgs#skopeo.out)/bin/skopeo
    $skopeo --insecure-policy copy -q --all --dest-tls-verify=false docker://$from $copy >&2 || return
    mkdir -p ${digest%/*}
    # Of the list with every architecture, which is what an app refers to.
    $skopeo inspect --raw --tls-verify=false $copy > $digest.raw || return
    sha256sum < $digest.raw | sed "s/^/sha256:/; s/ .*//" > $digest.tmp; mv $digest.tmp $digest
  fi
  echo "localhost:5999/check/$1@$(cat $digest)"
}
'
