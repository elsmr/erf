// Signing in to apps with the box: what is under /auth, as Better Auth answers it. Only the paths below are open.

import { isFromBox } from "./codes.ts";
import { provider } from "./oauth-config.ts";
import { askBetterAuth } from "./people.ts";

const SERVER_METADATA = "/auth/.well-known/oauth-authorization-server";
const OPENID_METADATA = "/auth/.well-known/openid-configuration";

/** `who`: a browser, with someone in front of it, or also an app's own server. */
const PATHS: Record<string, { methods: string[]; who: "browser" | "app" }> = {
  [SERVER_METADATA]: { methods: ["GET"], who: "app" },
  [OPENID_METADATA]: { methods: ["GET"], who: "app" },
  "/auth/jwks": { methods: ["GET"], who: "app" },
  "/auth/oauth2/authorize": { methods: ["GET", "POST"], who: "browser" },
  "/auth/oauth2/token": { methods: ["POST"], who: "app" },
  "/auth/oauth2/userinfo": { methods: ["GET", "POST"], who: "app" },
  "/auth/oauth2/introspect": { methods: ["POST"], who: "app" },
  "/auth/oauth2/revoke": { methods: ["POST"], who: "app" },
  "/auth/oauth2/end-session": { methods: ["GET", "POST"], who: "browser" },
  "/auth/oauth2/end-session/confirm": { methods: ["POST"], who: "browser" },
};
/** Where the standards look for them, if the box is known by an address that ends in /auth. */
const ALSO: Record<string, string> = {
  "/.well-known/oauth-authorization-server/auth": SERVER_METADATA,
  "/.well-known/openid-configuration/auth": OPENID_METADATA,
};
// All others stay here: some would change what Better Auth thinks the box's address is.
const HEADERS = ["accept", "authorization", "content-type", "dpop", "origin", "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site"];

export const isForApps = (path: string) => path.startsWith("/auth/") || Object.hasOwn(ALSO, path);

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

export async function answerApps(request: Request, url: URL, address: string): Promise<Response> {
  const path = ALSO[url.pathname] ?? url.pathname;
  if (!provider() || !Object.hasOwn(PATHS, path)) return refuse(404, "not_found");
  const { methods, who } = PATHS[path]!;
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (!methods.includes(method)) return refuse(405, "method_not_allowed");
  if (who === "browser" && isFromBox(address)) return refuse(403, "access_denied");

  const headers = new Headers(HEADERS.flatMap((name) => (request.headers.has(name) ? [[name, request.headers.get(name)!]] : [])));
  headers.set("host", url.host);
  const isAuthorize = path === "/auth/oauth2/authorize";
  const isForm = method === "POST";
  // Of an app's request to sign someone in, wherever it is.
  const asked = new URLSearchParams(isForm ? await request.text() : url.search);
  // Better Auth would take it for everything the app may ever ask.
  if (isAuthorize && !asked.get("scope")) asked.set("scope", "openid");
  const passed = new Request(`${url.origin}${path}${isForm ? url.search : asked.size > 0 ? `?${asked}` : ""}`, {
    method,
    headers,
    body: isForm ? asked.toString() : undefined,
  });
  // Without a page there is no way to get today's new cookie.
  const isStrict = isAuthorize && asked.get("prompt") !== "none";
  const response = await askBetterAuth(passed, request, isStrict, url.protocol === "https:");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "no-referrer");
  return request.method === "HEAD" ? new Response(null, response) : response;
}
