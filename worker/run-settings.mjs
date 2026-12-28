// Runs the factory's settings.sh commands with fixed paths, frozen argument
// lists, a clean environment, time limits and an output cap. All dependencies
// are injectable so tests never touch the real machine.

import os from 'node:os'
import path from 'node:path'
import { MAX_OUTPUT_BYTES, runJsonCommand } from './run-status.mjs'
import {
  SETTINGS_KEYS,
  shapeSettingsAnswer,
  shapeSettingsShow,
  validSettingsRepository,
} from './settings-shape.mjs'

export const SETTINGS_SHOW_TIMEOUT_MS = 20000
export const SETTINGS_SET_TIMEOUT_MS = 60000
export const SETTINGS_KILL_GRACE_MS = 30000
export const SETTINGS_TIMEOUT_MS = SETTINGS_SHOW_TIMEOUT_MS
export const MAX_SETTINGS_OUTPUT_BYTES = MAX_OUTPUT_BYTES

export const SETTINGS_SHOW_ARGS = Object.freeze(['show', '--json'])

const KEY_SET = new Set(SETTINGS_KEYS)
const INT_PATTERN = /^(0|[1-9][0-9]*)$/
const LIMIT_BOUNDS = {
  'limits.maxConcurrentImplementations': { min: 1, max: 20 },
  'limits.maxRemediationAttempts': { min: 1, max: 5 },
}
const MERGE_TOKENS = new Set(['true', 'false', 'unset'])
const MERGE_NEW_TOKENS = new Set(['true', 'false'])
const SHOTS_TOKENS = new Set(['off', 'ui-only', 'always', 'unset'])
const SHOTS_NEW_TOKENS = new Set(['off', 'ui-only', 'always'])

export function resolveSettingsPath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'settings.sh')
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

function validLimitToken(value, min, max) {
  if (typeof value !== 'string' || !INT_PATTERN.test(value) || value.length > 3) return false
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= min && number <= max
}

// The factory reports the stored value as --old, which can be above the
// offered maximum; only --new is kept inside min and max.
function validOldLimitToken(value) {
  if (typeof value !== 'string' || !INT_PATTERN.test(value) || value.length > 3) return false
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0
}

function validInputs(key, repo, oldValue, newValue) {
  if (typeof key !== 'string' || !KEY_SET.has(key)) return 'invalid-key'
  const isLimit = Object.prototype.hasOwnProperty.call(LIMIT_BOUNDS, key)
  if (isLimit) {
    if (repo !== null && repo !== undefined && repo !== '') return 'invalid-repository'
    const bounds = LIMIT_BOUNDS[key]
    if (!validOldLimitToken(oldValue)) return 'invalid-old'
    if (!validLimitToken(newValue, bounds.min, bounds.max)) return 'invalid-new'
    return null
  }
  if (!validSettingsRepository(repo)) return 'invalid-repository'
  if (key === 'allowBotMerge') {
    if (typeof oldValue !== 'string' || !MERGE_TOKENS.has(oldValue)) return 'invalid-old'
    if (typeof newValue !== 'string' || !MERGE_NEW_TOKENS.has(newValue)) return 'invalid-new'
    return null
  }
  if (typeof oldValue !== 'string' || !SHOTS_TOKENS.has(oldValue)) return 'invalid-old'
  if (typeof newValue !== 'string' || !SHOTS_NEW_TOKENS.has(newValue)) return 'invalid-new'
  return null
}

export function settingsSetArgs(key, repo, oldValue, newValue) {
  const args = ['set', '--json', '--key', key]
  if (repo !== null && repo !== undefined && repo !== '') args.push('--repo', repo)
  args.push('--old', oldValue, '--new', newValue)
  return args
}

export async function runSettingsShow(deps = {}) {
  const home = deps.home ?? os.homedir()
  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveSettingsPath(home),
    args: SETTINGS_SHOW_ARGS,
    timeoutMs: SETTINGS_SHOW_TIMEOUT_MS,
    maxOutputBytes: MAX_SETTINGS_OUTPUT_BYTES,
    errorExitJson: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeSettingsShow(result.payload)
    if (!shaped) {
      return {
        state: 'bad-output',
        reason: result.state === 'command-error' ? 'exit-code' : 'shape-rejected',
        shaped: null,
        schemaVersion: null,
        durationMs: result.durationMs,
      }
    }
    if (result.state === 'command-error') {
      return {
        state: 'command-error',
        reason: shaped.code ?? null,
        shaped,
        schemaVersion: 1,
        durationMs: result.durationMs,
      }
    }
    if (shaped.ok !== true) {
      return {
        state: 'command-error',
        reason: null,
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

export async function runSettingsSet(deps = {}) {
  const home = deps.home ?? os.homedir()
  const key = deps.key
  const repo = deps.repo
  const oldValue = deps.old
  const newValue = deps.new
  const invalid = validInputs(key, repo, oldValue, newValue)
  if (invalid) return badInput(invalid)

  const repoArgs = repo === null || repo === undefined || repo === '' ? null : repo
  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveSettingsPath(home),
    args: settingsSetArgs(key, repoArgs, oldValue, newValue),
    timeoutMs: SETTINGS_SET_TIMEOUT_MS,
    maxOutputBytes: MAX_SETTINGS_OUTPUT_BYTES,
    errorExitJson: true,
    killGraceMs: SETTINGS_KILL_GRACE_MS,
    graceOnEarlyClose: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeSettingsAnswer(result.payload)
    if (!shaped) {
      return {
        state: 'bad-output',
        reason: result.state === 'command-error' ? 'exit-code' : 'shape-rejected',
        shaped: null,
        schemaVersion: null,
        durationMs: result.durationMs,
      }
    }
    if (result.state === 'command-error') {
      return {
        state: 'command-error',
        reason: shaped.code,
        shaped,
        schemaVersion: 1,
        durationMs: result.durationMs,
      }
    }
    if (shaped.ok !== true) {
      return {
        state: 'command-error',
        reason: shaped.code,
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
