// Someone who uses the dashboard, as their browser asks it.
import type { BackupInfo, BoxInfo } from "@erf/contract/request.ts";
import { dashboard, onBox, until } from "./box.ts";

export const PASSWORD = "correct horse battery";

type Answer = { status: number; body: any; headers: Headers };
export type Person = ReturnType<typeof visitor>;

/** Someone with a browser, who is not signed in yet. */
export function visitor(password = PASSWORD) {
  const browser = { cookies: new Map<string, string>(), proof: "" };

  /** `proof`: whether to say that they just typed their password; see `confirms`. */
  async function ask(path: string, body?: unknown, { proof = true, signal }: { proof?: boolean; signal?: AbortSignal } = {}): Promise<Answer> {
    const answer = await fetch(`${await dashboard()}/api/${path}`, {
      signal,
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        host: "localhost",
        origin: "http://localhost",
        "x-erf": "1",
        "x-erf-proof": proof ? browser.proof : "",
        "content-type": "application/json",
        cookie: [...browser.cookies].map(([key, value]) => `${key}=${value}`).join("; "),
      },
    });
    for (const cookie of answer.headers.getSetCookie()) {
      const [, key, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      browser.cookies.set(key!, value!);
    }
    return { status: answer.status, headers: answer.headers, body: await answer.json().catch(() => null) };
  }
  /** What has to work. */
  async function does(path: string, body: unknown = {}) {
    const answer = await ask(path, body);
    if (![200, 202].includes(answer.status)) throw new Error(`${path} returned ${answer.status}: ${JSON.stringify(answer.body)}`);
    return answer.body;
  }
  async function sees(path: string) {
    const answer = await ask(path);
    if (answer.status !== 200) throw new Error(`${path} returned ${answer.status}: ${JSON.stringify(answer.body)}`);
    return answer.body;
  }
  const seesBox = () => sees("apps") as Promise<BoxInfo>;
  /** Until nothing happens to the app any more. Not for who opens it and what it reaches: that doesn't make it busy, so wait for `settled`. */
  const app = (id: string, seconds?: number) => until(`${id} is no longer busy`, async () => {
    const found = (await seesBox()).apps[id];
    return found?.busy === null && found;
  }, seconds);

  return {
    ask,
    does,
    sees,
    seesBox,
    seesBackups: () => sees("backups") as Promise<BackupInfo>,
    app,
    /** Types the password once more, which some changes ask for. */
    confirms: async () => void (browser.proof = (await does("password/confirm", { password })).proof),
    async installs(id: string) {
      await does(`apps/${id}/install`);
      const { failure } = await app(id);
      if (failure) throw new Error(`installing ${id}: ${JSON.stringify(failure)}`);
    },
  };
}

/** The first one on a box without people. Also on 0.5.0, which only takes `--yes` behind `--all`. */
export async function claims(name: string, password = PASSWORD) {
  const person = visitor(password);
  const code = /[0-9A-Z]{4,5}-[0-9A-Z]{4,5}/.exec(await onBox("erf people remove --all --yes; erf claim-code"))![0];
  await person.does("codes/use", { code, password, name, device: "laptop" });
  return person;
}
