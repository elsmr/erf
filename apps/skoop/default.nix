{
  meta = {
    name = "Skoop";
    description = "Movies and shows";
    icon = ./icon.svg;
    port = 5700;
  };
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
  # mDNS: the TV app finding Skoop, Skoop finding Chromecasts.
  hostNetwork = true;
  egress = {
    # Torrents.
    internet.mode = "open";
    # Casting.
    lan.mode = "all";
    apps = [ "jackett" ];
  };
  # Intel VAAPI.
  devices = [ "/dev/dri" ];
  limits.memory = "50%";
}
