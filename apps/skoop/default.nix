{
  meta = {
    name = "Skoop";
    description = "Movies and shows";
    icon = ./icon.svg;
    port = 5700;
  };
  compose = ./compose.nix;
  module = ./image.nix;
}
