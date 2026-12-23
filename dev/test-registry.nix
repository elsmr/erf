# For the checks: images from the test box itself, so that dozens of downloads don't need the internet. An app's Docker
# may only reach the internet, so this takes a rule of its own.
{ pkgs, ... }:
let
  allow = "${pkgs.nftables}/bin/nft insert rule inet erf internet ip daddr 127.0.0.1 tcp dport { 5998, 5999 } accept";
in
{
  services.dockerRegistry = {
    enable = true;
    listenAddress = "127.0.0.1";
    port = 5999;
  };
  systemd.services.erf-egress.serviceConfig = {
    ExecStartPost = allow;
    ExecReloadPost = allow;
  };
}
