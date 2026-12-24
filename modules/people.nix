# `erf` on the box, for root: over SSH, and for whoever stands at the box and can't sign in, at the console's login.
{
  config,
  options,
  lib,
  pkgs,
  ...
}:
let
  erf = pkgs.writeShellScriptBin "erf" ''
    # Bun runs what a bunfig.toml in the current folder says, and an app can write one in its own.
    cd /
    PATH=$PATH:${lib.makeBinPath [ pkgs.cosign ]}
    exec ${lib.getExe pkgs.bun} --no-install ${../server}/erf.ts "$@"
  '';

  # agetty passes on what was typed as the user name.
  login = pkgs.writeShellScript "erf-login" ''
    for typed; do :; done
    [ "''${typed,,}" = code ] || exec ${options.services.getty.loginProgram.default} "$@"
    # Not for whoever walks by later. Also after Ctrl-C.
    clear() { printf '\033[H\033[2J\033[3J'; }
    trap clear EXIT
    clear
    ${lib.getExe erf} claim-code --console
    echo
    # See CODE_OPEN in server/backup.ts: whoever stands here may also have lost the recovery sheet.
    if [ -e /var/lib/erf/secrets/recovery-code ]; then
      ${pkgs.coreutils}/bin/cut -d ' ' -f 1 /proc/uptime > /run/erf-recovery-code-open
      echo "For the next hour, an Admin can also see the recovery code of the backups, under Settings, Backups."
    fi
    read -rst 600 -p "Press Enter to clear the screen."
  '';
in
{
  # Only on request: the console may be on a screen that is always on.
  services.getty.loginProgram = "${login}";
  erf.screenEnter = "${login} code";
  environment.systemPackages = [ erf ];

  # NixOS leaves consoles alone on a switch, as someone may be logged in; until a reboot they would keep the old login and
  # text. Where nobody is, agetty is still the one waiting.
  systemd.services.erf-console = {
    wantedBy = [ "multi-user.target" ];
    restartTriggers = [
      login
      config.environment.etc.issue.source
    ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      for unit in $(systemctl list-units --plain --no-legend 'getty@*' 'serial-getty@*' | cut -d ' ' -f 1); do
        pid=$(systemctl show -p MainPID --value "$unit")
        if [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = agetty ]; then systemctl try-restart "$unit"; fi
      done
    '';
  };
}
