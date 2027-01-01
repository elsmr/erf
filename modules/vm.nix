# What runs the apps that are a virtual machine: QEMU, as the app's own user and in its slice, without any right on the box.
#
#   erf-bridge.service    the box's network card and the machines as one network, so that each has its own address at home;
#                         what they reach there and elsewhere is up to egress.nix
#   erf-vm-<id>.service   the machine; stopping it is pressing its power button
#   erf-app-<id>.service  active while the machine answers
#   /data/apps/<id>/disk.raw   its disk, made of the image at the first start; from then on it updates itself
#   /data/realms/<id>     the image, which can be downloaded again, until then
#
# The box reaches it over a second network card that leads nowhere else (`relay` below): its ports are on the box as those of
# any app, for the dashboard, the proxy and other apps, whatever address the router gives it.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  isVm = app: app.runtime == "vm";
  machines = lib.filterAttrs (_: isVm) cfg.apps;
  installed = lib.filterAttrs (_: app: app.enable) machines;

  # As HOME_BRIDGE and CARD in packages/common/lib.ts.
  bridge = "lan";
  card = "cable";

  megabytes =
    size:
    let
      parts = builtins.match "([0-9]+)([MG])" size;
    in
    lib.toInt (lib.head parts) * (if lib.last parts == "G" then 1024 else 1);

  tools = lib.makeBinPath [
    pkgs.coreutils
    pkgs.curl
    pkgs.gnugrep
    pkgs.gnused
    pkgs.iproute2
    pkgs.nftables
    pkgs.qemu_kvm
    pkgs.socat
    pkgs.systemd
    pkgs.xz
  ];
  script =
    name: text:
    pkgs.writeShellScript name ''
      set -euo pipefail
      PATH=${tools}
      ${text}
    '';

  # The same at each start, and another on each box: two with one address on a network is trouble.
  mac = id: ''
    mac() { echo "$(cat /etc/machine-id) ${id}" | sha256sum | sed -E 's/^(..)(..)(..).*/52:54:00:\1:\2:\3/'; }
  '';

  # As root. It can't pose as another machine by its card, and what egress.nix leaves to the box is sent there. Without the
  # mark that egress.nix gives, nothing of it goes anywhere.
  plugIn =
    id: app:
    script "erf-vm-plug-in" ''
      ${mac id}
      [ -d /sys/class/net/${bridge}/bridge ] || { echo "the box has no network cable, which this app needs"; exit 1; }
      ip link delete ${app.tap} 2> /dev/null || true
      nft -f - <<RULES
      table bridge erf_${id} {}
      delete table bridge erf_${id}
      table bridge erf_${id} {
        chain from {
          type filter hook prerouting priority filter + 1; policy accept;
          iifname "${app.tap}" ether saddr != $(mac) drop
          iifname "${app.tap}" meta mark != ${toString app.uid} drop
          iifname "${app.tap}" meta pkttype host ether daddr set $(cat /sys/class/net/${bridge}/address)
        }
      }
      RULES
      ip tuntap add dev ${app.tap} mode tap user ${toString app.uid}
      ip link set ${app.tap} addrgenmode none master ${bridge} up
    '';
  pullOut =
    id: app:
    script "erf-vm-pull-out" ''
      ip link delete ${app.tap} || true
      nft delete table bridge erf_${id} || true
    '';

  # As the app: the image is someone else's file.
  makeDisk =
    app:
    let
      disk = "${app.dataDir}/disk.raw";
    in
    script "erf-vm-disk" ''
      if [ ! -e ${disk} ]; then
        xz --decompress --stdout --memlimit-decompress=512MiB ${app.realmDir}/image > ${app.realmDir}/image.qcow2
        qemu-img convert -f qcow2 -O raw ${app.realmDir}/image.qcow2 ${disk}.tmp
        sync ${disk}.tmp; mv ${disk}.tmp ${disk}; sync ${app.dataDir}
      fi
      rm -f ${app.realmDir}/image.qcow2
      truncate --size='>${app.vm.disk}' ${disk}
    '';

  relay =
    app:
    lib.concatStringsSep "," (
      [
        "user"
        "id=relay"
        # It reaches nothing through here, not even the box.
        "restrict=on"
        "ipv6=off"
        # No address that homes have: everyone who visits comes from here, also who is outside, and a system may let in who is
        # at home without a password.
        "net=198.51.100.0/24"
      ]
      ++ lib.concatMap (
        { port, protocol, inside, ... }:
        if lib.length inside == 1 then
          [ "hostfwd=${protocol}::${toString port}-:${toString (lib.head inside)}" ]
        else
          # In its PrivateTmp, for `follow` to look; that opens the port.
          map (inside: "hostfwd=unix:/tmp/${toString inside}-:${toString inside}") inside
      ) (lib.attrValues app.ports)
    );

  # For a page that is not always on the same port inside: beside QEMU, opens the port of the box to the one where the page is,
  # once it is there and doesn't send people to another one. Until then nobody gets an answer, so nobody takes the app for
  # healthy too early. What is open stays open.
  follow =
    id: app:
    let
      inherit (app.page) path inside;
      port = toString app.page.port;
    in
    lib.optionalString (lib.length inside > 1) ''
      works() {
        local to
        to=$(curl -s -m "$@" -o /dev/null -w '%{redirect_url}' http://127.0.0.1:${port}${lib.escapeShellArg path}) || return 1
        case $to in http://127.0.0.1:${port}/*) ;; http://127.0.0.1[:/]*) return 1 ;; esac
      }
      forward() {
        {
          echo '{"execute":"qmp_capabilities"}'
          for line in "hostfwd_remove relay tcp::${port}" "hostfwd_add relay tcp::${port}-:$1"; do
            echo "{\"execute\":\"human-monitor-command\",\"arguments\":{\"command-line\":\"$line\"}}"
          done
        } | socat -t 1 - UNIX-CONNECT:/run/erf-vm/${id}/qmp > /dev/null || true
      }
      while sleep 1; do
        if works 5; then sleep 9; continue; fi
        # Not patient: a connection from before the machine was there goes on hanging.
        for port in ${toString inside}; do ! works 2 --unix-socket "/tmp/$port" || { forward "$port"; break; }; done
      done &
    '';

  run =
    id: app:
    script "erf-vm" ''
      ${mac id}
      ${follow id app}
      # Its console is for `erf apps shell`, and what it says goes to the log. Through cat: QEMU opens that by its name, which
      # doesn't work for what systemd gives it, a socket.
      exec qemu-system-x86_64 -name ${id} -nodefaults -no-user-config -display none \
        -machine q35,accel=kvm -cpu host -smp ${toString app.vm.cpus} -m ${toString (megabytes app.vm.memory)} \
        -sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny \
        -bios ${pkgs.OVMF.fd}/FV/OVMF.fd \
        -drive if=none,id=disk,format=raw,file=${app.dataDir}/disk.raw,cache=writeback,discard=unmap,detect-zeroes=unmap \
        -device virtio-blk-pci,drive=disk,addr=0x3 \
        -netdev tap,id=home,ifname=${app.tap},script=no,downscript=no -device virtio-net-pci,netdev=home,mac=$(mac),addr=0x4 \
        -netdev ${relay app} -device virtio-net-pci,netdev=relay,mac=52:54:00:00:00:01,addr=0x5 \
        -device virtio-rng-pci,addr=0x6 -device virtio-balloon-pci,free-page-reporting=on,addr=0x7 \
        -device i6300esb,addr=0x8 -action watchdog=reset \
        -device qemu-xhci,id=xhci,addr=0x9 \
        -device virtio-serial-pci,addr=0xa -chardev socket,id=agent,path=/run/erf-vm/${id}/agent,server=on,wait=off \
        -device virtserialport,chardev=agent,name=org.qemu.guest_agent.0 \
        -chardev socket,id=console,path=/run/erf-vm/${id}/console,server=on,wait=off,logfile=/dev/stdout -serial chardev:console \
        -qmp unix:/run/erf-vm/${id}/qmp,server=on,wait=off > >(exec cat)
    '';

  # What waits longer than this for its power button gets switched off.
  patience = 120;
  powerOff =
    id:
    script "erf-vm-power-off" ''
      [ -n "''${MAINPID:-}" ] || exit 0
      tell() { socat -t 1 - UNIX-CONNECT:/run/erf-vm/${id}/$1 > /dev/null || true; }
      for ((left = ${toString patience}; left > 0; left--)); do
        kill -0 "$MAINPID" 2> /dev/null || exit 0
        # Again after a while: it hears nothing while it starts. Not every system listens to its power button; Home Assistant's
        # has QEMU's agent for this.
        if [ $((left % 20)) = 0 ]; then
          echo '{"execute":"guest-shutdown"}' | tell agent
          printf '%s\n' '{"execute":"qmp_capabilities"}' '{"execute":"system_powerdown"}' | tell qmp
        fi
        sleep 1
      done
      echo "it did not shut down, and is switched off"
    '';

  # The card moves into the bridge, with its address (MAC) for the bridge, by which the router knows the box. Under another
  # name, so that dhcpcd leaves it alone; when this fails it keeps its own, and dhcpcd uses it as before.
  makeBridge = script "erf-bridge" ''
    [ ! -d /sys/class/net/${bridge} ] || exit 0
    udevadm settle --timeout=20 || true
    # The address of the card, which packages/box/apply.ts writes down while it is in use.
    last=/var/lib/erf/bridge
    cards() { for path in /sys/class/net/*; do [ ! -e "$path/device" ] || [ -e "$path/wireless" ] || [ "$(cat "$path/type")" != 1 ] || echo "''${path##*/}"; done; }
    find_card() {
      local found
      for found in $(cards); do [ "$(cat "/sys/class/net/$found/address")" != "$(cat $last 2> /dev/null)" ] || { echo "$found"; return; }; done
      # On another machine, after a restore.
      for found in $(cards); do ip link set "$found" up; done
      for _ in {1..10}; do
        for found in $(cards); do [ "$(cat "/sys/class/net/$found/carrier" 2> /dev/null)" != 1 ] || { echo "$found"; return; }; done
        sleep 1
      done
    }
    name=$(find_card)
    [ -n "$name" ] || { echo "there is no network card with a cable"; exit 1; }
    mac=$(cat "/sys/class/net/$name/address")
    echo "$name" > /run/erf/bridge-card
    trap '${dropBridge}' ERR
    # The box sends on what egress.nix allows a machine, and is no router for anything else. Before it can send on at all.
    nft -f - <<RULES
    table inet erf_bridge {}
    delete table inet erf_bridge
    table inet erf_bridge {
      chain forward {
        type filter hook forward priority filter + 10; policy accept;
        iifname "${bridge}" meta mark 0 ct direction reply ct state established,related accept
        iifname "${bridge}" meta mark 0 drop
      }
    }
    RULES
    ip link set "$name" name ${card}
    ip link add ${bridge} address "$mac" type bridge stp_state 0 forward_delay 0 mcast_snooping 0
    # What only passes by is not for the box's own rules.
    for file in /proc/sys/net/bridge/bridge-nf-call-*; do [ ! -e "$file" ] || echo 0 > "$file"; done
    echo 1 > /proc/sys/net/ipv4/conf/${bridge}/forwarding
    for name in all ${bridge}; do echo 0 > /proc/sys/net/ipv4/conf/$name/send_redirects; done
    ip address flush dev ${card}
    ip link set ${card} master ${bridge} up
    ip link set ${bridge} up
    echo "$mac" > $last.tmp; sync $last.tmp; mv $last.tmp $last
  '';
  dropBridge = script "erf-bridge-drop" ''
    ip link delete ${bridge} || true
    ip link set ${card} name "$(cat /run/erf/bridge-card)" || true
  '';
in
{
  options.erf = {
    apps = mkOption {
      type = types.attrsOf (
        types.submodule (
          { name, config, ... }:
          {
            options.givenDevices = mkOption {
              internal = true;
              readOnly = true;
              type = types.raw;
              default = cfg.state.apps.${name}.devices or [ ];
              description = "What people gave it: see Device in packages/contract/request.ts.";
            };
            options.tap = mkOption {
              internal = true;
              readOnly = true;
              type = types.nullOr types.str;
              default = if isVm config then "vm${toString config.uid}" else null;
              description = "Its own network card, as the box sees it. Without one, what it sends comes from its user.";
            };
            # In the place of what comes of a compose.yml. An update that changes it changes what runs; see partsOf in
            # packages/box/apply.ts.
            options.machine = mkOption {
              internal = true;
              readOnly = true;
              type = types.package;
              default = pkgs.runCommand "erf-vm-${name}" { } ''
                mkdir $out; cd $out
                echo ${lib.escapeShellArg (builtins.toJSON { inherit (config) vm; })} > compose.json
                echo '[]' > images.json
                touch directories
              '';
            };
            config = lib.mkIf (isVm config) {
              # What QEMU itself needs, and what it has of the disk in memory.
              limits.memory = "${toString (megabytes config.vm.memory + 512)}M";
            };
          }
        )
      );
    };
  };

  config = {
    users.groups = lib.mapAttrs' (id: app: lib.nameValuePair "erf-${id}" { gid = app.uid; }) machines;
    users.users = lib.mapAttrs' (
      id: app:
      lib.nameValuePair "erf-${id}" {
        inherit (app) uid;
        isSystemUser = true;
        group = "erf-${id}";
        home = app.realmDir;
      }
    ) machines;

    # As in erf-bridge: a switch that sets the others again would turn these off.
    boot.kernel.sysctl = lib.mkIf (installed != { }) {
      "net.ipv4.conf.${bridge}.forwarding" = 1;
      "net.ipv4.conf.${bridge}.send_redirects" = 0;
      "net.ipv4.conf.all.send_redirects" = 0;
    };

    # dhcpcd leaves out a bridge that it isn't told about (nixpkgs#595565).
    networking.dhcpcd.extraConfig = lib.mkIf (installed != { }) (
      lib.mkAfter ''
        denyinterfaces ${card} vm*
        interface ${bridge}
      ''
    );

    # Tells erf-devices at once; it also looks by itself.
    services.udev.extraRules = lib.mkIf (installed != { }) ''
      ACTION=="add", SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", TAG+="systemd", ENV{SYSTEMD_WANTS}+="erf-devices.service"
    '';
    systemd.timers.erf-devices = lib.mkIf (installed != { }) {
      wantedBy = [ "timers.target" ];
      # So that what someone chose is there right after the switch.
      restartTriggers = lib.mapAttrsToList (_: app: builtins.toJSON app.givenDevices) installed;
      timerConfig = {
        OnActiveSec = 1;
        OnUnitActiveSec = 30;
        AccuracySec = 1;
      };
    };

    systemd.services = lib.mkMerge [
      # For all of them: the image is downloaded before the app is installed.
      (lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-realm-${id}" {
          wants = [ "erf-data.service" ];
          after = [ "erf-data.service" ];
          unitConfig.RequiresMountsFor = cfg.dataDir;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = app.prepare;
          };
        }
      ) machines)
      (lib.mkIf (installed != { }) {
        erf-bridge = {
          description = "The home network for virtual machines";
          before = [ "dhcpcd.service" ];
          # An update has no reason to interrupt the network. A new one is made at the next start.
          restartIfChanged = false;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            ExecStart = makeBridge;
            ExecStop = dropBridge;
          };
        };
        dhcpcd = {
          wants = [ "erf-bridge.service" ];
          after = [ "erf-bridge.service" ];
        };
      })
      (lib.mkIf (installed != { }) {
        erf-devices = {
          description = "Give virtual machines the devices that people chose for them";
          startLimitIntervalSec = 0;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = "${lib.getExe pkgs.bun} --no-install ${programs.box}/devices.ts";
            TimeoutStartSec = 20;
            SyslogLevel = "notice";
            # Or it logs its start and end each time.
            LogLevelMax = "notice";
            CapabilityBoundingSet = [
              "CAP_CHOWN"
              "CAP_DAC_OVERRIDE"
            ];
            ProtectSystem = "strict";
            ProtectHome = true;
            PrivateNetwork = true;
            NoNewPrivileges = true;
          };
        };
      })
      (lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-vm-${id}" {
          partOf = [ app.target ];
          requires = [
            "erf-bridge.service"
            "erf-egress.service"
            "erf-realm-${id}.service"
          ];
          after = [
            "erf-bridge.service"
            "erf-egress.service"
            "erf-realm-${id}.service"
            "network.target"
          ];
          unitConfig = {
            RequiresMountsFor = cfg.dataDir;
            ConditionPathExists = app.mayStart;
          };
          startLimitIntervalSec = 0;
          serviceConfig = {
            User = "erf-${id}";
            Slice = app.slice;
            ExecStartPre = [
              "+${plugIn id app}"
              (makeDisk app)
            ];
            ExecStart = run id app;
            ExecStop = powerOff id;
            ExecStopPost = "+${pullOut id app}";
            # Not always: it can be shut down from the inside.
            Restart = "on-failure";
            RestartSec = 10;
            RestartSteps = 5;
            RestartMaxDelaySec = "5min";
            TimeoutStartSec = "15min";
            TimeoutStopSec = patience + 20;
            KillMode = "mixed";
            RuntimeDirectory = "erf-vm/${id}";
            RuntimeDirectoryMode = "0700";
            UMask = "0077";

            # What its console says, as if it were a container: that is how the dashboard finds it.
            LogNamespace = "erf-apps";
            LogExtraFields = "CONTAINER_NAME=system";
            LogRateLimitIntervalSec = "5min";
            LogRateLimitBurst = 1000;
            SyslogLevelPrefix = false;

            # Not PrivateNetwork: QEMU hears of USB devices from udev, which only talks to the box's own.
            CapabilityBoundingSet = "";
            # Of the last it can only open those that packages/box/devices.ts gives it.
            DeviceAllow = [
              "/dev/kvm rw"
              "/dev/net/tun rw"
              "char-usb_device rw"
            ];
            DevicePolicy = "closed";
            LockPersonality = true;
            NoNewPrivileges = true;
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
            ReadWritePaths = [
              app.dataDir
              app.realmDir
            ];
            RestrictAddressFamilies = [
              "AF_INET"
              "AF_NETLINK"
              "AF_UNIX"
            ];
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            SystemCallArchitectures = "native";
            SystemCallFilter = "@system-service";
          };
        }
      ) installed)
      (lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-app-${id}" {
          wantedBy = [ app.target ];
          partOf = [ app.target ];
          requires = [ "erf-vm-${id}.service" ];
          after = [
            "erf-vm-${id}.service"
            "firewall.service"
          ];
          unitConfig.ConditionPathExists = app.mayStart;
          startLimitIntervalSec = 0;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            User = "erf-${id}";
            Slice = app.slice;
            ExecStart = pkgs.writeShellScript "erf-vm-answers" ''
              until ${lib.getExe pkgs.curl} -s -m 5 -o /dev/null http://127.0.0.1:${toString app.page.port}${lib.escapeShellArg app.page.path}; do
                ${pkgs.coreutils}/bin/sleep 2
              done
            '';
            TimeoutStartSec = app.startTimeout;
            Restart = "on-failure";
            RestartSec = 10;
            RestartSteps = 5;
            RestartMaxDelaySec = "5min";
            SuccessExitStatus = "SIGTERM";
          };
        }
      ) installed)
    ];

    systemd.targets = lib.mapAttrs' (
      id: app:
      lib.nameValuePair "erf-app-${id}" {
        wantedBy = [ "multi-user.target" ];
        unitConfig.ConditionPathExists = lib.last app.mayStart;
      }
    ) installed;
  };
}
