import type { PersonInfo, SshKey } from "@erf/contract/request.ts";
import { parseKey } from "@erf/common/ssh.ts";
import { formatDate, t } from "@erf/contract/text.ts";
import { ask, type Call, call, type Command, confirm, WrongUse } from "./command.ts";
import { boxName, findOne, findPerson, labelOf } from "./people.ts";

/** `personName`: null for one from the installation. */
type Key = SshKey & { personName: string | null };

async function listKeys(): Promise<Key[]> {
  const [keys, people] = await Promise.all([call<SshKey[]>("ssh-keys"), call<PersonInfo[]>("people")]);
  return keys.map((key) => ({ ...key, personName: key.person && (people.find(({ id }) => id === key.person)?.name ?? "") }));
}

const describe = ({ personName, added }: Key) => `${personName ?? "From the installation"}${added === null ? "" : `  ${t("ssh.added", { date: formatDate(added) })}`}`;

async function list() {
  const keys = await listKeys();
  return { text: keys.map((key) => `${labelOf(keys, key)}  ${describe(key)}`).join("\n") || "There are no SSH keys.", json: keys };
}

async function add({ values }: Call, given?: string) {
  const { id, name } = await findPerson(values.person!);
  const key = given ?? (await ask("Public key, such as ssh-ed25519 AAAA…: "));
  if (!key.trim()) throw new WrongUse("What is missing: the public key");
  await call(`people/${id}/ssh-key`, { key });
  const added = (await listKeys()).find((one) => one.id === parseKey(key)?.id);
  return { text: `${added?.name ?? "The key"} is added. ${t("ssh.add.text", { name, box: await boxName() })}`, json: added };
}

async function remove(given: Call, asked: string) {
  const keys = await listKeys();
  const { id, name, personName } = findOne(keys, asked, describe, `There is no SSH key called ${asked}. The ones there are: erf ssh-keys`);
  const box = await boxName();
  const why = [
    t("removeKey.title", { key: personName ? `${name} of ${personName}` : name }),
    t("removeKey.text", { box }),
    ...(personName === null ? ["It is from the installation, and can’t be added again."] : []),
    ...(keys.length === 1 ? [t("ssh.last", { box })] : []),
  ];
  await confirm(given, why.join(" "), name);
  await call(`ssh-keys/${id}/remove`, {});
  return { text: `${name} is removed.`, json: { name, personName, removed: true } };
}

export const SSH_KEYS: Command[] = [
  { name: "ssh-keys", does: "show the SSH keys that let someone in on the command line, and whose they are", examples: ["erf ssh-keys"], routes: ["GET ssh-keys"], run: list },
  {
    name: "ssh-keys add",
    args: ["[public key]"],
    options: { "person <name>": "whose it is" },
    needs: ["person"],
    does: "let an Admin in over SSH, where they can do everything",
    more: "The public key is the one line in a file such as id_ed25519.pub, between quotes. They then use: ssh admin@<this box>",
    examples: ['erf ssh-keys add "ssh-ed25519 AAAA… ann@laptop" --person Ann', "erf ssh-keys add --person Ann < id_ed25519.pub"],
    asks: "the public key if you don't give it; also from a pipe",
    routes: ["POST people/:id/ssh-key"],
    run: add,
  },
  {
    name: "ssh-keys remove",
    args: ["<key>"],
    options: { yes: "don't ask" },
    does: "remove an SSH key and end what is open with it, after asking",
    more: "With more keys of that name, use the code that erf ssh-keys shows behind it.",
    examples: ["erf ssh-keys remove ann@laptop"],
    asks: "its name, without --yes",
    isFinal: true,
    routes: ["POST ssh-keys/:id/remove"],
    run: remove,
  },
];
