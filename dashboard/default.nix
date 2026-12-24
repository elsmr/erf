{
  lib,
  stdenvNoCC,
  nodejs,
  pnpm,
  fetchPnpmDeps,
  pnpmConfigHook,
}:
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "erf-dashboard";
  version = "0";

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ./index.html
      ./package.json
      ./pnpm-lock.yaml
      ./public
      ./src
      ./tsconfig.app.json
      ./tsconfig.json
      ./tsconfig.node.json
      ./vite.config.ts
      ../server/request.ts
    ];
  };
  sourceRoot = "${finalAttrs.src.name}/dashboard";

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs)
      pname
      version
      src
      sourceRoot
      ;
    fetcherVersion = 5;
    hash = "sha256-v21LjmfLbfAmZj4lklOepxykt9C7R34c0M7ILlM7Qfc=";
  };

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
  ];

  buildPhase = ''
    runHook preBuild
    pnpm build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    cp -r dist $out
    runHook postInstall
  '';
})
