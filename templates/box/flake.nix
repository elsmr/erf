{
  inputs = {
    erf.url = "github:elsmr/erf";
    nixpkgs.follows = "erf/nixpkgs";
  };

  outputs =
    { erf, nixpkgs, ... }:
    {
      nixosConfigurations.box = nixpkgs.lib.nixosSystem {
        specialArgs = { inherit erf; };
        modules = [
          erf.nixosModules.default
          ./host.nix
          { erf.stateFile = ./state.json; }
        ];
      };
    };
}
