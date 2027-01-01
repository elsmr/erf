# The apps in a folder, each <id>/ with app.toml (its fields: app-file.nix), compose.yml if that runs it, and maybe icon.svg or icon.png.
# Data and no Nix: a folder that comes from someone else can't bring code into the box's build.
{ lib }:
let
  inherit (import ./app-file.nix { inherit lib; }) read;
  idsIn =
    dir:
    lib.optionals (builtins.pathExists dir) (
      lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir dir))
    );
  # Not a link, which could lead anywhere.
  hasFile = folder: name: (builtins.readDir folder).${name} or null == "regular";
  filesOf =
    folder: id:
    let
      # The dashboard reads it.
      icons = lib.filter (hasFile folder) [
        "icon.svg"
        "icon.png"
      ];
    in
    {
      # A copy of only this folder: with the path into the box's repo, each change of state.json would make a new version of
      # the app.
      source = builtins.path {
        name = "erf-app-${id}";
        path = folder;
      };
    }
    // lib.optionalAttrs (icons != [ ]) { icon = lib.head icons; };
  publishedIn =
    folder: id:
    let
      app = read (folder + "/app.toml");
    in
    lib.throwIfNot (app ? uid && app ? version) "${toString folder}/app.toml: it needs a uid and a version" (
      app // filesOf folder id
    );
  # Not fetchTree: that also wants the internet for what is in the store.
  repoAt =
    { commit, narHash, ... }:
    lib.throwIfNot (builtins.match "[0-9a-f]{40}" commit != null) "erf: apps.lock has a commit that is none" (
      builtins.fetchTarball {
        name = "source";
        url = "https://github.com/elsmr/erf/archive/${commit}.tar.gz";
        sha256 = narHash;
      }
    );
in
{
  # `lock`: a box's apps.lock, with the version it has of each app; one without a line is as this erf has it. Null for an app
  # that this erf can't read: a newer one can have written its line, and it must not stop the rest of the box.
  published =
    dir: lock:
    lib.genAttrs (idsIn dir) (id: publishedIn (dir + "/${id}") id)
    // lib.mapAttrs (
      id: line:
      let
        app = builtins.tryEval (publishedIn "${repoAt line}/apps/${id}" id);
      in
      if app.success then app.value else null
    ) lock;

  # What a box can't be built without.
  sourcesOf = lock: lib.unique (map repoAt (lib.attrValues lock));

  # What packages/common/app-file.ts makes of a box's own apps; see Checked there. While evaluating, so whatever changed a file, it is
  # looked at, and by the version of erf that is going to run. Only takes Bun, which a box always has, also without internet.
  # `known`: instead, for a computer that can't build for the box.
  own =
    {
      pkgs,
      asked,
      known,
    }:
    dir:
    let
      ids = idsIn dir;
      answer = derivation {
        name = "erf-own-apps.json";
        system = pkgs.stdenv.hostPlatform.system;
        builder = lib.getExe pkgs.bun;
        args = [
          "--no-install"
          "${(import ./packages.nix { inherit lib pkgs; }).appFile}"
          "all"
          (builtins.toFile "erf-own-apps-asked.json" (
            builtins.toJSON (
              asked
              // {
                schema = "${../apps/manifest-3.schema.json}";
                apps = lib.genAttrs ids (id: {
                  file =
                    if hasFile (dir + "/${id}") "app.toml" then
                      builtins.path {
                        name = "app.toml";
                        path = dir + "/${id}/app.toml";
                      }
                    else
                      null;
                  hasCompose = hasFile (dir + "/${id}") "compose.yml";
                });
              }
            )
          ))
        ];
        # Nobody else has it, so don't ask.
        preferLocalBuild = true;
        allowSubstitutes = false;
      };
      found =
        if known != null then
          known
        else if ids == [ ] then
          { }
        else
          builtins.fromJSON (builtins.unsafeDiscardStringContext (builtins.readFile answer));
    in
    lib.mapAttrs (id: checked: checked // { files = filesOf (dir + "/${id}") id; }) found;
}
