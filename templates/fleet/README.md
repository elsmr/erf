# Fleet

One directory per box in `boxes/`, managed with the `erf` CLI. `known_hosts` holds the boxes' public host keys: push
after an install, or losing this computer means losing them. `state.json` belongs to the box: change apps there and run
`erf pull <box>`.

No secrets in here; `hooks/pre-commit` refuses the obvious ones. After cloning, turn it on with
`git config core.hooksPath hooks`. Secrets live in `~/.config/erf/secrets/<name>`. To replace one on a box:

    ssh -i ~/.ssh/erf_admin -o UserKnownHostsFile=known_hosts admin@<box>.local \
      'sudo sh -c "umask 077; cat > /var/lib/erf/secrets/<name>"' < ~/.config/erf/secrets/<name>
