# The catalog

Each app is a folder with two files that we keep up ourselves, and an icon. One that is a virtual machine has only `app.toml`. Nothing in them may depend on another file
here. The app's id is the folder's name: only a–z and 0–9, and it never changes.

## Adding one

1. **`compose.yml`**: start from the maker's own file, at the version you add. On top, where that file and the release notes are.
   - Every image with its exact version and `@sha256:` digest, the one of the list with all architectures:
     `docker buildx imagetools inspect <image>:<version>`.
   - Data in folders next to it (`./library:/data`), no named volumes, none inside another.
   - Passwords as `${NAME}`, with the name under `[secrets]` in `app.toml` and there what to make: `${password:32}` (letters
     and digits), `${hex:32}` or `${base64:32}` (random bytes). Boxes that have one keep it, whatever it says later. No
     `.env`, no `container_name`.
   - What only people know, such as a key: also `${NAME}`, with a question under
     `[inputs]`. A new version of an app can't have a new one that is `required` and has no `default`: boxes that have the app
     don't have it. `kind = "secret"` only works in `environment`.
   - A health check for each part that people need, if its image has none.
   - The maker's update check and usage reports off, if there is a setting.
2. **`app.toml`**, the manifest: the fields are in `manifest-4.schema.json`, which most editors show as you type.
   - `version`: the maker's, then our own number from 1, as in `4.0.1-1`.
   - `uid`: 30000 + the port, or any other from 31000 to 49999 that no app has. It never changes, also when the port does.
   - `[ports.<name>]` for every port of `compose.yml`. The one with `type = "web"`, which `web` has by itself, is the page
     that Open uses. `type = "api"` is for programs, over http; without a type it is anything else, such as a game. People get
     the address of those to copy, under the `name` you give it, so for them.
     `type = "dns"` is for an app that answers lookups, such as one that blocks ads: `compose.yml` publishes that port over both
     `udp` and `tcp`, not as 53. People can let it answer for the home; until then nobody gets there. It asks the server that Docker gives it.
   - An app can do without a page. The box then goes by the health checks in `compose.yml`, so give it one.
   - `[ingress]` with `from = "apps"` for one without a sign-in that only other apps have to use: devices at home can't then.
     `ingress.ports.<name>` for a single port that differs. People can change both, and still say which app may use it.
   - `[links]` to the maker: `website` and `docs` are for people, `source`, `releases` and `compose` for whoever updates the app.
   - Every folder of `compose.yml` with a name and a kind. `data` if it can't be had again: people's own photos too, however
     big. `media` for what can be downloaded again, `cache` for what the app makes again by itself.
   - Other apps open its page at `http://<id>`, and any port at `<id>:<port>`, so it has to take that name. A part of an app
     with the id of another one hides that one.
   - Hints for who lets other apps use a folder: `share = "useful"` (films) or `"risky"` (a database), and `writes = false`
     when the app only reads it. People decide.
   - `many = true`, with `manifestVersion = 3`, for a folder with libraries in it: people can put any number of shared folders
     beside them, also from a drive, each under a name. `compose.yml` mounts the folder itself, or one around it. Only for an app
     that takes a folder that is missing for one that is away, and not for one that is empty.
   - `user` when the app changes who it runs as after the start, as images with `PUID` do: that number.
   - `[signIn]` when the app takes OpenID Connect and accepts a provider on http. compose.yml turns it on
     with `${SIGN_IN_ID:+true}`: what is in `environment` with a `SIGN_IN_` variable is left out where it is off. An app that
     keeps it in its database gets it from a `command` in one of its parts, as in Forgejo.
     For an app without a sign-in, or that takes a name in a header: `door`, with `header` and `open`.
   - `[public]` when it shares links or gets called by other services: the paths for that, which can be open to everyone.
     `signIn`: everywhere it takes a password, also at a second address of the same page. Then all of it can be opened; not for
     an app that takes one anywhere (as Subsonic does), over a websocket, or lets strangers make an account.
   - `[account]` for any other app with accounts, so that nobody makes one by hand: the box makes the first and shows its name
     and password. With settings if the app can, `${ACCOUNT_NAME}` and the password from `[secrets]` in compose.yml; or with a
     `command` in one of its parts, that does what its first page does. Both leave an account that is there as it is. The
     command ends with signing in: someone at home can have been faster, and then the install has to fail.
   - `[needs]`: `memory` and `disk` as people will see them, such as `"2G"`: round, and rather too much than too little.
   - `[needs.https]` with a `reason` when nothing of it works at an http address: a box without an address refuses it, and Open
     goes to https. When only a part needs it, say that in `description` instead.
   - `egress` as small as it can be, with a `reason` that people understand. `devices`, `hostNetwork` and folders take one too.
   - `[mdns]`, with `manifestVersion = 4`, for an app with `hostNetwork` or a virtual machine: `query` when it looks for devices at
     home, such as Chromecasts. `respond` only when devices have to find it by itself: with that it picks a name that ends in
     .local, as any device does. Not even `lan.mode = "all"` lets it do either without this.
3. **`icon.svg`** or `icon.png`, from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0) or
   [selfh.st/icons](https://github.com/selfhst/icons).
4. `<app>_fill` and `<app>_has`, and with `[account]` `<app>_changes`, in `checks/182-catalog.sh`: what puts something in it, and finds it again.
5. A note in `.changes/`.

## A virtual machine

For a whole system that can't be a container, such as Home Assistant OS. `manifestVersion = 2` and `runtime = "vm"`, with
`[vm]` instead of a `compose.yml`: processors, memory, how large its disk can become, and the image of its first disk. That
is only for the install; after that the system updates itself, so a new version of the app is only about new installs and `[vm]`.

- It has its own address at home, so the box needs a cable. What it reaches is up to `[egress]` and `[mdns]`, as for any app.
- What it can't have is refused: secrets, inputs, an account, folders, devices. People choose what is plugged into the box and
  goes into it, on the app's page.
- `[ports]` are also on the box, as for other apps, but only `tcp`. `inside` is for when the machine has it on another port.
- Whoever visits it through the box has the same address, that no home has: what a system only allows at home works at the
  machine's own address.
- An own app can't be one yet.
- It has to have a page: that is how the box sees that it works.
- It can't be only for other apps: devices at home get to its own address.

## What to check

```sh
dev/lab-vm.sh create myapp
ERF_TARGET=lab:myapp checks/182-catalog.sh myapp   # installs it, restarts, backs up, restores
ERF_TARGET=lab:myapp checks/08d-app-glue.sh        # ports and users that two apps share
```

Then use it for a moment and see what it reached and what it was refused, on the box:
`curl -s --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps/<app>/destinations`. Right after a download,
Docker's own connections to its registry are among the refused ones.

## A new version

Read the release notes from the version we have to the new one, and compare the maker's Compose file between the two. A new
major version of a database gets a change of its own: it often can't read the old data. Change the image's version, its
digest and `version` in `app.toml` together; any other change to the app's files raises the number after the dash.

## Publishing

Each version of an app is published once and never changes. After a merge to master `.github/workflows/apps.yml` adds what is
new to a signed list, `apps.json` on the branch `releases`: number, commit, the SHA-256 of each file, and `narHash`, by which Nix
knows what GitHub gives as the archive of that commit. **Merging is the approval.** Boxes will read the list from 0.4.0 on.

A pull request is red when an app that it changes can't be published like that: a published number with other files, a tag that
isn't exact (`latest`, `9`) or has another digest now, another `uid`, a secret that is gone (also one that people entered), a new
input that is `required` and has no `default`, a file that no app has. A registry that doesn't answer gives a warning; without its
answer the version isn't published. When GitHub doesn't give that archive, nothing is. Running the workflow again is
enough for both.

- An app waits until a release of erf has the schema of its `manifestVersion`. After that release: Actions → Apps → Run workflow.
- **Withdraw** a version: Actions → Apps → Run workflow, with `immich 4.0.1-2`. No box gets it any more; boxes that have it keep
  it. The next number has the fix.

## Another field in app.toml

`manifestVersion` says which fields there are. Once a release has a `manifest-*.schema.json`, that file stays as it is: a new or
stricter field, or something else that `compose.yml` may do, is a new version, with a schema of its own. Boxes read all versions
from 1 on. One that is too old for an app says so, and leaves the rest alone.
