# Packages

| | What | May use |
|---|---|---|
| `contract` | What the dashboard and the box say to each other, and what both show. No files, no network. | nothing |
| `common` | What more than one of the parts below needs. | `contract` |
| `box` | What root runs. | `contract`, `common` |
| `server` | The dashboard's API, as the user `erf`. It asks root over a socket. | `contract`, `common`, npm |
| `dashboard` | The pages. | `contract`, npm |
| `cli` | The commands for whoever looks after boxes. | `contract`, `common` |
| `checks` | The tests, see checks/README.md. Nobody uses it. | `contract`, `common`, `box`, `server` |

GitHub refuses anything else (`turbo boundaries`, with the tags in each `turbo.json`), and any file outside of the package. Only
`server` and `dashboard` may have something from npm: root runs its programs as they are here, and whoever uses `cli` installs
nothing. The last two are built, by Nix or for a release; where all of them are, only `lib/packages.nix` knows.

- Another package by name: `@erf/common/lib.ts`. TypeScript and Bun find it through `paths` in `tsconfig.json`, Vite through
  what pnpm links.
- A new package: a line in the table, a `package.json`, a `turbo.json` with its tag, a `tsconfig.json`, and what it may use in
  the `turbo.json` of the repo.
- After a change to `pnpm-lock.yaml`: `hash` in `deps.nix`.

```sh
pnpm install                 # for types, `dashboard` and the checks of `server`
turbo run check lint         # or in one package: pnpm check
```
