# What the dashboard and its server need from npm. The versions and hashes are in pnpm-lock.yaml.
{ lib, fetchPnpmDeps }:
rec {
  # Of all packages, or the lock file would not fit.
  files = lib.fileset.unions [
    ../package.json
    ../pnpm-lock.yaml
    ../pnpm-workspace.yaml
    (lib.fileset.fileFilter (file: file.name == "package.json") ./.)
  ];
  pnpmDeps = fetchPnpmDeps {
    pname = "erf";
    version = "0";
    src = lib.fileset.toSource {
      root = ../.;
      fileset = files;
    };
    pnpmWorkspaces = [
      "@erf/dashboard"
      "@erf/server"
    ];
    fetcherVersion = 5;
    hash = "sha256-zcVSPVtaTgX+w3OjjrcbEURepnbZ5vVIRCaRHMaSr6k=";
  };
}
