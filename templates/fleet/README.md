# Fleet

One directory per box in `boxes/`, managed with the `erf` CLI: copies, as each box has its own repo in `/etc/nixos`, which
also changes when someone uses its dashboard. `erf boxes pull <box>` brings those changes here. `erf boxes deploy <box>` does that
first, then puts yours on the box; when both changed the same lines, it stops and lets you choose. `state.json` and
`flake.lock` are always the box's: change apps on its dashboard, and give it another erf with
`erf boxes deploy <box> --version <version>`.

A box can have another name at home than here: `erf boxes add parents --name home` makes `boxes/parents`, for a box that is `home.local`
there. Here, in `known_hosts` and in `~/.config/erf/secrets` it is `parents`, so other homes can have a `home` as well.

`known_hosts` holds the boxes' public host keys: push after an install, or losing this computer means losing them.

No secrets in here; `hooks/pre-commit` refuses the obvious ones. After cloning, turn it on with
`git config core.hooksPath hooks`. Secrets live in `~/.config/erf/secrets/<name>`. To replace one on a box:

    ssh -i ~/.ssh/erf_admin -o UserKnownHostsFile=known_hosts -o HostKeyAlias=<box>.local admin@<name at home>.local \
      'sudo sh -c "umask 077; cat > /var/lib/erf/secrets/<name>"' < ~/.config/erf/secrets/<name>

On the box, the names of its backups' secrets begin with its name at home: `home-backup-offsite` there is `parents-backup-offsite` here.

In `host.nix`, `erf.admin`, `erf.apps.<id>`, `erf.backup`, `erf.disk` and `erf.extraNames` keep working in later versions, or say
what to change. Everything else of NixOS can go in there too, at your own risk.

## Own apps

An app that is not in erf's catalog is a folder `boxes/<box>/apps/<id>/` with a `compose.yml` and an `app.toml`, like those in
erf's `apps/`:

```toml
#:schema https://raw.githubusercontent.com/elsmr/erf/master/apps/manifest-1.schema.json
manifestVersion = 1
# The maker's version, then your own number for it.
version = "1.4.0-1"
# Its user on the box: any from 50000 to 59999 that no other app has. It has to stay the same.
uid = 50001
name = "Photos"

[ports.web]
port = 3000

[folders.library]
kind = "media"
name = "Photos and videos"
```

The first line lets an editor help with the fields (VS Code: the extension Even Better TOML). Folders that are not in there count
as `data`. With the id of an app from the catalog it takes the place of that one.

`compose.yml` can be the maker's own file as it is. What is only another way to write something, the box rewrites. For the rest
there is `app.toml`:

- `settings.NAME = "value"` for a `${NAME}` in it, and for the `.env` that it reads. Passwords go under `secrets`, never here.
- `mounts."/path/to/media" = "media"` for an example path: the app's own folder that takes its place.
- `leaveOut = ["docker.sock"]` for what no app gets. Without this the app is refused, and the message says what to write.

The app's page says what is left out and what is different, under Technical details. A file or folder next to `compose.yml` can
be mounted, and the app can only read it.

An image without a digest stays the one that was downloaded first: the box writes it down in `images.json` in the app's folder.
To get the newest one of the same tag, empty its line there (`"postgres:18": ""`) and deploy.

## Backups

In the box's `host.nix`, one directory or bucket per box:

    erf.backup.places.offsite.repository = "sftp://u123-sub1@u123.your-storagebox.de:23/backups";

They can be set up in the dashboard too; those are in the box's `state.json`, and win. The sign-in is the
secret `<box>-backup-offsite`: a password, a private SSH key made for this (`ssh-keygen -t ed25519 -N '' -f <file>`, the
public half goes to the storage provider), or `<key id>:<secret key>` for `s3:https://<host>/<bucket>`. `erf boxes install`
puts it on the box. After the first backup, `erf backup code --box <box>` shows the recovery sheet to print and keeps a
copy of the recovery code in `~/.config/erf/secrets`. Without that code and the box, the backups cannot be opened.

Have the provider keep what gets deleted: the box can delete its own backups, so whoever breaks into it can too. For a
Storage Box, turn on automatic snapshots. For B2, use a key without `deleteFiles` and let the bucket drop hidden files
after 30 days.

`erf backup replace-code --box <box>` replaces the recovery code, but does not encrypt the backups anew: someone who opened
them with the old one may have kept the key inside, and can read them as long as they can sign in to the place. If that
is a worry, change that sign-in as well, or start over in an empty directory.

A broken machine: `erf boxes install <box>` on the new one, `erf boxes restore <box>`, then `erf backup restore <app> --box <box>` for each app.
