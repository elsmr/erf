# Help from outside: the dashboard or `erf-help start` lets the person who set up the box sign in over SSH from any
# network, for a day at most, and three in a week (server/help.ts). For that it has a Tailscale of its own, on that
# person's account. It has no network interface: whoever may reach it there gets the port with the same number on this
# box, and the rules below only leave SSH.
#
# What the account has to do: a tag for boxes that may reach nothing, with SSH from that person's devices as the only
# way in. The box can't check that. The rules here hold whatever the account says.
#
# What it keeps is in /var/lib/erf-help: the key that the account knows this box by. Whoever takes the disk can be this
# box there, until someone deletes it in the account: they see the names and addresses of the devices that may reach it,
# and those would connect to them. With the rule above it opens nothing. The key that the box joined with is not there.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf.help;
  user = "erf-help";
  seconds = cfg.minutes * 60;

  # Off whatever the account says: files that its devices send would fill the box's disk, and its SSH takes no key.
  tailscaled =
    state:
    "${lib.getExe' pkgs.coreutils "env"} TS_DISABLE_TAILDROP=true TS_DISABLE_SSH_SERVER=true ${lib.getExe' pkgs.tailscale "tailscaled"} --tun=userspace-networking --port=0 --statedir=${state} --socket=/run/erf-help/socket --no-logs-no-support";

  isOnline = ".BackendState == \"Running\" and .Self.Online";

  # Beside it, whether it is connected, for the dashboard: only its own user may ask it that.
  daemon = pkgs.writeShellScript "erf-help-daemon" ''
    PATH=${
      lib.makeBinPath [
        pkgs.coreutils
        pkgs.jq
      ]
    }
    chmod 755 /run/erf-help-connected
    while sleep 3; do
      if timeout 10 ${lib.getExe pkgs.tailscale} --socket=/run/erf-help/socket status --json 2>/dev/null | jq -e '${isOnline}' > /dev/null
      then touch /run/erf-help-connected/yes; else rm -f /run/erf-help-connected/yes; fi
    done &
    exec ${tailscaled "/var/lib/erf-help"}
  '';

  help = "${lib.getExe pkgs.bun} --no-install ${../server}/help.ts";

  rules = pkgs.writeText "erf-help.nft" ''
    table inet erf_help
    delete table inet erf_help
    table inet erf_help {
      chain output {
        type filter hook output priority filter; policy accept;
        meta skuid ${user} goto help
      }
      chain help {
        ip daddr 127.0.0.1 tcp dport ${toString (lib.head config.services.openssh.ports)} accept
        fib daddr type { local, broadcast, multicast } goto refuse
        # Devices at home can have public addresses there.
        meta nfproto ipv6 goto refuse
        # The router, for names.
        meta l4proto { tcp, udp } th dport 53 accept
        ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } goto refuse
        accept
      }
      chain refuse {
        meta l4proto tcp reject with tcp reset
        reject with icmpx admin-prohibited
      }
    }
  '';
  loadRules = "${lib.getExe pkgs.nftables} -f ${rules}";

  erf-help = pkgs.writeShellApplication {
    name = "erf-help";
    runtimeInputs = [
      pkgs.jq
      pkgs.util-linux
    ];
    text = ''
      state=/var/lib/erf-help
      tailscale() { ${lib.getExe pkgs.tailscale} --socket=/run/erf-help/socket "$@"; }
      is() { tailscale status --json 2>/dev/null | jq -e "$1" > /dev/null; }
      stop() { echo "$1" >&2; exit 1; }
      cd /
      [ "$(id -u)" = 0 ] || stop "only root can do this"

      status() {
        systemctl is-active -q erf-help || { echo "Off: nobody can get in from outside."; return; }
        left=$(jq --argjson up "$(cut -d ' ' -f 1 /proc/uptime)" '.started + .seconds - $up | floor' /run/erf/help.json)
        echo "On until $(date -d "$left seconds" '+%A %H:%M'): the person who set up ${config.networking.hostName} can get in from outside, over SSH."
        is '${isOnline}' || echo "It is not connected yet. Does the internet work here? It keeps trying."
      }

      case ''${1:-} in
        start)
          [ -s $state/tailscaled.state ] || stop "this box is not prepared for that: see erf-help join"
          systemctl start erf-help
          [ -e /run/erf/help.json ] || stop "it was on for more than 2 of the last 7 days: journalctl -u erf-help says when it can start again"
          for _ in $(seq 30); do ! is '${isOnline}' || break; sleep 1; done
          status
          ;;
        stop) systemctl stop erf-help; status ;;
        status) status ;;
        join)
          # In the installer there is no systemd for the box yet, and no service loads the rules.
          ! systemctl is-active -q erf-help 2>/dev/null || systemctl stop erf-help
          ${loadRules}
          trap 'kill %1 2>/dev/null && wait; rm -rf $state.new /run/erf-help' EXIT
          rm -rf $state.new
          install -d -o ${user} -g ${user} -m 700 $state.new /run/erf-help
          setpriv --reuid=${user} --regid=${user} --clear-groups timeout 120 ${tailscaled "$state.new"} > /dev/null 2>&1 &
          for _ in $(seq 100); do [ ! -S /run/erf-help/socket ] || break; sleep 0.1; done
          # --reset: everything that is not here is off, such as routes and an exit node.
          tailscale up --reset --login-server=${lib.escapeShellArg cfg.server} --auth-key=file:/dev/stdin --timeout=60s \
            --hostname=${config.networking.hostName} --accept-dns=false --accept-routes=false || stop "could not join"
          # Without one the box would count as a device of that person, with their rights.
          is '.Self.Tags | length > 0' || { tailscale logout; stop "that key has no tag, so the box could reach your other devices. Make one with a tag"; }
          kill %1; wait || true
          rm -rf $state; mv $state.new $state
          echo "Prepared. Nobody can get in before erf-help start."
          ;;
        *)
          stop "erf-help start    let the person who set up this box in from outside, over SSH, for at most ${toString cfg.minutes} minutes
      erf-help stop     end that now
      erf-help status   is it on, and until when
      erf-help join     prepare the box for it, with a key on stdin: one that works once, has a tag and is not ephemeral"
          ;;
      esac
    '';
  };
in
{
  options.erf.help = {
    server = lib.mkOption {
      type = lib.types.str;
      default = "https://controlplane.tailscale.com";
      description = "Where the account for help from outside is: Tailscale, or your own Headscale. Another one needs `erf-help join` again.";
    };
    minutes = lib.mkOption {
      type = lib.types.ints.between 1 (24 * 60);
      default = 24 * 60;
      description = "How long help from outside stays on, at most.";
    };
  };

  config = {
    users.users.${user} = {
      isSystemUser = true;
      group = user;
    };
    users.groups.${user} = { };
    environment.systemPackages = [ erf-help ];

    # Their names only, for the page where people ask for help.
    environment.etc."erf/help-keys.json".text = builtins.toJSON (
      map (key: lib.last (builtins.match "(.* )?[a-z0-9@.-]+ +AAAA[^ ]* *(.*)" key)) (
        lib.filter (key: builtins.match ".* AAAA.*" key != null) (
          lib.concatMap (
            { openssh, ... }:
            openssh.authorizedKeys.keys
            ++ lib.concatMap (file: lib.splitString "\n" (lib.readFile file)) openssh.authorizedKeys.keyFiles
          ) (lib.attrValues config.users.users)
        )
      )
    );

    # For the dashboard, which asks for someone's password before a start; how often there can be one is up to the unit.
    # Not a polkit rule: that would also let it run anything as root, in a transient unit with this name, if the unit's
    # own file is ever missing.
    systemd.sockets.erf-help-ask = {
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "/run/erf-help-ask.sock";
        SocketUser = "erf";
        SocketMode = "0600";
        Accept = true;
        MaxConnections = 4;
      };
    };
    systemd.services."erf-help-ask@" = {
      description = "Start or stop help from outside";
      restartIfChanged = false;
      script = ''
        IFS=' ' read -r -t 10 -n 1000 asked by || exit 0
        # Only who asks, for the history.
        case "$by" in "" | null | '"root"' | '{'*'}') ;; *) exit 0 ;; esac
        case "$asked" in
          start | stop)
            if systemctl "$asked" erf-help.service; then
              ${help} tell "$asked $by" >&2 || true
              echo done
            fi ;;
        esac
      '';
      serviceConfig = {
        StandardInput = "socket";
        StandardOutput = "socket";
        StandardError = "journal";
      };
    };

    # Nothing wants it, so it is off after every start of the box. No Restart, and not restarted by an update either:
    # each start would begin a new day.
    systemd.services.erf-help = {
      after = [ "network.target" ];
      restartIfChanged = false;
      # The clocks below stand still while the box sleeps.
      conflicts = [ "sleep.target" ];
      before = [ "sleep.target" ];
      onFailure = [ "erf-help-ended.service" ];
      unitConfig.ConditionFileNotEmpty = "/var/lib/erf-help/tailscaled.state";
      # ExecCondition is for that.
      startLimitIntervalSec = 0;
      serviceConfig = {
        Type = "exec";
        User = user;
        # A "no" doesn't count as a failure here.
        ExecCondition = "+${help} begin ${toString seconds}";
        ExecStartPre = "+${loadRules}";
        # Neither looks at the time of day. The second is for when the first does not work: it counts as a failure.
        ExecStart = "${lib.getExe' pkgs.coreutils "timeout"} ${toString (seconds - 10)} ${daemon}";
        ExecStopPost = "+${help} end";
        SuccessExitStatus = 124;
        RuntimeMaxSec = seconds;
        TimeoutStopSec = 5;
        StateDirectory = "erf-help";
        StateDirectoryMode = "0700";
        # Whoever can use its socket can reach what the account lets this box reach.
        RuntimeDirectory = [
          "erf-help"
          "erf-help-connected"
        ];
        RuntimeDirectoryMode = "0700";
        InaccessiblePaths = config.erf.dataDir;
        CapabilityBoundingSet = "";
        LockPersonality = true;
        NoNewPrivileges = true;
        PrivateDevices = true;
        PrivateTmp = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHome = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        ProtectProc = "invisible";
        ProtectSystem = "strict";
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
      };
    };
    # However it ended, it is off and that is fine. As a failed unit it would make every `erf deploy` undo itself.
    systemd.services.erf-help-ended.serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe' config.systemd.package "systemctl"} reset-failed erf-help.service";
    };
  };
}
