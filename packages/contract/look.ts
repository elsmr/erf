// The colour that was chosen for the box, as CSS over the dashboard's theme.css. Served as /theme.css, to anyone: the page
// for devices that are not connected has the same look. Light or dark is not of the box, but of each browser.

import type { Look } from "./request.ts";

type Rgb = readonly [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
// What it has to stand out from: the lightest surface in light, and in dark.
const SURFACE = { light: WHITE, dark: [24, 24, 24] as Rgb };

export const COLOR = /^#[0-9a-f]{6}$/;
const parse = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
const format = (color: Rgb) => `#${color.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const mix = (from: Rgb, to: Rgb, share: number) => from.map((part, i) => part + (to[i]! - part) * share) as unknown as Rgb;

function luminance(color: Rgb) {
  const [r, g, b] = color.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
/** As WCAG counts it: 4.5 for text, 3 for the edge of a control. */
export function contrast(a: Rgb, b: Rgb) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light! + 0.05) / (dark! + 0.05);
}

const textOn = (color: Rgb) => (contrast(color, WHITE) >= contrast(color, BLACK) ? WHITE : BLACK);
/** White is easier to see on it than black. */
export const isDark = (hex: string) => textOn(parse(hex)) === WHITE;

/** The chosen colour, moved no further than it takes to see a button and to read what is on it. */
export function primaryFor(hex: string, mode: "light" | "dark") {
  const away = mode === "light" ? BLACK : WHITE;
  const steps = Array.from({ length: 21 }, (_, i) => mix(parse(hex), away, i / 20));
  const primary = steps.find((color) => contrast(color, SURFACE[mode]) >= 3) ?? away;
  const text = textOn(primary);
  // Away from the text on it, so that stays readable.
  const hover = mix(primary, text === WHITE ? BLACK : WHITE, 0.15);
  return { primary, hover, text };
}

const block = (selector: string, hex: string, mode: "light" | "dark") => {
  const { primary, hover, text } = primaryFor(hex, mode);
  return `${selector} { --primary: ${format(primary)}; --primary-hover: ${format(hover)}; --primary-foreground: ${format(text)}; }`;
};

/** `data-mode` is what someone chose for their browser: light, dark, or as the device has it. */
export function themeCss({ color }: Look): string {
  if (color === null) return "";
  return `${block(":root:root", color, "light")}
@media (prefers-color-scheme: dark) { ${block(':root:root:not([data-mode="light"])', color, "dark")} }
${block(':root:root[data-mode="dark"]', color, "dark")}
`;
}
