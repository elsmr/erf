{
  description = "Test boxes for developing erf";

  inputs = {
    # The tree around this file, not a copy.
    erf.url = "path:..";
    nixos-lima = {
      url = "github:nixos-lima/nixos-lima";
      inputs.nixpkgs.follows = "erf/nixpkgs";
      inputs.nixpkgs-unstable.follows = "erf/nixpkgs";
    };
  };

  outputs =
    { erf, nixos-lima, ... }:
    let
      templateWith =
        modules:
        (erf.lib.box { self.outPath = ../templates/box; }).nixosConfigurations.box.extendModules { inherit modules; };
    in
    {
      # For the Lima box, dev/lima-host.nix.
      lib.box = erf.lib.boxOn {
        imports = [
          nixos-lima.nixosModules.lima
          ./lima.nix
        ];
        system.extraDependencies = [ nixos-lima.outPath ];
      };

      # The template as a box, to see whether it evaluates.
      nixosConfigurations.example = templateWith [
        {
          nixpkgs.hostPlatform = "x86_64-linux";
          erf.admin.authorizedKeys = [ "ssh-ed25519 AAAA example" ];
        }
      ];

      # The image that dev/lab-vm.sh starts test boxes from.
      nixosConfigurations.testvm = erf.inputs.nixpkgs.lib.nixosSystem {
        modules = [
          erf.nixosModules.default
          erf.nixosModules.machine
          ./test-vm.nix
          { erf.stateFile = ../templates/box/state.json; }
        ];
      };
    };
}
