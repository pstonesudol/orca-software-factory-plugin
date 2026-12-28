// Runs the factory's read-only commands with a fixed path, fixed arguments,
// a clean environment, a time limit and an output limit. All dependencies are
// injectable so tests never touch the real machine.

import { spawn as nodeSpawn } from 'node:child_process'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shapeStatus } from './shape.mjs'

export const TIMEOUT_MS = 20000
export const REMOTE_TIMEOUT_MS = 60000
export const MAX_OUTPUT_BYTES = 1000000
export const KILL_GRACE_MS = 2000
export const CLOSE_FALLBACK_MS = 2000
export const GROUP_POLL_MS = 100
export const STATUS_ARGS = Object.freeze(['--json'])
export const REMOTE_ARGS = Object.freeze(['--json', '--remote'])

const PATH_TAIL = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
]
const PATH_SYSTEM = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

export function resolveStatusPath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'status.sh')
}

export async function buildCleanEnv({ home, env = process.env, stat = fsPromises.stat } = {}) {
  const candidates = [
    ...PATH_TAIL,
    path.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin'),
    ...PATH_SYSTEM,
  ]
  const existingDirs = []
  for (const dir of candidates) {
    try {
      const info = await stat(dir)
      if (typeof info.isDirectory === 'function' && info.isDirectory()) existingDirs.push(dir)
    } catch {
      // A missing search directory is simply left out of PATH.
    }
  }
  const tmpdir =
    typeof env.TMPDIR === 'string' && path.isAbsolute(env.TMPDIR) ? env.TMPDIR : '/tmp'
  return Object.freeze({
    PATH: existingDirs.join(path.delimiter),
    HOME: home,
    TMPDIR: tmpdir,
  })
}

function defaultClock() {
  return {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle),
  }
}

function toBuffer(chunk) {
  return typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function runJsonCommand(deps = {}) {
  const home = deps.home ?? os.homedir()
  const stat = deps.stat ?? fsPromises.stat
  const spawn = deps.spawn ?? nodeSpawn
  const sourceEnv = deps.env ?? process.env
  const clock = deps.clock ?? defaultClock()
  const platform = deps.platform ?? process.platform
  const processKill = deps.killProcess ?? ((pid, signal) => process.kill(pid, signal))
  const detached = platform !== 'win32'
  const signal = deps.signal
  const startedAt = clock.now()
  const commandPath = deps.commandPath
  const commandArgs = Array.isArray(deps.args) ? deps.args : []
  const timeoutMs = typeof deps.timeoutMs === 'number' ? deps.timeoutMs : TIMEOUT_MS
  const maxOutputBytes =
    typeof deps.maxOutputBytes === 'number' ? deps.maxOutputBytes : MAX_OUTPUT_BYTES
  const errorExitJson = deps.errorExitJson === true
  const exitCodeOnly = deps.exitCodeOnly === true
  const killGraceMs =
    typeof deps.killGraceMs === 'number' && Number.isFinite(deps.killGraceMs) && deps.killGraceMs >= 0
      ? deps.killGraceMs
      : KILL_GRACE_MS
  const graceOnEarlyClose = deps.graceOnEarlyClose === true

  const makeResult = (state, reason, payload = null, schemaVersion = null) => ({
    state,
    reason,
    payload,
    schemaVersion,
    durationMs: Math.max(0, clock.now() - startedAt),
  })

  const abortedResult = () => makeResult('aborted', 'aborted')
  if (signal && signal.aborted) return abortedResult()

  try {
    const info = await stat(commandPath)
    const regular = typeof info.isFile === 'function' && info.isFile()
    const executable = typeof info.mode === 'number' && (info.mode & 0o100) !== 0
    if (!regular || !executable) return makeResult('missing-command', 'missing-command')
  } catch {
    return makeResult('missing-command', 'missing-command')
  }

  if (signal && signal.aborted) return abortedResult()

  const childEnv = await buildCleanEnv({ home, env: sourceEnv, stat })
  if (signal && signal.aborted) return abortedResult()

  let child
  try {
    child = spawn(commandPath, commandArgs, {
      cwd: home,
      env: childEnv,
      shell: false,
      windowsHide: true,
      detached,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'EACCES')) {
      return makeResult('missing-command', 'missing-command')
    }
    return makeResult('bad-output', 'spawn-failed')
  }
  if (!child || typeof child.on !== 'function') {
    return makeResult('bad-output', 'spawn-failed')
  }

  return await new Promise((resolve) => {
    let settled = false
    let timeoutTimer = null
    let abortListener = null
    let killTimer = null
    let fallbackTimer = null
    let groupPollTimer = null
    let termSent = false
    let sigkillSent = false
    let earlyClosed = false
    let terminationResult = null
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks = []

    const clearTimers = () => {
      if (timeoutTimer !== null) {
        clock.clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
      if (fallbackTimer !== null) {
        clock.clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
      if (groupPollTimer !== null) {
        clock.clearTimeout(groupPollTimer)
        groupPollTimer = null
      }
    }

    const settle = (result) => {
      if (settled) return
      settled = true
      clearTimers()
      if (abortListener && signal && typeof signal.removeEventListener === 'function') {
        try {
          signal.removeEventListener('abort', abortListener)
        } catch {
          // Removing an abort listener must never break settling.
        }
      }
      abortListener = null
      resolve(result)
    }

    const killChild = (killSignal) => {
      if (detached && typeof child.pid === 'number' && child.pid > 0) {
        try {
          processKill(-child.pid, killSignal)
          return
        } catch {
          // The process group may already be gone; try the child handle instead.
        }
      }
      try {
        if (typeof child.kill === 'function') child.kill(killSignal)
      } catch {
        // The child may already be gone.
      }
    }

    const canProbeGroup =
      detached && typeof child.pid === 'number' && child.pid > 0

    const groupHasMembers = () => {
      if (!canProbeGroup) return true
      try {
        return processKill(-child.pid, 0) !== false
      } catch (error) {
        if (error && error.code === 'ESRCH') return false
        if (error && error.message === 'ESRCH') return false
        return true
      }
    }

    const clearGroupPoll = () => {
      if (groupPollTimer !== null) {
        clock.clearTimeout(groupPollTimer)
        groupPollTimer = null
      }
    }

    const scheduleGroupPoll = () => {
      if (settled || groupPollTimer !== null) return
      groupPollTimer = clock.setTimeout(() => {
        groupPollTimer = null
        if (settled || terminationResult === null) return
        if (canProbeGroup && !groupHasMembers()) {
          settle(terminationResult)
          return
        }
        if (killTimer !== null || fallbackTimer !== null) scheduleGroupPoll()
      }, GROUP_POLL_MS)
    }

    const sendSigkill = () => {
      if (sigkillSent) return
      sigkillSent = true
      if (killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
      clearGroupPoll()
      killChild('SIGKILL')
    }

    const settleTermination = () => {
      sendSigkill()
      settle(terminationResult)
    }

    const finishAfterEarlyClose = () => {
      if (
        graceOnEarlyClose &&
        canProbeGroup &&
        !sigkillSent &&
        terminationResult !== null
      ) {
        earlyClosed = true
        if (!groupHasMembers()) {
          settle(terminationResult)
          return
        }
        scheduleGroupPoll()
        return
      }
      settleTermination()
    }

    const stopReading = () => {
      try {
        child.stdout?.removeAllListeners?.('data')
        child.stderr?.removeAllListeners?.('data')
        if (typeof child.stdout?.destroy === 'function') child.stdout.destroy()
        else child.stdout?.pause?.()
        if (typeof child.stderr?.destroy === 'function') child.stderr.destroy()
        else child.stderr?.pause?.()
      } catch {
        // Streams may not be real streams in tests.
      }
    }

    const terminate = (result) => {
      if (settled || terminationResult !== null) return
      terminationResult = result
      if (timeoutTimer !== null) {
        clock.clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      stopReading()
      stdoutChunks.length = 0
      // The leader may already have exited while its process group still has children.
      if (!termSent) {
        termSent = true
        killChild('SIGTERM')
      }
      if (killTimer === null) {
        killTimer = clock.setTimeout(() => {
          killTimer = null
          if (settled) return
          if (
            earlyClosed &&
            graceOnEarlyClose &&
            canProbeGroup &&
            !groupHasMembers()
          ) {
            settle(terminationResult)
            return
          }
          sendSigkill()
          if (
            earlyClosed &&
            graceOnEarlyClose &&
            canProbeGroup &&
            !groupHasMembers()
          ) {
            settle(terminationResult)
            return
          }
          if (fallbackTimer === null) {
            fallbackTimer = clock.setTimeout(() => {
              fallbackTimer = null
              settle(terminationResult)
            }, CLOSE_FALLBACK_MS)
          }
          if (earlyClosed && graceOnEarlyClose && canProbeGroup) {
            scheduleGroupPoll()
          }
        }, killGraceMs)
      }
    }

    const tooLarge = () => {
      if (settled || terminationResult !== null) return
      terminate(makeResult('bad-output', 'output-too-large'))
    }

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => {
        if (settled || terminationResult !== null) return
        const buffer = toBuffer(chunk)
        stdoutBytes += buffer.length
        if (stdoutBytes > maxOutputBytes) {
          stdoutChunks.length = 0
          tooLarge()
          return
        }
        if (!exitCodeOnly) stdoutChunks.push(buffer)
      })
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        if (settled || terminationResult !== null) return
        stderrBytes += toBuffer(chunk).length
        if (stderrBytes > maxOutputBytes) tooLarge()
      })
    }

    child.on('error', (error) => {
      if (settled) return
      if (terminationResult !== null) {
        finishAfterEarlyClose()
        return
      }
      if (error && (error.code === 'ENOENT' || error.code === 'EACCES')) {
        settle(makeResult('missing-command', 'missing-command'))
      } else {
        settle(makeResult('bad-output', 'spawn-failed'))
      }
    })

    child.on('exit', () => {
    })

    child.on('close', (code) => {
      if (settled) return
      if (terminationResult !== null) {
        finishAfterEarlyClose()
        return
      }
      if (exitCodeOnly) {
        if (code === 0 || code === 1 || code === 2) {
          settle(makeResult('ok', null, { exitCode: code }, null))
        } else {
          settle(makeResult('bad-output', 'exit-code'))
        }
        return
      }
      if (code !== 0) {
        if (!errorExitJson) {
          settle(makeResult('bad-output', 'exit-code'))
          return
        }
        let parsed
        try {
          parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'))
        } catch {
          settle(makeResult('bad-output', 'exit-code'))
          return
        }
        if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) {
          settle(makeResult('bad-output', 'exit-code'))
          return
        }
        settle(makeResult('command-error', 'exit-code', parsed, 1))
        return
      }
      let parsed
      try {
        parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'))
      } catch {
        settle(makeResult('bad-output', 'not-json'))
        return
      }
      if (!isPlainObject(parsed)) {
        settle(makeResult('bad-output', 'not-an-object'))
        return
      }
      if (typeof parsed.schemaVersion !== 'number' || !Number.isFinite(parsed.schemaVersion)) {
        settle(makeResult('bad-output', 'no-schema-version'))
        return
      }
      if (parsed.schemaVersion !== 1) {
        settle(makeResult('unsupported-version', 'unsupported-version', null, parsed.schemaVersion))
        return
      }
      settle(makeResult('ok', null, parsed, 1))
    })

    timeoutTimer = clock.setTimeout(() => {
      timeoutTimer = null
      if (settled || terminationResult !== null) return
      terminate(makeResult('timed-out', 'timeout'))
    }, timeoutMs)

    if (signal) {
      abortListener = () => {
        if (settled || terminationResult !== null) return
        terminate(abortedResult())
      }
      if (signal.aborted) {
        abortListener()
      } else if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', abortListener, { once: true })
      }
    }
  })
}

export async function runStatus(deps = {}) {
  const home = deps.home ?? os.homedir()
  const remote = deps.remote === true
  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveStatusPath(home),
    args: remote ? REMOTE_ARGS : STATUS_ARGS,
    timeoutMs: remote ? REMOTE_TIMEOUT_MS : TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  })
  if (result.state === 'ok') {
    const shaped = shapeStatus(result.payload)
    if (!shaped) {
      return {
        state: 'bad-output',
        reason: 'shape-rejected',
        shaped: null,
        schemaVersion: null,
        durationMs: result.durationMs,
      }
    }
    return {
      state: 'ok',
      reason: null,
      shaped,
      schemaVersion: 1,
      durationMs: result.durationMs,
    }
  }
  return {
    state: result.state,
    reason: result.reason,
    shaped: null,
    schemaVersion: result.schemaVersion,
    durationMs: result.durationMs,
  }
}
