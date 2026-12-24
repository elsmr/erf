# The apps in a folder, each <id>/ with app.toml (its fields: app-file.nix), compose.yml and maybe icon.svg or icon.png.
# Data and no Nix: a folder that comes from someone else can't bring code into the box's build.
{ lib }:
dir:
let
  inherit (import ./app-file.nix { inherit lib; }) read;
  ids = lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir dir));
  appIn =
    id:
    let
      folder = dir + "/${id}";
      # Not a link: the dashboard reads it, and would show whatever it leads to.
      icons = lib.filter (name: (builtins.readDir folder).${name} or null == "regular") [
        "icon.svg"
        "icon.png"
      ];
    in
    read (folder + "/app.toml")
    // {
      # A copy of only this folder: with the path into the box's repo, each change of state.json would make a new version of
      # the app.
      source = builtins.path {
        name = "erf-app-${id}";
        path = folder;
      };
    }
    // lib.optionalAttrs (icons != [ ]) { icon = lib.head icons; };
in
lib.optionalAttrs (builtins.pathExists dir) (lib.genAttrs ids appIn)
