/** Minimal fetch wrapper with a hard timeout and cooperative cancellation. */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class HttpTimeoutError extends Error {
  constructor(ms: number) {
    super(`Request timed out after ${ms} ms`)
    this.name = 'HttpTimeoutError'
  }
}

export class HttpAbortError extends Error {
  constructor() {
    super('Request aborted')
    this.name = 'HttpAbortError'
  }
}

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000,
  signal?: AbortSignal,
): Promise<Response> {
  if (signal?.aborted) throw new HttpAbortError()

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } catch (err) {
    if (timedOut) throw new HttpTimeoutError(timeoutMs)
    if (signal?.aborted) throw new HttpAbortError()
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Monotonic millisecond clock (falls back to Date when `performance` is unavailable). */
export function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}
