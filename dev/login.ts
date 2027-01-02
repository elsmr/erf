// `pnpm dev:login`: the box's real server with the dashboard from Vite in front, and stand-ins for apps, to try signing in.
// Only on this Mac, with nothing installed: what else a box does, like installing an app, doesn't work here.
// Takes six ports from $PORT on, 5190 if not set.

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
const FIRST = Number(process.env.PORT ?? 5190);
const [SERVER, FOR_APPS] = [FIRST + 4, FIRST + 5];
const BOX = `http://localhost:${FIRST}`;
const NAME = "Maple";
/** The door only works at an address with HTTPS, so it thinks that this is one. Nobody can have the name. */
const ADDRESS = "maple.test";
const PASSWORD = "correct horse battery";
const [ADMIN, MEMBER] = ["Ann", "Sam"];

const APPS = [
  { id: "immich", name: "Immich", description: "Photos and videos from your phone", port: FIRST + 1, about: "signs people in with the box", more: { signsIn: true, signIn: { callbacks: ["/callback"], signOut: "/told" } } },
  { id: "stirlingpdf", name: "Stirling PDF", description: "Merges, splits, signs and converts PDFs", port: FIRST + 2, about: "the box's sign-in is in front of it", more: { hasDoor: true } },
  { id: "jackett", name: "Jackett", description: "Searches torrent sites for other apps", port: FIRST + 3, about: "the same, and only an Admin may open it", more: { hasDoor: true, hasAccount: true } },
];
type App = (typeof APPS)[number];

const sha = (text: string) => createHash("sha256").update(text).digest("base64url");
const token = () => randomBytes(32).toString("base64url");

// --- the box ---

const dir = fs.mkdtempSync("/tmp/erf-login.");
const children: Bun.Subprocess[] = [];
process.on("exit", () => {
  for (const child of children) child.kill();
  // It still writes when it stops.
  if (fs.existsSync(`${dir}/pid`)) Bun.spawnSync(["bash", "-c", `. "${repo}/checks/local-box.sh"; dir=${dir}; local_box_functions; stop`]);
  fs.rmSync(dir, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0));

/** With the functions of checks/local-box.sh. */
async function onBox(what: string) {
  const script = `set -euo pipefail; . "$repo/checks/local-box.sh"; local_box_functions
    build() { rm -f "$dir/packages/server/node_modules"; move_paths "$dir" "$dir"; bundle "$dir"; }
    ${what}`;
  const env = { ...process.env, repo, dir, port: String(SERVER), ERF_OWN_ADDRESS: ADDRESS };
  const child = Bun.spawn(["bash", "-c", script], { env, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  return (await child.exited) === 0;
}
// The server itself listens to the whole network, as a box should.
const START = `BUN_OPTIONS="--preload=$dir/here.ts"`;

const secret = token();
const network = { ingress: { from: "lan" }, egress: { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] }, mdns: { query: false, respond: false } };
const iconOf = (id: string) => fs.readdirSync(`${repo}/apps/${id}`).find((name) => name.startsWith("icon."))!;

function writeBox() {
  for (const path of ["etc", "run/erf/requests", "run/erf/sign-in", "run/erf-https", "run/erf-dashboard", "state", "cache", "lib/apply", ...APPS.map(({ id }) => `site/apps/${id}`)]) fs.mkdirSync(`${dir}/${path}`, { recursive: true });
  for (const { id } of APPS) fs.copyFileSync(`${repo}/apps/${id}/${iconOf(id)}`, `${dir}/site/apps/${id}/${iconOf(id)}`);
  const apps = APPS.map(({ id, name, description, port, more }) => [
    id,
    { name, description, port, path: "/", icon: `apps/${id}/${iconOf(id)}`, url: `http://localhost:${port}`, enabled: true, target: "", slice: "", uid: 1, dataDir: "", compose: "", folders: {}, needs: {}, network, standard: network, ...more },
  ]);
  const box = { version: 1, hostName: "maple", names: ["maple", "maple.local", "localhost"], oauth: { address: BOX, port: FOR_APPS, tools: true }, apps: Object.fromEntries(apps) };
  fs.writeFileSync(`${dir}/etc/apps.json`, JSON.stringify(box));
  // As a box does when the app starts, see modules/realms.nix.
  fs.writeFileSync(`${dir}/run/erf/sign-in/immich`, sha(secret));
  fs.writeFileSync(`${dir}/here.ts`, `const { serve } = Bun; Bun.serve = ((options: any) => serve("unix" in options ? options : { ...options, hostname: "127.0.0.1" })) as typeof serve;`);
}

async function addPeople() {
  const at = `http://localhost:${SERVER}`;
  const post = async (path: string, body: object, more: RequestInit & { unix?: string } = {}) => {
    const headers = { origin: at, "x-erf": "1", "content-type": "application/json", ...more.headers };
    const answer = await fetch(`${at}/api/${path}`, { ...more, method: "POST", headers, body: JSON.stringify(body) });
    if (!answer.ok) throw new Error(`${path}: ${await answer.text()}`);
    return { cookie: answer.headers.getSetCookie().map((line) => line.split(";")[0]).join("; "), body: (await answer.json()) as Record<string, string> };
  };
  const join = (code: string, name?: string) => post("codes/use", { code, name, password: PASSWORD, device: "pnpm dev:login" });
  const claim = await post("claim-code", { hours: 1 }, { unix: `${dir}/run/erf-dashboard/admin.sock` });
  const admin = await join(claim.body.code!, ADMIN);
  const asAdmin = { headers: { cookie: admin.cookie, "x-erf-proof": admin.body.proof! } };
  const added = await post("people/add", { name: MEMBER }, asAdmin);
  const member = await join(added.body.code!);
  for (const { cookie } of [admin, member]) await post("sign-out", {}, { headers: { cookie } });
}

/** What root answers on a box, as far as signing in and out needs it. */
const answerAsRoot = (line: string) => (line.startsWith("note ") ? "done" : line.startsWith("account ") ? JSON.stringify({ name: "admin", password: "made-up" }) : "{}");
function listenAsRoot() {
  for (const name of ["erf-run", "erf-address-ask"]) Bun.listen({ unix: `${dir}/run/${name}.sock`, socket: { data: (socket, line) => void socket.end(answerAsRoot(line.toString())) } });
}

/** One after the other: a change can come while the server restarts. */
const changes: { timer?: Timer; last: Promise<unknown> } = { last: Promise.resolve() };
function rebuildLater() {
  clearTimeout(changes.timer);
  changes.timer = setTimeout(() => {
    changes.last = changes.last.then(async () => {
      const isDone = await onBox(`build; ${START} restart`);
      console.log(isDone ? "The server has your change" : "The server goes on without your change");
    });
  }, 100);
}

// --- an app that signs people in with the box ---

type Claims = Record<string, unknown>;
type Visit = { idToken: string; claims: Claims; info: Claims };
const visits = new Map<string, Visit>();
const asked = new Map<string, { verifier: string; nonce: string }>();

const discover = async () => (await (await fetch(`${BOX}/auth/.well-known/openid-configuration`)).json()) as Record<string, string>;

/** What the box signed for this app. */
async function read(jwt: string, { issuer, jwks_uri }: Record<string, string>, client: string): Promise<Claims> {
  const [head = "", body = "", signature = ""] = jwt.split(".");
  const parse = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString()) as Claims;
  const { keys } = (await (await fetch(jwks_uri!)).json()) as { keys: (JsonWebKey & { kid: string })[] };
  const key = keys.find(({ kid }) => kid === parse(head).kid);
  if (!key) throw new Error("the box doesn't have the key of this token");
  const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const isSigned = await crypto.subtle.verify(rsa, await crypto.subtle.importKey("jwk", key, rsa, false, ["verify"]), Buffer.from(signature, "base64url"), Buffer.from(`${head}.${body}`));
  const claims = parse(body);
  if (!isSigned || claims.iss !== issuer || claims.aud !== client || Number(claims.exp) < Date.now() / 1000) throw new Error("the token is not a good one");
  return claims;
}

async function signIn(url: URL, { id }: App) {
  const [state, nonce, verifier] = [token(), token(), token()];
  asked.set(state, { verifier, nonce });
  const query = { response_type: "code", client_id: id, redirect_uri: `${url.origin}/callback`, scope: "openid profile email groups", state, nonce, code_challenge: sha(verifier), code_challenge_method: "S256" };
  const { authorization_endpoint } = await discover();
  return goTo(`${authorization_endpoint}?${new URLSearchParams({ ...query, ...(url.searchParams.has("again") && { prompt: "login" }) })}`);
}

async function callback(url: URL, { id }: App) {
  const state = url.searchParams.get("state") ?? "";
  const mine = asked.get(state);
  asked.delete(state);
  const code = url.searchParams.get("code");
  if (!mine || !code) throw new Error(url.searchParams.get("error") ?? "this app didn’t ask for that");
  const box = await discover();
  const form = { grant_type: "authorization_code", code, redirect_uri: `${url.origin}/callback`, code_verifier: mine.verifier };
  const answer = await fetch(box.token_endpoint!, { method: "POST", headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}` }, body: new URLSearchParams(form) });
  const got = (await answer.json()) as Record<string, string>;
  if (!answer.ok) throw new Error(got.error_description ?? got.error);
  const claims = await read(got.id_token!, box, id);
  if (claims.nonce !== mine.nonce) throw new Error("the token is from another time");
  const info = (await (await fetch(box.userinfo_endpoint!, { headers: { authorization: `Bearer ${got.access_token}` } })).json()) as Claims;
  const visit = token();
  visits.set(visit, { idToken: got.id_token!, claims, info });
  return goTo("/", `${id}-visit=${visit}; Path=/; HttpOnly; SameSite=Lax`);
}

/** The box says that someone signed out there. */
async function hear(request: Request, { id }: App) {
  const told = await read(new URLSearchParams(await request.text()).get("logout_token") ?? "", await discover(), id);
  for (const [visit, { claims }] of visits) if (told.sid ? claims.sid === told.sid : claims.sub === told.sub) visits.delete(visit);
  return new Response();
}

async function answerSignsIn(request: Request, url: URL, app: App) {
  const mine = cookieOf(request, `${app.id}-visit`);
  const visit = visits.get(mine);
  switch (url.pathname) {
    case "/":
      return visit ? pageOf(app, `<p>You are signed in as <b>${safe(visit.info.name)}</b>.</p>
        <nav><a href="/sign-out">Sign out</a><a href="/sign-out?box">Sign out of ${NAME} too</a><a href="/sign-in?again">Ask for my password again</a></nav>
        ${table("In the ID token", visit.claims)}${table("From user info", visit.info)}`) : goTo("/sign-in");
    case "/sign-in":
      return signIn(url, app);
    case "/callback":
      return callback(url, app);
    case "/sign-out":
      visits.delete(mine);
      return goTo(visit && url.searchParams.has("box") ? `${(await discover()).end_session_endpoint}?${new URLSearchParams({ id_token_hint: visit.idToken })}` : "/signed-out");
    case "/signed-out":
      return pageOf(app, `<p>You are signed out.</p><nav><a href="/sign-in">Sign in again</a></nav>`);
    case "/told":
      return hear(request, app);
    default:
      return new Response("Not found", { status: 404 });
  }
}

// --- an app with the box's sign-in in front ---

/** What Caddy does on a box, see modules/address.nix. */
async function answerBehindDoor(request: Request, url: URL, app: App) {
  const isEntering = url.pathname === "/.erf/door";
  // Over http not every browser keeps the real one. And the apps here share a name, so also their cookies.
  const [real, here] = ["__Host-erf-door", `${app.id}-door`];
  const headers = new Headers(request.headers);
  headers.set("host", `${app.id}.${ADDRESS}`);
  headers.set("cookie", `${real}=${cookieOf(request, here)}`);
  headers.set("x-forwarded-method", request.method);
  headers.set("x-forwarded-uri", url.pathname + url.search);
  const answer = await fetch(`http://${app.id}.${ADDRESS}${isEntering ? url.pathname + url.search : "/"}`, { unix: `${dir}/run/erf-https/dashboard.sock`, headers, redirect: "manual" });
  if (answer.ok) return pageOf(app, `<p>${NAME} let you in. It doesn’t tell the app who you are.</p><nav><a href="${BOX}">Back to ${NAME}</a></nav>`);
  const to = answer.headers.get("location")?.replace(`https://${ADDRESS}/`, `${BOX}/`);
  const cookie = answer.headers.get("set-cookie")?.replace(real, here).replace("; Secure", "");
  return to ? goTo(to, cookie) : new Response(null, { status: answer.status });
}

// --- the pages of the apps ---

const goTo = (location: string, cookie?: string) => new Response(null, { status: 302, headers: { location, "cache-control": "no-store", ...(cookie && { "set-cookie": cookie }) } });
const cookieOf = (request: Request, name: string) => new Bun.CookieMap(request.headers.get("cookie") ?? "").get(name) ?? "";
const safe = (value: unknown) => Bun.escapeHTML(typeof value === "string" ? value : JSON.stringify(value));
const table = (title: string, claims: Claims) =>
  `<h2>${title}</h2><dl>${Object.entries(claims).map(([name, value]) => `<dt>${safe(name)}</dt><dd>${safe(value)}${["iat", "exp", "auth_time"].includes(name) ? ` <small>${new Date(Number(value) * 1000).toLocaleTimeString("en-GB")}</small>` : ""}</dd>`).join("")}</dl>`;

const pageOf = ({ id, name }: App, body: string) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${name} (stand-in)</title><style>
:root { color-scheme: light dark; font: 16px/1.5 system-ui; }
body { max-width: 40rem; margin: 0 auto; padding: 3rem 1.25rem; }
header { display: flex; gap: 1rem; align-items: center; margin-bottom: 2rem; }
header img { width: 3.5rem; height: 3.5rem; }
h1, header p { margin: 0; line-height: 1.3; }
h2 { font-size: 1rem; margin: 2.5rem 0 0.5rem; }
header p, dt, small { color: light-dark(#666, #aaa); }
dl { display: grid; grid-template-columns: minmax(6rem, auto) 1fr; gap: 0.4rem 1.25rem; margin: 0; font-size: 0.875rem; }
dd { margin: 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.5rem; }
nav a { padding: 0.5rem 1rem; border: 1px solid light-dark(#ccc, #555); border-radius: 0.5rem; color: inherit; text-decoration: none; }
</style><header><img src="${BOX}/apps/${id}/${iconOf(id)}" alt=""><div><h1>${name}</h1><p>A stand-in: the app itself is not here</p></div></header>${body}</html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

const serveApp = (app: App) =>
  Bun.serve({
    port: app.port,
    hostname: "127.0.0.1",
    development: false,
    fetch: (request) => ("signIn" in app.more ? answerSignsIn : answerBehindDoor)(request, new URL(request.url), app),
    error: (error) => pageOf(app, `<p>That didn’t work: ${safe(error.message)}</p><nav><a href="/sign-in">Try again</a></nav>`),
  });

// --- all of it ---

// Bun would share a port with another of its programs.
const isTaken = (port: number) => Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then((socket) => (socket.end(), true), () => false);
const taken = (await Promise.all([FIRST, ...APPS.map(({ port }) => port), SERVER, FOR_APPS].map(async (port) => ((await isTaken(port)) ? [port] : [])))).flat();
if (taken.length > 0) {
  console.error(`Something else is on port ${taken.join(", ")}. If this runs already, stop it first. Or take other ports: PORT=5290 pnpm dev:login`);
  process.exit(1);
}
APPS.forEach(serveApp);
writeBox();
listenAsRoot();
if (!(await onBox(`build; ${START} start`))) process.exit(1);
await addPeople();
const vite = Bun.spawn(["node_modules/.bin/vite", "--host", "127.0.0.1", "--port", String(FIRST), "--strictPort", "--clearScreen", "false", "--logLevel", "warn"], {
  cwd: `${repo}/packages/dashboard`,
  env: { ...process.env, ERF_SERVER: `http://127.0.0.1:${SERVER}` },
  stdio: ["ignore", "inherit", "inherit"],
});
children.push(vite, Bun.spawn(["tail", "-n", "0", "-F", `${dir}/log`], { stdio: ["ignore", "inherit", "ignore"] }));
void vite.exited.then((code) => process.exit(code ?? 1));
while (!(await fetch(BOX).catch(() => null))) await Bun.sleep(50);
for (const part of ["server", "common", "contract"]) fs.watch(`${repo}/packages/${part}`, (_, name) => void (name?.endsWith(".ts") && rebuildLater()));

console.log(`
  ${BOX}   ${NAME}, only on this Mac

  ${ADMIN}   Admin    ${PASSWORD}
  ${MEMBER}   Member   ${PASSWORD}

${APPS.map(({ name, about }) => `  ${name.padEnd(14)} ${about}`).join("\n")}
`);
