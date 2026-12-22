// Fixed, harmless version probes. The allow-list is frozen so no caller can choose a command,
// a file or arguments. Results are always plain worded objects and never reject.

import { execFile } from 'node:child_process'

export const PROBE_TIMEOUT_MS = 5000
export const PROBE_MAX_BUFFER = 64 * 1024

export const PROBES = Object.freeze({
  orca: Object.freeze({
    file: 'orca',
    args: Object.freeze(['--version']),
  }),
  gh: Object.freeze({
    file: 'gh',
    args: Object.freeze(['--version']),
  }),
})

function firstLine(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.length > 0 ? lines[0] : ''
}

function detailOf(error, stderr, stdout) {
  const fromStderr = firstLine(stderr)
  if (fromStderr.length > 0) return fromStderr
  const fromStdout = firstLine(stdout)
  if (fromStdout.length > 0) return fromStdout
  const message = error && typeof error.message === 'string' ? error.message.trim() : ''
  return message.length > 0 ? message : 'exit error'
}

export function runProbe(id, options = {}) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(PROBES, id)) {
    throw new RangeError(`unknown probe: ${String(id)}`)
  }
  const probe = PROBES[id]
  const execFileImpl = options.execFileImpl ?? execFile
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    try {
      execFileImpl(
        probe.file,
        [...probe.args],
        {
          shell: false,
          windowsHide: true,
          timeout: PROBE_TIMEOUT_MS,
          maxBuffer: PROBE_MAX_BUFFER,
        },
        (error, stdout, stderr) => {
          if (!error) {
            const version = firstLine(stdout) || firstLine(stderr)
            finish({ status: 'found', version })
            return
          }
          if (error.code === 'ENOENT') {
            finish({ status: 'not-found' })
            return
          }
          if (error.killed === true || error.code === 'ETIMEDOUT' || error.signal === 'SIGTERM') {
            finish({ status: 'timed-out' })
            return
          }
          finish({ status: 'failed', detail: detailOf(error, stderr, stdout) })
        },
      )
    } catch (error) {
      finish({ status: 'failed', detail: error && error.message ? String(error.message) : 'spawn error' })
    }
  })
}
