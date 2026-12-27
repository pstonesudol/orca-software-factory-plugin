// Output allow-list for owner-approve.sh JSON. Fields are rebuilt from scratch
// and message, repository, diffSha and unknown fields are dropped, so command
// text never reaches the page.

import { issueKey, smallInt } from './shape.mjs'

export const APPROVE_CODES = [
  'approved',
  'already-approved',
  'changed',
  'bad-arguments',
  'policy-unreadable',
  'claim-unreadable',
  'switch-off',
  'agent-session',
  'wrong-stage',
  'wrong-pull-request',
  'wrong-repository',
  'bot-merge-off',
  'pull-request-merged',
  'pull-request-closed',
  'claim-busy',
  'forge-unreadable',
  'label-left-behind',
]

const HEAD = /^[0-9a-fA-F]{7,64}$/
const CODE_SET = new Set(APPROVE_CODES)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function shapeHead(value) {
  if (typeof value !== 'string' || !HEAD.test(value)) return null
  return value.toLowerCase()
}

function shapePullRequest(value) {
  if (!Number.isSafeInteger(value) || value < 1) return null
  return value
}

function shapeBool(value) {
  return value === true
}

export function shapeApproveAnswer(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null
  if (typeof raw.code !== 'string' || !CODE_SET.has(raw.code)) return null
  return {
    schemaVersion: 1,
    ok: shapeBool(raw.ok),
    approved: shapeBool(raw.approved),
    changed: shapeBool(raw.changed),
    code: raw.code,
    ticket: issueKey(raw.ticket),
    pullRequest: shapePullRequest(raw.pullRequest),
    head: shapeHead(raw.head),
    labelLeftBehind: shapeBool(raw.labelLeftBehind),
  }
}
