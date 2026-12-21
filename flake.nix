{
  description = "erf: a self-running NixOS home server for people who don't want to know it's NixOS";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nixos-lima = {
      url = "github:nixos-lima/nixos-lima";
      inputs.nixpkgs.follows = "nixpkgs";
      inputs.nixpkgs-unstable.follows = "nixpkgs";
    };
    # Private: boxes have no GitHub credentials, so they keep its source in the store (nixosModules.default).
    skoop = {
      url = "github:elsmr/skoop/erf/nix-image";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      disko,
      nixos-lima,
      ...
    }:
    let
      sources = flake: [ flake.outPath ] ++ nixpkgs.lib.concatMap sources (builtins.attrValues (flake.inputs or { }));
    in
    {
      nixosModules = {
        default = {
          imports = [ ./modules/erf.nix ];
          # Rebuilding itself with no network or GitHub access: GC keeps every input's source (evaluation) and,
          # via keep-outputs, what built the current system (stdenv etc. for units, /etc, apps.json);
          # an unreachable binary cache then means build locally instead of fail.
          system.extraDependencies = nixpkgs.lib.unique (sources self);
          nix.settings = {
            keep-outputs = true;
            fallback = true;
          };
        };
        disk = {
          imports = [
            disko.nixosModules.disko
            ./modules/disk.nix
          ];
        };
        lima = {
          imports = [
            nixos-lima.nixosModules.lima
            ./modules/lima.nix
          ];
        };
      };

      templates.box = {
        path = ./templates/box;
        description = "One erf box: host settings plus the dashboard-owned state.json";
      };

      # Evaluates the box template against this platform; `nix eval .#nixosConfigurations.example.config.system.build.toplevel.drvPath`.
      nixosConfigurations.example = nixpkgs.lib.nixosSystem {
        specialArgs.erf = self;
        modules = [
          self.nixosModules.default
          ./templates/box/host.nix
          { erf.stateFile = ./templates/box/state.json; }
        ];
      };
    };
}
