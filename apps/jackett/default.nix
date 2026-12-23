{
  meta = {
    name = "Jackett";
    description = "Searches torrent sites for Skoop.";
    icon = ./icon.png;
    port = 9117;
  };
  driver = "realm";
  # Torrent sites, whichever the family picks.
  network.internet = true;
}
