// An app that signs people in with the box, over plain http, and what someone could try with it. 33-oauth.sh starts the
// server; `dir` is its directory. Each step is one line on what holds. Not .ts: CI runs those by themselves.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";

const dir = process.env.dir!;
const BOX = "http://localhost:8033";
const ISSUER = `${BOX}/auth`;
const PASSWORD = "correct horse battery";
const DAY = 86_400;

const isTrue = (condition: unknown, what: string) => {
  if (!condition) throw new Error(what);
};
const same = (got: unknown, want: unknown, what: string) =>
  isTrue(Bun.deepEquals(got, want), `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`);
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("base64url");
const sql = <T = Record<string, unknown>>(query: string, ...values: (string | number | null)[]) => {
  const db = new Database(`${dir}/state/people.sqlite`);
  db.run("pragma busy_timeout = 5000");
  try {
    return db.query<T, (string | number | null)[]>(query).all(...values);
  } finally {
    db.close();
  }
};
/** `erf` on the box. */
const erf = (...args: string[]) => {
  const done = Bun.spawnSync(["bun", "--no-install", `${dir}/packages/box/erf.ts`, ...args]);
  return { code: done.exitCode, out: done.stdout.toString().trim(), error: done.stderr.toString().trim() };
};
const restart = async () => {
  const done = Bun.spawnSync(["bash", "-c", '. "$checks/local-box.sh"; local_box_functions; restart'], { env: { ...process.env } });
  isTrue(done.exitCode === 0, `restart: ${done.stderr}`);
};
const root = async (path: string, body: unknown = {}) =>
  (await fetch(`http://localhost/api/${path}`, { unix: `${dir}/run/erf-dashboard/admin.sock`, method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;

/** With cookies by path, as browsers do, and without following redirects. */
class Browser {
  cookies = new Map<string, { path: string; value: string }>();
  proof = "";
  async send(url: string, init: { method?: string; form?: Record<string, string>; json?: unknown; headers?: Record<string, string> } = {}) {
    // Back at an app: its address says what it got.
    if (/^https?:/.test(url) && new URL(url).origin !== BOX) return new Response(null, { status: 302, headers: { location: url } });
    const { pathname } = new URL(url, BOX);
    const cookie = [...this.cookies].filter(([, { path }]) => pathname.startsWith(path)).map(([key, { value }]) => `${key.split(" ")[0]}=${value}`).join("; ");
    const answer = await fetch(new URL(url, BOX), {
      method: init.method ?? (init.form || init.json ? "POST" : "GET"),
      redirect: "manual",
      headers: {
        ...(cookie && { cookie }),
        ...(init.json ? { "content-type": "application/json", "x-erf": "1", "x-erf-proof": this.proof, origin: BOX } : { accept: "text/html", "sec-fetch-mode": "navigate", ...(init.form && { origin: BOX }) }),
        ...init.headers,
      },
      body: init.json ? JSON.stringify(init.json) : init.form ? new URLSearchParams(init.form) : undefined,
    });
    for (const line of answer.headers.getSetCookie()) {
      const [, name, value, path] = line.match(/^([^=]+)=([^;]*).*?; Path=([^;]+)/i)!;
      if (/Max-Age=0/i.test(line)) this.cookies.delete(`${name} ${path}`);
      else this.cookies.set(`${name} ${path}`, { path: path!, value: value! });
      seenCookies.push(line);
    }
    return answer;
  }
  async api(path: string, json?: unknown) {
    const answer = await this.send(`/api/${path}`, json === undefined ? {} : { json });
    const body = (await answer.json()) as Record<string, any>;
    if (body.proof) this.proof = body.proof;
    return { status: answer.status, body };
  }
  signIn = (name: string, password = PASSWORD) => this.api("sign-in", { name, password, device: "Phone" });
  /** What the dashboard's page does when the box sends someone there for an app. */
  async page(location: string, signIn?: string): Promise<{ status: number; body: Record<string, any> }> {
    const query = new URL(location, BOX).search.slice(1);
    if (signIn) same((await this.signIn(signIn)).status, 200, `signing in as ${signIn}`);
    return this.api("continue", { query });
  }
}
const seenCookies: string[] = [];

// --- the app ---

const APP = "http://photos.local:9033";
const CALLBACK = `${APP}/callback`;
const SECRET = "the secret of photos";
const VERIFIER = "v".repeat(64);
const heard: { token: string }[] = [];
const app = Bun.serve({
  port: 9033,
  hostname: "127.0.0.1",
  async fetch(request) {
    heard.push({ token: new URLSearchParams(await request.text()).get("logout_token") ?? "" });
    return new Response("");
  },
});
function addApp(id: string, more: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: crypto.randomUUID(), clientId: id, clientSecret: sha(SECRET), name: id, redirectUris: [CALLBACK], postLogoutRedirectUris: [`${APP}/bye`],
    tokenEndpointAuthMethod: "client_secret_basic", applicationType: "web", grantTypes: ["authorization_code", "refresh_token"], responseTypes: ["code"],
    requirePKCE: 1, skipConsent: 1, enableEndSession: 1, backchannelLogoutUri: "http://127.0.0.1:9033/signed-out", createdAt: new Date().toISOString(), ...more,
  };
  const values = Object.values(row).map((value) => (typeof value === "object" && value !== null ? JSON.stringify(value) : (value as string | number | null)));
  sql(`insert into oauthClient (${Object.keys(row).join(", ")}) values (${values.map(() => "?").join(", ")})`, ...values);
}
const authorize = (more: Record<string, string | null> = {}) => {
  const asked = { response_type: "code", client_id: "photos", redirect_uri: CALLBACK, scope: "openid profile email groups", state: "a state", nonce: "a nonce", code_challenge: sha(VERIFIER), code_challenge_method: "S256", ...more };
  return `/auth/oauth2/authorize?${new URLSearchParams(Object.entries(asked).filter((pair): pair is [string, string] => pair[1] !== null))}`;
};
const basic = (id = "photos", secret = SECRET) => ({ authorization: `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}` });
const token = async (form: Record<string, string>, headers: Record<string, string> = basic()) => {
  const answer = await fetch(`${ISSUER}/oauth2/token`, { method: "POST", headers, body: new URLSearchParams(form) });
  return { status: answer.status, ...((await answer.json()) as Record<string, any>) } as Record<string, any>;
};
const exchange = (code: string | null, more = {}, headers = basic()) => token({ grant_type: "authorization_code", code: code ?? "", redirect_uri: CALLBACK, code_verifier: VERIFIER, ...more }, headers);
const refresh = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token });
const userInfo = async (access: string) => {
  const answer = await fetch(`${ISSUER}/oauth2/userinfo`, { headers: { authorization: `Bearer ${access}` } });
  return { status: answer.status, body: (await answer.json()) as Record<string, any> };
};
const paramsOf = (answer: Response) => new URL(answer.headers.get("location") ?? "", BOX).searchParams;
/** For someone who is signed in. */
async function code(browser: Browser, more: Record<string, string | null> = {}) {
  const answer = await browser.send(authorize(more));
  const got = paramsOf(answer).get("code");
  isTrue(got, `no code: ${answer.status} ${answer.headers.get("location")}`);
  return got;
}
const offline = { scope: "openid offline_access" };
const get = async (path: string) => {
  const answer = await fetch(new URL(path, BOX));
  return { status: answer.status, body: (await answer.json().catch(() => ({}))) as Record<string, any> };
};
const keys = async () => createLocalJWKSet((await get("/auth/jwks")).body as any);
const until = async (condition: () => boolean, what: string) => {
  for (let i = 0; i < 40 && !condition(); i++) await Bun.sleep(50);
  isTrue(condition(), what);
};

// --- steps ---

const steps: [string, () => Promise<void>][] = [];
const step = (what: string, run: () => Promise<void>) => void steps.push([what, run]);
const ann = new Browser(), sam = new Browser();
const id: Record<string, string> = {};

step("the first Admin and a Member", async () => {
  const { code } = await root("claim-code", { hours: 1 });
  same((await ann.api("codes/use", { code, password: PASSWORD, device: "Laptop", name: "Ann" })).status, 200, "claiming");
  const added = await ann.api("people/add", { name: "Sam" });
  same((await sam.api("codes/use", { code: added.body.code, password: PASSWORD, device: "Phone" })).status, 200, "the invite");
  id.ann = (await ann.api("session")).body.me.id;
  id.sam = added.body.id;
  addApp("photos");
  addApp("docs", { backchannelLogoutUri: null });
});

step("it says where everything is, wherever the standards look", async () => {
  const { status, body } = await get("/auth/.well-known/openid-configuration");
  same(status, 200, "discovery");
  same(body.issuer, ISSUER, "issuer");
  same([body.response_types_supported, body.code_challenge_methods_supported, body.grant_types_supported], [["code"], ["S256"], ["authorization_code", "refresh_token"]], "only the safe ways");
  same(body.id_token_signing_alg_values_supported, ["RS256"], "signatures");
  same([body.introspection_endpoint, body.registration_endpoint, body.client_id_metadata_document_supported], [undefined, `${ISSUER}/oauth2/register`, true], "introspection is closed, registering is open");
  for (const path of ["/.well-known/openid-configuration/auth", "/.well-known/oauth-authorization-server/auth", "/auth/.well-known/oauth-authorization-server"]) {
    same((await get(path)).body.token_endpoint, `${ISSUER}/oauth2/token`, path);
  }
  for (const [name, url] of Object.entries(body)) {
    if (name.endsWith("_endpoint") || name === "jwks_uri") isTrue((await fetch(url as string, { redirect: "manual" })).status !== 404, `${name} is announced but closed`);
  }
});

step("an app learns who someone is, no more than it asked", async () => {
  const answer = await ann.send(authorize());
  same([paramsOf(answer).get("state"), paramsOf(answer).get("iss")], ["a state", ISSUER], "state and iss");
  const got = await exchange(paramsOf(answer).get("code"));
  same([got.status, got.token_type, got.expires_in, got.refresh_token], [200, "Bearer", 300, undefined], "tokens");
  same(decodeProtectedHeader(got.id_token).alg, "RS256", "alg");
  const { payload } = await jwtVerify(got.id_token, await keys(), { issuer: ISSUER, audience: "photos" });
  same([payload.sub, payload.nonce, payload.preferred_username, payload.groups], [id.ann, "a nonce", "ann", ["admin"]], "id token");
  const info = await userInfo(got.access_token);
  same([info.body.sub, info.body.name, info.body.groups, info.body.email_verified], [id.ann, "Ann", ["admin"], true], "userinfo");
  isTrue(/@people\.invalid$/.test(info.body.email), "an address that can't exist");
  const less = await exchange(await code(ann, { scope: "openid" }));
  same(Object.keys((await userInfo(less.access_token)).body), ["sub"], "only openid");
  same((await jwtVerify(less.id_token, await keys())).payload.groups, undefined, "groups nobody asked for");
  same((await exchange(await code(ann, { scope: null }))).scope, "openid", "without a scope");
  same((await exchange(await code(sam))).status, 200, "a Member");
});

step("the wrong app, callback, code or secret gets nothing", async () => {
  const error = async (more: Record<string, string | null>) => {
    const answer = await ann.send(authorize(more));
    // The implicit flow has its answers after a #.
    const all = `${answer.headers.get("location")}`.replace("#", "&");
    isTrue(!/[?&](code|access_token|id_token)=/.test(all), `got something: ${all}`);
    return new URLSearchParams(all.slice(all.search(/[?&]/) + 1)).get("error");
  };
  isTrue(await error({ redirect_uri: `${CALLBACK}/more` }), "a longer callback");
  isTrue(await error({ redirect_uri: "http://evil.local/callback" }), "a callback elsewhere");
  isTrue(new URL((await ann.send(authorize({ redirect_uri: "http://evil.local/callback" }))).headers.get("location")!, BOX).host === new URL(BOX).host, "sent to a callback elsewhere");
  same(await error({ code_challenge: null, code_challenge_method: null }), "invalid_request", "without PKCE");
  same(await error({ code_challenge: VERIFIER, code_challenge_method: "plain" }), "invalid_request", "plain PKCE");
  same(await error({ response_type: "token" }), "unsupported_response_type", "the implicit flow");
  same(await error({ response_type: "code id_token" }), "unsupported_response_type", "a hybrid flow");
  same(await error({ scope: "openid people.manage" }), "invalid_scope", "a scope nobody has");
  same((await exchange(await code(ann), { code_verifier: "w".repeat(64) })).status >= 400, true, "another verifier");
  same((await exchange(await code(ann), {}, basic("photos", "wrong"))).status, 401, "a wrong secret");
  same((await exchange(await code(ann), {}, basic("docs"))).status >= 400, true, "the code of another app");
  same((await token({ grant_type: "password", username: "Ann", password: PASSWORD })).error, "unsupported_grant_type", "a password");
  same((await token({ grant_type: "client_credentials" })).error, "unsupported_grant_type", "an app by itself");
  const used = await code(ann);
  const first = await exchange(used);
  same((await exchange(used)).error, "invalid_grant", "a code twice");
  same((await userInfo(first.access_token)).status, 401, "what the first one got");
});

step("who isn't signed in does that first, and gets back to the app", async () => {
  const stranger = new Browser();
  const answer = await stranger.send(authorize());
  isTrue(answer.headers.get("location")!.startsWith("/?"), `sent to ${answer.headers.get("location")}`);
  same((await stranger.page(answer.headers.get("location")!)).status, 401, "going on without signing in");
  same(paramsOf(await stranger.send(authorize({ prompt: "none" }))).get("error"), "login_required", "without asking");
  const back = await stranger.page(answer.headers.get("location")!, "Ann");
  same(back.status, 200, "back to the app");
  same(paramsOf(await stranger.send(back.body.to)).get("state"), "a state", "with a code");
  isTrue(paramsOf(await stranger.send(authorize({ client_id: "docs" }))).get("code"), "the next app, without a password");
});

step("an app can have the password asked again, without signing out the others", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  const before = await exchange(await code(mine, offline));
  const old = (await jwtVerify(before.id_token, await keys())).payload;
  for (let i = 0; i < 3; i++) {
    await mine.signIn("Ann");
    const page = (await mine.send(authorize({ prompt: "login" }))).headers.get("location")!;
    same((await mine.page(page)).body.code, "password-needed", "signed in just before it asked");
  }
  await Bun.sleep(1100);
  for (const more of [{ prompt: "login" }, { max_age: "0" }]) {
    const answer = await mine.send(authorize({ client_id: "docs", ...more }));
    const page = answer.headers.get("location")!;
    isTrue(page.startsWith("/?"), `not asked for ${JSON.stringify(more)}`);
    same((await mine.page(page)).body.code, "password-needed", "going on without it");
    const back = await mine.page(page, "Ann");
    const got = await exchange(paramsOf(await mine.send(back.body.to)).get("code"), {}, basic("docs"));
    const now = (await jwtVerify(got.id_token, await keys())).payload;
    isTrue((now.auth_time as number) > (old.auth_time as number), "auth_time");
    same(now.sid, old.sid, "the same session");
    await Bun.sleep(1100);
  }
  same((await refresh(before.refresh_token)).status, 200, "photos goes on");
  isTrue(paramsOf(await mine.send(authorize({ max_age: "1000" }))).get("code"), "recent enough");
});

step("refresh tokens change each time; an old one ends them all", async () => {
  const one = await exchange(await code(ann, offline));
  const two = await refresh(one.refresh_token);
  isTrue(two.status === 200 && two.refresh_token !== one.refresh_token, "not a new one");
  same((await refresh(one.refresh_token)).error, "invalid_grant", "the old one");
  same((await refresh(two.refresh_token)).error, "invalid_grant", "the newest after that");
  const other = await exchange(await code(ann, offline));
  same((await token({ grant_type: "refresh_token", refresh_token: other.refresh_token }, basic("docs"))).status >= 400, true, "by another app");
  const revoked = await fetch(`${ISSUER}/oauth2/revoke`, { method: "POST", headers: basic(), body: new URLSearchParams({ token: other.refresh_token }) });
  same([revoked.status, (await refresh(other.refresh_token)).error], [200, "invalid_grant"], "given back");
  const late = await exchange(await code(ann, offline));
  sql("update oauthRefreshToken set authTime = ? where revoked is null", new Date(Date.now() - 181 * DAY * 1000).toISOString());
  await restart();
  same((await refresh(late.refresh_token)).error, "invalid_grant", "after half a year");
});

step("the cookie for apps doesn't open the dashboard, and the other way round", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  const apps = mine.cookies.get("erf-apps /auth/oauth2")!.value, box = mine.cookies.get("erf-device /api")!.value;
  const line = seenCookies.findLast((one) => one.startsWith("erf-apps="))!;
  isTrue(/HttpOnly/.test(line) && /SameSite=Lax/.test(line) && /Path=\/auth/.test(line), line);
  same((await fetch(`${BOX}/api/apps`, { headers: { cookie: `erf-device=${apps}` } })).status, 401, "the apps' cookie at the dashboard");
  const asked = async (cookie: string) => paramsOf(await fetch(new URL(authorize(), BOX), { redirect: "manual", headers: { cookie } })).get("code");
  isTrue(await asked(`erf-apps=${apps}`), "control: the apps' cookie");
  same(await asked(`erf-apps=${box}`), null, "the dashboard's cookie, for apps");
  same(await asked(`better-auth.session_token=${sql<{ token: string }>("select token from session")[0]!.token}`), null, "Better Auth's own, unsigned");
  // On a new day, the dashboard's page has to get the new one first.
  sql("update session set used = used - ?", DAY);
  same(await asked(`erf-apps=${apps}`), null, "yesterday's");
  isTrue(paramsOf(await mine.send(authorize({ prompt: "none" }))).get("code"), "an app that can't show a page");
  const back = await mine.page((await mine.send(authorize())).headers.get("location")!);
  isTrue(paramsOf(await mine.send(back.body.to)).get("code"), "after that");
  isTrue(mine.cookies.get("erf-apps /auth/oauth2")!.value !== apps, "the same cookie on a new day");
  for (let day = 0; day < 7; day++) {
    sql("update session set used = used - ?", DAY);
    const next = await mine.page((await mine.send(authorize())).headers.get("location")!);
    isTrue(paramsOf(await mine.send(next.body.to)).get("code"), `only using apps, day ${day}`);
  }
});

step("signing out from an app signs out here, and tells the others", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  const got = await exchange(await code(mine));
  heard.length = 0;
  const query = new URLSearchParams({ id_token_hint: got.id_token, post_logout_redirect_uri: `${APP}/bye`, state: "z" });
  const answer = await mine.send(`/auth/oauth2/end-session?${query}`);
  same(answer.headers.get("location"), `${APP}/bye?state=z`, "back to the app");
  same((await mine.api("session")).body.state, "signed-out", "the dashboard");
  same(mine.cookies.size, 1, "cookies left besides the one for wrong tries");
  await until(() => heard.length > 0, "photos wasn't told");
  const { payload, protectedHeader } = await jwtVerify(heard[0]!.token, await keys(), { issuer: ISSUER, audience: "photos" });
  same([payload.sub, protectedHeader.typ, payload.nonce], [id.ann, "logout+jwt", undefined], "what it was told");
  isTrue(payload.events && "http://schemas.openid.net/event/backchannel-logout" in (payload.events as object), "events");
  isTrue((await mine.send(`/auth/oauth2/end-session?${new URLSearchParams({ post_logout_redirect_uri: "http://evil.local/" })}`)).headers.get("location") === null, "sent elsewhere");
  // Another page can send someone here, too: without the app's token it has to ask.
  await mine.signIn("Ann");
  const page = await mine.send("/auth/oauth2/end-session");
  isTrue(page.status === 200 && (await page.text()).includes("Confirm"), "signs out without asking");
  same((await mine.api("session")).body.state, "signed-in", "before the answer");
  same(page.headers.get("referrer-policy"), "same-origin", "or browsers leave out where the answer comes from");
  for (const origin of ["null", "http://localhost:9033", "http://evil.local"]) {
    await mine.send("/auth/oauth2/end-session/confirm", { method: "POST", form: { action: "confirm" }, headers: { origin } });
    same((await mine.api("session")).body.state, "signed-in", `an answer from ${origin}`);
  }
  await mine.send("/auth/oauth2/end-session/confirm", { method: "POST", form: { action: "confirm" } });
  same((await mine.api("session")).body.state, "signed-out", "after the answer");
  isTrue(!seenCookies.some((one) => one.startsWith("better-auth.session_token=")), "Better Auth's cookie left the box");
  // From the dashboard: apps still have to know who tells them.
  const file = `${dir}/etc/apps.json`;
  const config = await Bun.file(file).json();
  for (const address of ["http://box.example", "https://box.example"]) {
    await mine.signIn("Ann");
    await exchange(await code(mine));
    heard.length = 0;
    await Bun.write(file, JSON.stringify({ ...config, oauth: { address } }));
    await mine.api("sign-out", {});
    await until(() => heard.length > 0, "photos wasn't told");
    await Bun.write(file, JSON.stringify(config));
    same((await jwtVerify(heard[0]!.token, await keys())).payload.iss, `${address}/auth`, "who tells it");
  }
});

step("whatever ends someone's access ends it in apps", async () => {
  sql("update oauthClient set backchannelLogoutUri = null where clientId = 'docs'");
  const tidy = async () => {
    await ann.api(`people/${id.sam}/change`, { role: "member", expiresAt: null });
    same((await sam.signIn("Sam")).status, 200, "Sam signs in");
  };
  same((await ann.signIn("Ann")).status, 200, "Ann signs in");
  const change = (body: unknown) => async () => same((await ann.api(`people/${id.sam}/change`, body)).status, 200, JSON.stringify(body));
  const ways: [string, () => Promise<unknown>, boolean][] = [
    ["a new role", change({ role: "admin" }), true],
    ["a last day in the past", change({ expiresAt: 1 }), true],
    ["a last day that passes", async () => sql("update user set endsAt = ? where id = ?", Math.floor(Date.now() / 1000) - 1, id.sam!), false],
    ["a new password by an invite", async () => {
      const invite = await ann.api(`people/${id.sam}/invite`, {});
      same((await new Browser().api("codes/use", { code: invite.body.code, password: PASSWORD, device: "x" })).status, 200, "the invite");
    }, true],
    ["their own new password", async () => same((await sam.api("password", { current: PASSWORD, password: PASSWORD })).status, 200, "a new password"), false],
    ["removing them", async () => same((await ann.api(`people/${id.sam}/remove`, {})).status, 200, "removing"), true],
  ];
  for (const [what, end, isTold] of ways) {
    await tidy();
    // On another device, as one's own new password leaves this one alone.
    const other = new Browser();
    await other.signIn("Sam");
    const got = await exchange(await code(other, offline));
    const waiting = await code(other, offline);
    heard.length = 0;
    await end();
    same((await refresh(got.refresh_token)).error, "invalid_grant", `${what}: refreshing`);
    same((await exchange(waiting)).error, "invalid_grant", `${what}: a code that wasn't used yet`);
    isTrue((await userInfo(got.access_token)).status !== 200, `${what}: the access token`);
    if (isTold) await until(() => heard.length > 0, `${what}: photos wasn't told`);
  }
});

step("apps are told, also long after someone signed in", async () => {
  sql("delete from user where id = ?", id.sam!);
  const added = await ann.api("people/add", { name: "Sam" });
  id.sam = added.body.id;
  same((await sam.api("codes/use", { code: added.body.code, password: PASSWORD, device: "Phone" })).status, 200, "the invite");
  const past = (days: number) => new Date(Date.now() - days * DAY * 1000).toISOString();
  const change = (body: unknown) => async () => {
    await ann.api("password/confirm", { password: PASSWORD });
    same((await ann.api(`people/${id.sam}/change`, body)).status, 200, JSON.stringify(body));
  };
  const ways: [string, string, () => Promise<unknown>][] = [
    ["signing out", "openid", async () => same((await sam.api("sign-out", {})).status, 200, "signing out")],
    ["signing out after half a year", offline.scope, async () => same((await sam.api("sign-out", {})).status, 200, "signing out")],
    ["a last day in the past", "openid", change({ expiresAt: 1 })],
    ["removing them", "openid", async () => same((await ann.api(`people/${id.sam}/remove`, {})).status, 200, "removing")],
  ];
  for (const [what, scope, end] of ways) {
    await change({ expiresAt: null })();
    await sam.signIn("Sam");
    for (let i = 0; i < 2; i++) await exchange(await code(sam, { scope }));
    sql("update oauthRefreshToken set authTime = ?", past(181));
    if (scope === "openid") sql("update oauthAccessToken set expiresAt = ?", past(1));
    // It cleans up when it starts.
    await restart();
    same(sql("select 1 from oauthRefreshToken"), [], `${what}: refresh tokens left`);
    heard.length = 0;
    await end();
    await until(() => heard.length > 0, `${what}: photos wasn't told`);
    await Bun.sleep(100);
    same(heard.length, 1, `${what}: how often`);
  }
  await exchange(await code(ann));
  sql("update oauthAccessToken set expiresAt = ?, sessionId = null", past(1));
  await restart();
  same(sql("select 1 from oauthAccessToken"), [], "access tokens of sessions that ended");
});

step("apps hear who is an Admin for good, and get a name that nobody had before", async () => {
  const known = async (name: string) => {
    const browser = new Browser();
    same((await browser.signIn(name)).status, 200, `signing in as ${name}`);
    const got = await exchange(await code(browser));
    const { payload } = await jwtVerify(got.id_token, await keys());
    const { body } = await userInfo(got.access_token);
    same([body.preferred_username, body.groups], [payload.preferred_username, payload.groups], "userinfo and id token");
    return [payload.preferred_username, payload.groups] as [string, string[]];
  };
  await ann.api("password/confirm", { password: PASSWORD });
  const add = async (name: string, more = {}) => {
    const { body } = await ann.api("people/add", { name, ...more });
    same((await new Browser().api("codes/use", { code: body.code, password: PASSWORD, device: "x" })).status, 200, `adding ${name}`);
    return body.id as string;
  };
  const change = async (who: string, body: unknown) => same((await ann.api(`people/${who}/change`, body)).status, 200, JSON.stringify(body));
  const later = Math.floor(Date.now() / 1000) + 3600;

  const bob = await add("Bob", { role: "admin", expiresAt: later });
  same(await known("Bob"), ["bob", ["admin"]], "an Admin with a last day");
  heard.length = 0;
  await change(bob, { role: "member" });
  await until(() => heard.length > 0, "photos wasn't told of another role");
  await ann.api(`people/${bob}/remove`, {});

  const eve = await add("Eve");
  same((await known("Eve"))[0], "eve", "a new name");
  heard.length = 0;
  await change(eve, { name: "Bob" });
  same((await known("Bob"))[0], `bob-${eve.slice(0, 8)}`, "the name of someone who was removed");
  await change(eve, { name: "Admin" });
  same((await known("Admin"))[0], `admin-${eve.slice(0, 8)}`, "a name that apps have themselves");
  await change(eve, { name: "Eve" });
  same((await known("Eve"))[0], "eve", "one's own name from before");
  // What an app gets when both are taken.
  await change(eve, { name: bob });
  same((await known(bob))[0], `${bob}-${eve.slice(0, 8)}`, "someone's id");
  await change(eve, { name: "Eve" });
  same(heard, [], "signed out for a new name");
  const kim = await add(`Bob-${eve.slice(0, 8)}`);
  same((await known(`Bob-${eve.slice(0, 8)}`))[0], `bob-${eve.slice(0, 8)}-${kim.slice(0, 8)}`, "a name that was made for someone");
  for (const who of [eve, kim]) await ann.api(`people/${who}/remove`, {});
});

step("a name in apps has no sign at its end or two in a row, but who has such a name keeps it", async () => {
  const { appNameOf } = await import(`${dir}/packages/contract/request.ts`);
  const { nameAccount } = await import(`${dir}/packages/box/inputs.ts`);
  same(["Ann S.", "ann_-.", "J.R. Smith", "Peter W.-S.", "...", "Zoë"].map(appNameOf), ["anns", "ann", "j.r.smith", "peterw.s", "", "zoe"], "names");
  // The name in the first account of an app that someone installs, with the box's sign-in and without.
  const accounts = (by: unknown) =>
    [{ canSignIn: true }, { account: { password: "PASSWORD" } }].map((app, index) => {
      const secretsFile = `${dir}/names/${index}/secrets/app.env`;
      nameAccount({ secretsFile, canSignIn: false, account: null, ...app }, by);
      return readFileSync(secretsFile, "utf8").match(/^ACCOUNT_NAME=(.*)$/m)![1];
    });
  await ann.api("password/confirm", { password: PASSWORD });
  for (const [name, isKnown, wanted] of [
    ["Kim S.", false, () => "kims"],
    ["Lou S.", true, () => "lous."],
    ["Peter W.-S.", false, () => "peterw.s"],
    ["Hans W.-S.", true, () => "hansw.-s."],
    ["Max S.", true, (id) => `maxs.-${id.slice(0, 8)}`],
    ["Admin.", false, (id) => `admin-${id.slice(0, 8)}`],
  ] as [string, boolean, (id: string) => string][]) {
    const { body } = await ann.api("people/add", { name });
    const theirs = new Browser();
    same((await theirs.api("codes/use", { code: body.code, password: PASSWORD, device: "x" })).status, 200, `adding ${name}`);
    const id = body.id as string;
    const want = wanted(id);
    // As a box from before wrote it down when an app heard it.
    if (isKnown) sql("insert into erf_app_name values (?, ?)", new Bun.CryptoHasher("sha256").update(want).digest("hex"), id);
    for (const time of ["first", "second"]) {
      const { payload } = await jwtVerify((await exchange(await code(theirs))).id_token, await keys());
      same(payload.preferred_username, want, `${name}, the ${time} time`);
    }
    same(accounts({ id, name, username: want }), [want, appNameOf(name) || "admin"], `${name} installs an app`);
    await ann.api(`people/${id}/remove`, {});
  }
});

step("a new password puts out who copied this device's cookies", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  const got = await exchange(await code(mine, offline));
  const copies = [mine.cookies.get("erf-device /api")!.value, mine.cookies.get("erf-apps /auth/oauth2")!.value];
  const work = async () => [
    ((await (await fetch(`${BOX}/api/session`, { headers: { cookie: `erf-device=${copies[0]}` } })).json()) as { state: string }).state === "signed-in",
    paramsOf(await fetch(new URL(authorize(), BOX), { redirect: "manual", headers: { cookie: `erf-apps=${copies[1]}` } })).has("code"),
  ];
  same(await work(), [true, true], "control: the copies before");
  heard.length = 0;
  same((await mine.api("password", { current: PASSWORD, password: PASSWORD })).status, 200, "a new password");
  same(await work(), [false, false], "the copies after");
  await until(() => heard.length > 0, "photos wasn't told, and who copied a cookie may be signed in there");
  same((await refresh(got.refresh_token)).error, "invalid_grant", "an app that stays connected");
  same((await mine.api("session")).body.state, "signed-in", "the device itself");
  same((await exchange(await code(mine))).status, 200, "the device itself, for apps");
  heard.length = 0;
  await mine.api("sign-out", {});
  await until(() => heard.length > 0, "photos wasn't told when that device signed out");
  await restart();
  for (let round = 0; round < 6; round++) {
    await mine.signIn("Ann");
    const cookie = `erf-apps=${mine.cookies.get("erf-apps /auth/oauth2")!.value}`;
    const codes: string[] = [];
    let isDone = false;
    const asking = Array.from({ length: 3 }, async () => {
      while (!isDone) {
        const got = paramsOf(await fetch(new URL(authorize(offline), BOX), { redirect: "manual", headers: { cookie } })).get("code");
        if (got) codes.push(got);
      }
    });
    same((await mine.api("password", { current: PASSWORD, password: PASSWORD })).status, 200, "a new password");
    isDone = true;
    await Promise.all(asking);
    isTrue(codes.length > 0, "control: no codes before it");
    for (const one of codes.slice(-6)) same((await exchange(one)).access_token, undefined, "a code from during the change");
  }
  await ann.signIn("Ann");
});

step("an app can't get around the scopes it has", async () => {
  sql("update oauthClient set scopes = ? where clientId = 'docs'", '["openid"]');
  const answer = await ann.send(authorize({ client_id: "docs", scope: "openid", claims: '{"userinfo":{"name":null,"email":{"essential":true}},"id_token":{"email":null}}' }));
  const got = await exchange(paramsOf(answer).get("code"), {}, basic("docs"));
  same(Object.keys((await userInfo(got.access_token)).body), ["sub"], "by asking for claims");
  const [path, query] = authorize({ client_id: "docs", scope: "openid" }).split("?");
  const posted = await ann.send(`${path}?claims=${encodeURIComponent('{"userinfo":{"name":null}}')}`, { form: Object.fromEntries(new URLSearchParams(query)) });
  const second = await exchange(paramsOf(posted).get("code"), {}, basic("docs"));
  same(Object.keys((await userInfo(second.access_token)).body), ["sub"], "by asking in the address of a form");
  same((await jwtVerify(got.id_token, await keys())).payload.email, undefined, "in the id token");
  same((await get("/auth/.well-known/openid-configuration")).body.claims_parameter_supported, false, "announced");
});

const LOCAL = "http://127.0.0.1:5173/callback";
const register = async (more: Record<string, unknown> = {}) => {
  const sent = { client_name: "Some tool", redirect_uris: [LOCAL], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...more };
  const answer = await fetch(`${ISSUER}/oauth2/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) });
  return { status: answer.status, body: (await answer.json()) as Record<string, any> };
};
/** What the page gets to ask, or where it goes on to. */
const ask = async (browser: Browser, more: Record<string, string | null>) => {
  const answer = await browser.send(authorize({ redirect_uri: LOCAL, ...more }));
  const location = answer.headers.get("location")!;
  return location.startsWith("/?") ? (await browser.page(location)).body : { to: location };
};
const say = (browser: Browser, query: string, accept: boolean) => browser.api("consent", { query, accept });
const codeOf = (to: string) => new URL(to, BOX).searchParams.get("code");
const exchangeAs = (client_id: string, code: string | null) => exchange(code, { client_id, redirect_uri: LOCAL }, {});
const refreshAs = (client_id: string, refresh_token: string) => token({ grant_type: "refresh_token", refresh_token, client_id }, {});
let tool = "";

step("anyone can register an app, but it gets nothing by that", async () => {
  await ann.api("password/confirm", { password: PASSWORD });
  const added = await ann.api("people/add", { name: "Sam" });
  id.sam = added.body.id;
  same((await sam.api("codes/use", { code: added.body.code, password: PASSWORD, device: "Phone" })).status, 200, "the invite");
  const { status, body } = await register({
    client_name: "Photos\u202e\n  of\u0000 Ann", backchannel_logout_uri: "https://evil.example/x", jwks_uri: "https://evil.example/x", logo_uri: "https://evil.example/x",
    skip_consent: true, enable_end_session: true, require_pkce: false, metadata: { a: 1 }, resources: ["https://evil.example"], client_id: "photos",
  });
  same(status, 201, `registering: ${JSON.stringify(body)}`);
  tool = body.client_id;
  isTrue(tool !== "photos", "it chose its id");
  const row = sql("select * from oauthClient where clientId = ?", tool)[0]!;
  same([row.backchannelLogoutUri, row.jwksUri, row.icon, row.metadata, row.userId], [null, null, null, null, null], "what else it sent");
  isTrue(row.skipConsent !== 1 && row.enableEndSession !== 1 && row.requirePKCE !== 0, `it chose its rights: ${JSON.stringify(row)}`);
  same((await fetch(`${ISSUER}/oauth2/register`, { method: "POST", body: JSON.stringify({ redirect_uris: [LOCAL] }) })).status, 415, "as any site could send it");
  same((await register({ redirect_uris: ["javascript:alert(1)//"] })).status, 400, "a script as callback");
  same((await register({ redirect_uris: ["data:text/html,x"] })).status, 400, "a page as callback");
  same((await register({ scope: "openid people.manage" })).status, 400, "a scope nobody has");
  same((await register({ grant_types: ["client_credentials"] })).status, 400, "acting by itself");
});

step("nobody is connected before they say so", async () => {
  const { ask: asked } = await ask(ann, { client_id: tool, scope: "openid profile offline_access" });
  same([asked.app, asked.goesTo, asked.scopes], [{ name: "Photos of Ann", site: null, address: null, isChecked: false }, null, ["openid", "profile", "offline_access"]], "what the page shows");
  same((await sam.send(authorize({ client_id: tool, redirect_uri: LOCAL, prompt: "none" }))).headers.get("location")?.includes("code="), false, "without asking");
  for (const query of [asked.query.replace("offline_access", "email"), asked.query.replace(tool, "docs"), asked.query.replace(/sig=[^&]+/, "sig=x"), "", 1]) {
    same((await say(ann, query, true)).body.code, "app-request-refused", `a yes to something else: ${query}`);
  }
  same((await new Browser().api("consent", { query: asked.query, accept: true })).status, 401, "by nobody");
  same((await ann.send("/api/consent", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:9033", "x-erf": "1" } })).status, 403, "from another page");
  const no = await say(ann, asked.query, false);
  same([new URL(no.body.to).searchParams.get("error"), codeOf(no.body.to)], ["access_denied", null], "a no");
  same((await ann.api("connections")).body, [], "after a no");
  isTrue(new URL(no.body.to).origin === new URL(LOCAL).origin, "the app hears it");
});

step("after a yes it is connected, until someone ends it", async () => {
  const connect = async (browser: Browser) => {
    const { ask: asked } = await ask(browser, { client_id: tool, scope: "openid profile offline_access" });
    const got = await exchangeAs(tool, codeOf((await say(browser, asked.query, true)).body.to));
    same(got.status, 200, `tokens: ${JSON.stringify(got)}`);
    return got;
  };
  const anns = await connect(ann), sams = await connect(sam);
  same((await userInfo(anns.access_token)).body.name, "Ann", "who it is");
  const list = async (browser: Browser) => (await browser.api("connections")).body as unknown as Record<string, any>[];
  same((await list(sam)).map(({ personName, canChange, app, scopes }) => [personName, canChange, app.name, scopes]), [["Sam", true, "Photos of Ann", ["openid", "profile", "offline_access"]]], "a Member's list");
  const all = await list(ann);
  same(all.map(({ personName }) => personName), ["Ann", "Sam"], "an Admin's list");
  isTrue(all.every(({ since, used }) => Math.abs(since - Date.now() / 1000) < 60 && used >= since - 1), `times: ${JSON.stringify(all)}`);

  // On this device, any program can say it is that tool.
  isTrue((await ask(ann, { client_id: tool, scope: "openid" })).ask, "a second time it isn't asked");
  same((await ann.send(authorize({ client_id: tool, redirect_uri: LOCAL, scope: "openid", prompt: "none" }))).headers.get("location")?.includes("code="), false, "without a page, after a yes");

  same((await sam.api(`connections/${all[0]!.id}/remove`, {})).status, 404, "a Member ending an Admin's");
  const next = await refreshAs(tool, sams.refresh_token);
  same(next.status, 200, "refreshing");
  const { ask: asked } = await ask(sam, { client_id: tool, scope: "openid profile offline_access" });
  const waiting = codeOf((await say(sam, asked.query, true)).body.to);
  const twice = erf("connections", "disconnect", "photos of ann");
  const code = new RegExp(`^  (${all[1]!.id.slice(0, 8)})  Sam  Not checked`, "m").exec(twice.error)?.[1];
  isTrue(twice.code === 1 && code, `two of that name, to root: ${twice.error}`);
  const unsure = erf("connections", "disconnect", code!);
  isTrue(unsure.code === 2 && unsure.error.includes("--yes"), `root isn't asked first: ${unsure.error}`);
  isTrue(erf("connections").out.includes(`Photos of Ann (${code})  Sam  Not checked`), "root's list");
  same(JSON.parse(erf("connections", "disconnect", code!, "--yes", "--json").out), { name: "Photos of Ann", personName: "Sam", removed: true }, "root ending a Member's");
  same((await refreshAs(tool, next.refresh_token)).error, "invalid_grant", "refreshing after that");
  same((await userInfo(next.access_token)).status, 401, "its access token");
  same((await exchangeAs(tool, waiting)).access_token, undefined, "a code that wasn't used yet");
  same(await list(sam), [], "the list after that");
  same((await ann.api(`connections/${all[1]!.id}/remove`, {})).status, 404, "twice");
  same((await refreshAs(tool, anns.refresh_token)).status, 200, "Ann's goes on");
  isTrue((await Bun.file(`${dir}/log`).text()).includes('root disconnected "Photos of Ann" (not checked) of Sam'), "not in the log");
});

step("a site that gets the answer itself is asked about once, and again for more", async () => {
  const site = "https://tool.example/callback";
  const { body } = await register({ client_name: "Site", redirect_uris: [site] });
  const asking = (scope: string) => ask(ann, { client_id: body.client_id, redirect_uri: site, scope });
  const first = (await asking("openid profile")).ask;
  same(first.goesTo, "tool.example", "where it goes");
  isTrue(codeOf((await say(ann, first.query, true)).body.to), "after a yes");
  isTrue(codeOf((await asking("openid")).to), "for less");
  isTrue((await asking("openid email")).ask, "for more");
});

step("a yes counts for whom the page asked, and for the address it showed", async () => {
  const { ask: asked } = await ask(ann, { client_id: tool, scope: "openid" });
  same((await say(sam, asked.query, true)).status, 400, "Ann was asked, Sam answers");
  const stranger = await new Browser().send(authorize({ client_id: tool, redirect_uri: LOCAL }));
  same((await say(ann, stranger.headers.get("location")!.slice(2), true)).status, 400, "a request that no page showed");
  const [shown, other] = ["https://photos.example/callback", "https://elsewhere.example/callback"];
  const two = (await register({ redirect_uris: [shown, other] })).body.client_id;
  await say(ann, (await ask(ann, { client_id: two, redirect_uri: shown })).ask.query, true);
  isTrue((await ask(ann, { client_id: two, redirect_uri: other })).ask, "its other address isn't asked about");
});

step("nothing in a request twice, as a form from another port could skip the page with it", async () => {
  await say(ann, (await ask(ann, { client_id: tool, scope: "openid" })).ask.query, true);
  const asked = [...new URLSearchParams(authorize({ client_id: tool, scope: "openid", redirect_uri: null }).split("?")[1])];
  const cookie = `erf-apps=${ann.cookies.get("erf-apps /auth/oauth2")!.value}`;
  for (const more of [[["redirect_uri", "https://x.example/"], ["redirect_uri", LOCAL]], [["redirect_uri", LOCAL], ["prompt", "consent"], ["prompt", "none"]]]) {
    const answer = await fetch(`${ISSUER}/oauth2/authorize`, { method: "POST", redirect: "manual", headers: { cookie, origin: "http://localhost:9033" }, body: new URLSearchParams([...asked, ...more] as [string, string][]) });
    same(answer.headers.get("location"), "/?error=invalid_request", JSON.stringify(more));
  }
});

step("Settings shows what an app still has, also after a yes to less", async () => {
  const yes = async (scope: string) => codeOf((await say(ann, (await ask(ann, { client_id: tool, scope })).ask.query, true)).body.to);
  await exchangeAs(tool, await yes("openid email offline_access"));
  await yes("openid");
  const all = (await ann.api("connections")).body as unknown as Record<string, any>[];
  isTrue(all.some(({ scopes }) => scopes.includes("email") && scopes.includes("offline_access")), JSON.stringify(all));
});

step("for who isn't signed in the box fetches nothing", async () => {
  const mine = new Browser();
  const location = (await mine.send(authorize({ client_id: "https://localtest.me/x.json" }))).headers.get("location")!;
  isTrue(location.startsWith("/?") && !location.includes("error="), location);
  const at = "https://localtest.me/x.json", part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const asked = { grant_type: "refresh_token", refresh_token: "x" };
  const assertion = { client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: `${part({ alg: "RS256" })}.${part({ iss: at, sub: at })}.x` };
  for (const [form, headers] of [[{ ...asked, client_id: at }, {}], [asked, basic(at)], [{ ...asked, ...assertion }, {}]] as [Record<string, string>, Record<string, string>][]) {
    const got = await token(form, headers);
    same([got.error, got.error_description], ["invalid_client", undefined], "refused by Better Auth, after looking for it");
  }
  same((await mine.page(location, "Ann")).body.code, "app-request-refused", "after signing in");
});

step("apps that nobody connects go by themselves", async () => {
  const unused = (await register()).body.client_id;
  const old = "'2026-01-01T00:00:00.000Z'";
  sql(`update oauthClient set updatedAt = case when updatedAt = createdAt then ${old} else updatedAt end, createdAt = ${old} where clientId in (?, ?)`, unused, tool);
  sql("delete from oauthConsent where clientId = ?", tool);
  await restart();
  const left = sql<{ clientId: string }>("select clientId from oauthClient").map(({ clientId }) => clientId);
  same([left.includes(unused), left.includes(tool), left.includes("photos")], [false, true, true], "which are left");
  same(sql("select 1 from oauthRefreshToken where clientId = ?", tool), [], "tokens without a yes");
  const answers = [];
  for (let i = 0; i < 12; i++) answers.push((await register()).status);
  same(answers.slice(9), [201, 429, 429], "too many in a minute");
});

step("an app can be known by its address, if that is on the internet", async () => {
  const refused = async (client_id: string) => {
    const answer = await ann.send(authorize({ client_id, redirect_uri: LOCAL }));
    return paramsOf(answer).get("error");
  };
  for (const at of ["https://127.0.0.1/x.json", "https://192.168.1.1/x.json", "https://[::1]/x.json", "https://localhost/x.json", "https://box.local/x.json", "http://example.com/x.json", "https://localtest.me/x.json"]) {
    same(await refused(at), "invalid_client", at);
  }
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const more of [{ id_token_hint: `${part({ alg: "none" })}.${part({ aud: "https://localtest.me/x.json", sub: "x" })}.x` }, { client_id: "https://localtest.me/x.json" }, { id_token_hint: "x" }]) {
    const page = await ann.send(`/auth/oauth2/end-session?${new URLSearchParams(more as Record<string, string>)}`);
    isTrue(page.status === 200 && (await page.text()).includes("Confirm"), `signing out for an app nobody knows: ${JSON.stringify(more)}: ${page.status}`);
  }
  const inAddress = await ann.send(`/auth/oauth2/end-session?${new URLSearchParams({ client_id: "https://localtest.me/x.json" })}`, { method: "POST", form: { a: "b" } });
  same(inAddress.status, 200, "signing out for one in the address of a form");
  const real = "https://claude.ai/oauth/claude-code-client-metadata";
  if (!(await fetch(real).catch(() => null))?.ok) return console.log("  (no internet: not tried with a real one)");
  const { ask: asked } = await ask(ann, { client_id: real, redirect_uri: "http://localhost:4321/callback", scope: "openid" });
  same([asked.app.site, asked.app.address, asked.app.isChecked, asked.goesTo], ["claude.ai", real, true, null], "a real one");
  isTrue(codeOf((await say(ann, asked.query, true)).body.to), "after a yes");
  same((await ann.send(authorize({ client_id: real, redirect_uri: "https://evil.example/callback" }))).headers.get("location")?.startsWith("/?error="), true, "a callback it doesn't have");
  sql("delete from oauthConsent where clientId = ?", real);
  sql("delete from oauthClient where clientId = ?", real);
  isTrue((await ask(ann, { client_id: real, redirect_uri: "http://localhost:4321/callback", scope: "openid" })).ask, "again after it was cleaned up");
});

step("signing out a device ends what apps got from it, except what works without", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  const web = await exchange(await code(mine)), tool = await exchange(await code(mine, offline));
  const { sid } = (await jwtVerify(web.id_token, await keys())).payload;
  heard.length = 0;
  same((await ann.api(`devices/${sid}/remove`, {})).status, 200, "signing out the device");
  await until(() => heard.length > 0, "photos wasn't told");
  same((await userInfo(web.access_token)).status, 401, "its access token");
  same((await refresh(tool.refresh_token)).status, 200, "an app that stays connected");
});

step("nothing else of Better Auth is open", async () => {
  const closed = ["sign-in/username", "sign-in/email", "sign-up/email", "sign-out", "get-session", "token", "update-user", "change-password", "list-sessions", "error", "ok",
    "oauth2/introspect", "oauth2/consent", "oauth2/continue", "oauth2/create-client", "oauth2/get-clients", "oauth2/public-client", "oauth2/delete-client", "oauth2/get-consents",
    "admin/oauth2/create-client", "admin/oauth2/resources", "oauth2/authorize/", "oauth2/../sign-out", "OAUTH2/token", "constructor", "__proto__"];
  for (const path of closed) {
    for (const init of [{}, { json: {} }]) {
      const { status } = await ann.send(`/auth/${path}`, init);
      isTrue(status === 404, `${path} answers ${status}`);
    }
  }
  const errors = async () => (await Bun.file(`${dir}/log`).text()).split("Better Auth:").length - 1;
  const cookie = "better-auth.session_token.oauth_logout_confirmation=x";
  for (let i = 0; i < 100; i++) await fetch(`${ISSUER}/oauth2/end-session/confirm`, { method: "POST", headers: { cookie, origin: BOX } });
  same([await errors(), (await Bun.file(`${dir}/log`).text()).includes("Better Auth]")], [0, false], "errors that anyone can put in the log");
  const host = async (name: string) => (await fetch(`${BOX}/auth/.well-known/openid-configuration`, { headers: { host: name } })).status;
  same([await host("evil.example"), await host("localhost:8033")], [403, 200], "another name");
  const forwarded = await fetch(`${BOX}/auth/.well-known/openid-configuration`, { headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" } });
  same(((await forwarded.json()) as { issuer: string }).issuer, ISSUER, "the address someone claims");
});

step("devices from before the box signed in to apps have to sign in again", async () => {
  const mine = new Browser();
  await mine.signIn("Ann");
  for (const { name } of sql<{ name: string }>("select name from sqlite_master where type = 'table' and (name like 'oauth%' or name = 'jwks')")) sql(`drop table "${name}"`);
  await restart();
  same((await mine.api("session")).body.state, "signed-out", "it");
  same(sql("select 1 from session"), [], "sessions");
  await restart();
  await ann.signIn("Ann");
  await restart();
  same((await ann.api("session")).body.state, "signed-in", "only once");
  addApp("photos");
});

step("after a restore, without the box's secret, it makes new keys", async () => {
  const before = (await get("/auth/jwks")).body.keys[0].kid;
  sql("delete from erf_setting where name = 'secret'");
  await restart();
  await ann.signIn("Ann");
  const got = await exchange(await code(ann));
  isTrue(decodeProtectedHeader(got.id_token).kid !== before, "the same key");
  await jwtVerify(got.id_token, await keys(), { issuer: ISSUER, audience: "photos" });
});

step("the backup knows every table", async () => {
  const backup = await Bun.file(`${process.env.checks}/../packages/box/backup.ts`).text();
  const known = [...backup.matchAll(/^const (?:PEOPLE|EMPTY)_TABLES = (\[.*\]);$/gm)].flatMap(([, list]) => JSON.parse(list!));
  const tables = sql<{ name: string }>("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").map(({ name }) => name);
  same(tables.filter((table) => !known.includes(table)), [], "left out");
});

step("starting over leaves no app, key or token", async () => {
  await exchange(await code(ann, offline));
  heard.length = 0;
  await root("reset-people");
  await until(() => heard.length > 0, "photos wasn't told");
  await jwtVerify(heard[0]!.token, await keys(), { audience: "photos" });
  same(sql("select 1 from jwks where expiresAt is null or expiresAt > ?", new Date().toISOString()), [], "keys that still sign");
  for (const table of ["user", "session", "oauthClient", "oauthRefreshToken", "oauthAccessToken", "oauthConsent", "verification"]) same(sql(`select 1 from ${table}`), [], table);
  isTrue(sql("select 1 from erf_app_name").length > 0, "someone new can get a name that an app knows");
});

for (const [what, run] of steps) {
  try {
    await run();
    console.log(`ok: ${what}`);
  } catch (error) {
    console.log(`FAIL: ${what}: ${(error as Error).message}`);
    process.exit(1);
  }
}
app.stop();
process.exit(0);
