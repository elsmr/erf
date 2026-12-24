# The apps in a folder, each <id>/ with app.json (the options of erf.apps.<id>), compose.yml and maybe icon.svg or icon.png.
# Data and no Nix: a folder that comes from someone else can't bring code into the box's build.
{ lib }:
dir:
let
  ids = lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir dir));
  read =
    id:
    let
      # Only this folder: with the path into the box's repo, each change of state.json would make a new version of the app.
      source = builtins.path {
        name = "erf-app-${id}";
        path = dir + "/${id}";
      };
      app = lib.importJSON (source + "/app.json");
      icons = lib.filter (name: builtins.pathExists (source + "/${name}")) [
        "icon.svg"
        "icon.png"
      ];
    in
    app
    // {
      inherit source;
      meta = app.meta // lib.optionalAttrs (icons != [ ]) { icon = lib.head icons; };
    };
in
lib.optionalAttrs (builtins.pathExists dir) (lib.genAttrs ids read)
