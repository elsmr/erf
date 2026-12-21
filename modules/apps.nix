# Apps from the catalog (apps/<id>), switched on and off by state.json.
{
  config,
  lib,
  pkgs,
  erf,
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
    { name, ... }:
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
          default = "erf-app-${name}.slice";
        };
        dataDir = mkOption {
          type = types.str;
          readOnly = true;
          default = "${cfg.dataDir}/apps/${name}";
        };
      };
    };

  # Evaluated lazily: only enabled apps are ever forced past their top-level keys.
  generated = lib.mapAttrs (_: app: import app.compose { inherit config lib pkgs; }) catalog;
  containersOf = id: generated.${id}.virtualisation.oci-containers.containers or { };

  volumeSources = c: map (v: lib.head (lib.splitString ":" v)) (c.volumes or [ ]);

  appConfig =
    id:
    let
      app = cfg.apps.${id};
      gen = generated.${id};
    in
    lib.mkIf app.enable (
      lib.mkMerge [
        gen
        # What compose can't express, e.g. an image built by Nix; it may only amend what compose declares.
        (lib.optionalAttrs (catalog.${id} ? module) (
          import catalog.${id}.module { inherit config lib pkgs erf; }
        ))
        {
          systemd.targets."erf-app-${id}".wantedBy = lib.optional app.running "multi-user.target";
          systemd.slices."erf-app-${id}" = { };

          systemd.services = lib.mkMerge [
            (lib.mapAttrs (_: _: {
              # Forced: compose2nix/oci-containers default to multi-user.target, which would start a stopped app.
              wantedBy = lib.mkForce [ app.target ];
              partOf = [ app.target ];
              unitConfig.RequiresMountsFor = cfg.dataDir;
              serviceConfig.Slice = app.slice;
            }) (gen.systemd.services or { }))
            # podman refuses bind mounts whose source is missing; tmpfiles could run before /data is mounted.
            (lib.mapAttrs' (
              name: c:
              lib.nameValuePair "podman-${name}" {
                preStart = lib.mkIf (volumeSources c != [ ]) (
                  "mkdir -p ${lib.escapeShellArgs (volumeSources c)}"
                  # A non-root container user must own its top-level dirs to write in them.
                  + lib.optionalString (c ? user) "\nchown ${lib.escapeShellArg c.user} ${lib.escapeShellArgs (volumeSources c)}"
                );
              }
            ) (containersOf id))
          ];

          # nixpkgs passes --cgroups=enabled, which puts the container under machine.slice; the last flag wins.
          virtualisation.oci-containers.containers = lib.mapAttrs (_: _: {
            extraOptions = [ "--cgroups=split" ];
          }) (containersOf id);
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
        erf.apps = lib.mapAttrs (_: app: { inherit (app) meta; }) catalog;

        assertions =
          lib.mapAttrsToList (id: _: {
            assertion = catalog ? ${id};
            message = "erf: state.json lists unknown app '${id}'";
          }) cfg.state.apps
          ++ lib.mapAttrsToList (id: _: {
            assertion = builtins.match "[a-z0-9]+" id != null;
            # A '-' nests slices: erf-app-home-assistant.slice would sit inside erf-app-home.slice.
            message = "erf: app id '${id}' must match [a-z0-9]+";
          }) cfg.apps
          ++ lib.concatLists (
            lib.mapAttrsToList (
              id: app:
              lib.optionals app.enable (
                lib.mapAttrsToList (name: _: {
                  # Named volumes would land in /var/lib/containers, outside /data.
                  assertion = lib.all (lib.hasPrefix "${app.dataDir}/") (
                    volumeSources config.virtualisation.oci-containers.containers.${name}
                  );
                  message = "erf: app '${id}' container '${name}' has volumes outside ${app.dataDir}";
                }) (containersOf id)
              )
            ) cfg.apps
          );

        virtualisation.podman = {
          enable = true;
          autoPrune.enable = true;
          # compose service names resolve between containers of one app.
          defaultNetwork.settings.dns_enabled = true;
        };
        virtualisation.oci-containers.backend = "podman";

        # Images keep their digest names, so plain prune never removes them and --all would also take stopped apps'.
        # Unnaming every image no declared container uses lets prune drop removed apps' images and keep the rest.
        systemd.services.podman-prune = {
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
    ++ map appConfig (lib.attrNames catalog)
  );
}
