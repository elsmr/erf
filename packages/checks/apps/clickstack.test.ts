// Skoop of the catalog, as it is, sends its telemetry to ClickStack, with only what someone set in erf. Until ERF-135 puts ClickStack in
// the catalog it is a throwaway app here. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";
import { CATALOG } from "./begin.ts";

setDefaultTimeout(900_000);
const KEY = "11111111-2222-4333-8444-555555555555";
await putFile(`${CATALOG}/clickstack/app.toml`, `manifestVersion = 2
version = "2.49.0-1"
uid = 48080
name = "ClickStack"
startTimeout = 300
limits.memory = "70%"
ports.web.port = 8080
ports.otlp = { port = 4318, type = "api", name = "For telemetry" }`);
await putFile(`${CATALOG}/clickstack/compose.yml`, `name: clickstack
services:
  web:
    image: clickhouse/clickstack-all-in-one:2.49.0@sha256:c400dd03ce2826c73f0a72e6e09e0ccdccb1afdaaee2b4bd82fe8f9667498264
    restart: unless-stopped
    ports: ["8080:8080", "4318:4318"]
    environment: { INGESTION_API_KEY: "${KEY}" }
    volumes: ["./data:/var/lib/clickhouse", "./db:/data/db"]`);
await onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
const ann = await claims("Ann");
const spans = async (where = "1") => Number(await onBox(`d clickstack exec clickstack-web-1 clickhouse-client -q "select count() from default.otel_traces where ServiceName like '%skoop%' and (${where})" 2> /dev/null || echo 0`));
const skoop = () => onBox("sha256sum /var/lib/erf-src/apps/skoop/* | sha256sum");

test("both are installed, and nothing comes in yet", async () => {
  await ann.installs("clickstack");
  await ann.installs("skoop");
  expect((await ann.sees("apps/skoop")).parts.map((one: { name: string }) => one.name)).toEqual(["folders", "skoop"]);
  expect(await spans()).toBe(0);
});

test("Skoop may use ClickStack, and gets the three variables", async () => {
  const before = await skoop();
  await ann.does("apps/skoop/network", { egress: { apps: ["clickstack"] } });
  await ann.app("skoop");
  await ann.confirms();
  await ann.does("apps/skoop/variables", {
    variables: {
      "skoop/OTEL_EXPORTER_OTLP_ENDPOINT": { value: "http://clickstack:4318", secret: false },
      "skoop/OTEL_EXPORTER_OTLP_HEADERS": { value: `authorization=${KEY}` },
      "skoop/OTEL_RESOURCE_ATTRIBUTES": { value: "deployment.environment=home", secret: false },
    },
  });
  expect((await ann.app("skoop")).failure).toBeNull();
  expect(await skoop()).toBe(before);
  console.log(await onBox("jq -c .apps.skoop /etc/nixos/state.json"));
});

test("a search in Skoop is a trace in ClickStack", async () => {
  const functions = "S=; app=skoop port=5700 uid=$(id -u erf-skoop) scheme=Bearer token=; eval \"$(sed -n '/^json()/p; /^skoop_asks()/,/^skoop_has()/p' /var/lib/erf-src/checks/182-catalog.sh | sed '$d')\"";
  const status = await onBox(`${functions}
    until_true curl -sf -o /dev/null localhost:5700/health
    skoop_enters /oauth/claim "{\\"token\\":\\"$(cat /data/apps/skoop/config/setup.code)\\",\\"name\\":\\"ann\\",\\"password\\":\\"correct horse\\"}" > /dev/null
    skoop_sign_in
    skoop_asks "/api/search?q=night+of+the+living+dead" -o /dev/null -w "%{http_code}"`);
  console.log("the search:", status);
  await until("the trace is there", async () => (await spans("SpanName like '%/api/search%'")) > 0, 180);
  console.log(await onBox(`d clickstack exec clickstack-web-1 clickhouse-client -q "select SpanName, ResourceAttributes['deployment.environment'], count() from default.otel_traces where ServiceName like '%skoop%' group by all order by 3 desc limit 12"`));
});
