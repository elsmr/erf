import type { AppInput, InputValues } from "../../../server/request.ts"

/** As typed, with "" for nothing. A secret that is set has no value here. */
export const valueOf = ({ id, value, default: standard }: AppInput, values: InputValues) => (values[id] === undefined ? (value ?? standard) : values[id]) ?? ""

export const missingIn = (inputs: AppInput[], values: InputValues) =>
  inputs.filter((input) => input.required && valueOf(input, values).trim() === "" && !(input.isSet && values[input.id] === undefined))
/** For the box: what is empty goes back to nothing, or to how the app came. */
export const toSend = (values: InputValues): InputValues => Object.fromEntries(Object.entries(values).map(([id, value]) => [id, value || null]))
