# The dashboard's server as one file, with what it uses from npm in it.
{
  lib,
  stdenvNoCC,
  bun,
  callPackage,
  nodejs,
  pnpm,
  pnpmConfigHook,
}:
let
  deps = callPackage ../deps.nix { };
  sources = lib.fileset.fileFilter (file: file.hasExt "ts" || file.name == "tsconfig.json");
in
stdenvNoCC.mkDerivation {
  pname = "erf-server";
  version = "0";

  src = lib.fileset.toSource {
    root = ../../.;
    fileset = lib.fileset.unions [
      deps.files
      ../tsconfig.json
      (sources ../contract)
      (sources ../common)
      (sources ./.)
    ];
  };

  inherit (deps) pnpmDeps;
  pnpmWorkspaces = [ "@erf/server" ];
  nativeBuildInputs = [
    bun
    nodejs
    pnpm
    pnpmConfigHook
  ];

  buildPhase = ''
    runHook preBuild
    bun build packages/server/api.ts --target=bun --outfile=api.js
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -D api.js $out/api.js
    runHook postInstall
  '';
}
