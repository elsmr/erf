{
  meta = {
    name = "Jackett";
    description = "Searches torrent sites for Skoop.";
    icon = ./icon.png;
    port = 9117;
  };
  # Torrent sites, whichever people pick.
  egress.internet.mode = "open";
}
