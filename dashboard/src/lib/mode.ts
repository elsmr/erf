export const MODES = ["system", "light", "dark"] as const
export type Mode = (typeof MODES)[number]

// Of this browser, not of the box: a phone in the dark says nothing about someone else's laptop. public/mode.js sets it
// again before the page is drawn.
const KEY = "mode"

export const readMode = (): Mode => MODES.find((mode) => mode === localStorage.getItem(KEY)) ?? "system"

export function setMode(mode: Mode) {
  if (mode === "system") localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, mode)
  document.documentElement.dataset.mode = mode
}
