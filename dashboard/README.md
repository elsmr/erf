# dashboard

The erf box's landing page: the installed apps with their controls, and the ones that can be added. It talks to `server/api.ts`, which also serves this build and the app icons.

`pnpm dev` runs it against `mock/` (a stand-in `/api/apps` and icons; the controls do nothing). The box builds it with Nix (`default.nix`); after changing dependencies, update `hash` there.
