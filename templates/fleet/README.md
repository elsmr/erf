# Fleet

One directory per box in `boxes/`, managed with the `erf` CLI. `known_hosts` holds the boxes' public host keys.
`state.json` belongs to the box: change apps there and run `erf pull <box>`.

No secrets in here; `hooks/pre-commit` refuses the obvious ones. They live in `~/.config/erf/secrets/<name>`.
