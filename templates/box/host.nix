{
  networking.hostName = "erf";
  # Required: without a key nobody can log in.
  erf.admin.authorizedKeys = [ ];
  # `erf boxes install` fills this in.
  erf.disk.device = "/dev/disk/by-id/CHANGE-ME";

  system.stateVersion = "26.11";
}
