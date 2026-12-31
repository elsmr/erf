// A stand-in for GitHub and Sigstore, for the tests of updates: what a box asks at their real addresses comes from here,
// signed by a certificate like the release workflow's, from a root that only the real cosign in <dir>/bin trusts.
//
//   bun packages/checks/updates/github.mts make <dir>          the certificates, and <dir>/bin/cosign
//   bun packages/checks/updates/github.mts sign <dir> <file>   <dir>/index.json, or apps.json with NAME: that index, signed; as someone
//                                                else with REPO_NAME, WORKFLOW or ENVIRONMENT
//   bun packages/checks/updates/github.mts serve <dir>         on port 443. <dir>/mode is what goes wrong; files are <dir>/<version>.tar.gz,
//                                                or <commit>.tar.gz for all of the repo then
import { execFileSync } from "node:child_process";
import { createHash, createSign } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";

const HOSTS = ["raw.githubusercontent.com", "github.com", "release-assets.githubusercontent.com"];
const [command, dir = "", file = ""] = process.argv.slice(2);
const at = (name: string) => join(dir, name);
const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
const der = (name: string) => fs.readFileSync(at(name), "utf8").replace(/-----.*-----|\n/g, "");
const EC = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];

/** <name>.crt and <name>.key, by <issuer>. */
function certificate(name: string, issuer: string, extensions: string[]) {
  fs.writeFileSync(at(`${name}.cnf`), extensions.join("\n"));
  openssl("req", "-new", ...EC, "-subj", `/O=check/CN=${name}`, "-keyout", `${name}.key`, "-out", `${name}.csr`);
  openssl("x509", "-req", "-in", `${name}.csr`, "-CA", `${issuer}.crt`, "-CAkey", `${issuer}.key`, "-days", "30", "-extfile", `${name}.cnf`, "-out", `${name}.crt`);
}

function make() {
  fs.mkdirSync(at("bin"), { recursive: true });
  for (const name of ["web", "sigstore"])
    openssl("req", "-x509", ...EC, "-days", "30", "-subj", `/O=check/CN=${name}`, "-addext", "keyUsage=critical,keyCertSign", "-keyout", `${name}.key`, "-out", `${name}.crt`);
  certificate("server", "web", [`subjectAltName=${HOSTS.map((host) => `DNS:${host}`).join(",")}`]);
  const authority = { subject: { organization: "check", commonName: "sigstore" }, uri: "https://check", certChain: { certificates: [{ rawBytes: der("sigstore.crt") }] }, validFor: { start: "2020-01-01T00:00:00Z" } };
  fs.writeFileSync(
    at("root.json"),
    JSON.stringify({ mediaType: "application/vnd.dev.sigstore.trustedroot+json;version=0.1", tlogs: [], certificateAuthorities: [authority], ctlogs: [], timestampAuthorities: [] }),
  );
  const cosign = execFileSync("sh", ["-c", "command -v cosign"], { encoding: "utf8" }).trim();
  const script = `#!/bin/sh
mode=$(cat ${at("mode")} 2>/dev/null)
[ "$mode" != no-sigstore ] || exit 1
# With real-sigstore it asks sigstore.dev itself.
[ "$1$mode" != initializereal-sigstore ] || exec ${cosign} "$@"
[ "$1" != initialize ] || exit 0
exec ${cosign} "$@" --trusted-root=${at("root.json")} --insecure-ignore-tlog --insecure-ignore-sct`;
  fs.writeFileSync(at("bin/cosign"), script, { mode: 0o755 });
}

function sign() {
  const { NAME: name = "index.json", REPO_NAME: repo = "elsmr/erf", WORKFLOW: workflow = "elsmr/erf/.github/workflows/release.yml@refs/heads/master", ENVIRONMENT: environment = "release" } = process.env;
  const issuer = "https://token.actions.githubusercontent.com";
  const raw = (text: string) => `DER:${Buffer.from(text).toString("hex")}`;
  const id = "1.3.6.1.4.1.57264.1";
  certificate("workflow", "sigstore", [
    "keyUsage=critical,digitalSignature",
    "extendedKeyUsage=codeSigning",
    `subjectAltName=critical,URI:https://github.com/${workflow}`,
    `${id}.1=${raw(issuer)}`,
    `${id}.5=${raw(repo)}`,
    `${id}.8=ASN1:UTF8String:${issuer}`,
    `${id}.12=ASN1:UTF8String:https://github.com/${repo}`,
    `${id}.23=ASN1:UTF8String:${environment}`,
  ]);
  const index = fs.readFileSync(file, "utf8");
  const bundle = {
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial: { certificate: { rawBytes: der("workflow.crt") }, tlogEntries: [] },
    messageSignature: {
      messageDigest: { algorithm: "SHA2_256", digest: createHash("sha256").update(index).digest("base64") },
      signature: createSign("sha256").update(index).sign(fs.readFileSync(at("workflow.key")), "base64"),
    },
  };
  fs.writeFileSync(at(name), JSON.stringify({ index, bundle }));
}

/** Without an end, for a reader that would believe it. */
const endless = (seconds: number) =>
  new ReadableStream({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      controller.enqueue(new Uint8Array(65_536).fill(32));
    },
  });

function serve() {
  const redirect = (Location: string) => new Response(null, { status: 302, headers: { Location } });
  const answers: Record<string, () => Response> = {
    down: () => new Response("", { status: 503 }),
    redirect: () => redirect("https://github.com/index.json"),
    endless: () => new Response(endless(0)),
    slow: () => new Response(endless(1)),
    clock: () => new Response(Bun.file(at("index.json")), { headers: { Date: new Date(Date.now() + 3 * 86_400_000).toUTCString() } }),
  };
  Bun.serve({
    port: Number(process.env.PORT ?? 443),
    hostname: "127.0.0.1",
    idleTimeout: 0,
    tls: { cert: Bun.file(at("server.crt")), key: Bun.file(at("server.key")) },
    fetch(request) {
      const { host, pathname } = new URL(request.url);
      const mode = fs.existsSync(at("mode")) ? fs.readFileSync(at("mode"), "utf8").trim() : "";
      if (host === HOSTS[0] && pathname === "/elsmr/erf/releases/index.json") return answers[mode]?.() ?? new Response(Bun.file(at("index.json")));
      if (host === HOSTS[0] && pathname === "/elsmr/erf/releases/apps.json" && fs.existsSync(at("apps.json"))) return new Response(Bun.file(at("apps.json")));
      const commit = /^\/elsmr\/erf\/archive\/([0-9a-f]{40})\.tar\.gz$/.exec(pathname)?.[1];
      if (host === HOSTS[1] && commit && fs.existsSync(at(`${commit}.tar.gz`))) return new Response(Bun.file(at(`${commit}.tar.gz`)));
      // GitHub keeps a release's files somewhere else.
      const version = /^\/elsmr\/erf\/releases\/download\/v([\d.]+)\/erf\.tar\.gz$/.exec(pathname)?.[1];
      if (host === HOSTS[1] && version) return redirect(`https://${HOSTS[2]}/${version}.tar.gz`);
      if (host === HOSTS[1] && pathname === "/index.json") return new Response(Bun.file(at("index.json")));
      if (host === HOSTS[2]) return new Response(Bun.file(at(pathname.slice(1))));
      return new Response("", { status: 404 });
    },
  });
}

if (command === "make") make();
if (command === "sign") sign();
if (command === "serve") serve();
