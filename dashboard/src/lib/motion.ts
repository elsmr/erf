import { spring } from "motion"

/** Ends at the last hundredth, which nobody sees: what a view transition moves can't be clicked until it is over. */
const timingOf = (visualDuration: number, bounce: number) => {
  const [duration = "", ...easing] = spring({ keyframes: [0, 1], visualDuration, bounce, restDelta: 0.01, restSpeed: 0.5 }).toString().split(" ")
  return { duration: parseFloat(duration), easing: easing.join(" ") }
}
/** For what answers a click. */
export const snappy = timingOf(0.2, 0.2)
/** For what moves aside. */
export const gentle = timingOf(0.17, 0)

// The same two for index.css, where the view transitions are.
for (const [name, { duration, easing }] of Object.entries({ snappy, gentle })) {
  document.documentElement.style.setProperty(`--${name}-time`, `${duration}ms`)
  document.documentElement.style.setProperty(`--${name}-ease`, easing)
}

const wantsLess = matchMedia("(prefers-reduced-motion: reduce)")
/** Without it, `animate` throws. */
const knowsSprings = CSS.supports("animation-timing-function", "linear(0, 1)")

/** From where something was to where it is now. The browser does it, and no style stays behind. */
export function settle(element: Element, from: Keyframe, timing: typeof gentle) {
  if (knowsSprings && !wantsLess.matches) element.animate([from, {}], timing)
}
