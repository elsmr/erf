# Checks

Each script runs from the Mac against a test box and prints `PASS`. They overwrite the box's `/etc/nixos`: test boxes only.

`ERF_TARGET` picks the box; the worktree that the script is in is what gets tested.

| `ERF_TARGET` | Box |
|---|---|
| `lima:<vm>` (default `lima:erf`) | Lima VM on the Mac, ARM |
| `lab:<name>` | disposable x86 VM on lab |
| `ssh:<user@host>` | any x86 test box with sudo; refused if its `/etc/nixos` is not from `checks/01` |

```sh
dev/lab-vm.sh create mybranch     # the first one for a disk layout builds an image
ERF_TARGET=lab:mybranch checks/08-apps.sh
dev/lab-vm.sh list
dev/lab-vm.sh destroy mybranch
```

One box runs one check at a time. lab takes three VMs (2 CPUs, 3 GiB each) and refuses when it has less than 4 GiB left.
Console: `journalctl -u erf-test-<name>` on lab. After a restart of lab, destroy and create them again.
Images stay for the next VM; delete the links `/var/lib/erf-test/.base-*` on lab to let garbage collection have them.

- A VM on lab can reach what listens on lab's own loopback, its dashboard included: only run code you trust.
- A power cut loses what the box had not written out, not what the machine under it still had in memory.
- `checks/14` takes the box off its network for minutes; it runs on by itself.
- `checks/01` formats the data disk of a Lima box that is not btrfs yet.
- `checks/08b`, `11` and `13` need skoop, so the private fleet repo, which has the app (`ERF_FLEET`), and its token: for `08b` and
  `11` in the box's `/var/lib/erf/secrets/skoop`.
- `checks/24` begins with `24-restore.test.mts` on the Mac, which needs GNU's cp and du: `brew install coreutils`.
- `checks/19` changes the box's clock, cuts its power and hands it over; it brings its own Headscale. Not on a Lima box.
  How many days of help there can be is in `19-help-days.ts`, on the Mac.
- `checks/13` starts its own machine on the Mac and ignores `ERF_TARGET`.
- `checks/13-box-first.sh` tries pull and deploy between two git repos on the Mac: no box, takes seconds. Run it after every change to them.
