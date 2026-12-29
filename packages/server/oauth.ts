// Signing in to apps with the box: what is under /auth, as Better Auth answers it. Only the paths below are open.

import { isFromBox, textOf } from "@erf/common/codes.ts";
import { forgetStranger, isInstalled, isStranger, knowCatalog, prepare, registrationOf } from "./connections.ts";
import { provider } from "./oauth-config.ts";
import { askBetterAuth, isVisitor } from "./people.ts";

const SERVER_METADATA = "/auth/.well-known/oauth-authorization-server";
const OPENID_METADATA = "/auth/.well-known/openid-configuration";
const REGISTER = "/auth/oauth2/register";
const END_SESSION = "/auth/oauth2/end-session";
const CONFIRM = `${END_SESSION}/confirm`;

/** `who`: a browser, with someone in front of it, or also an app's own server. */
const PATHS: Record<string, { methods: string[]; who: "browser" | "app" }> = {
  [SERVER_METADATA]: { methods: ["GET"], who: "app" },
  [OPENID_METADATA]: { methods: ["GET"], who: "app" },
  "/auth/jwks": { methods: ["GET"], who: "app" },
  "/auth/oauth2/authorize": { methods: ["GET", "POST"], who: "browser" },
  "/auth/oauth2/token": { methods: ["POST"], who: "app" },
  "/auth/oauth2/userinfo": { methods: ["GET", "POST"], who: "app" },
  [REGISTER]: { methods: ["POST"], who: "app" },
  "/auth/oauth2/revoke": { methods: ["POST"], who: "app" },
  [END_SESSION]: { methods: ["GET", "POST"], who: "browser" },
  [CONFIRM]: { methods: ["POST"], who: "browser" },
};
/** Where the standards look for them, if the box is known by an address that ends in /auth. */
const ALSO: Record<string, string> = {
  "/.well-known/oauth-authorization-server/auth": SERVER_METADATA,
  "/.well-known/openid-configuration/auth": OPENID_METADATA,
};
// All others stay here: some would change what Better Auth thinks the box's address is.
const HEADERS = ["accept", "authorization", "content-type", "dpop", "origin", "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site"];

/** What apps can ask the box themselves, where nothing else of the box is open to them. */
export const isForServers = (path: string) => path !== REGISTER && PATHS[ALSO[path] ?? path]?.who === "app";

export const isForApps = (path: string) => path.startsWith("/auth/") || Object.hasOwn(ALSO, path);

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

/** Better Auth's metadata, without what is closed here. */
async function withoutClosed(answer: Response) {
  const closed = provider()?.tools ? /^introspection_/ : /^(introspection_|registration_|client_id_metadata_document_)/;
  const all = Object.entries((await answer.json()) as Record<string, unknown>).filter(([name]) => !closed.test(name));
  return Response.json({ ...Object.fromEntries(all), claims_parameter_supported: false }, { headers: { "cache-control": answer.headers.get("cache-control") ?? "no-store" } });
}

function safe(response: Response) {
  response.headers.set("x-content-type-options", "nosniff");
  // Not "no-referrer": browsers would then hide where the answer to CONFIRM comes from.
  response.headers.set("referrer-policy", "same-origin");
  return response;
}

/** All the ways in which an app can say who it is. */
function saidBy(asked: URLSearchParams, headers: Headers) {
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const [, encoded = ""] = /^basic +(\S+)/i.exec(headers.get("authorization") ?? "") ?? [];
  const claims = (() => {
    try {
      return JSON.parse(Buffer.from((asked.get("client_assertion") ?? "").split(".")[1] ?? "", "base64url").toString()) as Record<string, unknown> | null;
    } catch {
      return null;
    }
  })();
  return [...asked.getAll("client_id"), decode(Buffer.from(encoded, "base64").toString().split(/:(?!\/\/)/)[0]!), claims?.sub, claims?.iss].map(textOf);
}

export async function answerApps(request: Request, url: URL, address: string): Promise<Response> {
  const path = ALSO[url.pathname] ?? url.pathname;
  const isOpen = provider()?.tools || path !== REGISTER;
  if (!provider() || !Object.hasOwn(PATHS, path) || !isOpen) return refuse(404, "not_found");
  knowCatalog();
  const { methods, who } = PATHS[path]!;
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (!methods.includes(method)) return refuse(405, "method_not_allowed");
  if (who === "browser" && isFromBox(address)) return refuse(403, "access_denied");
  // Better Auth would take it from any page.
  if (path === CONFIRM && request.headers.get("origin") !== url.origin) return refuse(403, "access_denied");

  if (path === REGISTER) {
    // Browsers let any site send other types, without asking us first.
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return refuse(415, "invalid_client_metadata");
    const registration = registrationOf(await request.json().catch(() => null), address);
    if (!registration) return refuse(429, "temporarily_unavailable");
    // Without cookies or a token: it isn't anyone's.
    const passed = new Request(`${url.origin}${path}`, { method, headers: { host: url.host, "content-type": "application/json" }, body: JSON.stringify(registration) });
    return safe(await askBetterAuth(passed, passed, false, false));
  }
  const headers = new Headers(HEADERS.flatMap((name) => (request.headers.has(name) ? [[name, request.headers.get(name)!]] : [])));
  headers.set("host", url.host);
  const isAuthorize = path === "/auth/oauth2/authorize";
  const isForm = method === "POST";
  // Of an app's request to sign someone in, wherever it is.
  const asked = new URLSearchParams(isForm ? await request.text() : url.search);
  const toPage = (query: Record<string, string> | URLSearchParams) =>
    safe(new Response(null, { status: 302, headers: { location: `/?${new URLSearchParams(query)}`, "cache-control": "no-store" } }));
  if (isAuthorize) {
    // OAuth doesn't allow it, and of a form Better Auth would take the last one, where we look at the first.
    if ([...asked.keys()].some((name) => name !== "resource" && asked.getAll(name).length > 1)) return toPage({ error: "invalid_request" });
    if (isStranger(asked.get("client_id") ?? "") && !provider()?.tools) return toPage({ error: "invalid_client" });
    prepare(asked);
    // Or anyone, and any site open in a browser here, could use up what the box fetches in a minute.
    if (isStranger(asked.get("client_id") ?? "") && !isVisitor(request)) {
      if (asked.get("prompt")?.split(" ").includes("none")) return toPage({ error: "login_required" });
      asked.set("ba_iat", String(Date.now()));
      asked.set("sig", "none");
      return toPage(asked);
    }
  }
  // Who has a code or token of the box is known to it.
  if (who === "app" && isForm && saidBy(asked, headers).some(isStranger)) return refuse(400, "invalid_client");
  // Some apps send their secret in the form, which OAuth allows. The box knows all that it installed by the header.
  if (who === "app" && isForm && asked.has("client_secret") && saidBy(asked, headers).some(isInstalled)) {
    const [ids, secrets] = ["client_id", "client_secret"].map((name) => asked.getAll(name));
    if (headers.has("authorization") || asked.has("client_assertion") || ids!.length !== 1 || secrets!.length !== 1) return refuse(400, "invalid_request");
    headers.set("authorization", `Basic ${Buffer.from([...ids!, ...secrets!].map(encodeURIComponent).join(":")).toString("base64")}`);
    asked.delete("client_secret");
  }
  if (path === END_SESSION) forgetStranger(asked);
  const passed = new Request(`${url.origin}${path}${!isForm && asked.size > 0 ? `?${asked}` : ""}`, {
    method,
    headers,
    body: isForm ? asked.toString() : undefined,
  });
  // Without a page there is no way to get today's new cookie.
  const isStrict = isAuthorize && asked.get("prompt") !== "none";
  const answer = await askBetterAuth(passed, request, isStrict, url.protocol === "https:");
  if (isAuthorize && answer.status >= 400) {
    const { error = "server_error" } = (await answer.json().catch(() => ({}))) as { error?: string };
    // For the page: someone is looking at this.
    return toPage({ error });
  }
  const isMetadata = path === SERVER_METADATA || path === OPENID_METADATA;
  const response = safe(isMetadata && answer.ok ? await withoutClosed(answer) : answer);
  // The page is the same as for signing in, and asks us what to do.
  const next = response.headers.get("location");
  if (next?.startsWith("/consent?")) response.headers.set("location", next.replace("/consent", "/"));
  return request.method === "HEAD" ? new Response(null, response) : response;
}
