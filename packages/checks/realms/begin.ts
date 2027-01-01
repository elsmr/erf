// What the checks of realms begin with: throwaway apps, which exist only in the box's own copy of erf.
import { onBox, putFile } from "../box.ts";

const SOURCE = "/var/lib/erf-src";
const PORTS = { closed: 9991, bare: 9992, guest: 9993, cut: 9994, link: 9995, homely: 9996, slow: 9997, neighbour: 9998, jackett: 9117 };
export type App = keyof typeof PORTS;

/** `services`: of its compose.yml. `settings`: more lines for its app.toml. The box has it after `switches`, or an update. */
export async function put(app: Exclude<App, "jackett">, services: string, settings = "", startTimeout = 60) {
  const dir = `${SOURCE}/apps/${app}`;
  await putFile(`${dir}/compose.yml`, `name: ${app}\nservices:\n${services}`);
  await putFile(`${dir}/app.toml`, `manifestVersion = 1
version = "1.0-1"
uid = ${30_000 + PORTS[app]}
name = "${app}"
ports.web.port = ${PORTS[app]}
startTimeout = ${startTimeout}
${settings}`);
}

export const BUSYBOX = await onBox("image busybox");

/** On a compose network, may talk to nobody. `every`: a line for each of its parts. Busybox does not stop when asked to. */
export const putClosed = ({ image = BUSYBOX, every = "", isHealthy = true, settings = "", startTimeout = 60 } = {}) =>
  put("closed", `  web:
    image: ${image}
    restart: unless-stopped
    ${every}
    command: ["sh", "-c", "mkdir -p /www; echo A > /www/index.html; exec httpd -f -vv -p 9991 -h /www"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    environment: { TOKEN: "\${TOKEN}", APP_URL: "\${APP_URL}" }
    healthcheck: { test: ["CMD", ${isHealthy ? '"wget", "-qO-", "http://127.0.0.1:9991/"' : '"false"'}], interval: 2s }
    stop_grace_period: 1s
  # Eats all memory there is when told to, and is back afterwards.
  hog:
    image: ${image}
    restart: unless-stopped
    ${every}
    init: true
    stop_grace_period: 1s
    command: ["sh", "-c", "until [ -e /tmp/go ]; do sleep 0.2; done; rm /tmp/go; exec tail /dev/zero"]`,
  `limits.memory = "300M"
secrets.TOKEN = "\${hex:32}"
${settings}`, startTimeout);

/** On the box's network, may talk to nobody either. */
export const putBare = () => put("bare", `  web:
    image: ${BUSYBOX}
    user: "0:0"
    restart: unless-stopped
    network_mode: host
    command: ["httpd", "-f", "-p", "9992", "-h", "/etc"]`, "hostNetwork = { }");

/** On the box's network, may talk to one app. */
export const putNeighbour = () => put("neighbour", `  web:
    image: ${BUSYBOX}
    user: "0:0"
    restart: unless-stopped
    network_mode: host
    command: ["httpd", "-f", "-p", "9998", "-h", "/etc"]`, "hostNetwork = { }\negress.apps.closed = { }");

/** May talk to one site, one device at home and one app. */
export const putGuest = () => put("guest", `  web:
    image: ${BUSYBOX}
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9993", "-h", "/etc"]
    stop_grace_period: 1s
    ports: ["9993:9993"]`, `[egress]
internet = { mode = "listed", names = ["example.com"] }
lan = { mode = "listed", devices = [{ id = "10.66.0.2" }] }
apps.closed = { }`);

export const switches = () => onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");

export const works = async (command: string) => (await onBox(`if { ${command}; } > /dev/null 2>&1; then echo yes; else echo no; fi`)) === "yes";
export const answers = (app: App) => works(`curl -s -m 5 -o /dev/null localhost:${PORTS[app]}`);
/** Not just whether it answers: Docker first starts the container from before by itself, and the next try of the service can stop it. */
export const isUp = async (app: App) => (await works(`systemctl is-active -q erf-app-${app}`)) && (await answers(app));
export const dockerOf = (app: App) => onBox(`pgrep -u erf-${app} -x dockerd | head -n 1`);
export const startOf = (app: App) => onBox(`d ${app} inspect -f '{{.State.StartedAt}}' ${app}-web-1`);
