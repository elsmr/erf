# Apps from the catalog (apps/<id>), switched on and off by state.json.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;

  # Module structure must not depend on config (infinite recursion), so iterate the catalog, not cfg.apps.
  catalog = lib.mapAttrs (id: _: import ../apps/${id}) (
    lib.filterAttrs (_: type: type == "directory") (builtins.readDir ../apps)
  );

  appOptions =
    { name, config, ... }:
    {
      options = {
        meta = {
          name = mkOption { type = types.str; };
          description = mkOption { type = types.str; };
          icon = mkOption { type = types.path; };
          port = mkOption { type = types.port; };
          path = mkOption {
            type = types.str;
            default = "/";
          };
        };
        enable = mkOption {
          type = types.bool;
          readOnly = true;
          default = cfg.state.apps.${name}.enabled or false;
        };
        running = mkOption {
          type = types.bool;
          readOnly = true;
          default = cfg.state.apps.${name}.running or true;
        };
        target = mkOption {
          type = types.str;
          readOnly = true;
          default = "erf-app-${name}.target";
        };
        slice = mkOption {
          type = types.str;
          readOnly = true;
          default =
            if config.driver == "realm" then "user-${toString config.uid}.slice" else "erf-app-${name}.slice";
        };
        dataDir = mkOption {
          type = types.str;
          readOnly = true;
          default = "${cfg.dataDir}/apps/${name}";
        };
        uid = mkOption {
          type = types.int;
          readOnly = true;
          default = uidOf name;
        };
        # Sign-in for downloading the app's images. The admin puts the token in passwordFile: it must not end up in git
        # or the store.
        login = mkOption {
          default = null;
          type = types.nullOr (
            types.submodule (
              { config, ... }:
              {
                options = {
                  registry = mkOption {
                    type = types.str;
                    example = "docker.io";
                  };
                  username = mkOption { type = types.str; };
                  secret = mkOption { type = types.strMatching "[a-z0-9-]+"; };
                  passwordFile = mkOption {
                    type = types.str;
                    readOnly = true;
                    default = "/var/lib/erf/secrets/${config.secret}";
                  };
                };
              }
            )
          );
        };
        # Images to download, so not the ones built by Nix.
        images = mkOption {
          type = types.listOf types.str;
          readOnly = true;
          default = lib.mapAttrsToList (_: c: c.image) (
            removeAttrs (containersOf name) (lib.attrNames (imagesOf name))
          );
        };
      };
    };

  isRealm = id: (catalog.${id}.driver or "podman") == "realm";
  # Evaluated lazily: only enabled apps are ever forced past their top-level keys.
  generated = lib.mapAttrs (_: app: import app.compose { inherit config lib pkgs; }) (
    lib.filterAttrs (id: _: !isRealm id) catalog
  );
  containersOf = id: generated.${id}.virtualisation.oci-containers.containers or { };

  # Images built by dockerTools instead of pulled: container name -> image.
  imagesOf = id: (catalog.${id}.images or (_: { })) { inherit config lib pkgs; };
  imageRef = image: "${image.imageName}:${image.imageTag}";

  # A bare `--network` (its value in the next option) gives "", which no app may use.
  networksOf =
    c:
    (c.networks or [ ])
    ++ lib.concatMap (
      option:
      let
        value = builtins.match "--net(work)?(=(.*))?" option;
      in
      lib.optional (value != null) (toString (lib.last value))
    ) (c.extraOptions or [ ]);
  # Another container's network can be the host's.
  isHostNetwork = network: network == "host" || lib.hasPrefix "container:" network;
  noNewPrivileges = "--security-opt=no-new-privileges";

  volumeSources = c: map (v: lib.head (lib.splitString ":" v)) (c.volumes or [ ]);
  isDirUnder =
    dir: source:
    lib.hasPrefix "${dir}/" source
    && !lib.elem ".." (lib.splitString "/" source)
    # Sources are created with mkdir, so a file mount would silently become a directory.
    && builtins.match ".+\\..+" (baseNameOf source) == null;

  # The one uid and gid an app's containers run as; default.nix sets `uid` when its port leads out of range.
  uidOf = id: catalog.${id}.uid or (30000 + catalog.${id}.meta.port);
  # What compose.yml actually asks for.
  idsOf =
    id:
    lib.concatMap (
      c:
      lib.optionals (c ? user) (lib.splitString ":" c.user)
      ++ lib.attrValues (
        lib.intersectAttrs {
          PUID = null;
          PGID = null;
        } (c.environment or { })
      )
    ) (lib.attrValues (containersOf id));

  appConfig =
    id:
    let
      app = cfg.apps.${id};
      gen = generated.${id};
      images = imagesOf id;
    in
    lib.mkIf app.enable (
      lib.mkMerge [
        gen
        # What compose can't express, e.g. per-architecture devices; it may only amend what compose declares.
        ((catalog.${id}.module or (_: { })) { inherit config lib pkgs; })
        {
          systemd.targets."erf-app-${id}".wantedBy = lib.optional app.running "multi-user.target";
          systemd.slices."erf-app-${id}" = { };
          # For apps on the host's network. Podman publishes ports past this, but on IPv4 only: opened, IPv6 is refused
          # at once instead of timing out.
          networking.firewall.allowedTCPPorts = [ app.meta.port ];

          systemd.services = lib.mkMerge [
            (lib.mapAttrs (_: _: {
              # Forced: compose2nix/oci-containers default to multi-user.target, which would start a stopped app.
              wantedBy = lib.mkForce [ app.target ];
              partOf = [ app.target ];
              unitConfig.RequiresMountsFor = cfg.dataDir;
              serviceConfig = {
                Slice = app.slice;
                # nixpkgs sets 0 (never): a hung start would hang nixos-rebuild switch with it.
                TimeoutStartSec = lib.mkForce "10min";
              };
            }) (gen.systemd.services or { }))
            # podman refuses bind mounts whose source is missing; tmpfiles could run before /data is mounted.
            (lib.mapAttrs' (
              name: c:
              lib.nameValuePair "podman-${name}" {
                path = [
                  pkgs.e2fsprogs
                  pkgs.findutils
                ];
                preStart = lib.mkMerge [
                  (lib.mkIf (volumeSources c != [ ]) (
                    # Everything below dataDir counts towards the app's ext4 project (see erf-disk-usage). New files inherit
                    # it, so only a dir that is new or was put back needs this. dataDir last: it marks the rest as done.
                    ''
                      mkdir -p ${app.dataDir}
                      if ! lsattr -pd ${app.dataDir} | grep -q "^ *${toString app.uid} [^ ]*P"; then
                        find ${app.dataDir} -type f -exec chattr -p ${toString app.uid} {} + || true
                        find ${app.dataDir} -depth -type d -exec chattr -p ${toString app.uid} +P {} + || true
                      fi
                    ''
                    + "mkdir -p ${lib.escapeShellArgs (volumeSources c)}"
                    # A non-root container user must own its top-level dirs to write in them.
                    + lib.optionalString (
                      c ? user
                    ) "\nchown ${lib.escapeShellArg c.user} ${lib.escapeShellArgs (volumeSources c)}"
                  ))
                  # Not oci-containers' imageFile/imageStream: those load the whole image again on every start.
                  (lib.mkIf (images ? ${name}) ''
                    podman image exists ${imageRef images.${name}} || ${
                      # buildLayeredImage's tarball inherits isExe from the stream it is made of.
                      if images.${name}.isExe or false && !(images.${name} ? stream) then
                        "${images.${name}} | podman load"
                      else
                        "podman load -i ${images.${name}}"
                    }
                  '')
                ];
              }
            ) (containersOf id))
          ];

          # nixpkgs passes --cgroups=enabled, which puts the container under machine.slice; the last flag wins.
          virtualisation.oci-containers.containers = lib.mkMerge [
            (lib.mapAttrs (_: c: {
              extraOptions = [
                "--cgroups=split"
              ]
              # A setuid program would get past the firewall's uid rule.
              ++ lib.optional (lib.any isHostNetwork (networksOf c)) noNewPrivileges;
              # erf-apply downloads images before it starts an app: here it would need the sign-in on every start, and
              # a big image could not make it within the start timeout.
              pull = "never";
            }) (containersOf id))
            (lib.mapAttrs (_: image: { image = lib.mkForce (imageRef image); }) images)
          ];
        }
      ]
    );
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (types.submodule appOptions);
    default = { };
    description = "The app catalog; enable/running come from state.json.";
  };

  config = lib.mkMerge (
    [
      {
        erf.apps = lib.mapAttrs (
          id: app:
          {
            inherit (app) meta;
            login = app.login or null;
          }
          # What realms.nix and egress.nix know about.
          // lib.optionalAttrs (isRealm id) (
            {
              source = ../apps + "/${id}";
            }
            // removeAttrs app [
              "meta"
              "login"
              "uid"
            ]
          )
        ) catalog;

        assertions =
          lib.mapAttrsToList (id: app: {
            assertion = catalog ? ${id} || !(app.enabled or false);
            message = "erf: state.json enables unknown app '${id}'";
          }) cfg.state.apps
          ++ lib.mapAttrsToList (id: _: {
            assertion = builtins.match "[a-z0-9]+" id != null;
            # A '-' nests slices: erf-app-home-assistant.slice would sit inside erf-app-home.slice.
            message = "erf: app id '${id}' must match [a-z0-9]+";
          }) cfg.apps
          ++ lib.concatMap (id: [
            {
              # Below: people (1000-29999), nixbld (30001-30032). Above: systemd's dynamic users, nobody.
              assertion = uidOf id >= 31000 && uidOf id <= 59999;
              message = "erf: app '${id}' has uid ${toString (uidOf id)}, outside 31000-59999; set `uid` in its default.nix";
            }
            {
              assertion = lib.all (n: n == toString (uidOf id)) (idsOf id);
              message = "erf: app '${id}' must run as uid and gid ${toString (uidOf id)} in compose.yml";
            }
          ]) (lib.attrNames catalog)
          ++ [
            {
              assertion = lib.allUnique (map uidOf (lib.attrNames catalog));
              message = "erf: two apps in the catalog share a uid";
            }
          ]
          ++ lib.concatLists (
            lib.mapAttrsToList (
              id: app:
              lib.optionals app.enable (
                lib.mapAttrsToList (name: _: {
                  # Named volumes would land in /var/lib/containers, outside /data.
                  assertion = lib.all (isDirUnder app.dataDir) (
                    volumeSources config.virtualisation.oci-containers.containers.${name}
                  );
                  message = "erf: app '${id}' container '${name}' has volumes that are not directories under ${app.dataDir}";
                }) (containersOf id)
                ++ lib.mapAttrsToList (
                  name: _:
                  let
                    container = config.virtualisation.oci-containers.containers.${name};
                    ids = "${toString app.uid}:${toString app.uid}";
                  in
                  {
                    # The firewall tells apps from the box itself by podman's interfaces, or on the host's network by uid;
                    # PUID is not enough for that, it starts as root.
                    assertion = lib.all (
                      network:
                      lib.hasPrefix "${id}_" network
                      || isHostNetwork network && container.user == ids && lib.elem noNewPrivileges container.extraOptions
                    ) (networksOf container);
                    message = "erf: app '${id}' container '${name}' must use its own compose network, or the host's with `user: ${ids}` in compose.yml";
                  }
                ) (containersOf id)
                ++
                  lib.mapAttrsToList
                    (name: _: {
                      # Its containers would be on the LAN themselves, past the box's firewall.
                      assertion = !(lib.hasInfix "vlan" config.systemd.services.${name}.script);
                      message = "erf: app '${id}' must not use a macvlan or ipvlan network";
                    })
                    (
                      lib.filterAttrs (n: _: lib.hasPrefix "podman-network-" n) (generated.${id}.systemd.services or { })
                    )
                ++ lib.mapAttrsToList (name: image: {
                  # A fixed tag would keep running the old image after an update.
                  assertion = builtins.match "[0-9a-z]{32}" image.imageTag != null;
                  message = "erf: app '${id}' image '${name}' must not set a dockerTools tag";
                }) (imagesOf id)
              )
            ) cfg.apps
          );

        # Not an assertion: a platform update that drops an app must not break boxes that once had it.
        warnings = lib.concatLists (
          lib.mapAttrsToList (
            id: app:
            lib.optional (
              !(catalog ? ${id}) && !(app.enabled or false)
            ) "erf: ignoring unknown app '${id}' in state.json"
          ) cfg.state.apps
        );

        virtualisation.podman = {
          enable = true;
          autoPrune.enable = true;
          # compose service names resolve between containers of one app.
          defaultNetwork.settings.dns_enabled = true;
        };
        virtualisation.oci-containers.backend = "podman";
        # A power cut around a download otherwise leaves damaged layers that count as present: downloading again keeps them.
        virtualisation.containers.storage.settings.storage.options.overlay.sync = "filesystem";

        # Images keep their digest names, so plain prune never removes them and --all would also take stopped apps'.
        # Unnaming every image no declared container uses lets prune drop removed apps' images and keep the rest.
        systemd.services.podman-prune = {
          # Images are downloaded before their app is declared, so not in between, nor between two tries of a change.
          after = [ "erf-apply.service" ];
          unitConfig.ConditionPathExists = "!/var/lib/erf/inflight.json";
          # `podman system prune` also removes the networks of stopped apps, which their network units still count as up.
          serviceConfig.ExecStart = lib.mkForce [
            "${lib.getExe config.virtualisation.podman.package} container prune -f"
            "${lib.getExe config.virtualisation.podman.package} image prune -f"
          ];
          path = [ config.virtualisation.podman.package ];
          preStart = ''
            keep=$(for ref in ${
              lib.escapeShellArgs (
                lib.mapAttrsToList (_: c: c.image) config.virtualisation.oci-containers.containers
              )
            }; do podman image inspect -f '{{.Id}}' "$ref" 2>/dev/null || true; done)
            for id in $(podman images -q --no-trunc | sort -u); do
              grep -qxF "''${id#sha256:}" <<<"$keep" || podman untag "$id"
            done
          '';
        };
      }
    ]
    ++ map appConfig (lib.filter (id: !isRealm id) (lib.attrNames catalog))
  );
}
