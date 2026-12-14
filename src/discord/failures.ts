import { AsyncLocalStorage } from "node:async_hooks"

/** What went wrong last in one run of a script, for $lastError. */
interface RunState {
  error?: unknown
}

const runs = new AsyncLocalStorage<RunState>()

/** Runs fn as one script run: failures recorded inside it are visible to $lastError in that run only. */
export const withRun = <T>(fn: () => T): T => runs.run({}, fn)

/** Remembers an error a function turned into false or nothing, so the script can still find out why. */
export const recordFailure = (error: unknown): void => {
  const state = runs.getStore()
  if (state) state.error = error
}

export const lastFailure = (): unknown => runs.getStore()?.error

export const clearFailure = (): void => {
  const state = runs.getStore()
  if (state) state.error = undefined
}

/** true once p settles, false if it rejects, recording the reason for $lastError. */
export const ok = (p: Promise<unknown>): Promise<boolean> =>
  p.then(
    () => true,
    (e) => {
      recordFailure(e)
      return false
    },
  )

/** A .catch handler that records the error, then answers with fallback. */
export const failed =
  <T>(fallback: T) =>
  (error: unknown): T => {
    recordFailure(error)
    return fallback
  }
