// Apps and tools that people connect themselves: nobody installed them, so the box asks before one gets anything. They
// make themselves known, by the address of a document about them (CIMD) or by registering (DCR). Apps from the catalog are
// known already; their rows say `skipConsent`.

import * as fs from "node:fs";
import { networkInterfaces } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { countInMinute, lastMinute, Refused, textOf } from "@erf/common/codes.ts";
import { answerAs, type Caller, continuing, db, dropLooseTokens, mayChange, maySee, personById, signature, type Visitor } from "./people.ts";
import { provider } from "./oauth-config.ts";
import { readJson } from "@erf/common/lib.ts";
import type { AppConnection, ConnectedApp, ConsentRequest } from "@erf/contract/request.ts";

type Client = { clientId: string; name: string | null; clientDiscoveryId: string | null; skipConsent: number | null; redirectUris?: string };

const clientWith = (id: string) =>
  db.query<Client, [string]>("select clientId, name, clientDiscoveryId, skipConsent, redirectUris from oauthClient where clientId = ?").get(id);

/** Which ones the box itself wrote, for the apps that it installed. */
const OURS = "skipConsent = 1 and softwareId = 'erf'";
export const isInstalled = (id: string) => db.query(`select 1 from oauthClient where ${OURS} and clientId = ?`).get(id) !== null;

function appOf({ clientId, name, clientDiscoveryId, skipConsent }: Client): ConnectedApp {
  // Only the box itself writes rows without either, for the catalog.
  const site = clientDiscoveryId === "cimd" ? new URL(clientId).hostname : null;
  // It chose that itself: nothing in it may change how the rest of the page looks.
  const shown = (name ?? "").normalize().replace(/\p{C}/gu, "").replace(/\s+/gu, " ").trim().slice(0, 60);
  return { name: shown || (site ?? ""), site, address: site && clientId, isChecked: site !== null || skipConsent === 1 };
}

const hostOf = (address: string) => {
  const { protocol, hostname, host } = new URL(address);
  const isHere = !/^https?:$/.test(protocol) || /^((.+\.)?localhost|127\..+|\[::1\])$/.test(hostname);
  return isHere ? null : host;
};

const isElsewhere = (address: string) => URL.canParse(address) && address.startsWith("https:") && hostOf(address) !== null;

/** Whether a yes to one of its addresses is one to all. A document's site vouches for those in it; of others nobody does. */
function hasOneSite({ clientDiscoveryId, redirectUris }: Client) {
  const all = JSON.parse(redirectUris ?? "[]") as string[];
  return clientDiscoveryId === "cimd" || (all.every(isElsewhere) && new Set(all.map(hostOf)).size === 1);
}

/** What an app asks, as Better Auth should hear it. Changes `asked`. */
export function prepare(asked: URLSearchParams) {
  // Better Auth would take it for everything the app may ever ask.
  if (!asked.get("scope")) asked.set("scope", "openid");
  // With it an app could get what its scopes don't allow.
  asked.delete("claims");
  // Only at an https address is it certain who gets the answer. Elsewhere any program can say that it is this app, so an
  // earlier yes doesn't count.
  const prompt = (asked.get("prompt") ?? "").split(" ").filter((one) => one !== "");
  const client = clientWith(asked.get("client_id") ?? "");
  const isKnown = client?.skipConsent === 1;
  const isCertain = isElsewhere(asked.get("redirect_uri") ?? "") && (!client || hasOneSite(client));
  if (!isKnown && !isCertain && !prompt.includes("consent")) asked.set("prompt", [...prompt, "consent"].join(" "));
}

/**
 * Of a request to sign out, for an app that the box doesn't know: Better Auth would go and look for it on the internet, and
 * fail. Without this it asks the person. Changes `asked`.
 */
export function forgetStranger(asked: URLSearchParams) {
  const [, claims = ""] = (asked.get("id_token_hint") ?? "").split(".");
  const audience = () => {
    try {
      return [(JSON.parse(Buffer.from(claims, "base64url").toString()) as { aud?: unknown }).aud].flat();
    } catch {
      return [];
    }
  };
  const named = [asked.get("client_id") ?? [], audience()].flat();
  if (named.some((id) => !clientWith(textOf(id)))) for (const name of ["id_token_hint", "client_id"]) asked.delete(name);
}

type SignsIn = { name: string; port: number; url?: string; enabled: boolean; signIn?: { callbacks: string[]; signOut: string | null } | null; signsIn?: boolean };

/** Who the apps are that the box installed. Each time: they come and go without a restart of this server. */
export function knowCatalog() {
  const { names, apps } = readJson<{ names: string[]; apps: Record<string, SignsIn> }>("/etc/erf/apps.json");
  const addresses = Object.values(networkInterfaces()).flatMap((all) => (all ?? []).flatMap(({ family, internal, address }) => (family === "IPv4" && !internal ? [address] : [])));
  const installed = Object.entries(apps).filter(([, { enabled, signIn, signsIn }]) => enabled && signIn && signsIn);
  const known = installed.flatMap(([id, { name, port, url, signIn }]) => {
    // Made when the app starts, so after a restart of the box it isn't there yet.
    const secret = `/run/erf/sign-in/${id}`;
    if (!fs.existsSync(secret)) return [];
    const callbacks = signIn!.callbacks.flatMap((to) => (to.startsWith("/") ? [...(url ? [url] : []), ...[...names, ...addresses].map((host) => `http://${host}:${port}`)].map((at) => `${at}${to}`) : [to]));
    // Straight to the app: the box doesn't look up its own name.
    const signOut = signIn!.signOut && `http://127.0.0.1:${port}${signIn!.signOut}`;
    return [{ clientId: id, name, clientSecret: fs.readFileSync(secret, "utf8"), redirectUris: JSON.stringify(callbacks), backchannelLogoutUri: signOut }];
  });
  type Row = (typeof known)[number];
  const rows = new Map(db.query<Row, []>(`select clientId, name, clientSecret, redirectUris, backchannelLogoutUri from oauthClient where ${OURS}`).all().map((row) => [row.clientId, row]));
  // With a row go the app's tokens, without which it would never hear that someone signed out: only when it is removed.
  const gone = [...rows.keys()].filter((id) => !installed.some(([one]) => one === id));
  const changed = known.filter((one) => !isDeepStrictEqual(rows.get(one.clientId), one));
  if (gone.length + changed.length === 0) return;
  db.transaction(() => {
    for (const id of gone) db.query(`delete from oauthClient where ${OURS} and clientId = ?`).run(id);
    const add = db.query(
      `insert into oauthClient (id, clientId, name, clientSecret, redirectUris, backchannelLogoutUri, tokenEndpointAuthMethod, applicationType, grantTypes, responseTypes, requirePKCE, skipConsent, enableEndSession, softwareId, createdAt)
       values ($id, $clientId, $name, $clientSecret, $redirectUris, $backchannelLogoutUri, 'client_secret_basic', 'web', '["authorization_code","refresh_token"]', '["code"]', 1, 1, 1, 'erf', $now)
       on conflict (clientId) do update set name = $name, clientSecret = $clientSecret, redirectUris = $redirectUris, backchannelLogoutUri = $backchannelLogoutUri`,
    );
    for (const one of changed) add.run({ ...one, id: crypto.randomUUID(), now: new Date().toISOString() });
  })();
}

/** Whether the box would have to fetch a document from the internet to know this app. */
export const isStranger = (id: string) => /^https:/i.test(id) && !clientWith(id);

/** Goes on with what an app asked. Answers where to, or what to ask first. */
export async function continueToApp(visitor: Visitor, query: unknown, request: Request): Promise<{ to: string } | { ask: ConsentRequest }> {
  const params = continuing(visitor, query);
  if (isStranger(params.get("client_id") ?? "") && !provider()?.tools) throw new Refused(400, "The box doesn't know that app", "app-request-refused");
  prepare(params);
  const { url } = await answerAs(visitor, `/auth/oauth2/authorize?${params}`, request);
  if (!url.startsWith("/consent?")) return { to: url };
  const signed = url.slice(url.indexOf("?") + 1);
  const asked = new URLSearchParams(signed);
  return {
    ask: {
      // With whom the page asks: someone else may be signed in by the time of the answer.
      query: `${signed}&for=${signature(`${visitor.person.id} ${signed}`)}`,
      app: appOf(clientWith(asked.get("client_id")!)!),
      goesTo: hostOf(asked.get("redirect_uri")!),
      scopes: asked.get("scope")!.split(" "),
    },
  };
}

/** `query`: of a ConsentRequest; Better Auth checks that it made it, in the last ten minutes. */
export async function answerConsent(visitor: Visitor, body: Record<string, unknown>, request: Request): Promise<{ to: string }> {
  const accept = body.accept === true;
  const [query = "", asked] = textOf(body.query).split("&for=");
  if (asked !== signature(`${visitor.person.id} ${query}`)) throw new Refused(400, "Someone else signed in. Start again in the app", "app-request-refused");
  const { url } = await answerAs(visitor, "/auth/oauth2/consent", request, { accept, oauth_query: query });
  const client = clientWith(new URLSearchParams(query).get("client_id") ?? "");
  // Back to our own page: it wants the password again first.
  if (accept && client && !url.startsWith("/")) {
    // Else it counts as one that was never connected: see `dropUnused`.
    db.query("update oauthClient set updatedAt = ? where clientId = ?").run(new Date(Date.now() + 1000).toISOString(), client.clientId);
    console.log(`${visitor.person.name} connected ${describe(appOf(client))}`);
  }
  return { to: url };
}

const describe = ({ name, site, isChecked }: ConnectedApp) => `${JSON.stringify(name)} (${site ?? (isChecked ? "from the catalog" : "not checked")})`;

// --- who is connected ---

type Row = Client & { id: string; person: string; scopes: string; since: string; used: string | null };
const ROWS = `select consent.id, consent.userId as person, consent.scopes, consent.createdAt as since, clientId, name, clientDiscoveryId, skipConsent, max(
    coalesce((select max(createdAt) from oauthAccessToken token where token.clientId = consent.clientId and token.userId = consent.userId), ''),
    coalesce((select max(createdAt) from oauthRefreshToken token where token.clientId = consent.clientId and token.userId = consent.userId), '')) as used
  from oauthConsent consent join oauthClient using (clientId)`;
const secondsOf = (date: string) => Math.floor(Date.parse(date) / 1000);

/** Also what it got by an earlier yes and still has: the last one can be to less. */
function scopesOf({ clientId, person, scopes }: Row) {
  const tokens = db.query<{ scopes: string }, [string, string]>("select scopes from oauthRefreshToken where clientId = ? and userId = ? and revoked is null");
  return [...new Set([{ scopes }, ...tokens.all(clientId, person)].flatMap((one) => JSON.parse(one.scopes) as string[]))];
}

export const listConnections = (caller: Caller): AppConnection[] =>
  db
    .query<Row, []>(`${ROWS} order by consent.rowid`)
    .all()
    .filter((row) => maySee(caller, row))
    .map((row) => ({
      id: row.id,
      app: appOf(row),
      person: row.person,
      personName: personById(row.person)?.name ?? "",
      scopes: scopesOf(row),
      since: secondsOf(row.since),
      used: secondsOf(row.used || row.since),
      canChange: mayChange(caller, row),
    }));

/** Ends what the app has. It can ask again, and then someone has to say yes again. */
export function disconnect(id: string, caller: Caller) {
  const row = db.query<Row, [string]>(`${ROWS} where consent.id = ?`).get(id);
  if (!row || !maySee(caller, row)) throw new Refused(404, "That app was already disconnected");
  if (!mayChange(caller, row)) throw new Refused(403, "Only an Admin can disconnect that app");
  const { clientId, person } = row;
  db.transaction(() => {
    db.query("delete from oauthConsent where id = ?").run(id);
    db.query("update oauthAccessToken set revoked = ?, refreshId = null where clientId = ? and userId = ?").run(new Date().toISOString(), clientId, person);
    db.query(
      "delete from verification where json_valid(value) and json_extract(value, '$.userId') = ? and json_extract(value, '$.query.client_id') = ?",
    ).run(person, clientId);
  })();
  dropLooseTokens();
  // One that was just being renewed is written after this.
  setTimeout(dropLooseTokens, 2000);
  const by = caller === "root" ? caller : caller.person.name;
  console.log(`${by} disconnected ${describe(appOf(row))} of ${personById(person)?.name}`);
}

// --- registering (DCR) ---

const MAX_PER_MINUTE = { address: 10, all: 30 };
// What else someone sends is left out: the box would have to fetch some of it, or send something there.
const FIELDS = ["client_name", "redirect_uris", "post_logout_redirect_uris", "token_endpoint_auth_method", "grant_types", "response_types", "application_type", "scope", "software_id", "software_version"];

/** Of someone's registration, what the box takes. Null: too many. */
export function registrationOf(sent: unknown, address: string) {
  const [mine, all] = [`register ${address}`, "register"];
  if (lastMinute(mine).length >= MAX_PER_MINUTE.address || lastMinute(all).length >= MAX_PER_MINUTE.all) return null;
  for (const key of [mine, all]) countInMinute(key);
  const fields = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>) : {};
  return Object.fromEntries(FIELDS.flatMap((name) => (Object.hasOwn(fields, name) ? [[name, fields[name]]] : [])));
}
