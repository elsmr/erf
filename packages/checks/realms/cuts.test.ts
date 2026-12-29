// The power goes off while the box downloads an app, or removes a part of one. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { isUp, put, switches } from "./begin.ts";

setDefaultTimeout(300_000);
await put("cut", `  web:
    image: ${await onBox("image jackett")}
    restart: unless-stopped
    environment: { PUID: 0, PGID: 0 }
    ports: ["9994:9117"]`);
await switches();
const ann = await claims("Ann");
await ann.installs("cut");
const comesBack = () => until("the app is up", () => isUp("cut"), 60);

const FILES = "/var/lib/check-cut.md5";
/** Of every file in the image, to compare with after a power cut. */
const sumFiles = (to: string) => onBox(`d cut exec cut-web-1 find /app /usr /bin /lib -xdev -type f -exec md5sum {} + > /tmp/files; sort -k 2 /tmp/files > ${to}; wc -l < ${to}`);
expect(Number(await sumFiles(FILES)), "control: there are files").toBeGreaterThan(1000);

test("the disk and Docker keep things in the order they were saved in", async () => {
  expect((await onBox("findmnt -no OPTIONS /data")).split(",")).toContain("notreelog");
  const config = await onBox(`containerd=$(readlink /proc/$(pgrep -u erf-cut -x containerd)/exe)
    $containerd --config /run/user/$(id -u erf-cut)/docker/containerd/containerd.toml config dump`);
  expect(config).toContain("sync_fs = true");
});

test("just after a container was removed: that undoes nothing from before what was saved, and the app comes back", async () => {
  const dir = "/data/check-order";
  // Docker saves that a container is gone, not that its folder is.
  await cutPowerDuring(`mkdir -p ${dir}/old; echo 0 > ${dir}/saved; sync
    d cut rm -f cut-web-1 > /dev/null
    mkdir ${dir}/new; touch ${dir}/new/file; rmdir ${dir}/old
    echo 1 > ${dir}/saved; sync -d ${dir}/saved
    echo cue; sleep 60`);
  expect(await onBox(`cat ${dir}/saved`), "control: what was saved").toBe("1");
  expect(await onBox(`cd ${dir}; ls -d new/file old 2> /dev/null || true`)).toBe("new/file");
  await onBox(`rm -r ${dir}`);
  await comesBack();
});

test("in the middle of removing one, marked as dead with its folder still there: the app comes back", async () => {
  // Docker stands still then, as this takes a moment only.
  await cutPowerDuring(`config=/data/realms/cut/docker/containers/$(d cut inspect -f '{{.Id}}' cut-web-1)/config.v2.json
    docker=$(pgrep -u erf-cut -x dockerd)
    d cut rm -f cut-web-1 > /dev/null 2>&1 &
    until grep -q '"Dead":true' $config; do [ -e $config ]; done
    kill -STOP $docker
    [ -e $config ]; sync; touch /var/lib/check-dead; sync -f /var/lib/check-dead
    echo cue; sleep 60`);
  await onBox('rm /var/lib/check-dead || fail "control: the removal was over before the cut"');
  await comesBack();
});

const all = [
  ...moments([0.2, 0.6, 1.5], [0.6]).map((seconds) => ({ when: "during", seconds })),
  ...moments([0, 1, 4, 15], [1]).map((seconds) => ({ when: "after", seconds })),
];
for (const { when, seconds } of all) {
  test(`${seconds} s ${when === "during" ? "into" : "after"} the download of an app: it is installed, and nothing in it is damaged`, async () => {
    await ann.does("apps/cut/remove");
    expect((await ann.app("cut")).enabled).toBe(false);
    // Asked for as the dashboard does it: from here it would be too late to see the download begin.
    await cutPowerDuring(`settled; dir=/run/erf/requests
      runuser -u erf -- sh -c "echo '{\\"app\\":\\"cut\\",\\"enabled\\":true,\\"running\\":true}' > $dir/.cut.tmp && mv $dir/.cut.tmp $dir/cut$(date +%s).json"
      downloading() { nft list set inet erf downloading | grep -q elements; }
      until downloading; do sleep 0.02; done
      ${when === "during" ? "" : "while downloading; do sleep 0.02; done"}
      sleep ${seconds}; echo cue; sleep 60`);
    expect(await ann.app("cut")).toMatchObject({ enabled: true, running: true, failure: null });
    await comesBack();
    await sumFiles("/tmp/sums");
    expect(await onBox(`diff ${FILES} /tmp/sums > /tmp/damage || [ $? = 1 ]; head -n 20 /tmp/damage`), "the files of the image").toBe("");
    expect(await onBox("btrfs device stats /data | awk '{ n += $2 } END { print n }'"), "errors that btrfs found").toBe("0");
  });
}
