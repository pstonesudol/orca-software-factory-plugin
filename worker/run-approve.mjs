// Runs the factory's owner-approve command for one checked ticket key, pull
// request number, full head commit and repository slug. The path, argument
// order, clean environment, limits and stop grace are fixed.

import os from 'node:os'
import path from 'node:path'
import { shapeApproveAnswer } from './approve-shape.mjs'
import { MAX_OUTPUT_BYTES, runJsonCommand } from './run-status.mjs'

export const APPROVE_TIMEOUT_MS = 120000
export const APPROVE_KILL_GRACE_MS = 30000
export const MAX_APPROVE_OUTPUT_BYTES = MAX_OUTPUT_BYTES

const ISSUE_PATTERN = /^[A-Za-z0-9]+-[0-9]+$/
const HEAD_PATTERN = /^[0-9a-f]{40,64}$/
const REPOSITORY_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const CONTROL = /[\u0000-\u001f\u007f]/

export function resolveApprovePath(home = os.homedir()) {
  return path.join(home, '.orca', 'software-factory', 'bin', 'owner-approve.sh')
}

function validIssue(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    ISSUE_PATTERN.test(value)
  )
}

function validPullRequest(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 999999
}

function validHead(value) {
  return typeof value === 'string' && HEAD_PATTERN.test(value)
}

function validRepository(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    REPOSITORY_PATTERN.test(value)
  )
}

export function approveArgs(issue, pullRequest, head, repository) {
  return [
    issue,
    '--pr',
    String(pullRequest),
    '--head',
    head,
    '--json',
    '--repo',
    repository,
  ]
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

export async function runOwnerApprove(deps = {}) {
  const home = deps.home ?? os.homedir()
  const issue = deps.issue
  const pullRequest = deps.pullRequest
  const head = deps.head
  const repository = deps.repository

  if (!validIssue(issue)) return badInput('invalid-issue')
  if (!validPullRequest(pullRequest)) return badInput('invalid-pull-request')
  if (!validHead(head)) return badInput('invalid-head')
  if (!validRepository(repository)) return badInput('invalid-repository')

  const result = await runJsonCommand({
    ...deps,
    home,
    commandPath: resolveApprovePath(home),
    args: approveArgs(issue, pullRequest, head, repository),
    timeoutMs: APPROVE_TIMEOUT_MS,
    maxOutputBytes: MAX_APPROVE_OUTPUT_BYTES,
    errorExitJson: true,
    killGraceMs: APPROVE_KILL_GRACE_MS,
    graceOnEarlyClose: true,
  })

  if (result.state === 'ok' || result.state === 'command-error') {
    const shaped = shapeApproveAnswer(result.payload)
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
