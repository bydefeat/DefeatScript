import { AsyncLocalStorage } from "node:async_hooks"

interface RunState {
  error?: unknown
}

const runs = new AsyncLocalStorage<RunState>()

export const withRun = <T>(fn: () => T): T => runs.run({}, fn)

export const recordFailure = (error: unknown): void => {
  const state = runs.getStore()
  if (state) state.error = error
}

export const lastFailure = (): unknown => runs.getStore()?.error

export const clearFailure = (): void => {
  const state = runs.getStore()
  if (state) state.error = undefined
}

export const ok = (p: Promise<unknown>): Promise<boolean> =>
  p.then(
    () => true,
    (e) => {
      recordFailure(e)
      return false
    },
  )

export const failed =
  <T>(fallback: T) =>
  (error: unknown): T => {
    recordFailure(error)
    return fallback
  }
