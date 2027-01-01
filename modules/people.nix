# `erf` on the box, for root: over SSH and in the shell on its other screens (Alt+F2). And for whoever stands at the box and can't
# sign in, on its first screen.
{
  lib,
  pkgs,
  programs,
  ...
}:
let
  erf = pkgs.writeShellScriptBin "erf" ''
    # Bun runs what a bunfig.toml in the current folder says, and an app can write one in its own. ERF_FROM: for the name of a file.
    export ERF_FROM=$PWD
    cd /
    PATH=$PATH:${lib.makeBinPath [ pkgs.cosign pkgs.curl pkgs.docker-client pkgs.socat pkgs.util-linux ]}
    # For apps without a shell: packages/box/commands/apps-shell.ts.
    export ERF_BUSYBOX=${pkgs.pkgsStatic.busybox}
    exec ${lib.getExe pkgs.bun} --no-install ${programs.box}/erf.ts "$@"
  '';

  # It asks `erf` itself, so a new command is there at once.
  completion = pkgs.writeTextDir "share/bash-completion/completions/erf" ''
    _erf() { COMPREPLY=($(erf complete -- "''${COMP_LINE:0:COMP_POINT}" 2> /dev/null)); }
    complete -F _erf erf
  '';

  cantSignIn = pkgs.writeShellScript "erf-cant-sign-in" ''
    # Not for whoever walks by later. Also after Ctrl-C.
    clear() { printf '\033[H\033[2J\033[3J'; }
    trap clear EXIT
    clear
    ${lib.getExe erf} claim-code --console
    echo
    read -rst 600 -p "Press Enter to clear the screen."
  '';
in
{
  # Only on request: the console may be on a screen that is always on.
  erf.screenEnter = "${cantSignIn}";
  # No password: whoever stands at the box can become an Admin on the first screen, and an Admin can add an SSH key.
  services.getty.autologinUser = "root";
  environment.systemPackages = [
    erf
    completion
  ];
}
