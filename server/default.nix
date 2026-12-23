# The dashboard's server as one file, with what it uses from npm in it. The versions and hashes are in package-lock.json.
{
  lib,
  stdenvNoCC,
  bun,
  nodejs,
  importNpmLock,
}:
stdenvNoCC.mkDerivation {
  pname = "erf-server";
  version = "0";

  src = lib.fileset.toSource {
    root = ./.;
    # Not there in git, but after `npm ci` in a working tree.
    fileset = lib.fileset.difference (lib.fileset.fileFilter (file: file.hasExt "ts") ./.) (
      lib.fileset.maybeMissing ./node_modules
    );
  };

  nativeBuildInputs = [ bun ];

  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    ln -s ${
      importNpmLock.buildNodeModules {
        inherit nodejs;
        npmRoot = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./package.json
            ./package-lock.json
          ];
        };
      }
    }/node_modules node_modules
    bun build api.ts --target=bun --outfile=api.js
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    install -D api.js $out/api.js
    runHook postInstall
  '';
}
