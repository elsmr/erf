{
  meta = {
    name = "Skoop";
    description = "Movies and shows";
    icon = ./icon.svg;
    port = 5700;
  };
  compose = ./compose.nix;
  module =
    {
      config,
      lib,
      pkgs,
      ...
    }:
    {
      # Intel VAAPI; the image sets LIBVA_DRIVERS_PATH on x86_64 only. Unverified: no x86 hardware yet, and podman fails to start it without /dev/dri.
      virtualisation.oci-containers.containers.skoop.extraOptions =
        lib.optionals pkgs.stdenv.hostPlatform.isx86_64
          [
            "--device=/dev/dri"
            "--group-add=${toString config.users.groups.render.gid}"
          ];
    };
}
