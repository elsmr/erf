{
  meta = {
    name = "Skoop";
    description = "Movies and shows";
    icon = ./icon.svg;
    port = 5700;
  };
  driver = "realm";
  # A private repository; the secret is a read-only access token for it.
  login = {
    registry = "docker.io";
    username = "elsmr";
    secret = "skoop";
  };
  network = {
    # mDNS: the TV app finding Skoop, Skoop finding Chromecasts.
    host = true;
    lan = true;
    # Torrents.
    internet = true;
    apps = [ "jackett" ];
  };
  # Intel VAAPI.
  devices = [ "/dev/dri" ];
  limits.memory = "50%";
}
