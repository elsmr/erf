# Where the programs of packages/ are, for the modules. Only this file knows.
{ lib, pkgs }:
let
  # A release brings what npm is needed for already built: nothing from there on the box.
  built = dir: if builtins.pathExists (dir + "/built") then dir + "/built" else pkgs.callPackage dir { };
in
{
  dashboard = built ../packages/dashboard;
  server = "${built ../packages/server}/api.js";
  # What root runs, as it is: it needs nothing from npm, and finds the rest by name through tsconfig.json.
  box = "${
    lib.fileset.toSource {
      root = ../packages;
      fileset = lib.fileset.unions [
        ../packages/tsconfig.json
        (lib.fileset.fileFilter (file: file.hasExt "ts") ../packages/contract)
        (lib.fileset.fileFilter (file: file.hasExt "ts") ../packages/common)
        (lib.fileset.fileFilter (file: file.hasExt "ts") ../packages/box)
      ];
    }
  }/box";
  # Alone, so that a system is only built again when these change: they use no other file while they run.
  compose = ../packages/box/compose.ts;
  appFile = ../packages/common/app-file.ts;
}
