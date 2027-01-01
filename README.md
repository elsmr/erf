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
bun packages/cli/erf.ts boxes add home
bun packages/cli/erf.ts installer build   # needs a Linux machine with Nix: ERF_LAB=root@<its address>
# Start the computer from the USB stick, then:
bun packages/cli/erf.ts boxes install home --target erf-installer.local --version 0.2.0
```

Then open `http://home.local`. The screen of the box shows a code: with that you choose your username and password.

`bun packages/cli/erf.ts` shows all you can do from your computer, also what the box does itself, over SSH: `… wifi`, `… backup`. With
more boxes, `--box home` says which.

New versions are in the dashboard, under Settings, Updates, and in [Releases](https://github.com/elsmr/erf/releases).

## Run your own code

In the folder of a project with a `Dockerfile`, with Docker running on your computer:

```sh
erf apps push                 # or bun <the clone of this repo>/packages/cli/erf.ts apps push
```

That builds it on your computer, sends it to the box over SSH and prints its address: no registry, no account. After a change, do
the same again; when the new one doesn't start, the box goes back to the one before, with its data.

```dockerfile
FROM python:3-alpine
COPY hello.py /
VOLUME /data
EXPOSE 8080
CMD ["python", "/hello.py"]
```

- `EXPOSE` is the port of its page. `VOLUME` is a folder that stays: whatever it writes elsewhere is gone after the next push.
- The name of the folder is the name of the app: another folder with the same name takes its place, and gets its data.
- It can't reach the internet or other devices until you allow that, on its page in the dashboard. Or its `app.toml` asks for it:
  then the command says what it gets, and you have to agree first.
- For more, such as a password, a database or a second port, put an [`app.toml`](templates/fleet/README.md#own-apps), a `compose.yml` with `build: .`,
  or both next to the `Dockerfile`. Only those go along, and what the `Dockerfile` copies: with `COPY . .` that is everything, so
  keep out `.env` and `.git` with a `.dockerignore`.
- `app.toml` and `compose.yml` end up in git, on the box and in your fleet: a password goes under `[secrets]` or `[inputs]`, never in there.
- Backups have its data, not the app itself: on a new box, push it again.

## More

- [Setting up a box, step by step](docs/setup.md)
- [Changes that last](docs/changes.md)
- [When something is wrong with a box](docs/debugging.md)
- [Your boxes in git, own apps and backups](templates/fleet/README.md)
- [Adding an app to the catalog](apps/README.md)
- [Packages](packages/README.md)
- [Checks](checks/README.md)
