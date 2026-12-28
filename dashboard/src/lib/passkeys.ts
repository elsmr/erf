import type { PasskeyAnswer, PasskeyStart } from "../../../server/request.ts"
import { post } from "./api.ts"

/** Only at the box's own address. Older browsers can't read what the box sends. */
export const canUsePasskeys = location.protocol === "https:" && typeof window.PublicKeyCredential?.parseRequestOptionsFromJSON === "function"

/** The browser says this as well when someone closes its question. */
export const isCancelled = (cause: unknown) => cause instanceof DOMException && ["NotAllowedError", "AbortError"].includes(cause.name)

const answerOf = (credential: Credential | null, challenge: string): PasskeyAnswer => ({
  response: (credential as PublicKeyCredential).toJSON(),
  challenge,
})

export async function askPasskey(more: Pick<CredentialRequestOptions, "mediation" | "signal"> = {}) {
  const { options, challenge } = await post<PasskeyStart>("passkeys/ask")
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options as PublicKeyCredentialRequestOptionsJSON)
  return answerOf(await navigator.credentials.get({ ...more, publicKey }), challenge)
}

export async function makePasskey() {
  const { options, challenge } = await post<PasskeyStart>("passkeys/start")
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options as PublicKeyCredentialCreationOptionsJSON)
  return answerOf(await navigator.credentials.create({ publicKey }), challenge)
}

// The box forgets a challenge after five minutes.
const RENEW_AFTER = 240_000

/** In the browser's suggestions for a field with `webauthn`, until `signal`. */
export async function suggestPasskeys(onAnswer: (answer: PasskeyAnswer) => void, signal: AbortSignal): Promise<void> {
  if (!(await PublicKeyCredential.isConditionalMediationAvailable?.())) return
  while (!signal.aborted) {
    const renew = AbortSignal.timeout(RENEW_AFTER)
    const answer = await askPasskey({ mediation: "conditional", signal: AbortSignal.any([signal, renew]) }).catch(() => null)
    if (answer) return signal.aborted ? undefined : onAnswer(answer)
    // Anything else than its time being over would only fail again.
    if (!renew.aborted) return
  }
}
