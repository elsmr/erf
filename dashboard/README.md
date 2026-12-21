# dashboard

The erf box's landing page: one card per enabled app, read from the `apps.json` that `modules/erf.nix` generates and serves next to this build.

`pnpm dev` runs it against `mock/` (a stand-in apps.json and icons). The box builds it with Nix (`default.nix`); after changing dependencies, update `hash` there.
