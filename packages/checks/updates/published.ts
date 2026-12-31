// Apps in a signed list of their own, from the stand-in for GitHub.
import { onBox, putFile } from "../box.ts";
import { type Image, MADE } from "../versions.ts";
import type { asGithub } from "./begin.ts";

type Listed = { app: string; version: string; commit: string; narHash: string; files: Record<string, string>; [more: string]: unknown };
export type Repo = { commit: string; narHash: string; files: Record<string, Record<string, string>> };
/** Who signs the list of apps. */
export const SIGNER = { WORKFLOW: "elsmr/erf/.github/workflows/apps.yml@refs/heads/master", ENVIRONMENT: "apps" };

/** For the shell: an app in a repo, with a number of its own. */
export const app = (id: string, port: number, version: string, { more = "", image = "busybox", serve = `exec httpd -f -p ${port} -h /etc` }: { more?: string; image?: Image; serve?: string } = {}) =>
  `write_app $dir/apps/${id} ${port} $(image ${image}) "${serve}" '${more}'; sed -i 's/^version = .*/version = "${version}"/' $dir/apps/${id}/app.toml`;

/** erf's repo as it was at a commit, whose number is that letter 40 times. `script`: for the shell, in which $dir is that repo. */
export async function makeRepo(letter: string, script: string): Promise<Repo> {
  const commit = letter.repeat(40);
  const said = await onBox(`dir=/tmp/erf-${commit}; rm -rf $dir; mkdir -p $dir/apps; ${script}
    nix hash path $dir; tar -czf ${MADE}/${commit}.tar.gz -C /tmp erf-${commit}; cd $dir/apps; sha256sum */*; rm -r $dir`);
  const [narHash = "", ...lines] = said.split("\n");
  const all = lines.map((line) => /^(\w+) +(.+)\/(.+)$/.exec(line)!.slice(1) as [string, string, string]);
  const files = Object.fromEntries(all.map(([, id]) => [id, Object.fromEntries(all.filter(([, other]) => other === id).map(([hash, , name]) => [name, hash]))]));
  return { commit, narHash, files };
}
export const listed = (app: string, version: string, { commit, narHash, files }: Repo, more: object = {}): Listed => ({
  app, version, date: "2027-01-11", manifestVersion: 1, uid: 40001, secrets: [], images: [], commit, narHash, files: files[app] ?? {}, ...more,
});

export const publisher = (github: Awaited<ReturnType<typeof asGithub>>["github"]) => async (serial: number, apps: Listed[], signer: Record<string, string> = SIGNER) => {
  await putFile(`${MADE}/apps`, JSON.stringify({ serial, signed: new Date().toISOString(), apps }));
  await github(`sign ${MADE} ${MADE}/apps`, ["NAME=apps.json", ...Object.entries(signer).map(([name, value]) => `${name}=${value}`)].join(" "));
};
/** As if a day went by. Twice, as erf-apply can be busy with something from before the look. */
export const looks = () => onBox(`settled; rm -f /var/lib/erf/{updates.json,apps-taken}; systemctl start erf-updates
  for _ in 1 2; do systemctl start erf-apply; settled; done`);
/** `{ notes: "1.0-1" }` */
export const versionsInGit = async () =>
  JSON.parse(await onBox(`git -C /etc/nixos show HEAD:apps.lock 2> /dev/null | jq -c 'map_values(.version)' || true`) || "{}") as Record<string, string>;
