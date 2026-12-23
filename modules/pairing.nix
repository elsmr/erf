# Letting devices use the dashboard, for root: the admin over SSH, and whoever stands at the box, at the console's login.
{
  config,
  options,
  lib,
  pkgs,
  ...
}:
let
  erf-devices = pkgs.writeShellScriptBin "erf-devices" ''exec ${lib.getExe pkgs.bun} ${../server}/devices.ts "$@"'';

  # agetty passes on what was typed as the user name.
  login = pkgs.writeShellScript "erf-login" ''
    for typed; do :; done
    case "''${typed,,}" in
      code | approve) ;;
      *) exec ${options.services.getty.loginProgram.default} "$@" ;;
    esac
    # Not for whoever walks by later. Also after Ctrl-C.
    clear() { printf '\033[H\033[2J\033[3J'; }
    trap clear EXIT
    clear
    ${lib.getExe erf-devices} "''${typed,,}"
    echo
    read -rst 600 -p "Press Enter to clear the screen."
  '';
in
{
  # Only on request: the console may be on a screen that is always on.
  services.getty.loginProgram = "${login}";
  environment.systemPackages = [ erf-devices ];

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
