# What compose.yml can't say: the image comes from the skoop flake input, not a registry.
{
  config,
  lib,
  pkgs,
  erf,
  ...
}:
let
  stream = erf.inputs.skoop.packages.${pkgs.stdenv.hostPlatform.system}.imageStream;
in
{
  virtualisation.oci-containers.containers.skoop = {
    image = lib.mkForce "${stream.imageName}:${stream.imageTag}";
    imageStream = stream;
    # Intel VAAPI; the image sets LIBVA_DRIVERS_PATH on x86_64 only. Unverified: no x86 hardware yet, and podman fails to start it without /dev/dri.
    extraOptions = lib.optionals pkgs.stdenv.hostPlatform.isx86_64 [
      "--device=/dev/dri"
      "--group-add=${toString config.users.groups.render.gid}"
    ];
  };
}
