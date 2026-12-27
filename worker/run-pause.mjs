// Runs the factory's owner-pause.sh command for a fixed duration or stop.
// owner-pause.sh prints plain text, so this uses the exit-code-only mode and
// never keeps or returns its output.

import os from 'node:os'
import path from 'node:path'
import { MAX_OUTPUT_BYTES, runJsonCommand } from './run-status.mjs'

export const PAUSE_TIMEOUT_MS = 120000
export const PAUSE_KILL_GRACE_MS = 30000
export const PAUSE_HOURS = Object.freeze([1, 4, 12])
export const MAX_PAUSE_OUTPUT_BYTES = MAX_OUTPUT_BYTES

export function resolvePausePath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'owner-pause.sh')
}

function pauseArgs(action, hours) {
  if (action === 'start') return ['start', String(hours)]
  return ['stop']
}

export async function runOwnerPause(deps = {}) {
  const home = deps.home ?? os.homedir()
  const action = deps.action
  const hours = deps.hours
  if (action === 'start') {
    if (!PAUSE_HOURS.includes(hours)) return 'bad-input'
  } else if (action === 'stop') {
    if (hours !== undefined) return 'bad-input'
  } else {
    return 'bad-input'
  }

  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolvePausePath(home),
    args: pauseArgs(action, action === 'start' ? hours : undefined),
    timeoutMs: PAUSE_TIMEOUT_MS,
    maxOutputBytes: MAX_PAUSE_OUTPUT_BYTES,
    killGraceMs: PAUSE_KILL_GRACE_MS,
    graceOnEarlyClose: true,
    exitCodeOnly: true,
  })

  if (result.state === 'ok' && result.payload && typeof result.payload.exitCode === 'number') {
    if (result.payload.exitCode === 0) return 'done'
    if (result.payload.exitCode === 1) return 'other-pause'
    if (result.payload.exitCode === 2) return 'failed'
    return 'unclear'
  }
  if (result.state === 'missing-command') return 'missing-command'
  if (result.state === 'timed-out') return 'timed-out'
  return 'unclear'
}
