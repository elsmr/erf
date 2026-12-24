// How the box signs people in to apps: as an OAuth 2.1 and OpenID Connect provider, by Better Auth's plugin. Its requests
// are answered in oauth.ts. Off unless the box's configuration says so; the tables are there either way.

import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { oauthProvider } from "@better-auth/oauth-provider";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { jwt } from "better-auth/plugins/jwt";
import { readJson } from "./lib.ts";

const DAY = 86_400;
/** What an app may ask to know about someone. `groups` isn't in the standard, but what most apps expect. */
export const IDENTITY_SCOPES = ["openid", "profile", "email", "groups", "offline_access"];
/** A stolen refresh token ends after this, however often it is used. */
export const REFRESH_DAYS = 180;

/** `address`: where apps know the box, as an origin. Read each time, like all of apps.json. */
export const provider = () => readJson<{ oauth?: { address: string } }>("/etc/erf/apps.json").oauth;

type User = { id: string; name: string; username?: string; role: string; endsAt: number | null };

/** Who has a last day could make an account in an app that outlasts it. */
export const roleInApps = ({ role, expiresAt }: { role: string; expiresAt: number | null }) => (expiresAt === null ? role : "member");

type UsernameFor = (user: { id: string; username: string }) => string;

const claimsFor = ({ id, username = id, role, endsAt }: User, scopes: string[], usernameFor: UsernameFor) => ({
  ...(scopes.includes("profile") && { preferred_username: usernameFor({ id, username }) }),
  ...(scopes.includes("groups") && { groups: [roleInApps({ role, expiresAt: endsAt })] }),
});

/** `isActive`: whether someone's last day hasn't passed. `usernameFor`: some apps go by it, though they should by the id. */
export const oauthPlugins = (isActive: (user: { expiresAt: number | null }) => boolean, usernameFor: UsernameFor) => [
  jwt({
    // Sessions stay in the box: only id tokens are signed with these keys.
    disableSettingJwtHeader: true,
    // The one that every app has to support.
    jwks: { keyPairConfig: { alg: "RS256" }, rotationInterval: 90 * DAY, gracePeriod: 30 * DAY },
  }),
  oauthProvider({
    // Both with the request after a ?.
    loginPage: "/",
    // Only for us to tell it from the other: see oauth.ts.
    consentPage: "/consent",
    scopes: IDENTITY_SCOPES,
    advertisedMetadata: {
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "sid", "name", "given_name", "family_name", "preferred_username", "email", "email_verified", "groups"],
    },
    grantTypes: ["authorization_code", "refresh_token"],
    // Anyone may, as in the standard: it gives nothing until someone says yes. What they send goes through connections.ts.
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: "infer",
    accessTokenExpiresIn: 300,
    idTokenExpiresIn: 300,
    refreshTokenExpiresIn: 30 * DAY,
    // Apps on this network have no certificate. It is only asked about callbacks that are registered for an app.
    allowInsecureRedirectUri: () => true,
    customIdTokenClaims: ({ user, scopes }) => claimsFor(user as unknown as User, scopes, usernameFor),
    customUserInfoClaims: ({ user, scopes }) => {
      if (!isActive({ expiresAt: (user as unknown as User).endsAt })) {
        throw new APIError("UNAUTHORIZED", { error: "invalid_token", error_description: "this person's access has ended" });
      }
      return claimsFor(user as unknown as User, scopes, usernameFor);
    },
    // Each time an app gets tokens, before its code or refresh token is used up.
    customTokenResponseFields: ({ user }) => {
      if (user && !isActive({ expiresAt: (user as unknown as User).endsAt })) {
        throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "this person's access has ended" });
      }
      return {};
    },
  }),
  cimd({
    // Its own: connects only to public addresses, and doesn't follow redirects. Bun's fetch would.
    fetchClientMetadataResource,
    metadataProfile: "mcp-2026-07-28",
    // So that a known tool keeps working when the internet doesn't.
    metadataStaleIfError: "24h",
    metadataFetchPolicy: { maximumFetchesPerMinute: 30, maximumFetchesPerOriginPerMinute: 10 },
  }),
  {
    id: "erf",
    endpoints: {
      /**
       * Without a path, so only our own code can call it. Better Auth tells apps that someone signed out only when it
       * deletes the session itself, within one of its own requests.
       */
      endSessions: createAuthEndpoint({ method: "POST" }, async ({ body, context }) => {
        for (const token of (body as { tokens: string[] }).tokens) await context.internalAdapter.deleteSession(token);
        return {};
      }),
    },
  },
];
