{
  meta = {
    name = "Skoop";
    description = "Movies and shows";
    icon = ./icon.svg;
    port = 5700;
  };
  compose = ./compose.nix;
  backup.media = {
    name = "Movies and shows";
    # Big, and can be downloaded again.
    policy = "optional";
  };
  # A private repository; the secret is a read-only access token for it.
  login = {
    registry = "docker.io";
    username = "elsmr";
    secret = "skoop";
  };
  module =
    {
      config,
      lib,
      pkgs,
      ...
    }:
    {
      # Intel VAAPI. Unverified: no x86 hardware yet, and podman fails to start it without /dev/dri.
      virtualisation.oci-containers.containers.skoop.extraOptions =
        lib.optionals pkgs.stdenv.hostPlatform.isx86_64
          [
            "--device=/dev/dri"
            "--group-add=${toString config.users.groups.render.gid}"
          ];
    };
}
