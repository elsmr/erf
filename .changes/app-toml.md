---
kind: internal
---
An app is described by app.toml, with a format number, instead of app.json. `erf.apps.<id>` in host.nix has the same fields: `meta.name`
is now `name`, and `backup.<folder>.policy` is `folders.<folder>.kind`.
