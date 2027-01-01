import { createElement, Fragment, type ReactNode } from "react"
import { type Key, template, type Values } from "@erf/contract/text.ts"

export * from "@erf/contract/text.ts"

/** For a text with a link or other markup in it. */
export const rich = <K extends Key>(key: K, ...[values]: Values<K, ReactNode>) => {
  const known = values as Record<string, ReactNode>
  const parts = template(key, known).split(/\{(\w+)\}/)
  return createElement(Fragment, null, ...parts.map((part, i) => (i % 2 === 0 ? part : known[part])))
}
