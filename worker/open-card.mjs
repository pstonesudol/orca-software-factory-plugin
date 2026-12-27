// Asks Orca to open one factory card through Orca's own link, using one fixed
// command with one checked argument and a clean environment. It never returns
// the command, the link or command output to the panel.

import { spawn as nodeSpawn } from 'node:child_process'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import { buildCleanEnv } from './run-status.mjs'
import { botId as checkedBotId } from './shape.mjs'

export const CARD_OPEN_COMMAND = '/usr/bin/open'
export const CARD_OPEN_TIMEOUT_MS = 10000
export const CARD_OPEN_KILL_GRACE_MS = 2000
export const CARD_OPEN_FALLBACK_MS = 2000

export const CARD_OPEN_STATES = Object.freeze([
  'sent',
  'refused',
  'missing-command',
  'timed-out',
  'not-listed',
  'unsupported',
  'unavailable',
])

export function cardLink(botId, number) {
  const id = checkedBotId(botId)
  if (id === null) return null
  if (!Number.isSafeInteger(number) || number < 1) return null
  return `orca://bot/${id}?botItem=${number}`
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

export async function runOpenCard(input, deps = {}) {
  const platform = deps.platform ?? process.platform
  if (platform !== 'darwin') return { state: 'unsupported' }
  const value = input && typeof input === 'object' ? input : {}
  const link = cardLink(value.botId, value.number)
  if (link === null) return { state: 'unavailable' }

  const home = deps.home ?? os.homedir()
  const stat = deps.stat ?? fsPromises.stat
  const spawn = deps.spawn ?? nodeSpawn
  const sourceEnv = deps.env ?? process.env
  const clock = deps.clock ?? defaultClock()
  const processKill = deps.killProcess ?? ((pid, signal) => process.kill(pid, signal))
  const detached = true

  try {
    const info = await stat(CARD_OPEN_COMMAND)
    const regular = typeof info.isFile === 'function' && info.isFile()
    const executable = typeof info.mode === 'number' && (info.mode & 0o100) !== 0
    if (!regular || !executable) return { state: 'missing-command' }
  } catch {
    return { state: 'missing-command' }
  }

  const childEnv = await buildCleanEnv({ home, env: sourceEnv, stat })

  let child
  try {
    child = spawn(CARD_OPEN_COMMAND, [link], {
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
      settle(code === 0 ? 'sent' : 'refused')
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
        }, CARD_OPEN_FALLBACK_MS)
      }, CARD_OPEN_KILL_GRACE_MS)
    }, CARD_OPEN_TIMEOUT_MS)
  })
}
