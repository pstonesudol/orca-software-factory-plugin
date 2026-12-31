// Output allow-lists for owner-release.sh JSON. Every field is rebuilt from scratch
// and message, project and unknown fields are dropped so command text never reaches
// the page.

import { enumOf, httpsUrl, isPlainObject, isoTimestamp, text } from './shape.mjs'

export const RELEASE_CODES = [
  'ok',
  'bad-arguments',
  'policy-unreadable',
  'projects-unreadable',
  'claim-unreadable',
  'update-running',
  'agent-session',
  'switch-off',
  'ticket-unreadable',
  'unknown-project',
  'finished',
  'idea',
  'needs-human',
  'not-owner-ticket',
  'already-started',
  'linear-unreadable',
  'local-error',
  'already-released',
  'released',
  'partly-released',
  'release-failed',
  'unconfirmed',
  'interrupted',
]

export const RELEASE_STEP_WORDS = ['done', 'already', 'failed', 'not-tried', 'unknown']
export const RELEASE_MAX_TICKETS = 500
export const RELEASE_MAX_QUESTIONS = 20
export const RELEASE_MAX_LABELS = 20
export const RELEASE_MAX_FAILED_PROJECTS = 50

const CODE_SET = new Set(RELEASE_CODES)
const KEY_PATTERN = /^[A-Z][A-Z0-9]*-[0-9]+$/
const CONTROL = /[\u0000-\u001f\u007f]/
const ISSUE_HOSTS = ['linear.app']
const stepWord = enumOf(RELEASE_STEP_WORDS)

export function releaseKey(value) {
  if (typeof value !== 'string') return null
  if (value.length > 64 || CONTROL.test(value)) return null
  if (!KEY_PATTERN.test(value)) return null
  return value
}

function shapeBlockers(value) {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value)) return null
  const blockers = []
  for (const item of value) {
    if (!isPlainObject(item)) return null
    const key = releaseKey(item.key)
    if (key === null) return null
    blockers.push({ key, state: text(item.state, 100) })
  }
  return blockers
}

function shapeTicket(raw) {
  const key = releaseKey(raw.key)
  if (key === null) return null
  const needsHuman = raw.needsHuman === false ? false : true
  let questions = []
  let questionsOmitted = 0
  if (Array.isArray(raw.questions)) {
    questions = raw.questions.slice(0, RELEASE_MAX_QUESTIONS).map((item) => text(item, 500))
    questionsOmitted = Math.max(0, raw.questions.length - RELEASE_MAX_QUESTIONS)
  }
  const questionsNote =
    raw.questionsNote === true ||
    (typeof raw.questionsNote === 'string' && raw.questionsNote.trim().length > 0)
  return {
    key,
    title: text(raw.title, 200),
    url: httpsUrl(raw.url, ISSUE_HOSTS),
    project: text(raw.project, 100),
    state: text(raw.state, 100),
    blockers: shapeBlockers(raw.blockers),
    needsHuman,
    questions,
    questionsOmitted,
    questionsNote,
    releasable: raw.releasable === true && needsHuman === false,
  }
}

export function shapeReleaseList(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null
  const code = typeof raw.code === 'string' && CODE_SET.has(raw.code) ? raw.code : null
  const ok = raw.ok === true
  const releaseEnabled = raw.releaseEnabled === true
  const blockersComplete = raw.blockersComplete === true
  const generatedAt = isoTimestamp(raw.generatedAt)
  const failedProjects = Array.isArray(raw.failedProjects)
    ? raw.failedProjects
        .slice(0, RELEASE_MAX_FAILED_PROJECTS)
        .map((item) => text(item, 100))
        .filter((item) => item !== null)
    : []
  let tickets = null
  let total = null
  if (ok && code === 'ok' && Array.isArray(raw.tickets)) {
    const rows = []
    const seen = new Set()
    let valid = true
    for (const item of raw.tickets) {
      if (!isPlainObject(item)) {
        valid = false
        break
      }
      const row = shapeTicket(item)
      if (row === null || seen.has(row.key)) {
        valid = false
        break
      }
      seen.add(row.key)
      rows.push(row)
    }
    if (valid) {
      total = rows.length
      tickets = rows.slice(0, RELEASE_MAX_TICKETS)
    }
  }
  return {
    ok,
    code,
    generatedAt,
    releaseEnabled,
    blockersComplete,
    failedProjects,
    tickets,
    total,
  }
}

export function shapeReleaseAnswer(raw) {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1) return null
  if (typeof raw.code !== 'string' || !CODE_SET.has(raw.code)) return null
  if (!Array.isArray(raw.remainingExcludedLabels)) return null
  const remainingExcludedLabels = []
  for (const item of raw.remainingExcludedLabels.slice(0, RELEASE_MAX_LABELS)) {
    if (typeof item !== 'string') return null
    const label = text(item, 100)
    if (label === null) return null
    remainingExcludedLabels.push(label)
  }
  const remainingExcludedLabelsOmitted = Math.max(
    0,
    raw.remainingExcludedLabels.length - RELEASE_MAX_LABELS,
  )
  const stepsRaw = isPlainObject(raw.steps) ? raw.steps : {}
  return {
    ok: raw.ok === true,
    changed: raw.changed === true ? true : raw.changed === false ? false : null,
    code: raw.code,
    ticket: releaseKey(raw.ticket),
    steps: {
      state: stepWord(stepsRaw.state),
      planApproval: stepWord(stepsRaw.planApproval),
      agentReady: stepWord(stepsRaw.agentReady),
    },
    remainingExcludedLabels,
    remainingExcludedLabelsOmitted,
  }
}
