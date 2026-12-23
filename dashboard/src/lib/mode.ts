import { useSyncExternalStore } from "react"

export const MODES = ["system", "light", "dark"] as const
export type Mode = (typeof MODES)[number]

// Of this browser, not of the box: a phone in the dark says nothing about someone else's laptop. public/mode.js sets it
// again before the page is drawn.
const KEY = "mode"

const readMode = (): Mode => MODES.find((mode) => mode === localStorage.getItem(KEY)) ?? "system"

const subscribe = (onChange: () => void) => {
  window.addEventListener("modechange", onChange)
  return () => window.removeEventListener("modechange", onChange)
}
/** The menu and the page under Settings both show it. */
export const useMode = () => useSyncExternalStore(subscribe, readMode)

export function setMode(mode: Mode) {
  if (mode === "system") localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, mode)
  document.documentElement.dataset.mode = mode
  window.dispatchEvent(new Event("modechange"))
}
