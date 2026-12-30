// The picture and colour that someone chose for an app. In people.sqlite with the other settings, so in the backup. A picture
// comes from outside: only a PNG of one size gets in, and it is never served as anything else.
import { hashOf, Refused, textOf } from "@erf/common/codes.ts";
import { COLOR } from "@erf/contract/look.ts";
import { type AppInfo, type ApplyStatus, type Tile, TILE_SHAPES, TILE_SIDE } from "@erf/contract/request.ts";
import { db } from "./people.ts";

/** `file`: the name of its picture. `time`: Unix seconds, of the last change. */
type Kept = Tile & { file?: string; time: number };

/** More than any PNG of this size takes, also one that can't be made smaller. */
const MAX_PNG = 1_100_000;
/** Of a request with one, in base64. */
export const MAX_TILE_BODY = 1_500_000;
// The signature, and the start of the block with the width and height.
const PNG_START = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const [TILE, PICTURE] = ["tile:", "picture:"];
const put = (name: string, value: string | Buffer) => db.query("insert or replace into erf_setting values (?, ?)").run(name, value);
const drop = (name: string) => db.query("delete from erf_setting where name = ?").run(name);
const keptOf = (id: string) => {
  const row = db.query<{ value: string }, [string]>("select value from erf_setting where name = ?").get(TILE + id);
  return row ? (JSON.parse(row.value) as Kept) : undefined;
};

/** For AppInfo. */
export function tileOf(id: string): Pick<AppInfo, "icon" | "tile"> {
  const { color, picture, file } = keptOf(id) ?? {};
  return { ...(file && { icon: `apps/${id}/${file}` }), ...((color || picture) && { tile: { color, picture } }) };
}

/** By its address. As the apps' own icons, for anyone who has that. */
export function pictureAt(path: string): Uint8Array<ArrayBuffer> | undefined {
  const [, id, file] = /^\/apps\/([a-z0-9-]+)\/([0-9a-f]+\.png)$/.exec(path) ?? [];
  if (!id || keptOf(id)?.file !== file) return undefined;
  return db.query<{ value: Uint8Array<ArrayBuffer> }, [string]>("select value from erf_setting where name = ?").get(PICTURE + id)?.value;
}

function parsePicture(sent: unknown) {
  const { png: base64, shape: wanted } = (sent ?? {}) as Record<string, unknown>;
  const shape = TILE_SHAPES.find((one) => one === wanted);
  const png = Buffer.from(textOf(base64), "base64");
  if (png.length > MAX_PNG) throw new Refused(413, "That picture is too large");
  const isPicture = png.length > 24 && png.subarray(0, 16).equals(PNG_START) && png.readUInt32BE(16) === TILE_SIDE && png.readUInt32BE(20) === TILE_SIDE;
  if (!isPicture || !shape) throw new Refused(400, "That is not a picture that works here");
  return { png, shape };
}

export function changeTile(id: string, { color, picture }: Record<string, unknown>, isFull: () => boolean) {
  if (color === undefined && picture === undefined) throw new Refused(400, "Say what to change");
  if (color !== undefined && color !== null && !COLOR.test(textOf(color))) throw new Refused(400, "That is not a colour");
  const chosen = picture ? parsePicture(picture) : undefined;
  if (chosen && isFull()) throw new Refused(507, "The box has too little space left for a picture");
  const { time: _, ...before } = keptOf(id) ?? { time: 0 };
  const after: Omit<Kept, "time"> = {
    ...before,
    ...(color !== undefined && { color: color === null ? undefined : textOf(color) }),
    ...(picture !== undefined && { picture: chosen?.shape, file: chosen && `${hashOf(chosen.png.toString("base64")).slice(0, 32)}.png` }),
  };
  db.transaction(() => {
    if (chosen) put(PICTURE + id, chosen.png);
    else if (picture !== undefined) drop(PICTURE + id);
    if (after.color || after.file) put(TILE + id, JSON.stringify({ ...after, time: Math.floor(Date.now() / 1000) } satisfies Kept));
    else drop(TILE + id);
  })();
}

/** Goes with the app's data. Root deletes that, and says so when it is done. */
export function dropTiles(statuses: ApplyStatus[]) {
  for (const { app, patch, state, time } of statuses) {
    if (app && patch?.deleteData && state === "applied" && time >= (keptOf(app)?.time ?? Infinity)) {
      drop(TILE + app);
      drop(PICTURE + app);
    }
  }
}
