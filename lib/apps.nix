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
in
{
  published =
    dir:
    lib.genAttrs (idsIn dir) (
      id:
      let
        folder = dir + "/${id}";
        app = read (folder + "/app.toml");
      in
      lib.throwIfNot (app ? uid && app ? version) "${toString folder}/app.toml: it needs a uid and a version" (
        app // filesOf folder id
      )
    );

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
                schema = "${../apps/manifest-2.schema.json}";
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
