// bun checks/18-look.ts   Whatever colour someone picks, buttons can be seen and read: packages/contract/look.ts.
import assert from "node:assert/strict";
import { contrast, isDark, primaryFor, themeCss } from "@erf/contract/look.ts";

const steps = Array.from({ length: 16 }, (_, i) => (i * 17).toString(16).padStart(2, "0"));
const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
for (const color of colors) {
  const tile = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
  assert(contrast(tile, isDark(color) ? [255, 255, 255] : [0, 0, 0]) >= 4.5, `an icon on ${color} can't be seen`);
  for (const [mode, surface] of [["light", [255, 255, 255]], ["dark", [24, 24, 24]]] as const) {
    const { primary, hover, text } = primaryFor(color, mode);
    assert(contrast(primary, surface) >= 3, `${color} can't be seen in ${mode}`);
    assert(contrast(primary, text) >= 4.5 && contrast(hover, text) >= 4.5, `text on ${color} can't be read in ${mode}`);
  }
}
assert.equal(themeCss({ name: null, color: null }), "", "nothing chosen, nothing changed");
assert.match(themeCss({ name: null, color: "#0b5cad" }), /--primary: #0b5cad/, "a fine colour stays as it is");
console.log(`ok: ${colors.length} colours`);
