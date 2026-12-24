# shellcheck shell=bash
# To source: what a test VM (ERF_TARGET=lab:<name>, after checks/01) does after failed starts, for ERF-12.10.
#   setting <name> <<< '<module>'   adds or replaces a module of the box; without input it goes away
#   gate <seconds>, broken_kernel <commands>   print such modules
#   install [switch|boot]           makes the box's system from them
#   try <what> <seconds>            the same, restarts, and shows what became of it
#   counted                         what runs, and the boot entries with the tries they have left
#   console [seconds] [regex]       what the serial console said
#   cuts [seconds]...               a power cut, and another one so many seconds later, for each
#   place <name>, new_version <nix attributes>, update   changes that go through erf-apply
repo=${repo:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
. "$repo/checks/target.sh"
unit=erf-test-$target_name

setting() {
  on_box bash -c '
    set -e; cd /etc/nixos; mkdir -p trial; cat > trial/$0.nix; [ -s trial/$0.nix ] || rm trial/$0.nix
    grep -q trial host.nix || sed -i "0,/imports = \[/s||imports = (map (n: ./trial + \"/\${n}\") (builtins.attrNames (if builtins.pathExists ./trial then builtins.readDir ./trial else { }))) ++ [|" host.nix
    git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "trial: $0" || true' "$1"
}
install() { on_box bash -c 'nixos-rebuild "$0" --flake /etc/nixos#box 2>&1 | grep -v "^building\|^copying" | tail -n "${1:-4}"' "${1:-boot}" "${2:-4}" </dev/null; }

counted() {
  on_box bash -c '
    echo "running $(readlink /run/booted-system | cut -c12-19), booted as $(tr -d "\0" < /sys/firmware/efi/efivars/LoaderEntrySelected-* | tail -c +5 | cut -c1-14), bless $($(dirname $(dirname $(readlink -f $(command -v systemctl))))/lib/systemd/systemd-bless-boot status 2>&1), profile $(readlink -f /nix/var/nix/profiles/system | cut -c12-19)"
    cd /boot/loader; grep -v "^console\|^timeout" loader.conf | cut -c1-28
    for e in $(ls -tr entries); do echo "  $(sed -n "s/^version \(Generation [0-9]*\).*/\1/p" entries/$e) $(sed -n "s|.*init=/nix/store/\(.\{8\}\).*|\1|p" entries/$e) ${e:0:14}…${e:70}"; done' </dev/null
}

console() {
  lab journalctl -u "$unit" -o short-iso --no-pager --since "-${1:-300}s" | sed -E 's/\x1b\[[0-9;?]*[A-Za-z]//g; s/^([^ ]*T)([0-9:]*)[^ ]* [^ ]* [^:]*: /\2 /' | tr -d '\r' |
    grep -aE "${2:-Linux version|BdsDxe: start|panic|halted|Failed to (execute|start)|Error|error|emergency|Emergency|Rebooting|reboot:|Started .*dashboard|Boot Completion|as Good|Welcome to|login: *$|Main process exited}" | cut -c1-200
}

# broken_kernel <commands that change $out/bzImage>: a module with a kernel that can't start.
broken_kernel() {
  cat <<NIX
{ pkgs, lib, ... }: {
  boot.kernelPackages = lib.mkForce (pkgs.linuxPackages.extend (_: super: {
    kernel = let kernel = super.kernel // { outPath = "\${pkgs.runCommand "linux-broken" { } ''
      mkdir \$out; cp \${super.kernel}/bzImage \$out/bzImage; chmod +w \$out/bzImage
      $1
    ''}"; override = _: kernel; }; in kernel;
  }));
}
NIX
}

# try <what> <seconds>: installs, restarts, and shows what became of it.
try() {
  echo "== $1"; install boot 1; counted | tail -n 2; on_box systemctl reboot </dev/null; sleep "$2"
  console $(($2 + 5)); counted 2>&1
}

# gate <seconds>: a module with a check that a start has to pass to count as good. Nothing pulls in boot-complete.target
# but systemd-bless-boot, and that only when the entry has tries left: at other starts this does not run.
gate() {
  cat <<NIX
{ config, pkgs, ... }: {
  systemd.services.erf-started = {
    description = "Check that this version of the system works";
    requiredBy = [ "boot-complete.target" ];
    before = [ "boot-complete.target" ];
    restartIfChanged = false;
    # From the very start and also in emergency mode, where it is what restarts the box.
    unitConfig = { DefaultDependencies = false; IgnoreOnIsolate = true; };
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; TimeoutStartSec = "infinity"; StandardOutput = "journal+console"; };
    path = [ pkgs.curl ];
    script = ''
      problem() {
        for unit in data.mount erf-data.service erf-egress.service; do
          systemctl -q is-active \$unit || { echo "\$unit is not active"; return; }
        done
        curl -sf -m 5 -o /dev/null localhost:\${toString config.erf.dashboardPort}/api/session || { echo "the dashboard does not answer"; return; }
        curl -sf -m 5 -o /dev/null --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps || echo "the dashboard does not know the apps"
      }
      while why=\$(problem); [ -n "\$why" ]; do
        if [ \$SECONDS -ge $1 ]; then
          state=\$(\${config.systemd.package}/lib/systemd/systemd-bless-boot status)
          echo "erf-started: \$why after $1 s; this start is \$state"
          # "indeterminate", but "dirty" at the last try. Not when every other entry is used up too: it would go on for ever.
          case \$state in good | clean) ;; *) ! ls /boot/loader/entries | grep -qv "+0-" || systemctl reboot ;; esac
          exit 1
        fi
        sleep 1
      done
      echo "erf-started: works after \$SECONDS s"
    '';
  };
}
NIX
}

# place <name> [disk]: a change that people can make and that needs no download, through erf-apply.
place() {
  on_box bash -c '
    id=place-$(date +%s); f=/run/erf/requests
    runuser -u erf -- sh -c "printf %s \"\$2\" > $f/.\$1.tmp && mv $f/.\$1.tmp $f/\$1.json" - $id "{\"app\":\"backup:$0\",\"place\":{\"disk\":\"$1\"}}"
    for _ in $(seq 200); do sleep 1; grep -qs "\"state\": *\"applying\"" /var/lib/erf/apply/$id.json || [ ! -e /var/lib/erf/apply/$id.json ] || break; done
    grep -E "state|reason" /var/lib/erf/apply/$id.json' "$1" "${2:-$1}" </dev/null
}
cuts() { lab bash -c 'systemctl kill -s KILL "$0"; for s; do sleep "$s"; systemctl kill -s KILL "$0"; done' "$unit" "$@" </dev/null; }
knows() { on_box bash -c 'echo "HEAD:    $(git -C /etc/nixos log -1 --format=%s | head -1)"; echo "places on disk: $(grep -A9 places /etc/nixos/state.json | tr -d " \n")"; echo "in what runs:   $(grep -o "\"places\":.*" /run/current-system/etc/erf/*.json | cut -c1-200)"; ls /var/lib/erf/inflight.json 2>&1 | cut -c1-80; journalctl -b -u erf-apply -o cat --no-pager | grep -v "^Starting\|Consumed\|Deactivated\|Finished" | tail -n 5' </dev/null; }

# new_version <nix attributes>: what erf itself is on this box, with those settings in machine.nix; `update` installs it.
new_version() { on_box bash -c 'cd /var/lib/erf-src/modules; [ -e /root/machine.nix ] || cp machine.nix /root; sed "s|^{$|{ $0|" /root/machine.nix > machine.nix; grep -c . machine.nix' "$1" </dev/null; }
update() { on_box bash -c 'rm -f /var/lib/erf/apply/update-*; touch /var/lib/erf/update; for _ in $(seq 300); do sleep 1; cat /var/lib/erf/apply/update-* 2>/dev/null | grep -E "state|reason" | grep -v applying && break; done; git -C /etc/nixos log -3 --format=%s | grep .' </dev/null; }
