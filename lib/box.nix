# Puts a box together from what erf publishes and what is in the box's own repo. How, is part of erf's version: nobody
# has to change it on a box. `machine` is the module for its hardware, `inputs` are those of the box's flake.
{ nixpkgs, platform }:
machine: inputs:
let
  inherit (nixpkgs) lib;
  box = inputs.self.outPath;
  facter = box + "/facter.json";
in
{
  nixosConfigurations.box = lib.nixosSystem {
    modules = [
      platform
      machine
      (box + "/host.nix")
      {
        erf.stateFile = box + "/state.json";
        erf.ownApps = box + "/apps";
        erf.appsLock = box + "/apps.lock";
        # What is in the machine: drivers, firmware, its architecture. `erf boxes install` makes it.
        hardware.facter.reportPath = lib.mkIf (builtins.pathExists facter) facter;
      }
    ];
  };
}
