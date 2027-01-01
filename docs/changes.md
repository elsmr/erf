# Changes that last

The box is yours, and you can change anything on it. NixOS makes it from the last commit in `/etc/nixos`, a git repo. It does that again at
an update, when an app is installed, removed or changed, and now and then by itself, for new versions in the catalog. So what is in there
stays. What NixOS makes and you change elsewhere doesn't.

| You change | It lasts |
|---|---|
| Anything in the dashboard, or with `erf` on the box | Always |
| `host.nix`, and commit it | Always |
| `host.nix`, without a commit | Until NixOS makes the box again. Your change stays in the file, and a message says that it isn't saved |
| A file in `/etc` that NixOS makes, or a service you stop by hand | Until NixOS makes the box again, or it restarts |
| Your own files in `/home` or `/root` | Always, but they are not in the backups |

`state.json` is the dashboard's: change apps there, or with `erf`.
Passwords don't go in `/etc/nixos`: everyone on the box can read what is built from it.

## From your computer

Whenever you can reach the box. Change `boxes/home/host.nix` in your fleet, then:

```sh
erf boxes deploy home                   # --target <address> if its name doesn't work
```

If the box doesn't work with it, or can't be reached any more, it goes back by itself within 10 minutes.

## On the box

As root: `sudo -i` over SSH, or Alt+F2 at its keyboard. Nothing undoes this for you, so try it first.

```sh
cd /etc/nixos
nano host.nix
nixos-rebuild test --flake .#box        # try it, until the next restart
git commit -am "why"                    # save it
nixos-rebuild switch --flake .#box      # use it from now on
```

A new file needs `git add <file>` before you try it, or Nix doesn't see it. Afterwards, `erf boxes pull home` brings it to your fleet;
`erf boxes deploy` refuses while something isn't committed.

To go back:

```sh
git stash                               # before you saved it; git stash pop brings it back
git log --oneline host.nix              # after that: find the commit
git revert --no-edit <commit>
nixos-rebuild switch --flake .#box      # in both cases
```

What you can set is in the [options of NixOS](https://search.nixos.org/options).
