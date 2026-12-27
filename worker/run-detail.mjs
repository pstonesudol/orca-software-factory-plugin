// Runs the factory's read-only ticket-detail command for one checked ticket key
// and optional checked repository slug. The path, argument order, clean
// environment, time limit and output limit are fixed.

import os from 'node:os'
import path from 'node:path'
import { shapeTicketDetail } from './detail-shape.mjs'
import { MAX_OUTPUT_BYTES, REMOTE_TIMEOUT_MS, TIMEOUT_MS, runJsonCommand } from './run-status.mjs'

export const DETAIL_TIMEOUT_MS = TIMEOUT_MS
export const REMOTE_DETAIL_TIMEOUT_MS = REMOTE_TIMEOUT_MS
export const MAX_DETAIL_OUTPUT_BYTES = MAX_OUTPUT_BYTES

const ISSUE_PATTERN = /^[A-Za-z0-9]+-[0-9]+$/
const REPOSITORY_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const CONTROL = /[\u0000-\u001f\u007f]/

export function resolveDetailPath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'ticket-detail.sh')
}

function validIssue(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    ISSUE_PATTERN.test(value)
  )
}

function validRepository(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    REPOSITORY_PATTERN.test(value)
  )
}

export function detailArgs(issue, repository, remote = false) {
  const args = [issue, '--json']
  if (remote === true) args.push('--remote')
  if (repository !== undefined && repository !== null) args.push('--repo', repository)
  return args
}

export async function runTicketDetail(deps = {}) {
  const home = deps.home ?? os.homedir()
  const issue = deps.issue
  const repository = deps.repository
  const remote = deps.remote === true

  if (!validIssue(issue)) {
    return {
      state: 'bad-input',
      reason: 'invalid-issue',
      shaped: null,
      schemaVersion: null,
      durationMs: 0,
    }
  }
  if (repository !== undefined && repository !== null && !validRepository(repository)) {
    return {
      state: 'bad-input',
      reason: 'invalid-repository',
      shaped: null,
      schemaVersion: null,
      durationMs: 0,
    }
  }

  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveDetailPath(home),
    args: detailArgs(issue, repository, remote),
    timeoutMs: remote ? REMOTE_TIMEOUT_MS : DETAIL_TIMEOUT_MS,
    maxOutputBytes: MAX_DETAIL_OUTPUT_BYTES,
    errorExitJson: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeTicketDetail(result.payload)
    if (!shaped || (result.state === 'command-error' && !shaped.error)) {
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
        reason: shaped.error.code,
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
