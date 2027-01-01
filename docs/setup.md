# Setting up a box

You need Nix, Bun, git, a clone of this repo and an SSH key in `~/.ssh/erf_admin`. `erf` below is `bun packages/cli/erf.ts` in
that clone.

With Tab, `erf` finishes what you type. Put the line of your shell where it reads its settings:

```sh
complete -c erf -f -a '(erf complete -- (commandline -cp))'                                            # fish
_erf() { COMPREPLY=($(erf complete -- "${COMP_LINE:0:COMP_POINT}")); }; complete -F _erf erf             # bash
autoload -U compinit && compinit; _erf() { compadd -- ${(f)"$(erf complete -- "$BUFFER")"}; }; compdef _erf erf   # zsh
```

## 1. The box's settings

```sh
export ERF_FLEET=~/fleet     # a git repo with the settings of all your boxes; the first box makes it
erf boxes add home
```

This makes `boxes/home/host.nix`. For a box in another home, `erf boxes add parents --name home`: `parents` to you, `home.local` there.

What else can go in there: [your boxes in git](../templates/fleet/README.md).

## 2. The USB stick

One stick installs every box. It has nothing of a box on it, only your public SSH key, so keep it: it is also how you
[read the disk of a box that doesn't start](debugging.md#it-doesnt-start).

It is built on a Linux machine with Nix, which lets your key in as root:

```sh
export ERF_LAB=root@<its address>
ssh-keyscan -t ed25519 <its address> >> $ERF_FLEET/known_hosts     # once; check that it is that machine's key
erf installer build                                                            # for ARM: --system aarch64-linux
```

It prints where the file is and how to write it to a stick.

## 3. Install

Start the computer from the stick, with a network cable in. Its screen shows an address and a key.

```sh
erf boxes install home --target erf-installer.local --version <version>
```

`<version>` is the newest of the [releases](https://github.com/elsmr/erf/releases). Without it you get what is on master, and
the dashboard doesn't offer updates.

This **erases the computer**. It asks first, and shows the disk and the key: compare that with the screen. For a box that
will be on Wi-Fi, add `--wifi <network>`.

It takes 10 to 20 minutes and goes on without your computer. The machine then turns itself off: take the stick out, and
turn it on. The box gets the time zone of your computer; for a home elsewhere, change it in the dashboard, or set
`time.timeZone` in `host.nix`. `erf boxes install` also prints a sticker with the password of the box's own Wi-Fi, for when it is
on no network.

To get back in later you need your key `~/.ssh/erf_admin` and the fleet repo, with `known_hosts` in it: back up the key, and
push the repo. Passwords for backups are in `~/.config/erf/secrets`.

## 4. The first visit

Open `http://home.local` and type the code that is on the box's screen. `erf boxes check home` shows it too. Whoever types it
becomes the first Admin.

## 5. Before you take it somewhere else

- Turn on Tailscale, in the dashboard under Remote access. SSH works over it, so you can get in from your own home.
- Add their Wi-Fi if you know it: `erf wifi add <network> --box home`, which asks for the password, or
  takes it from a file: `… < ~/.config/erf/secrets/wifi-<network>`. Otherwise the box opens a Wi-Fi of its own there, and someone
  picks the network on a phone, or types `erf wifi add <network>` [at the box](debugging.md#a-shell).
- Restart it once, and run `erf boxes check home`.
- Take the sticker with you.
