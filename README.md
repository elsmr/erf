# erf

An app hypervisor for your home servers. Each app runs on its own, with its own Docker and data, and reaches only what you
allow. You manage it from a dashboard, or as code in a git repo.

- **Apps** from the catalog, or your own from a Compose file.
- **Undo:** a change or an update that doesn't work is undone, together with what it did to the data of your apps.
- **Access** per app: only at home, on your own devices anywhere, or open to everyone. HTTPS with your own domain.
- **One account** for the box and many of its apps.
- **Backups,** encrypted, of apps and shared folders.

## Install

You need a computer to install it on, which is **erased**, and a USB stick. On your own computer: Nix, Bun, git, a clone
of this repo and an SSH key in `~/.ssh/erf_admin`.

```sh
export ERF_FLEET=~/fleet     # the settings of your boxes: a git repo, made by the next command
bun packages/cli/erf.ts new home
bun packages/cli/erf.ts iso           # needs a Linux machine with Nix: ERF_LAB=root@<its address>
# Start the computer from the USB stick, then:
bun packages/cli/erf.ts install home --target erf-installer.local --version 0.2.0
```

Then open `http://home.local`. The screen of the box shows a code: with that you choose your username and password.

New versions are in the dashboard, under Settings, Updates, and in [Releases](https://github.com/elsmr/erf/releases).

## More

- [Setting up a box, step by step](docs/setup.md)
- [When something is wrong with a box](docs/debugging.md)
- [Your boxes in git, own apps and backups](templates/fleet/README.md)
- [Adding an app to the catalog](apps/README.md)
- [Packages](packages/README.md)
- [Checks](checks/README.md)
