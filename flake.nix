{
  description = "erf: a self-running NixOS home server for people who don't want to know it's NixOS";

  # Every box has these in its lock; what only development needs is in dev/flake.nix.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      disko,
      ...
    }:
    let
      boxOn = import ./lib/box.nix {
        inherit nixpkgs;
        platform = self.nixosModules.default;
      };
    in
    {
      # What a box's flake.nix calls: templates/box/flake.nix.
      lib.box = boxOn self.nixosModules.machine;
      # On other hardware than ours: dev/flake.nix.
      lib.boxOn = boxOn;

      nixosModules = {
        default = {
          imports = [ ./modules/erf.nix ];
          # Rebuilding itself with no network: GC keeps the sources evaluation needs (each module adds the input it
          # uses) and, via keep-outputs, what built the current system (stdenv etc. for units, /etc, apps.json); an
          # unreachable binary cache then means build locally instead of fail.
          system.extraDependencies = [
            self.outPath
            nixpkgs.outPath
          ];
          nix.settings = {
            keep-outputs = true;
            fallback = true;
          };
        };
        machine = {
          imports = [
            disko.nixosModules.disko
            ./modules/disk.nix
            ./modules/machine.nix
          ];
          system.extraDependencies = [ disko.outPath ];
        };
        installer = ./modules/installer.nix;
      };

      templates.box = {
        path = ./templates/box;
        description = "One erf box: host settings plus the dashboard-owned state.json";
      };
    };
}
