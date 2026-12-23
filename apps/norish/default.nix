{
  meta = {
    name = "Norish";
    description = "Recipes and meal planning";
    icon = ./icon.svg;
    port = 3000;
  };
  driver = "realm";
  network = {
    # Recipes come from any website.
    internet = true;
    ports = [ 3001 ];
  };
  secrets = {
    MASTER_KEY = "base64";
    POSTGRES_PASSWORD = "hex";
    OBSCURA_CDP_TOKEN = "hex";
    MCP_TOKEN = "hex";
    NORISH_API_KEY = "hex";
  };
  limits.memory = "2G";
  startTimeout = 600;
}
