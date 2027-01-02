# For the checks: images from the test box itself, so that dozens of downloads don't need the internet. An app's Docker
# may only reach the internet, so this takes a rule of its own.
{ pkgs, ... }:
let
  allow = "${pkgs.nftables}/bin/nft insert rule inet erf internet ip daddr 127.0.0.1 tcp dport { 5998, 5999 } accept";
in
{
  # Five minutes after its start a new box takes the list of apps that is published, as its apps.lock has none of them, also when
  # nothing in there is newer. That restarts the dashboard halfway through a check. packages/checks/updates starts the look itself.
  systemd.timers.erf-updates.enable = false;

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
