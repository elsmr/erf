# Checks

Each script runs from the Mac against a test box and prints `PASS`. They overwrite the box's `/etc/nixos`: test boxes only.

`ERF_TARGET` picks the box; the worktree that the script is in is what gets tested.

| `ERF_TARGET` | Box |
|---|---|
| `lima:<vm>` | Lima VM on the Mac, ARM |
| `lab:<name>` | disposable x86 VM on lab |
| `ssh:<user@host>` | any x86 test box with sudo; refused if its `/etc/nixos` is not from `checks/01` |

```sh
dev/lab-vm.sh create mybranch     # the first one for a disk layout builds an image
ERF_TARGET=lab:mybranch checks/10-api.sh
dev/lab-vm.sh list
dev/lab-vm.sh destroy mybranch
```

One box runs one check at a time. lab takes three VMs (2 CPUs and 3 GiB each; 4 and 4 for one that starts the installer) and refuses when it has less than
4 GiB left.
With `ERF_LAB=localhost` a Linux machine with KVM and Nix does what lab does.
Console: `journalctl -u erf-test-<name>` on lab. After a restart of lab, destroy and create them again.
Images stay for the next VM; delete the links `/var/lib/erf-test/.base-*` on lab to let garbage collection have them.

## Stories

What someone does with a box, from start to end, on one that `checks/01` just was on. They leave their apps behind.

In `packages/checks/stories`, with `bun test`, as all of `packages/checks`; so will be what is still in shell, one by one:

- `first-day`: the first visit, sign in, install an app and use it, stop and start it, restart the box. In a browser, so on GitHub. When it fails, the run has a trace of each page: `npx playwright show-trace`.
- `update-good`: a new version, and one with only another dashboard, during which the app runs on.
- `update-bad`: one that breaks an app after it changed its data, and one during which the power goes off.
- `backup`: choose a place, back up, get something back, and all of it on a box without its data.
- `apart`: an app reaches no other app, not the box and not the home; another what it may, until that is taken away.
- `machine`: an app that is a virtual machine: install it, open it from another device, close the internet for it, restart the box. With a small system of its own instead of Home Assistant's, so nothing here says that Home Assistant itself starts.

Two are too long for each pull request, so they run before a release and by hand:

- `folders`: backups of shared folders: which are saved, one that was deleted, a power cut during a restore, and apps that wait for one that is gone or on a new box. 8 minutes; after a change to backups or shared folders.
- `from-published`: a box with the newest published version gets one that can't start and then the new one, keeps everything both times, gets an address, and comes back on an empty box. 11 minutes; after a change to updates.

```sh
ERF_TARGET=lab:mybranch bun test --bail ./packages/checks/stories/backup.test.ts     # after checks/01-skeleton.sh
```

## Apps

In `packages/checks/apps`, each on a box that `checks/01` just was on: what the box does with a change to an app. 3 to 9 minutes
each, so before a release, and by hand after a change to `erf-apply` or to how apps start:

- `install`: one app from its install to its removal, with restarts and without internet; and what the dashboard may ask.
- `downloads`: a registry that is busy, drops the connection, wants a sign-in or doesn't have the image, and images that are gone from
  the box.
- `broken`: apps that don't work, one that breaks the dashboard, and an undo that fails itself.
- `cuts`: `erf-apply` is killed, and the power goes off at eleven moments of a change.
- `parts`: one part of an app stops working while its page answers.
- `no-page`: an app without a page, also in a backup.
- `shell`: `erf apps shell` in a part with a shell, one without and one that crashes, and when the connection breaks off.
- `by-hand`: what someone changes in `/etc/nixos` with a shell: every command of `docs/changes.md` for on the box, when it lasts, and what the
  box says about it.
- `variables`: what people give an app in its environment, that a secret one is nowhere else, and that they stay. In a browser too, so on GitHub.
- `push`: your own code with `erf apps push`: new, changed, one that spoils its data and crashes, and a restart. It needs Docker and the
  VM on the same machine, so on GitHub.

## Backups

In `packages/checks/backups`, each on a new VM that `checks/01` has been on, with an SFTP server, an S3 server and a disk on the box
itself. 5 to 8 minutes each, so before a release, and by hand after a change to that part:

- `settings`: what is saved, the recovery code in the dashboard, and which folders go along.
- `places`: adding, changing and removing one, and that the box signs in nowhere else with what it keeps.
- `restore`: the data of apps, with their passwords; and a backup that is killed.
- `cuts`: the power goes off during a backup and a restore.
- `failing`: places that are away or empty, old backups, and a new recovery code at the command line.
- `new-box`: the machine is replaced.

## Drives

In `packages/checks/drives`, by hand after a change to `modules/drives.nix` and before a release. The box's own kernel plays the
drive (`usb.ts`), so that it can be pulled out without a word:

- `plugged`: backups on a drive with exFAT, NTFS and ext4, which comes back after it was pulled out while the box wrote on it. 3 minutes.
- `apps`: files that were on such a drive, for apps to use: added, given, pulled out while an app writes, ejected, a start without it,
  and removed, with every file as it was. And a drive with the backups is not ejected while one is made. 12 minutes.

## Realms

In `packages/checks/realms`: what keeps apps apart, tried with throwaway apps, each on a new VM that `checks/01` has been on. Before a
release, and by hand after a change to that part:

- `rights`: files, programs, passwords and disks of others, and how much memory, processes and disk an app gets.
- `network`: what an app reaches by address and by name, what it was granted, and that this ends when it is taken away.
- `who`: who gets to the ports of an app, tried from home, from away and from other apps.
- `home-dns`: the box as DNS server of the home: without internet, with Unbound killed or hanging, for nobody elsewhere, and with a
  router that asks the box in turn.
- `home-dns-app`: a real AdGuard Home that answers in its place: which device asks, a crash, and an app that tries to take over. 13 minutes.
- `updates`: a version whose app can't be downloaded, wants too much or doesn't get healthy, and one whose rules don't load.
- `cuts`: the power goes off while an app is downloaded, or a part of it is removed.
- `starts`: the same while an app starts, at each moment of it.

## Updates

In `packages/checks/updates`, each on a box that `checks/01` just was on, with versions that are made on the box itself. 3 to 14
minutes each, so before a release, and by hand after a change to that part. `cuts` and `restart` take the longest, with all
moments of a power cut:

- `versions`: good ones, files that are refused, and versions that break the dashboard or an app.
- `list`: how the box finds them, with `erf updates` and through the dashboard, from a stand-in for GitHub (`github.mts`).
- `data`: apps that change their data, which an undone update puts back.
- `apps`: new apps and newer versions from the signed list of apps, for apps that nobody installed, from the same stand-in.
- `app`: one app that people have goes to a newer version, with its data, and back when that doesn't work; with power cuts. Also
  someone's own code.
- `apps-back`: which versions of apps a box has once it goes back to an older erf by itself, or gets its settings from a backup.
- `cuts`: the power goes off during an update.
- `restart`: another kernel, for which the box restarts by itself.
- `starts`: versions that the box can't start with, so that it goes back by itself.
- `starts-data`: the same, and a kernel that breaks an app, with the data of apps.
- `menu`: the start menu, with the system from before the last update.

`list`, `menu`, `starts`, `starts-data` and `apps-back` not on a Lima box.

## Still in shell

- `209-sign-in.sh`: Immich with the accounts of the box, for two people, until one is removed; and an Immich from before. 10 minutes; after a change to signing in to apps. `209-sign-in.sh forgejo`, or another app with `[signIn]`: a Member and an Admin in that one, also after the box got another address.
- `103-https.sh`: an address with HTTPS, from a wrong key to removing it, with a Cloudflare, DNS server and Let's Encrypt on the box itself; signing in with a passkey, in Chrome; and an app that is open to everyone, on GitHub also through Cloudflare. After a change to `address.ts`, `address.nix` or passkeys.
- `215-door.sh <app>`: an app with one account behind the box's sign-in, and with its own again. 5 minutes; after a change to how that app starts.

`150-delete-data.sh` starts from the same box: an app that is removed, with all that it left behind; with two power cuts.

## On GitHub

`.github/workflows/boxes.yml` runs them in the same VM on GitHub's machine: the stories for each pull request that changes
more than texts; all of `packages/checks` and the scripts that are still in shell before a release, side by side, on its own
file (`ERF_FILE`) and with the power cut at fewer moments (`ERF_SHORT`); `182` for each app that a pull request changes, ten at most; and by
hand whatever you ask for. `all` is these and `182`: hours of work, so not without a reason. A new script goes into one of the
lists there, or the pull request is red: one that nothing runs is broken before anyone knows. What failed is on the
run's page, and the logs are public. Only who may push can start one by hand, and a newer run of the same check on that branch cancels
the older:

```sh
gh workflow run boxes.yml --ref mybranch -f check=10-api
gh workflow run boxes.yml --ref mybranch -f check=backups/restore       # backups: all of them, as with the other folders
gh workflow run boxes.yml --ref mybranch -f check="182-catalog immich"   # without an app: all of them
```

The VM starts from an image in GitHub's cache (`.github/actions/box`), in a minute. Master makes a new one when `flake.lock` or
something else in it changes, and each night when the code did: `checks/01` then has less to build in each job. GitHub drops it after a week in which nobody used it; then each pull request makes its own, which
takes 5 minutes more the first time, until someone makes one for all:
`gh workflow run boxes.yml --ref master -f check=01-skeleton`.

`13` runs there without skoop.

## Which one, for which change

What a mistake would cost decides, not how much there is to run. A pull request runs the stories, 4 minutes, unless it only changes apps of the catalog: then those.

| Change | Besides the pull request |
|---|---|
| Texts, pages, an app in the catalog that others can undo | nothing |
| An API, a setting, an app that is new in the catalog | the one check of that part, once, at most 5 minutes |
| How every app runs | `182-catalog` for `immich`, `freshrss` and `jellyfin`: many parts, a small one, and one with shared folders |
| Data, updates, what keeps apps apart, who may do what | the same, and one person who tries to break it: half an hour, once |

All moments of a power cut only after a change to how `erf-apply`, a backup or the start does that. A mistake that costs no data and
nobody's access can be found by using it.


## Good to know

- A VM on lab can reach what listens on lab's own loopback, its dashboard included: only run code you trust.
- A power cut loses what the box had not written out, not what the machine under it still had in memory.
- `checks/14` takes the box off its network for minutes; it runs on by itself.
- `checks/01` formats the data disk of a Lima box that is not btrfs yet.
- `checks/13` also installs skoop, when it has the private fleet repo (`ERF_FLEET`) and `~/.config/erf/secrets/skoop`.
- `24-restore.test.mts` needs no box, and runs for each pull request. On a Mac it needs GNU's cp and du: `brew install coreutils`.
- `checks/19` brings its own Headscale and cuts the box's power. Not on a Lima box.
- `checks/13` makes its own VM on lab, from the installer, and destroys it. It ignores `ERF_TARGET`.
- `checks/37-compose.ts` takes Compose files through `packages/box/compose.ts`: no box, a second. With `ERF_SAMPLES` also those of 20 apps
  as their makers published them, which are not in this repo.
- `checks/238-steady.ts` opens Home, Usage and an app's pages on a made-up box that is slow, and fails when something moves while they load. No box, a
  minute, in Chrome; `CHANNEL=chromium` takes the browser of Playwright instead. `"#/usage"` behind it: only that page.
- `checks/13-box-first.sh` tries pull and deploy between two git repos on the Mac: no box, takes seconds. Run it after every change to them.
