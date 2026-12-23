// Runs the factory's read-only status command with a fixed path, fixed arguments,
// a clean environment, a time limit and an output limit. All dependencies are
// injectable so tests never touch the real machine.

import { spawn as nodeSpawn } from 'node:child_process'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shapeStatus } from './shape.mjs'

export const TIMEOUT_MS = 20000
export const MAX_OUTPUT_BYTES = 1000000
export const KILL_GRACE_MS = 2000
export const STATUS_ARGS = Object.freeze(['--json'])

const PATH_TAIL = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
]
const PATH_SYSTEM = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

export function resolveStatusPath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'status.sh')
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

export async function runStatus(deps = {}) {
  const home = deps.home ?? os.homedir()
  const stat = deps.stat ?? fsPromises.stat
  const spawn = deps.spawn ?? nodeSpawn
  const sourceEnv = deps.env ?? process.env
  const clock = deps.clock ?? defaultClock()
  const startedAt = clock.now()

  const makeResult = (state, reason, shaped = null, schemaVersion = null) => ({
    state,
    reason,
    shaped,
    schemaVersion,
    durationMs: Math.max(0, clock.now() - startedAt),
  })

  const statusPath = resolveStatusPath(home)
  try {
    const info = await stat(statusPath)
    const regular = typeof info.isFile === 'function' && info.isFile()
    const executable = typeof info.mode === 'number' && (info.mode & 0o100) !== 0
    if (!regular || !executable) return makeResult('missing-command', 'missing-command')
  } catch {
    return makeResult('missing-command', 'missing-command')
  }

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
    typeof sourceEnv.TMPDIR === 'string' && path.isAbsolute(sourceEnv.TMPDIR) ? sourceEnv.TMPDIR : '/tmp'
  const childEnv = Object.freeze({
    PATH: existingDirs.join(path.delimiter),
    HOME: home,
    TMPDIR: tmpdir,
  })

  let child
  try {
    child = spawn(statusPath, STATUS_ARGS, {
      cwd: home,
      env: childEnv,
      shell: false,
      windowsHide: true,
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
    let processExited = false
    let timeoutTimer = null
    let killTimer = null
    let termSent = false
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks = []

    const clearTimers = (includeKill) => {
      if (timeoutTimer !== null) {
        clock.clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (includeKill && killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
    }

    const finish = (result, keepKillTimer = false) => {
      if (settled) return
      settled = true
      clearTimers(!keepKillTimer)
      resolve(result)
    }

    const killChild = (signal) => {
      try {
        if (typeof child.kill === 'function') child.kill(signal)
      } catch {
        // The child may already be gone.
      }
    }

    const terminate = () => {
      if (!processExited && !termSent) {
        termSent = true
        killChild('SIGTERM')
      }
      if (killTimer === null) {
        killTimer = clock.setTimeout(() => {
          killTimer = null
          if (!processExited) killChild('SIGKILL')
        }, KILL_GRACE_MS)
      }
    }

    const tooLarge = () => {
      if (settled) return
      try {
        child.stdout?.removeAllListeners?.('data')
        child.stderr?.removeAllListeners?.('data')
        child.stdout?.pause?.()
        child.stderr?.pause?.()
      } catch {
        // Streams may not be real streams in tests.
      }
      terminate()
      finish(makeResult('bad-output', 'output-too-large'), true)
    }

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => {
        if (settled) return
        const buffer = toBuffer(chunk)
        stdoutBytes += buffer.length
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          stdoutChunks.length = 0
          tooLarge()
          return
        }
        stdoutChunks.push(buffer)
      })
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        if (settled) return
        stderrBytes += toBuffer(chunk).length
        if (stderrBytes > MAX_OUTPUT_BYTES) tooLarge()
      })
    }

    child.on('error', (error) => {
      processExited = true
      clearTimers(true)
      if (settled) return
      if (error && (error.code === 'ENOENT' || error.code === 'EACCES')) {
        finish(makeResult('missing-command', 'missing-command'))
      } else {
        finish(makeResult('bad-output', 'spawn-failed'))
      }
    })

    child.on('exit', () => {
      processExited = true
      if (killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
    })

    child.on('close', (code) => {
      processExited = true
      if (killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
      if (settled) return
      if (code !== 0) {
        finish(makeResult('bad-output', 'exit-code'))
        return
      }
      let parsed
      try {
        parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'))
      } catch {
        finish(makeResult('bad-output', 'not-json'))
        return
      }
      if (!isPlainObject(parsed)) {
        finish(makeResult('bad-output', 'not-an-object'))
        return
      }
      if (typeof parsed.schemaVersion !== 'number' || !Number.isFinite(parsed.schemaVersion)) {
        finish(makeResult('bad-output', 'no-schema-version'))
        return
      }
      if (parsed.schemaVersion !== 1) {
        finish(makeResult('unsupported-version', 'unsupported-version', null, parsed.schemaVersion))
        return
      }
      const shaped = shapeStatus(parsed)
      if (!shaped) {
        finish(makeResult('bad-output', 'shape-rejected'))
        return
      }
      finish(makeResult('ok', null, shaped, 1))
    })

    timeoutTimer = clock.setTimeout(() => {
      timeoutTimer = null
      if (settled) return
      terminate()
      finish(makeResult('timed-out', 'timeout'), true)
    }, TIMEOUT_MS)
  })
}
