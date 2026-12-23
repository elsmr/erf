# dashboard

The erf box's landing page: the installed apps with their controls, the ones that can be added, and the devices that may do this. It talks to `server/api.ts`, which also serves this build and the app icons.

`pnpm dev` runs it against `mock/` (stand-ins for the API and icons; the controls do nothing; `state` in `mock/api/session` can also be `signed-out`, with `isNew`). `KEEP=1 checks/16-sign-in.sh` serves the last `pnpm build` with a real API, for signing in; with `PLAYWRIGHT=<its node_modules>` it first clicks through that in Chromium, WebKit and Firefox. The box builds it with Nix (`default.nix`); after changing dependencies, update `hash` there.
