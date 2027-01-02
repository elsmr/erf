{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;

  inherit (import ../lib/app-file.nix { inherit lib; }) signInDoor inAppNetwork;

  # What app.toml says, without what host.nix and people changed.
  networkInFile =
    id:
    networkOf
      (lib.evalModules {
        modules = [
          (import ../lib/app-file.nix { inherit lib; }).fields
          (networkOf (
            {
              ingress = { };
              egress = { };
              mdns = { };
            }
            // cfg.catalog.${id} or { }
          ))
        ];
      }).config;
  networkOf = app: { inherit (app) ingress egress mdns; };
  # As in state.json; the reasons are apart, below.
  networkInfo =
    { ingress, egress, mdns }:
    {
      mdns = removeAttrs mdns [ "reason" ];
      ingress = lib.filterAttrs (_: value: value != null && value != { }) ingress;
      egress = {
        internet = removeAttrs egress.internet [ "reason" ];
        lan = removeAttrs egress.lan [ "reason" ];
        apps = lib.attrNames egress.apps;
      };
    };
  # Of what people can change as the file has it: a choice of theirs replaces the reason as well.
  reasonsOf =
    inFile: app:
    let
      reasons = lib.mapAttrs (_: one: one.reason);
    in
    reasons {
      inherit (inFile.egress) internet lan;
      inherit (inFile) mdns;
    }
    // {
      apps = reasons inFile.egress.apps;
      devices = reasons app.devices;
      inherit (app) hostNetwork;
    };

  # Apps that the box has no user for, only to say why they are off.
  leftOut = lib.mapAttrs (id: { name, why }: {
    inherit name;
    refused = why;
    description = "";
    target = "erf-app-${id}.target";
    slice = "erf-app-${id}.slice";
    dataDir = "${cfg.dataDir}/apps/${id}";
    compose = "/var/empty";
    folders = { };
    port = 0;
    path = "/";
    network = standard;
    inherit standard;
    enabled = cfg.state.apps.${id}.enabled or false;
    ${if cfg.ownApps != null && builtins.pathExists (cfg.ownApps + "/${id}") then "isOwn" else null} = true;
  }) (removeAttrs cfg.broken (lib.attrNames cfg.apps));
  standard = {
    ingress.from = "lan";
    mdns = {
      query = false;
      respond = false;
    };
    egress = {
      internet = {
        mode = "none";
        names = [ ];
      };
      lan = {
        mode = "none";
        devices = [ ];
      };
      apps = [ ];
    };
  };

  icon = id: app: "apps/${id}/${app.icon}";
  withIcon = lib.filterAttrs (_: app: app.icon != null) cfg.apps;

  # Only depends on what apps there are, not on state.json: a change of state must not restart the dashboard that shows it.
  site = pkgs.symlinkJoin {
    name = "erf-site";
    paths = [
      programs.dashboard
      (pkgs.linkFarm "erf-icons" (
        lib.mapAttrsToList (id: app: {
          name = icon id app;
          path = "${app.source}/${app.icon}";
        }) withIcon
      ))
    ];
  };
in
{
  imports = [
    ./address.nix
    ./apps.nix
    ./apply.nix
    ./backup.nix
    ./drives.nix
    ./egress.nix
    ./folders.nix
    ./home-dns.nix
    ./remote.nix
    ./network.nix
    ./people.nix
    ./realms.nix
    ./vm.nix
  ];

  options.erf = {
    stateFile = lib.mkOption {
      internal = true;
      type = lib.types.path;
      description = "state.json, the apps' desired state; only erf-apply writes it.";
    };
    state = lib.mkOption {
      type = lib.types.attrs;
      readOnly = true;
      default = import ../lib/state.nix { inherit lib; } (lib.importJSON cfg.stateFile);
    };
    dataDir = lib.mkOption {
      type = lib.types.str;
      default = "/data";
      description = "All app data lives here, on its own filesystem; everything else is reproducible from config.";
    };
    dashboardPort = lib.mkOption {
      type = lib.types.port;
      default = 80;
    };
    oauth = {
      tools = lib.mkEnableOption ''
        connecting tools that nobody installed: they make themselves known, and the box asks the person first. There is
        nothing yet that they could do with the box'';
      address = lib.mkOption {
        type = lib.types.str;
        default =
          if cfg.address == null then
            "http://${config.networking.hostName}.local"
          else
            "https://${cfg.address}";
        defaultText = lib.literalExpression ''"http://''${config.networking.hostName}.local"'';
        description = "Where apps know the box. Some don't recognise people anymore when it changes.";
      };
    };
    extraNames = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "erf.fritz.box" ];
      description = ''
        Names to accept for the dashboard besides <hostName>, <hostName>.local, <hostName>.internal and IP addresses. Only names nobody on the
        internet can point somewhere: whoever controls one controls the apps from any browser on this network.
      '';
    };
  };

  config = {
    _module.args.programs = import ../lib/packages.nix { inherit lib pkgs; };

    assertions = [
      {
        assertion = config.fileSystems ? ${cfg.dataDir};
        message = "erf: ${cfg.dataDir} must be its own filesystem so data stays separate from config";
      }
    ];

    # Not tmpfiles: it can run before the mount and write onto the root fs underneath it.
    systemd.services.erf-data = {
      wantedBy = [ "multi-user.target" ];
      unitConfig = {
        RequiresMountsFor = cfg.dataDir;
        ConditionPathIsMountPoint = cfg.dataDir;
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        # Boxes from before realms have ext4, which would only show at the next boot. As part of the platform (apply.nix)
        # it undoes the change instead.
        ExecStartPre = "${pkgs.util-linux}/bin/findmnt --types btrfs ${cfg.dataDir}";
        ExecStart = "${pkgs.coreutils}/bin/install -d -m 0755 ${cfg.dataDir}/apps ${cfg.dataDir}/realms";
      };
    };

    # What the dashboard knows about the box; see packages/server/api.ts.
    environment.etc."erf/apps.json".text = builtins.toJSON {
      inherit (cfg.state) version;
      inherit (config.networking) hostName;
      oauth = {
        inherit (cfg.oauth) address tools;
        inherit (signInDoor) port;
      };
      inherit (cfg) address dataDir;
      # Of host.nix. Else it is what /etc/localtime leads to.
      inherit (config.time) timeZone;
      homeDns = if cfg.homeDns then { ip = cfg.state.homeDns.ip or null; app = cfg.homeDnsApp; } else null;
      sharedFolders = cfg.state.folders or { };
      # Lowercase, as browsers send them.
      names = map lib.toLower (
        [
          config.networking.hostName
          "${config.networking.hostName}.local"
          # Given by some home networks' DNS; reserved, so nobody on the internet can have it.
          "${config.networking.hostName}.internal"
        ]
        ++ lib.optional (cfg.address != null) cfg.address
        ++ cfg.extraNames
      );
      apps = leftOut // lib.mapAttrs (id: app: {
        inherit (app)
          name
          description
          version
          target
          slice
          uid
          dataDir
          compose
          inputs
          ;
        folders = lib.mapAttrs (_: folder: folder.name) app.folders;
        hints = lib.mapAttrs (_: folder: { inherit (folder) kind share writes many; }) app.folders;
        access = app.sharedFolders;
        ${if app.runtime == "compose" then "variables" else null} = app.variables;
        ${if app.page != null then "port" else null} = app.page.port;
        ${if app.page != null then "path" else null} = app.page.path;
        ports = lib.mapAttrs (_: port: { inherit (port) port protocol type name; }) app.ports;
        address = inAppNetwork app.uid;
        links = lib.filterAttrs (_: link: link != null) { inherit (app.links) website docs releases; };
        needs = lib.filterAttrs (_: size: size != null) { inherit (app.needs) memory disk; };
        ${if app.needs.https != null then "needsHttps" else null} = app.needs.https;
        network =
          let
            now = networkInfo (networkOf app);
            others = lib.filterAttrs (_: port: port.type != "web") app.ports;
          in
          now
          // {
            # As it is, whatever state.json says about its page, or about a port that the app no longer has.
            ingress =
              now.ingress
              // lib.optionalAttrs (app.page != null) { inherit (app.page) from; }
              // lib.optionalAttrs (now.ingress ? ports) { ports = lib.intersectAttrs others now.ingress.ports; };
          };
        standard = networkInfo (networkInFile id);
        ${if app.hostNetwork != null || app.runtime == "vm" then "hasMdns" else null} = true;
        reasons = reasonsOf (networkInFile id) app;
        enabled = app.enable;
        inherit (app) signIn signsIn hasDoor;
        hasAccount = app.account != null;
        accountHasName = (app.account.name or "") != "";
        ${if app.public.paths or [ ] != [ ] then "sharesLinks" else null} = true;
        inherit (app) canOpenWhole;
        ${if cfg.address != null && app.page != null then "url" else null} = "https://${id}.${cfg.address}";
        ${if app.icon != null then "icon" else null} = icon id app;
        ${if app.isOwn then "isOwn" else null} = true;
        ${if app.runtime == "vm" then "devices" else null} = app.givenDevices;
      }) cfg.apps;
    };

    systemd.services.erf-dashboard = {
      wantedBy = [ "multi-user.target" ];
      # The only control people have over the box: never give up on it.
      startLimitIntervalSec = 0;
      # Or a switch starts it again only when all apps are done.
      stopIfChanged = false;
      path = [ pkgs.gitMinimal ];
      serviceConfig = {
        User = "erf";
        Group = "erf";
        # Bun would otherwise download a package it can't find, while it runs.
        ExecStart = "${lib.getExe pkgs.bun} --no-install ${programs.server} ${toString cfg.dashboardPort} ${site}";
        Restart = "always";
        RestartSec = 3;
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
        ProtectSystem = "strict";
        ReadWritePaths = [ "/run/erf/requests" ];
        # People, their passwords and where they are signed in.
        StateDirectory = "erf/people";
        StateDirectoryMode = "0700";
        # The history of the graphs: nothing to back up.
        CacheDirectory = "erf/metrics";
        CacheDirectoryMode = "0700";
        # The socket for root; see ADMIN_SOCKET in packages/common/lib.ts.
        RuntimeDirectory = "erf-dashboard";
        RuntimeDirectoryMode = "0700";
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
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          # To look up the box's own address.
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

    # Reading quotas takes CAP_SYS_ADMIN, which the dashboard must not have. Lines of "<uid>,<bytes>", and
    # "folders/<id>,<bytes>" for the shared ones: the group of those is made in folders.nix.
    systemd.services.erf-disk-usage = {
      unitConfig.RequiresMountsFor = cfg.dataDir;
      serviceConfig = {
        Type = "oneshot";
        # Or it logs its start and end every minute.
        LogLevelMax = "warning";
      };
      script = ''
        PATH=${
          lib.makeBinPath [
            pkgs.btrfs-progs
            pkgs.coreutils
            pkgs.findutils
            pkgs.gnugrep
            pkgs.gnused
            pkgs.jq
            pkgs.util-linux
          ]
        }
        groups=$(btrfs qgroup show --raw ${cfg.dataDir})
        {
          sed -nE 's|^1/([0-9]+) +([0-9]+) .*|\1,\2|p' <<< "$groups"
          for folder in ${cfg.dataDir}/folders/*; do
            id=$(btrfs inspect-internal rootid "$folder" 2>/dev/null) || continue
            sed -nE "s|^2/$id +([0-9]+) .*|folders/''${folder##*/},\1|p" <<< "$groups"
          done
        } > /run/erf/disk.csv.tmp
        mv /run/erf/disk.csv.tmp /run/erf/disk.csv
        # A drive can be pulled out meanwhile.
        for id in $(ls /run/erf-drives/here); do
          room=$(findmnt -bnro AVAIL,OPTIONS "/mnt/drives/$id") || continue
          case $room in *" ro,"*) echo "$id ''${room% *} ro" ;; *) echo "$id ''${room% *} rw" ;; esac
        done > /run/erf/drives.tmp
        mv /run/erf/drives.tmp /run/erf/drives
        # "<id>/<folder in it>", ending in a zero byte: apps choose these names, and how many there are.
        inside() { find "$1" -mindepth 1 -maxdepth 1 -type d ! -name lost+found -printf "$2/%f\0" 2>/dev/null | head -z -n 100 || true; }
        {
          for folder in ${cfg.dataDir}/folders/*; do inside "$folder" "''${folder##*/}"; done
          jq -r '(.drives | keys[] | [., .]), (.folders | to_entries[] | [.key, .value]) | join(" ")' /etc/erf/drives.json |
            while read -r id on; do [ ! -e "/run/erf-drives/here/''${on%%/*}" ] || inside "/mnt/drives/$on" "$id"; done
        } > /run/erf/inside.tmp
        mv /run/erf/inside.tmp /run/erf/inside
        # "<app>/<folder>/<name>": what an app has itself in a folder that takes any number of shared ones, of the names that one
        # of those can have. From its data on, as find follows no link below that, and without what the box put there.
        own() {
          local id=$1 data=$2 folder=$3 given; local around=$data/$folder through=()
          while [ "$around" != "$data" ]; do through+=(-o -path "$around"); around=''${around%/*}; done
          given=$(dd if="$data/.erf-given" iflag=nofollow,nonblock bs=64K count=1 status=none 2>/dev/null | tr -d '\0')
          find "$data" -regextype posix-extended -mindepth 1 -maxdepth $((''${#through[@]} / 3 + 1)) \
            -path "$data/$folder/*" -regex '.*/[A-Za-z0-9._ -]{1,60}' -printf '%P\0' "''${through[@]}" -o -prune 2>/dev/null |
            grep -zvxF -e "$given" | head -z -n 100 | sed -z "s|^|$id/|"
        }
        {
          :
          ${lib.concatStrings (
            lib.mapAttrsToList (
              id: app:
              lib.concatMapStrings (folder: "own ${lib.escapeShellArgs [ id app.dataDir folder ]}\n") (
                lib.attrNames (lib.filterAttrs (_: folder: folder.many) app.folders)
              )
            ) cfg.apps
          )}
        } > /run/erf/own.tmp
        mv /run/erf/own.tmp /run/erf/own
      '';
    };
    systemd.timers.erf-disk-usage = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnActiveSec = 5;
        OnUnitActiveSec = 60;
      };
    };

    # The dashboard can't look into the apps' data. Lines of "<uid> <bytes> <folder>": the folders that an app.toml or
    # compose.yml names, never what an app itself made up.
    systemd.services.erf-folder-sizes = {
      unitConfig.RequiresMountsFor = cfg.dataDir;
      serviceConfig = {
        Type = "oneshot";
        LogLevelMax = "warning";
        # It reads every folder there is.
        Nice = 19;
        IOSchedulingClass = "idle";
        CapabilityBoundingSet = [ "CAP_DAC_READ_SEARCH" ];
        ProtectSystem = "strict";
        ReadWritePaths = [ "/run/erf" ];
        ProtectHome = true;
        PrivateNetwork = true;
        NoNewPrivileges = true;
      };
      script = ''
        export LC_ALL=C
        # measure <uid> <its data> <its compose> <folder>...
        measure() {
          cd "$2" 2>/dev/null || return 0
          # What is inside another one first: du counts everything once.
          { printf '%s\n' "''${@:4}"; ${pkgs.gnused}/bin/sed -n "s|^[^ ]* $2/||p" "$3/directories" 2>/dev/null; } | sort -ru |
            while read -r folder; do [ ! -d "$folder" ] || printf '%s\0' "$folder"; done |
            # Fails when a file goes away meanwhile.
            { du --block-size=1 --summarize --files0-from=- 2>/dev/null || true; } |
            while read -r size folder; do echo "$1 $size $folder"; done
        }
        {
          ${lib.concatStrings (
            lib.mapAttrsToList (_: app: ''
              measure ${
                lib.escapeShellArgs (
                  [
                    app.uid
                    app.dataDir
                    app.compose
                  ]
                  ++ lib.attrNames app.folders
                )
              }
            '') cfg.apps
          )}
        } > /run/erf/folders.tmp
        mv /run/erf/folders.tmp /run/erf/folders
      '';
    };
    systemd.timers.erf-folder-sizes = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnActiveSec = 60;
        OnUnitActiveSec = 3600;
      };
    };

    networking.firewall.allowedTCPPorts = [ cfg.dashboardPort ];

    # A box updates itself for years; old generations must not fill /boot or /.
    boot.loader.systemd-boot.configurationLimit = lib.mkDefault 10;
    # No menu that looks like a question. Holding the space bar still shows it, with the older generations.
    boot.loader.timeout = lib.mkDefault 0;
    nix.gc = {
      automatic = lib.mkDefault true;
      options = lib.mkDefault "--delete-older-than 30d";
    };
    # During a build, when / runs full before the timer comes round.
    nix.settings.min-free = lib.mkDefault (2 * 1024 * 1024 * 1024);
    nix.settings.max-free = lib.mkDefault (5 * 1024 * 1024 * 1024);
    nix.optimise.automatic = lib.mkDefault true;
    hardware.enableRedistributableFirmware = lib.mkDefault true;

    nix.settings = {
      # Not for apps: a build may use the network, outside of their rules and limits.
      allowed-users = [
        "root"
        "@wheel"
      ];
      experimental-features = [
        "nix-command"
        "flakes"
      ];
      # Nix does not fsync what it builds here: a power cut left the new system registered as valid with an empty init,
      # so it could neither boot nor be rebuilt. fsync-store-paths does not cover local builds.
      sync-before-registering = true;
    };
    programs.git = {
      enable = true;
      package = lib.mkDefault pkgs.gitMinimal;
      # Without a name, git refuses what someone wants to keep in the box's repo.
      config.user = {
        name = lib.mkDefault "root";
        email = lib.mkDefault "root@localhost";
      };
    };
  };
}
