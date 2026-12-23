/** Rejects with a message for the user. `status` is there for the answers that mean something else. */
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function answer<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText)
  return body
}

export const get = <T,>(path: string) => fetch(`/api/${path}`).then(answer<T>)

export const post = (path: string, body: Record<string, string> = {}) =>
  fetch(`/api/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-erf": "1" },
    body: JSON.stringify(body),
  }).then(answer<unknown>)

export const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`
