import { type HomeDnsInfo, PUBLIC_DNS } from "@erf/contract/request.ts";
import { sentence, t } from "@erf/contract/text.ts";
import { type Call, call, type Command, confirm, isSame, untilDone } from "./command.ts";
import { boxName } from "./people.ts";

const WHERE = (["fritz", "unifi", "asus", "tplink", "other", "cant"] as const).map((router) => `  ${t(`homeDns.where.${router}`)}`).join("\n");

const infoNow = () => call<HomeDnsInfo>("home-dns");

/** Once the change before is done: until then it says what was. */
async function infoSettled() {
  await untilDone(async () => ((await infoNow()).busy ? undefined : null));
  return infoNow();
}

async function describe({ isOn, ip, devices, app, apps, isAway, problem, busy, failure }: HomeDnsInfo) {
  const box = await boxName();
  if (busy) return t(`homeDns.busy.${busy === "on" && isOn ? "change" : busy}`);
  const failed = failure ? [`! The last change did not work: ${sentence(failure)}`] : [];
  if (!isOn) return [`Off. What it is for: ${t("homeDns.off", { box })}`, ...failed].join("\n");
  const name = apps.find(({ id }) => id === app)?.name ?? app;
  const others = apps.filter(({ id }) => id !== app);
  const [second, other] = PUBLIC_DNS;
  const asked = devices === null ? [] : [devices === 0 ? t("homeDns.nobody") : t("homeDns.devices", { count: devices, box })];
  return [
    ["On.", ...asked].join(" "),
    ...failed,
    ...(problem ? [`! ${t(`homeDns.${problem}`, { box })}`] : []),
    ...(name && isAway ? [`! ${t("homeDns.away", { app: name, box })}`] : []),
    "",
    `${t("homeDns.who")}: ${name ? `${name}. ${t("homeDns.who.app")} To let ${box} answer: erf dns change --app none` : `${box}. ${t("homeDns.who.box")}`}`,
    ...others.map(({ id, name }) => `To let ${name} answer: erf dns change --app ${id}`),
    ...(ip
      ? [
          "What has to be in your router, where only you can set it:",
          `  ${t("homeDns.server")}: ${ip}`,
          `    ${t("homeDns.fixed", { box })}`,
          `  ${t("homeDns.second")}: ${second}`,
          `    ${[t("homeDns.second.text", { other, box }), ...(name ? [t("homeDns.second.blocks", { app: name })] : [])].join(" ")}`,
          `  ${t("homeDns.where")} erf dns on --help`,
        ]
      : ["! The box is on no network."]),
  ].join("\n");
}

async function show() {
  const info = await infoNow();
  return { text: await describe(info), json: info };
}

async function change({ say }: Call, path: string, body: unknown, meanwhile: string, isDone: (info: HomeDnsInfo) => boolean) {
  await call(`home-dns/${path}`, body);
  say(meanwhile);
  await untilDone(async () => {
    const info = await infoNow();
    return info.busy ? undefined : (info.failure ?? (isDone(info) ? null : "The box did not do it: journalctl -u erf-apply says why."));
  });
  return show();
}

async function turnOn(given: Call) {
  if ((await infoSettled()).isOn) return show();
  return change(given, "on", {}, t("homeDns.busy.on"), ({ isOn }) => isOn);
}

async function turnOff(given: Call) {
  const { isOn, ip } = await infoSettled();
  if (!isOn) return show();
  await confirm(given, t("homeDns.turnOff.text", { ip: ip ?? (await boxName()) }));
  return change(given, "off", {}, t("homeDns.busy.off"), ({ isOn }) => !isOn);
}

async function pick(given: Call) {
  const asked = given.values.app!;
  const info = await infoSettled();
  if (!info.isOn) throw new Error("Names at home are off. First: erf dns on");
  if (asked === "none") return info.app === null ? show() : change(given, "app", { app: null }, t("homeDns.busy.change"), ({ app }) => app === null);
  const found = info.apps.find(({ id }) => id === asked) ?? info.apps.find(({ name }) => isSame(name, asked));
  if (!found) {
    const able = info.apps.map(({ id }) => id).join(", ");
    throw new Error(`${asked} can't answer for the home. ${able ? `What can: ${able}` : "No app on this box can; AdGuard Home is one that does"}`);
  }
  if (info.app === found.id) return show();
  await confirm(given, t("homeDns.app.text", { app: found.name }));
  return change(given, "app", { app: found.id }, t("homeDns.busy.change"), ({ app }) => app === found.id);
}

export const DNS: Command[] = [
  { name: "dns", does: "show whether the box tells devices at home where your apps are, who answers them, and what to set in your router", examples: ["erf dns"], routes: ["GET home-dns"], run: show },
  {
    name: "dns on",
    does: "let devices at home find your apps, also when the internet is down; takes one change in your router",
    more: `For all other names, the box asks who your router says. What to set in your router: erf dns\n\n${t("homeDns.where")}\n${WHERE}`,
    examples: ["erf dns on"],
    routes: ["POST home-dns/on"],
    run: turnOn,
  },
  {
    name: "dns off",
    options: { yes: "don't ask" },
    does: "stop answering the devices at home; first take the box out of your router",
    examples: ["erf dns off"],
    asks: "yes, without --yes",
    routes: ["POST home-dns/off"],
    run: turnOff,
  },
  {
    name: "dns change",
    options: { "app <app or none>": "which app answers; with none, the box itself", yes: "don't ask" },
    needs: ["app"],
    does: "let an app answer the devices at home, for example to block ads; with none, the box does again",
    more: "The app then sees every website that a device at home looks up, and can send that device elsewhere. If it stops, the box answers until it is back.",
    examples: ["erf dns change --app adguard", "erf dns change --app none"],
    asks: "yes for an app, without --yes",
    routes: ["POST home-dns/app"],
    run: pick,
  },
];
