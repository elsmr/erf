# What a screen connected to the machine shows: one page, redrawn in place, instead of a login prompt. Alt+F2 has a shell.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  screen = pkgs.writeShellApplication {
    name = "erf-screen";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gawk
      pkgs.gnugrep
      pkgs.iproute2
    ];
    text = ''
      # Only what is useful on another computer, so not the containers' interfaces, nor the one for devices away from home. IPv4 is enough to type.
      addresses() {
        ip -4 -brief address show up | awk '$1 !~ /^(lo|veth|erf-remote)/ {
          for (i = 3; i <= NF; i++) if ($i ~ "/") { sub("/.*", "", $i); print $i }
        }'
      }
      page() {
        ${config.erf.screen}
      }
      shown="" drawn=0
      while true; do
        now=$(page || true)
        # Once a minute anyway: kernel messages may have been written over it.
        if [ "$now" != "$shown" ] || [ $((SECONDS - drawn)) -ge 60 ]; then
          printf '\033[H\033[2J\033[3J\n%s\n' "$now"
          shown=$now drawn=$SECONDS
        fi
        if read -rst 2; then
          ${config.erf.screenEnter} || true
          shown=
        fi
      done
    '';
  };
in
{
  options.erf.screen = lib.mkOption {
    type = lib.types.lines;
    description = "Shell commands that print the page. `addresses` prints the machine's own, one per line.";
  };

  options.erf.screenEnter = lib.mkOption {
    type = lib.types.str;
    default = "true";
    description = "Command that takes over the screen when someone presses Enter.";
  };

  config = {
    systemd.services."getty@tty1".enable = false;
    systemd.services."autovt@tty1".enable = false;
    systemd.services.erf-screen = {
      wantedBy = [ "multi-user.target" ];
      # The start of the machine stays readable until it is done, or stuck.
      after = [ "multi-user.target" ];
      path = [ config.systemd.package ];
      serviceConfig = {
        Type = "idle";
        ExecStart = lib.getExe screen;
        Restart = "always";
        StandardInput = "tty-force";
        StandardOutput = "tty";
        TTYPath = "/dev/tty1";
        TTYReset = true;
        TTYVHangup = true;
      };
    };
  };
}
