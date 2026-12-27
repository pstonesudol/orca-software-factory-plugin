// Output allow-lists for the ticket detail review, remote and source parts.
// Every field is rebuilt from scratch and nothing outside the list is copied,
// so URLs, thread ids, approval labels, paths and message text cannot reach
// the panel. Review prose (finding text, answer, note, comment bodies and
// check names) goes through reviewText, which keeps ordinary prose and drops
// real local paths (including flag-attached, diff-marker and JSON escaped
// forms), URLs with a scheme and Windows paths; authors, finding ids and thread
// paths keep the status shaper's stricter text helper and the contract's own
// limits.

import { enumOf, isoTimestamp, reviewText, smallInt, text } from './shape.mjs'

const MAX_ROUNDS = 50
const MAX_FINDINGS = 100
const MAX_CHECKS = 50
const MAX_THREADS = 50
const MAX_FINDING_TEXT = 2000
const MAX_THREAD_BODY = 1000
const MAX_AUTHOR = 64
const MAX_PATH = 300
const MAX_CHECK_NAME = 200
const MAX_FINDING_ID = 64
const HEAD = /^[0-9a-fA-F]{7,64}$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function cleanHead(value) {
  if (typeof value !== 'string' || !HEAD.test(value)) return null
  return value.toLowerCase()
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function shapedText(value, max, flagged) {
  const out = reviewText(value, max)
  if (out === null) return { value: null, shortened: false }
  const shortened = flagged === true || reviewText(value, max + 1) !== out
  return { value: out, shortened }
}

function plainList(value) {
  if (!Array.isArray(value)) return null
  return value.every(isPlainObject) ? value : null
}

function omittedCount(rawOmitted, cut) {
  const base = smallInt(rawOmitted) ?? 0
  return base + cut
}

const roundVerdict = enumOf(['approved', 'changes-requested'])
const findingStatus = enumOf(['open', 'closed'])
const prState = enumOf(['open', 'draft', 'closed', 'merged'])
const checkState = enumOf(['pass', 'fail', 'pending', 'other'])
const checksSummary = enumOf(['passing', 'failing', 'pending', 'none'])
const sourceName = enumOf(['factory-files', 'factory-log', 'orca', 'forge'])
const sourceState = enumOf(['ok', 'failed', 'not-requested'])
const approvalReason = enumOf([
  'no pull request on the claim',
  'the claim is not waiting for approval',
  'the code review is not recorded as approved',
  'the approval baseline is missing',
  'the pull request is merged',
  'the pull request is closed',
  'the pull request is a draft',
  'the head moved after the approval baseline',
  'the pull request has merge conflicts',
  'changes were requested on the pull request',
  'the repository check configuration is missing or invalid',
  'checks are failing',
  'checks have not finished',
  'no checks have reported',
  'review threads are unresolved',
  'already approved',
  'the forge read could not be completed',
  'the pull request merge state is unknown',
])

const REVIEW_KEYS = [
  'pr',
  'stopped',
  'rounds',
  'roundsOmitted',
  'findings',
  'findingsOmitted',
]
const REMOTE_KEYS = [
  'pullRequest',
  'diff',
  'checks',
  'checksOmitted',
  'checksSummary',
  'threads',
  'threadsOmitted',
  'unresolvedThreads',
  'approval',
]

function looksLikeDetail(raw) {
  return (
    hasOwn(raw, 'schemaVersion') ||
    hasOwn(raw, 'sessions') ||
    hasOwn(raw, 'sessionHistory') ||
    hasOwn(raw, 'generatedAt') ||
    hasOwn(raw, 'issue')
  )
}

function unwrapReview(raw) {
  if (!isPlainObject(raw)) return null
  if (REVIEW_KEYS.some((key) => hasOwn(raw, key))) return raw
  if (hasOwn(raw, 'review')) return isPlainObject(raw.review) ? raw.review : null
  if (looksLikeDetail(raw)) return null
  return raw
}

function unwrapRemote(raw) {
  if (!isPlainObject(raw)) return null
  if (REMOTE_KEYS.some((key) => hasOwn(raw, key))) return raw
  if (hasOwn(raw, 'remote')) return isPlainObject(raw.remote) ? raw.remote : null
  if (looksLikeDetail(raw)) return null
  return raw
}

function shapeFinding(raw) {
  const findingText = shapedText(raw.text, MAX_FINDING_TEXT, raw.textShortened)
  const answer = shapedText(raw.answer, MAX_FINDING_TEXT, raw.answerShortened)
  const note = shapedText(raw.note, MAX_FINDING_TEXT, raw.noteShortened)
  return {
    id: text(raw.id, MAX_FINDING_ID),
    blocking: boolOr(raw.blocking, null),
    status: findingStatus(raw.status),
    text: findingText.value,
    textShortened: findingText.shortened,
    answer: answer.value,
    answerShortened: answer.shortened,
    note: note.value,
    noteShortened: note.shortened,
    firstRound: smallInt(raw.firstRound),
    lastRound: smallInt(raw.lastRound),
  }
}

export function shapeReview(rawInput) {
  const raw = unwrapReview(rawInput)
  if (!raw) return null

  const allRounds = plainList(raw.rounds)
  const keptRounds =
    allRounds === null
      ? null
      : allRounds.slice(Math.max(0, allRounds.length - MAX_ROUNDS))
  const rounds =
    keptRounds === null
      ? null
      : keptRounds.map((round) => ({
          round: smallInt(round.round),
          verdict: roundVerdict(round.verdict),
          head: cleanHead(round.head),
          at: isoTimestamp(round.at),
          count: smallInt(round.count),
          blocking: smallInt(round.blocking),
          new: smallInt(round.new),
          repeated: smallInt(round.repeated),
        }))

  const allFindings = plainList(raw.findings)
  let keptFindings = null
  let findingsOmitted = null
  if (allFindings !== null) {
    const openFindings = []
    const otherFindings = []
    for (const finding of allFindings.map(shapeFinding)) {
      if (finding.status === 'open') openFindings.push(finding)
      else otherFindings.push(finding)
    }
    const orderedFindings = openFindings.concat(otherFindings)
    keptFindings = orderedFindings.slice(0, MAX_FINDINGS)
    findingsOmitted = omittedCount(
      raw.findingsOmitted,
      orderedFindings.length - keptFindings.length,
    )
  }

  return {
    pr: positiveInt(raw.pr),
    stopped: boolOr(raw.stopped, false),
    rounds,
    roundsOmitted:
      allRounds === null
        ? null
        : omittedCount(raw.roundsOmitted, allRounds.length - keptRounds.length),
    findings: keptFindings,
    findingsOmitted,
  }
}

function shapeCheck(raw) {
  return {
    name: reviewText(raw.name, MAX_CHECK_NAME),
    state: checkState(raw.state),
    at: isoTimestamp(raw.at),
  }
}

function shapeThread(raw) {
  const author = text(raw.author, MAX_AUTHOR)
  const path = text(raw.path, MAX_PATH)
  const body = shapedText(raw.body, MAX_THREAD_BODY, raw.bodyShortened)
  return {
    author,
    authorIsBot: boolOr(raw.authorIsBot, false),
    path,
    line: smallInt(raw.line),
    body: body.value,
    bodyShortened: body.shortened,
    replyCount: smallInt(raw.replyCount) ?? 0,
    repliesOk: boolOr(raw.repliesOk, false),
  }
}

export function shapeRemote(rawInput) {
  const raw = unwrapRemote(rawInput)
  if (!raw) return null

  const pullRequestRaw = isPlainObject(raw.pullRequest) ? raw.pullRequest : null
  const pullRequest = pullRequestRaw
    ? (() => {
        const headSha = cleanHead(pullRequestRaw.headSha)
        return {
          number: smallInt(pullRequestRaw.number),
          state: prState(pullRequestRaw.state),
          headSha,
          headShaShort: headSha === null ? null : headSha.slice(0, 12),
        }
      })()
    : null

  const diffRaw = isPlainObject(raw.diff) ? raw.diff : null
  const diff = diffRaw
    ? {
        files: smallInt(diffRaw.files),
        additions: smallInt(diffRaw.additions),
        deletions: smallInt(diffRaw.deletions),
      }
    : null

  const allChecks = plainList(raw.checks)
  const keptChecks = allChecks === null ? null : allChecks.slice(0, MAX_CHECKS)
  const checks = keptChecks === null ? null : keptChecks.map(shapeCheck)
  const checksOmitted =
    allChecks === null
      ? null
      : omittedCount(raw.checksOmitted, allChecks.length - keptChecks.length)

  const allThreads = plainList(raw.threads)
  const keptThreads = allThreads === null ? null : allThreads.slice(0, MAX_THREADS)
  const threads = keptThreads === null ? null : keptThreads.map(shapeThread)
  const threadsOmitted =
    allThreads === null
      ? null
      : omittedCount(raw.threadsOmitted, allThreads.length - keptThreads.length)

  const approvalRaw = isPlainObject(raw.approval) ? raw.approval : {}
  const approval = {
    ready: typeof approvalRaw.ready === 'boolean' ? approvalRaw.ready : null,
    reason: approvalReason(approvalRaw.reason),
    headMatches: typeof approvalRaw.headMatches === 'boolean' ? approvalRaw.headMatches : null,
  }

  return {
    pullRequest,
    diff,
    checks,
    checksOmitted,
    checksSummary: checksSummary(raw.checksSummary),
    threads,
    threadsOmitted,
    unresolvedThreads: smallInt(raw.unresolvedThreads),
    approval,
  }
}

export function shapeSources(rawInput) {
  let list
  if (Array.isArray(rawInput)) list = rawInput
  else if (isPlainObject(rawInput) && Array.isArray(rawInput.sources)) list = rawInput.sources
  else return null
  const rows = []
  for (const item of list.slice(0, 4)) {
    if (!isPlainObject(item)) continue
    const name = sourceName(item.name)
    if (name === null) continue
    rows.push({ name, state: sourceState(item.state) })
  }
  return rows
}
