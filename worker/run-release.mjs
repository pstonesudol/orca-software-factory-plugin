// Runs the factory's owner-release.sh command for the list read and for one
// checked ticket key. The path, argument lists, clean environment, limits and
// stop grace are fixed.

import os from 'node:os'
import path from 'node:path'
import { releaseKey, shapeReleaseAnswer, shapeReleaseList } from './release-shape.mjs'
import { MAX_OUTPUT_BYTES, runJsonCommand } from './run-status.mjs'

export const RELEASE_LIST_TIMEOUT_MS = 150000
export const RELEASE_TIMEOUT_MS = 180000
export const RELEASE_KILL_GRACE_MS = 30000
export const MAX_RELEASE_OUTPUT_BYTES = MAX_OUTPUT_BYTES

export const RELEASE_LIST_ARGS = Object.freeze(['list', '--json'])

export function resolveReleasePath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'owner-release.sh')
}

export function releaseArgs(key) {
  return ['release', key, '--json']
}

function badInput(reason) {
  return {
    state: 'bad-input',
    reason,
    shaped: null,
    schemaVersion: null,
    durationMs: 0,
  }
}

export async function runReleaseList(deps = {}) {
  const home = deps.home ?? os.homedir()
  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveReleasePath(home),
    args: RELEASE_LIST_ARGS,
    timeoutMs: RELEASE_LIST_TIMEOUT_MS,
    maxOutputBytes: MAX_RELEASE_OUTPUT_BYTES,
    errorExitJson: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeReleaseList(result.payload)
    if (!shaped) {
      return {
        state: 'bad-output',
        reason: result.state === 'command-error' ? 'exit-code' : 'shape-rejected',
        shaped: null,
        schemaVersion: null,
        durationMs: result.durationMs,
      }
    }
    if (result.state === 'command-error' || shaped.ok !== true || shaped.code !== 'ok') {
      return {
        state: 'command-error',
        reason: shaped.code ?? null,
        shaped,
        schemaVersion: 1,
        durationMs: result.durationMs,
      }
    }
    if (!Array.isArray(shaped.tickets)) {
      return {
        state: 'command-error',
        reason: shaped.code ?? null,
        shaped,
        schemaVersion: 1,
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

export async function runOwnerRelease(deps = {}) {
  const home = deps.home ?? os.homedir()
  const key = deps.issue
  if (releaseKey(key) === null) return badInput('invalid-key')

  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveReleasePath(home),
    args: releaseArgs(key),
    timeoutMs: RELEASE_TIMEOUT_MS,
    maxOutputBytes: MAX_RELEASE_OUTPUT_BYTES,
    errorExitJson: true,
    killGraceMs: RELEASE_KILL_GRACE_MS,
    graceOnEarlyClose: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeReleaseAnswer(result.payload)
    if (!shaped) {
      return {
        state: 'bad-output',
        reason: result.state === 'command-error' ? 'exit-code' : 'shape-rejected',
        shaped: null,
        schemaVersion: null,
        durationMs: result.durationMs,
      }
    }
    const successCode = shaped.code === 'released' || shaped.code === 'already-released'
    const wrongTicket = shaped.ticket !== null && shaped.ticket !== key
    if (result.state === 'ok') {
      if (shaped.ok === true && successCode && shaped.ticket === key) {
        return {
          state: 'ok',
          reason: null,
          shaped,
          schemaVersion: 1,
          durationMs: result.durationMs,
        }
      }
      if (successCode || wrongTicket) {
        return {
          state: 'unclear',
          reason: wrongTicket ? 'wrong-ticket' : 'not-ok',
          shaped,
          schemaVersion: 1,
          durationMs: result.durationMs,
        }
      }
      return {
        state: 'command-error',
        reason: shaped.code,
        shaped,
        schemaVersion: 1,
        durationMs: result.durationMs,
      }
    }
    if (shaped.ok === true || successCode || wrongTicket) {
      return {
        state: 'unclear',
        reason: successCode ? 'success-on-error' : wrongTicket ? 'wrong-ticket' : 'not-ok',
        shaped,
        schemaVersion: 1,
        durationMs: result.durationMs,
      }
    }
    return {
      state: 'command-error',
      reason: shaped.code,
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
