// Opens the wide Factory tab in Orca with one fixed command, fixed arguments and a clean
// environment. It never returns the command, a path or command output to the panel.

import { spawn as nodeSpawn } from 'node:child_process'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCleanEnv } from './run-status.mjs'

export const TAB_TIMEOUT_MS = 10000
export const TAB_KILL_GRACE_MS = 2000
export const TAB_CLOSE_FALLBACK_MS = 2000
export const TAB_PLUGIN_KEY = 'pstonesudol.software-factory'
export const WIDE_TAB_FILE = fileURLToPath(
  new URL('../view/software-factory.factoryboard', import.meta.url),
)
export const TAB_ARGS = Object.freeze([
  'plugin',
  'open',
  TAB_PLUGIN_KEY,
  '--editor',
  WIDE_TAB_FILE,
  '--json',
])

export const TAB_STATES = Object.freeze([
  'opened',
  'refused',
  'missing-command',
  'timed-out',
])

export function orcaCandidates(home = os.homedir()) {
  return [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    path.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'),
  ]
}

export async function resolveOrcaPath(home, stat) {
  for (const candidate of orcaCandidates(home)) {
    try {
      const info = await stat(candidate)
      const regular = typeof info.isFile === 'function' && info.isFile()
      const executable = typeof info.mode === 'number' && (info.mode & 0o100) !== 0
      if (regular && executable) return candidate
    } catch {
      // Try the next fixed location.
    }
  }
  return null
}

function defaultClock() {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle),
  }
}

function isMissingError(error) {
  return Boolean(error && (error.code === 'ENOENT' || error.code === 'EACCES'))
}

export async function runOpenTab(deps = {}) {
  const home = deps.home ?? os.homedir()
  const stat = deps.stat ?? fsPromises.stat
  const spawn = deps.spawn ?? nodeSpawn
  const sourceEnv = deps.env ?? process.env
  const clock = deps.clock ?? defaultClock()
  const platform = deps.platform ?? process.platform
  const processKill = deps.killProcess ?? ((pid, signal) => process.kill(pid, signal))
  const detached = platform !== 'win32'

  const orcaPath = await resolveOrcaPath(home, stat)
  if (orcaPath === null) return { state: 'missing-command' }

  const childEnv = await buildCleanEnv({ home, env: sourceEnv, stat })

  let child
  try {
    child = spawn(orcaPath, TAB_ARGS, {
      cwd: home,
      env: childEnv,
      shell: false,
      windowsHide: true,
      detached,
      stdio: 'ignore',
    })
  } catch (error) {
    return { state: isMissingError(error) ? 'missing-command' : 'refused' }
  }
  if (!child || typeof child.on !== 'function') return { state: 'refused' }

  return await new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let timeoutTimer = null
    let killTimer = null
    let fallbackTimer = null
    let sigkillSent = false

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
    }

    const settle = (state) => {
      if (settled) return
      settled = true
      clearTimers()
      resolve({ state })
    }

    const killChild = (signal) => {
      if (detached && typeof child.pid === 'number' && child.pid > 0) {
        try {
          processKill(-child.pid, signal)
          return
        } catch {
          // The process group may already be gone; try the child handle instead.
        }
      }
      try {
        if (typeof child.kill === 'function') child.kill(signal)
      } catch {
        // The child may already be gone.
      }
    }

    const sendSigkill = () => {
      if (sigkillSent) return
      sigkillSent = true
      if (killTimer !== null) {
        clock.clearTimeout(killTimer)
        killTimer = null
      }
      killChild('SIGKILL')
    }

    const settleTermination = () => {
      sendSigkill()
      settle('timed-out')
    }

    child.on('error', (error) => {
      if (settled) return
      if (timedOut) {
        settleTermination()
        return
      }
      settle(isMissingError(error) ? 'missing-command' : 'refused')
    })

    child.on('close', (code) => {
      if (settled) return
      if (timedOut) {
        settleTermination()
        return
      }
      settle(code === 0 ? 'opened' : 'refused')
    })

    timeoutTimer = clock.setTimeout(() => {
      timeoutTimer = null
      if (settled || timedOut) return
      timedOut = true
      killChild('SIGTERM')
      killTimer = clock.setTimeout(() => {
        killTimer = null
        sendSigkill()
        fallbackTimer = clock.setTimeout(() => {
          fallbackTimer = null
          settle('timed-out')
        }, TAB_CLOSE_FALLBACK_MS)
      }, TAB_KILL_GRACE_MS)
    }, TAB_TIMEOUT_MS)
  })
}
