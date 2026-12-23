# Letting devices use the dashboard, for root: the admin over SSH, and whoever stands at the box, at the console's login.
{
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
    [ "''${typed,,}" = code ] || exec ${options.services.getty.loginProgram.default} "$@"
    clear() { printf '\033[H\033[2J\033[3J'; }
    clear
    ${lib.getExe erf-devices} code
    echo
    # Not for whoever walks by later.
    read -rst 600 -p "Press Enter to clear the screen."
    clear
  '';
in
{
  # Only on request: the console may be on a screen that is always on.
  services.getty.loginProgram = "${login}";
  environment.systemPackages = [ erf-devices ];
}
