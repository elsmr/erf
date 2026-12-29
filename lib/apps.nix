# The apps in a folder, each <id>/ with app.toml (its fields: app-file.nix), compose.yml and maybe icon.svg or icon.png.
# Data and no Nix: a folder that comes from someone else can't bring code into the box's build.
#
# `mayBreak`: an app.toml with a mistake gives `isBroken` instead of stopping the build, and `needsNewer` as well when it is
# written in a newer version of the manifest. Nix keeps what the mistake is to itself then, and still stops at a file that
# is no TOML.
{
  lib,
  mayBreak ? false,
}:
dir:
let
  inherit (import ./app-file.nix { inherit lib; })
    fields
    newest
    read
    upgraded
    ;
  ids = lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir dir));
  # The value, or null if it is wrong.
  attempt =
    value:
    let
      tried = builtins.tryEval (builtins.deepSeq value value);
    in
    if tried.success then tried.value else null;
  # What the data of a broken app hangs on, as far as each of these is right by itself.
  remainsOf =
    id: file:
    let
      content = upgraded (lib.importTOML file);
      check =
        name: value:
        attempt
          (lib.evalModules {
            modules = [
              fields
              { config.${name} = value; }
            ];
          }).config.${name};
      right = lib.filterAttrs (_: value: value != null) (
        lib.mapAttrs check (
          lib.intersectAttrs {
            folders = null;
            name = null;
            uid = null;
          } content
        )
      );
      web = check "ports" { web.port = content.ports.web.port or null; };
      version = content.manifestVersion or null;
    in
    {
      isBroken = true;
      needsNewer = lib.isInt version && version > newest;
      name = id;
      # Something no other app has.
      ${if right ? uid then "ports" else null}.web.port = if web == null then right.uid else web.web.port;
    }
    // right;
  readOwn =
    id: file:
    let
      app = attempt (read file);
    in
    if app == null then remainsOf id file else app;
  readPublished =
    file:
    let
      app = read file;
    in
    lib.throwIfNot (app ? uid && app ? version) "${toString file}: it needs a uid and a version" app;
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
    (if mayBreak then readOwn id else readPublished) (folder + "/app.toml")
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
