// Ann changes her box itself, in a shell, as docs/changes.md says. What she doesn't commit is gone at the next change to an app, and
// the box says so before that. Needs a box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { claims } from "../person.ts";

setDefaultTimeout(300_000);

await onBox(`write_app /etc/nixos/apps/notes 9984 $(image busybox) "exec httpd -f -p 9984 -h /etc"; switch`);
const ann = await claims("Ann");

/** In a root shell, in the folder of the box's settings. */
const types = (text: string) => onBox(`cd /etc/nixos; ${text}`);
/** host.nix with one more line, which makes /etc/by-hand. */
const edits = (text: string) => types(`sed -i '$ s|}$|  environment.etc.by-hand.text = "${text}"; }|' host.nix`);
const byHand = () => onBox("cat /etc/by-hand 2> /dev/null || echo none");
const messages = async () => (await ann.seesBox()).notices!.filter(({ kind }) => kind === "unsaved");
/** What it is about, if it is there. */
const unsaved = async () => (await messages()).flatMap((notice) => (notice.kind === "unsaved" ? notice.files : []));
const changesAnApp = async (action: "install" | "remove") => {
  await ann.does(`apps/notes/${action}`);
  expect((await ann.app("notes")).failure).toBeNull();
};

test("a shell says what lasts, and nothing else does", async () => {
  await onBox(`rm -f /root/by-hand*; ssh-keygen -q -t ed25519 -N "" -C by-hand -f /root/by-hand; erf ssh-keys add --person Ann < /root/by-hand.pub`);
  const how = "-F none -i /root/by-hand -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR";
  const hint = "/etc/nixos/host.nix";
  expect(await onBox(`echo exit | ssh -tt ${how} admin@127.0.0.1 2>&1`)).toContain(hint);
  expect(await onBox(`ssh ${how} admin@127.0.0.1 echo only this 2>&1`)).toBe("only this");
  expect(await onBox(`ssh -tt ${how} admin@127.0.0.1 echo only this 2>&1 < /dev/null`)).toBe("only this");
  expect(await onBox(`scp ${how} /root/by-hand.pub admin@127.0.0.1:by-hand 2>&1; cmp /root/by-hand.pub /home/admin/by-hand 2>&1`)).toBe("");
  const screen = await onBox(`getty=$(systemctl cat getty@tty2 | sed -n 's/^ExecStart=\\(.\\)/\\1/p' | tail -n 1)
    { sleep 5; printf "exit\\n"; } | timeout 20 script -qc "\${getty%%%I*} - linux" /dev/null || true`);
  expect(screen).toContain(hint);
});

test("a change that she only tried is gone at the next change to an app, and the box says so", async () => {
  expect(await unsaved()).toEqual([]);
  await edits("tried");
  await until("a message", async () => (await unsaved()).length > 0, 10);
  expect(await messages()).toMatchObject([{ level: "info", canDismiss: true, files: ["host.nix"] }]);
  expect(await onBox("erf messages")).toContain("git commit -am");
  // Nothing is broken while she tries something.
  expect(await onBox("erf status --json | jq .isFine")).toBe("true");
  await types("nixos-rebuild test --flake .#box 2> /dev/null");
  expect(await byHand()).toBe("tried");

  await changesAnApp("install");
  expect(await byHand()).toBe("none");
  expect(await types("git diff --name-only HEAD; grep -c by-hand host.nix")).toBe("host.nix\n1");
  expect(await unsaved()).toEqual(["host.nix"]);
});

test("one that she saves stays", async () => {
  await types('git commit -qam "why"; nixos-rebuild switch --flake .#box 2> /dev/null');
  expect(await unsaved()).toEqual([]);
  // The box writes in the same folder for this, which is no message.
  const seen = { all: [] as unknown[], isDone: false };
  const looking = (async () => {
    while (!seen.isDone) seen.all.push(...(await messages()));
  })();
  await changesAnApp("remove");
  seen.isDone = true;
  await looking;
  expect(seen.all).toEqual([]);
  expect(await byHand()).toBe("tried");
});

test("she goes back, and sets a change aside", async () => {
  await types("git revert --no-edit $(git log -1 --format=%h host.nix) > /dev/null; nixos-rebuild switch --flake .#box 2> /dev/null");
  expect(await byHand()).toBe("none");

  // Nix doesn't see a new file before git does.
  await types(`echo '{ environment.etc.by-hand.text = "apart"; }' > by-hand.nix; sed -i 's|^    ./test-registry.nix|&\\n    ./by-hand.nix|' host.nix`);
  expect(await types("nixos-rebuild test --flake .#box > /dev/null 2>&1 && echo works || echo fails")).toBe("fails");
  await types("git add by-hand.nix");
  expect(await unsaved()).toEqual(["by-hand.nix", "host.nix"]);
  await types("git stash > /dev/null");
  expect(await unsaved()).toEqual([]);
  expect(await types("git stash pop > /dev/null; git diff --name-only HEAD")).toBe("by-hand.nix\nhost.nix");
  await types("git stash > /dev/null; git stash drop > /dev/null");
});
