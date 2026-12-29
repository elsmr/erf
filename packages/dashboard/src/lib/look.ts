import type { Key } from "./text.ts"

/** To choose from; the box adjusts them where that is needed to see or read something. Not colours of this page itself. */
export const COLORS: { value: string; key: Extract<Key, `color.${string}`> }[] = [
  { value: "#0b5cad", key: "color.blue" },
  { value: "#0f766e", key: "color.teal" },
  { value: "#2f6b3f", key: "color.green" },
  { value: "#f2b705", key: "color.yellow" },
  { value: "#c2571a", key: "color.orange" },
  { value: "#b4342d", key: "color.red" },
  { value: "#7a4bc2", key: "color.purple" },
]

/** After a change on this or another device. */
export const reloadTheme = () => {
  const link = document.querySelector<HTMLLinkElement>('link[href^="/theme.css"]')
  if (link) link.href = `/theme.css?${Date.now()}`
}
