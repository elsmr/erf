import { type ErrorBody, type Proof, PROOF_HEADER } from "@erf/contract/request.ts"
import { en } from "@erf/contract/strings.ts"
import { type PlainKey, sentence, t } from "./text.ts"

type Extra = Pick<ErrorBody, "code" | "seconds">

/** The message is a sentence for the user. `status` is there for the answers that mean something else; 0: no answer. */
export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorBody["code"]
  readonly seconds: number | undefined
  constructor(status: number, message: string, { code, seconds }: Extra = {}) {
    super(message)
    this.status = status
    this.code = code
    this.seconds = seconds
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/${path}`, init).catch(() => {
    throw new ApiError(0, t("error.unreachable"))
  })
  const body = await res.json().catch(() => {
    // Cut off halfway, as when the box goes away, or 502: the proxy says that the dashboard is not there. A refusal needs no words of its own.
    if (res.ok || res.status === 502) throw new ApiError(0, t("error.unreachable"))
    return {}
  })
  if (res.ok) return body
  const { code, error, seconds }: Partial<ErrorBody> = body
  const known = [`error.${code}`, `trouble.${code}`].find((key): key is PlainKey => key in en)
  throw new ApiError(res.status, known ? t(known) : error ? sentence(error) : t("error.other"), { code, seconds })
}

/** With the header, some of what costs the box work is not for the pages of apps. */
export const get = <T,>(path: string) => call<T>(path, { headers: { "x-erf": "1" } })

/** Never in a cookie or in storage: only this page may have it. */
const kept: { proof?: string } = {}
export const keepProof = ({ proof }: Partial<Proof>) => {
  kept.proof = proof
}

const send = <T,>(path: string, body: Record<string, unknown>) =>
  call<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-erf": "1", ...(kept.proof && { [PROOF_HEADER]: kept.proof }) },
    body: JSON.stringify(body),
  })

/** Set by AskPassword while it is on the page. Answers whether the password was right, or false when they gave up. `isTyped`: a passkey won't do. */
export const passwordPrompt: { ask?: (isTyped: boolean) => Promise<boolean> } = {}

/** Some changes take the password again. The box says which and when, so no page has to know. */
export const post = async <T,>(path: string, body: Record<string, unknown> = {}): Promise<T> => {
  try {
    return await send<T>(path, body)
  } catch (cause) {
    if (!(cause instanceof ApiError) || (cause.code !== "password-needed" && cause.code !== "password-typed") || !passwordPrompt.ask) throw cause
    if (!(await passwordPrompt.ask(cause.code === "password-typed"))) throw new ApiError(cause.status, t("askPassword.cancelled"), { code: cause.code })
    return send<T>(path, body)
  }
}
