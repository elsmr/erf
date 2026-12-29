# Change notes

Every change to `packages/` (but not `packages/cli/`), `modules/`, `lib/`, `apps/`, `pnpm-lock.yaml`, `flake.nix` or
`flake.lock` brings one file here, `<a-few-words>.md`. The next release collects them, shows them on the dashboard as they are, and deletes them.

```md
---
kind: fixes
---
{box} finds its backup disk again after a restart.
```

- `kind`: `security`, `features`, `fixes`, or `internal` when people won't notice; nobody gets to see that one.
- `restart: true` if the box has to restart for it. A new kernel or first boot stage is noticed without it.
- 1–3 sentences for people who use a box, not for developers. `{box}` is its name; never "erf".

`features` makes the next version 0.5.0 after 0.4.2, anything else 0.4.3.

# Releasing

Actions → Release → Run workflow, on master:

- **release**: what is on master becomes a new version, for boxes that follow *beta*. The version may stay empty.
- **promote** `0.4.2`: boxes that follow *stable* get it.
- **withdraw** `0.4.2`: no box gets it any more; boxes that have it keep it. Until another version is promoted, the channel offers nothing.

A release is first tried on test boxes, which takes about an hour; when a check fails, nothing is published. A promote or
withdraw does not wait for that. If one fails to push because the other was just published, run its failed job again.

It then waits for approval: the summary says what it is going to publish. With *dry run*, or on another branch, it makes and
signs everything and publishes nothing; no box accepts what it signed.
