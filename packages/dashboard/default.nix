{
  lib,
  stdenvNoCC,
  callPackage,
  nodejs,
  pnpm,
  pnpmConfigHook,
}:
let
  deps = callPackage ../deps.nix { };
in
stdenvNoCC.mkDerivation {
  pname = "erf-dashboard";
  version = "0";

  src = lib.fileset.toSource {
    root = ../../.;
    fileset = lib.fileset.unions [
      deps.files
      ./index.html
      ./public
      ./src
      ./tsconfig.app.json
      ./tsconfig.json
      ./tsconfig.node.json
      ./vite.config.ts
      (lib.fileset.fileFilter (file: file.hasExt "ts") ../contract)
    ];
  };

  inherit (deps) pnpmDeps;
  pnpmWorkspaces = [ "@erf/dashboard" ];
  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
  ];

  buildPhase = ''
    runHook preBuild
    pnpm --filter=@erf/dashboard build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    cp -r packages/dashboard/dist $out
    runHook postInstall
  '';
}
