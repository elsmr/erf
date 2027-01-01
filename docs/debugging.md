# When something is wrong with a box

- [It can't be reached](#it-cant-be-reached)
- [A shell](#a-shell)
- [Logs](#logs)
- [Changes that last](#changes-that-last)
- [A USB disk that doesn't work](#a-usb-disk-that-doesnt-work)
- [It doesn't start](#it-doesnt-start)

`erf` on your own computer is `bun packages/cli/erf.ts`. What the box's own `erf` does, you can do from there as well: `erf wifi`.
With more than one box in your fleet, say which: `erf wifi --box home`, or set `ERF_BOX`. `erf` alone shows all of it.

## It can't be reached

Look at its screen first. It shows what the box knows itself:

| On the screen | What to do |
|---|---|
| `http://home.local` and an address | The box is on a network. If the name doesn't work, use the address. If that doesn't either, your device is on another network, such as the guest Wi-Fi |
| "This network gives home no address" | The cable is in, but no router answers. Try another port or cable, or restart the router |
| "connect it with a phone" | It is on no network. Follow the steps there, or plug in a cable. With a cable in, no router answers: a box with Wi-Fi shows this after 3 minutes |
| "Another device … is already called home" | The box now has another name, which the screen shows. Rename one of them |
| "Not working: …" | A part that failed: [read its log](#logs) |

No screen? These work without one:

- **By address:** `erf boxes check home --target <address>`, or `erf wifi --box home --target <address>`. The router's list of devices has it.
- **A cable from your computer straight into the box.** They give themselves addresses, and `home.local` and SSH work.
- **Its own Wi-Fi:** after 3 minutes on no network, a box with Wi-Fi opens `home-setup`. The password is on its sticker.
- **Tailscale,** if that was on.

With a keyboard, `erf wifi add <name>` in [a shell](#a-shell) puts it on a Wi-Fi network, also while `home-setup` is open.
`erf wifi` shows the networks it knows. The keyboard is QWERTY until you type `loadkeys be-latin1`, for a Belgian one.

## A shell

**At the box:** Alt+F2 on its keyboard opens a shell as root, also without a network. Alt+F1 goes back. A serial
console has the same. There is no password: whoever can put a keyboard in the box can do everything with it.

**Over SSH,** from the fleet repo:

```sh
ssh -i ~/.ssh/erf_admin -o UserKnownHostsFile=known_hosts -o HostKeyAlias=home.local admin@<name or address>
```

`HostKeyAlias` has the box's name in the fleet. Get root with `sudo -i`.

**In an app:** `erf apps shell immich --box home`, or one command: `erf apps shell immich --box home -- ls /data`. That also works for an app that keeps
crashing. For a virtual machine, such as Home Assistant, it is the console.

## Logs

As root:

```sh
systemctl --failed
journalctl -b -p warning                                           # what went wrong since the start
journalctl -b -u dhcpcd -u wpa_supplicant -u erf-wifi              # network
journalctl -b -u avahi-daemon                                      # home.local
journalctl -u erf-home-dns -u erf-home-dns-watch                    # Names at home: DNS for the home
journalctl -u erf-dashboard                                        # the dashboard
journalctl -u erf-apply                                            # changes to apps, and updates
journalctl -u erf-app-<app>                                        # starting and stopping an app
journalctl --namespace=erf-apps CONTAINER_NAME=<container>         # what an app says itself; also on its page
```

`-b -1` instead of `-b` is the start before this one. For the network: `ip -br address`, `ip route`, `ping 1.1.1.1`.

## Changes that last

A box is built from the git repo in its `/etc/nixos`. What NixOS makes from it, such as most of `/etc`,
it makes again at the next change, without what you changed there.

**From your computer,** whenever you can reach the box: change `boxes/home/host.nix`, then

```sh
erf boxes deploy home                         # --target <address> if its name doesn't work
```

If the box doesn't work with it, or can't be reached any more, it goes back by itself within 10 minutes.

**On the box,** when you can't. Nothing undoes this for you, so try it first:

```sh
cd /etc/nixos
nano host.nix
nixos-rebuild test --flake .#box        # until the next restart
git commit -am "why"
nixos-rebuild switch --flake .#box      # for good
```

Commit it: the next change in the dashboard is built from the last commit, and would take yours away. `erf boxes deploy` also
refuses while there is something uncommitted. Afterwards, `erf boxes pull home` brings it to your fleet.

`state.json` is the dashboard's. Change apps there.

## A USB disk that doesn't work

`journalctl -k -b | grep -iE 'usb|uas|sd[a-z]'`, just after you plugged it in:

| In the log | What to try |
|---|---|
| Nothing, or "USB disconnect" while it is still in | Another cable or port, or a hub with its own power: a disk can need more than a port gives |
| "reset high-speed USB device", again and again | The same. It is on a USB 2 link, where a box has power saving off already |
| "reset SuperSpeed … USB device", again and again | The same. Then `usbcore.quirks` with `k`: no power saving on its USB 3 link |
| "uas_eh_abort_handler" | `usb-storage.quirks` with `u`: the older way to talk to a disk, slower |

These settings are for one kind of disk, by the `idVendor` and `idProduct` in that log. Try one until the next restart,
then unplug the disk and plug it in again. This replaces what `host.nix` has in that setting, so write those disks too:

```sh
echo 0bc2:2312:k > /sys/module/usbcore/parameters/quirks
echo 0bc2:2312:u > /sys/module/usb_storage/parameters/quirks
```

If it helps, [make it last](#changes-that-last) in `host.nix`, and restart the box. More disks go in the same setting, with commas:

```nix
boot.kernelParams = [ "usbcore.quirks=0bc2:2312:k,0bc2:ab24:k" ];
```

For USB 2, `power/usb2_hardware_lpm` in `/sys` can say "enabled" while the box has it off;
`/sys/module/xhci_hcd/parameters/quirks` is right: 536870912.

## It doesn't start

- **After an update:** wait. After three failed starts the box takes the version before it.
- **Choose an older one yourself:** hold the space bar while it starts.
- **Read its disk:** start it from the [USB stick](setup.md#2-the-usb-stick), with a cable in. Don't run `erf boxes install`: that
  erases the disk.

  ```sh
  # Its key is new at each start: compare it with the one on its screen.
  ssh -i ~/.ssh/erf_admin -o UserKnownHostsFile=/dev/null root@erf-installer.local
  mount -o ro /dev/disk/by-label/nixos /mnt
  journalctl -D /mnt/var/log/journal -p warning -n 200
  ```

- **Start over:** `erf boxes install home`, then `erf boxes restore home`, and `erf backup restore <app> --box home` for each app.
