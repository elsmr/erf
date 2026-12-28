import { useEffect, useState } from "react"
import { en } from "@/strings"
import type { BoxInfo, Permission, PersonInfo } from "../../../server/request.ts"
import { get } from "./api.ts"
import { formatDate, isOlderThan, type PlainKey, t } from "./text.ts"

/** What the box refuses anyway; the page doesn't show it then. */
export const may = ({ me }: BoxInfo, permission: Permission) => me?.permissions.includes(permission) ?? false

/** `version`: changes when the list may have. */
export function usePeople(version?: unknown) {
  const [people, setPeople] = useState<PersonInfo[]>()
  // What was loaded before stays; the page says it when the box is away.
  useEffect(() => void get<PersonInfo[]>("people").then(setPeople, () => {}), [version])
  return people
}

export const textOf = (key: string, other: string) => (key in en ? t(key as PlainKey) : other)
/** A role that this page has no words for goes by the name it has on the box. */
export const roleName = (role: string) => textOf(`role.${role}`, role)
export const roleText = (role: string) => textOf(`role.${role}.text`, "")

export const isOver = ({ expiresAt }: PersonInfo) => expiresAt !== null && isOlderThan(expiresAt, 0)

/** "Admin, until Dec 28, 2026. Invited: the link works until Dec 30, 2026." */
export const standing = (person: PersonInfo) => {
  const role = [roleName(person.role), person.isSupport && t("person.support")].filter(Boolean).join(", ")
  const until = person.expiresAt && formatDate(person.expiresAt)
  const standing = until ? t(isOver(person) ? "people.over" : "people.until", { role, date: until }) : role
  if (person.hasPassword || isOver(person)) return standing
  return `${standing}. ${person.invite === null ? t("people.noPassword") : t("people.invited", { date: formatDate(person.invite) })}`
}

/** A date field's value, for the end of that day here. */
export const endOfDay = (day: string) => (day ? Math.floor(new Date(`${day}T23:59:59`).getTime() / 1000) : null)
export const dayOf = (seconds: number | null) => {
  if (seconds === null) return ""
  const date = new Date(seconds * 1000)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-")
}

export const today = () => dayOf(Date.now() / 1000)
