{
  meta = {
    name = "Norish";
    description = "Recipes and meal planning";
    icon = ./icon.svg;
    port = 3000;
  };
  # Recipes come from any website.
  egress.internet.mode = "open";
  secrets = {
    MASTER_KEY = "base64";
    POSTGRES_PASSWORD = "hex";
    OBSCURA_CDP_TOKEN = "hex";
  };
  limits.memory = "2G";
  startTimeout = 600;
}
