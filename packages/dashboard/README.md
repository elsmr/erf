# dashboard

The erf box's landing page: the installed apps with their controls, the ones that can be added, and the devices that may do this. It talks to `packages/server/api.ts`, which also serves this build and the app icons.

`pnpm dev` runs it against `mock/api.ts`, a made-up box. `/?mock=attention` shows another situation; the names are in `SCENARIOS` there. In `slow` each answer takes a while: nothing on a page may move because of that, which `checks/238-steady.ts` looks at. `old` answers like `packages/server/api.ts` does today, without the optional fields of `packages/contract/request.ts`. `KEEP=1 checks/16-sign-in.sh` serves the last `pnpm build` with a real API, for signing in; with `PLAYWRIGHT=<node_modules>` instead of `KEEP` it clicks through that in three browsers. The box builds it with Nix (`default.nix`); after changing dependencies, update `hash` in `../deps.nix`.

`pnpm dev:login`, from the main folder, runs it against the real server, on this Mac only: two people to sign in as, and stand-ins for apps that sign them in with the box. See `dev/login.ts`.

`src/theme.css` holds the look: colours, fonts, sizes and corners, in light and dark. What was chosen under Name and look comes on top as `/theme.css`, made by `packages/contract/look.ts`. `packages/contract/strings.ts` holds the words, `src/lib/motion.ts` the two springs with which things move. For a few words on hover there is `Tooltip`, never a `title` attribute, which `pnpm lint` refuses. It isn't there by touch, so nothing may be only in it.
