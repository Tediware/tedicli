/**
 * Polling, for the commands that wait for something the server is still doing.
 */

/** How often a command polls, and for how long. */
export const WAIT_INTERVAL_MS = 2000
export const WAIT_TIMEOUT_MS = 60_000

/** For a poll that spends the key's allowance for changes, which is 60 a minute. */
export const CHANGE_INTERVAL_MS = 6000

/**
 * The timing the polling runs with. The defaults above are what `--help`
 * documents; TEDI_WAIT_INTERVAL_MS and TEDI_WAIT_TIMEOUT_MS override them so
 * the timeout path is testable without a minute of polling.
 */
export function waitTiming(interval = WAIT_INTERVAL_MS): {intervalMs: number; timeoutMs: number} {
  const fromEnv = (name: string, fallback: number) => {
    const n = Number(process.env[name])
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  return {intervalMs: fromEnv('TEDI_WAIT_INTERVAL_MS', interval), timeoutMs: fromEnv('TEDI_WAIT_TIMEOUT_MS', WAIT_TIMEOUT_MS)}
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
