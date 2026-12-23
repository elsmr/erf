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
  };

  outputs =
    {
      self,
      nixpkgs,
      disko,
      nixos-lima,
      ...
    }:
    {
      nixosModules = {
        default = {
          imports = [ ./modules/erf.nix ];
          # Rebuilding itself with no network: GC keeps the sources evaluation needs (each module adds the input it
          # uses, so dev-only ones stay off real boxes) and, via keep-outputs, what built the current system
          # (stdenv etc. for units, /etc, apps.json); an unreachable binary cache then means build locally instead of fail.
          system.extraDependencies = [
            self.outPath
            nixpkgs.outPath
          ];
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
          system.extraDependencies = [ disko.outPath ];
        };
        installer = ./modules/installer.nix;
        lima = {
          imports = [
            nixos-lima.nixosModules.lima
            ./modules/lima.nix
          ];
          system.extraDependencies = [ nixos-lima.outPath ];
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
          {
            erf.stateFile = ./templates/box/state.json;
            erf.admin.authorizedKeys = [ "ssh-ed25519 AAAA example" ];
          }
        ];
      };

      # The image that dev/lab-vm.sh starts test boxes from.
      nixosConfigurations.testvm = nixpkgs.lib.nixosSystem {
        specialArgs.erf = self;
        modules = [
          self.nixosModules.default
          ./dev/test-vm.nix
          { erf.stateFile = ./templates/box/state.json; }
        ];
      };
    };
}
