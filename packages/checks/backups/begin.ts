// What the checks of backups begin with: two apps, and three places for their backups that are all on the box itself.
import type { BackupInfo } from "@erf/contract/request.ts";
import { onBox, putFile, until } from "../box.ts";
import { claims, type Person } from "../person.ts";

export type App = "jackett" | "counter";
type Place = "offsite" | "s3" | "usb" | "extra";
export const PLACES = ["offsite", "s3", "usb"] as const;

export const SECRETS = "/var/lib/erf/secrets";
export const CODE = `${SECRETS}/recovery-code`;
export const JACKETT = "/data/apps/jackett/config";
export const COUNTER = "/data/apps/counter";
/** Of the disk. */
export const UUID = "24242424-2424-2424-2424-242424242424";
/** What an SFTP server or S3 server asks for. */
export const signInOf = (place: Place) => `${SECRETS}/$(hostname)-backup-${place}`;

const HERE = "/var/lib/check-backups";
/** Where the S3 server and the SFTP server keep it. */
export const S3 = `${HERE}/s3`;
export const VAULT = "/home/vault";

/** Always writes a before b. It has a password that the box made, and a folder that is not backed up. */
export async function putCounter(id: string, port: number) {
  const dir = `/var/lib/erf-src/apps/${id}`;
  await putFile(`${dir}/compose.yml`, `name: ${id}
services:
  web:
    image: ${await onBox("image busybox")}
    restart: unless-stopped
    stop_grace_period: 1s
    ports: ["${port}:${port}"]
    volumes: ["./files:/files"]
    environment: { TOKEN: "\${TOKEN}" }
    command: ["sh", "-c", "httpd -p ${port} -h /etc; n=0; while :; do n=$$((n + 1)); for to in a b; do echo $$n > /files/.x; mv /files/.x /files/$$to; done; sleep 0.01; done"]`);
  await putFile(`${dir}/app.toml`, `manifestVersion = 1
version = "1.0-1"
uid = ${30_000 + port}
name = "${id}"
ports.web.port = ${port}
secrets.TOKEN = "\${hex:32}"
folders."files/big".kind = "media"`);
  await onBox(`cp /var/lib/erf-src/apps/jackett/icon.png ${dir}/; nix flake update erf --flake /etc/nixos 2> /dev/null`);
}

async function putPlaces() {
  await onBox(`mkdir -p ${S3}/box
    ssh-keygen -q -t ed25519 -N "" -f ${signInOf("offsite")}
    echo key:secret > ${signInOf("s3")}; chmod 600 ${SECRETS}/*-backup-*
    truncate -s 2G ${HERE}/usb.img; mkfs.ext4 -q -U ${UUID} ${HERE}/usb.img
    cp /etc/nixos/host.nix /etc/nixos/host-base.nix`);
  await putFile("/etc/nixos/host.nix", `{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  users.users.vault = {
    isNormalUser = true;
    # A switch fails if a user's last session ends meanwhile, and every commit makes a backup that signs in here.
    linger = true;
    password = "letmein";
    openssh.authorizedKeys.keys = [ "${await onBox(`cat ${signInOf("offsite")}.pub`)}" ];
  };
  users.users.mallory = { isNormalUser = true; password = "theirs"; };
  services.openssh.extraConfig = "Match User vault\\nPasswordAuthentication yes";
  security.pam.services.sshd.unixAuth = pkgs.lib.mkForce true;
  systemd.services.check-s3 = {
    wantedBy = [ "multi-user.target" ];
    script = "exec \${pkgs.rclone}/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 ${S3}";
  };
  systemd.services.check-usb = {
    wantedBy = [ "multi-user.target" ];
    serviceConfig.RemainAfterExit = true;
    script = "\${pkgs.util-linux}/bin/losetup -f ${HERE}/usb.img";
  };
  erf.backup.places = {
    offsite.repository = "sftp://vault@127.0.0.1:22/backups";
    s3.repository = "s3:http://127.0.0.1:9024/box";
    usb.disk = "${UUID}";
  };
}`);
  await onBox(`rm ${signInOf("offsite")}.pub`);
}

/** With the settings of the box saved, and nothing of the apps yet. */
export async function begin() {
  await putPlaces();
  await putCounter("counter", 9990);
  await onBox(`cd /etc/nixos; jq '.apps = { jackett: { enabled: true }, counter: { enabled: true } }' state.json > /tmp/state.json; cp /tmp/state.json state.json
    git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: a check of backups"
    # An app without its image fails to start; erf-apply gets that, below.
    nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || tail -n 1 /tmp/switch.log
    systemctl restart erf-dashboard
    # The registry can be too busy for a moment, and by itself erf-apply tries again only after 10 minutes.
    for _ in $(seq 5); do systemctl start erf-apply; settled; ! systemctl is-active -q erf-app-jackett || break; sleep 30; done`);
  for (const app of ["jackett", "counter"] as const) await answers(app);
  const ann = await claims("Ann");
  await savesSettings();
  return ann;
}

/** With things in the apps, and those in a backup at each place. */
export async function beginWithBackups() {
  const ann = await begin();
  await fills();
  await ann.does("backups");
  await isBackedUp(ann);
  return ann;
}

/** What is in the table of Jackett: 1. */
export async function fills() {
  await sql("create table t (n); insert into t values (1)");
  await onBox(`head -c 20000000 /dev/urandom > ${JACKETT}/big; chown -R 39117:39117 ${JACKETT}
    mkdir ${COUNTER}/files/big; echo kept > ${COUNTER}/files/big/x`);
}

export const sql = (query: string) => onBox(`$(nix build --no-link --print-out-paths nixpkgs#sqlite.bin)/bin/sqlite3 ${JACKETT}/check.db "${query}"`);
export const rows = () => sql("select group_concat(n) from t");
export const tokenOfCounter = () => onBox("in_app counter printenv TOKEN");

/** Its service too: before that is through, Docker can have started the container from before, with its old password. */
export const answers = (app: App) => onBox(`until_true systemctl is-active -q erf-app-${app}; until_true curl -s -o /dev/null localhost:${{ jackett: 9117, counter: 9990 }[app]}`);
export const backsUp = () => onBox("systemctl start erf-backup");
export const savesSettings = () => onBox("systemctl start erf-backup-config");
export const isBackedUp = (ann: Person) => until("the backup is over", async () => !(await ann.seesBackups()).running);
/** Also with its settings saved, which begins a moment after a change. */
export const settled = () => onBox(`settled; sleep 2; while [ "$(systemctl show -P ActiveState erf-backup-config)" = activating ]; do sleep 0.5; done`);

const codesOf = (all: Record<string, { warning: { code: string } | null }>) => Object.fromEntries(Object.entries(all).map(([id, { warning }]) => [id, warning?.code ?? null]));
/** The codes of the warnings; null for what is fine. */
export const troubles = ({ places, apps, config }: BackupInfo) => ({ places: codesOf(places), apps: codesOf(apps), config: config.warning?.code ?? null });
export const FINE = { places: { offsite: null, s3: null, usb: null }, apps: { jackett: null, counter: null }, config: null };

/** As someone would who has only the recovery sheet and the sign-in. `code`: the file with it. */
export const restic = (place: Place, command: string, code = CODE) =>
  onBox(`place=$(jq -r .places.${place}.repository /etc/erf/backup.json); sftp=()
    [ ${place} != offsite ] || sftp=(-o "sftp.args=-F none -i ${signInOf("offsite")} -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/dev/null")
    AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat ${code}) \
      $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r "$place" "\${sftp[@]}" ${command}`);
export const countOf = async (place: Place, tag: string, code?: string) => (JSON.parse(await restic(place, `snapshots --json --tag ${tag}`, code)) as unknown[]).length;
