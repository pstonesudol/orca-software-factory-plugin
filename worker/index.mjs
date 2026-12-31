// Worker entry for the Software Factory status panel. It keeps one read in flight
// at a time and holds the last good snapshot in memory only.

import { openTicketWorkspace } from './open-workspace.mjs'
import { runOpenCard } from './open-card.mjs'
import { runOpenTab } from './open-tab.mjs'
import { ownerNeedsFor } from './owner-needs.mjs'
import { batchProgressAnswer, validateBatchInput } from './batch-approve.mjs'
import { botId as checkedBotId } from './shape.mjs'
import { runOwnerApprove } from './run-approve.mjs'
import { runReleaseList, runOwnerRelease } from './run-release.mjs'
import { createReleaseStore } from './release-store.mjs'
import { runTicketDetail } from './run-detail.mjs'
import { runOwnerPause } from './run-pause.mjs'
import { runSettingsSet, runSettingsShow } from './run-settings.mjs'
import { runStatus } from './run-status.mjs'
import { SETTINGS_KEYS, validSettingsRepository } from './settings-shape.mjs'
import { slug } from './shape.mjs'
import { statusBarItemFor } from './status-bar.mjs'
import { createTitleStore } from './titles.mjs'

const LIST_FIELDS = ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']
const ISSUE_PATTERN = /^[A-Za-z0-9]+-[0-9]+$/
const DISPATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const FULL_HEAD_PATTERN = /^[0-9a-f]{40,64}$/
const READ_FRESH_MS = 10 * 60 * 1000
export const POLL_MS = 60_000

let approvalRunning = false
let approvalAbortController = null
let changeRunning = false
let changeAbortController = null

const SETTINGS_MAX_ROWS = 60
const LIMIT_KEYS = ['limits.maxConcurrentImplementations', 'limits.maxRemediationAttempts']
const SETTINGS_KEY_SET = new Set(SETTINGS_KEYS)
const SETTINGS_REFUSAL_CODES = new Set([
  'switch-off',
  'locked',
  'approval-not-required',
  'value-changed',
  'busy',
  'unknown-repository',
  'policy-unreadable',
  'policy-check-failed',
  'write-failed',
  'bad-arguments',
  'bad-value',
  'unknown-key',
])
const SETTINGS_INT_TOKEN = /^(0|[1-9][0-9]*)$/
const SETTINGS_SHOT_TOKENS = ['off', 'ui-only', 'always']
const PAUSE_HOURS = [1, 4, 12]
const PAUSE_WORDS = new Set([
  'done',
  'other-pause',
  'failed',
  'missing-command',
  'timed-out',
  'unclear',
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validIssue(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    ISSUE_PATTERN.test(value)
  )
}

function validDispatchId(value) {
  return (
    typeof value === 'string' &&
    !CONTROL.test(value) &&
    DISPATCH_ID_PATTERN.test(value)
  )
}

let activeTimer
let clearTimer = null
let timerSet = false
let shutdownActive = null

function isCompleteSnapshot(snapshot) {
  if (!LIST_FIELDS.every((key) => Array.isArray(snapshot[key]))) return false
  return (
    snapshot.questions === undefined ||
    snapshot.questions === null ||
    Array.isArray(snapshot.questions)
  )
}

function withOwnerNeeds(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null
  return { ...snapshot, ownerNeeds: ownerNeedsFor(snapshot) }
}

export default function activate(orca, deps = {}) {
  const state = {
    state: null,
    shaped: null,
    readAt: null,
    reason: null,
    lastGood: null,
  }
  const rememberedApprovalRead = new Map()
  const acceptedBatchIds = []
  const acceptedBatchIdSet = new Set()
  let lastBatchRecord = null
  let rememberedSettings = null
  let settingsReadInFlight = null
  let inFlight = null
  let statusReadGeneration = 0
  const read = deps.runStatus ?? runStatus
  const now = deps.now ?? Date.now
  const titles = createTitleStore({ now })
  let hasPosted = false
  let remoteInFlight = null
  let shutDown = false
  let releaseStore = null
  const remoteAbort = typeof AbortController === 'function' ? new AbortController() : null
  approvalRunning = false
  approvalAbortController = null
  changeRunning = false
  changeAbortController = null
  shutdownActive = () => {
    shutDown = true
    if (remoteAbort) remoteAbort.abort()
    if (approvalAbortController) approvalAbortController.abort()
    if (changeAbortController) changeAbortController.abort()
    if (releaseStore) releaseStore.abort()
  }

  function buildPayload() {
    const live = state.state === 'ok' ? titles.apply(state.shaped) : null
    return {
      state: state.state,
      reason: state.reason,
      readAt: state.readAt,
      snapshot: live ? withOwnerNeeds(live) : null,
      lastGood: state.lastGood
        ? { snapshot: withOwnerNeeds(titles.apply(state.lastGood.shaped)), readAt: state.lastGood.readAt }
        : null,
    }
  }

  function maybeRefreshTitles() {
    if (shutDown) return null
    if (remoteInFlight) return remoteInFlight
    if (!state.shaped) return null
    if (!titles.shouldAttempt(state.shaped, { inFlight: remoteInFlight !== null })) return null
    const attemptSnapshot = state.shaped
    titles.startAttempt()
    remoteInFlight = (async () => {
      let raw
      const remoteDeps = { ...deps, remote: true }
      if (remoteAbort) remoteDeps.signal = remoteAbort.signal
      try {
        raw = await read(remoteDeps)
      } catch {
        raw = { state: 'bad-output', reason: 'spawn-failed', shaped: null, schemaVersion: null }
      }
      if (!shutDown) {
        if (raw && raw.state === 'ok' && raw.shaped) {
          titles.remember(raw.shaped)
          if (hasPosted) {
            try {
              orca.panels.post('status.changed', buildPayload())
            } catch {
              // A panel may close while the read settles.
            }
          }
        } else {
          const outcome = raw && typeof raw === 'object' ? raw : {}
          const outcomeState = typeof outcome.state === 'string' ? outcome.state : 'bad-output'
          const outcomeReason = typeof outcome.reason === 'string' ? outcome.reason : 'none'
          try {
            orca.log(`titles ${outcomeState} reason ${outcomeReason}`)
          } catch {
            // Logging must never break a read.
          }
        }
        titles.completeAttempt(attemptSnapshot)
      }
      return raw
    })()
      .catch(() => null)
      .finally(() => {
        remoteInFlight = null
      })
    return remoteInFlight
  }

  function beginStatusRead() {
    const generation = ++statusReadGeneration
    return (async () => {
      const started = Date.now()
      let raw
      try {
        raw = await read(deps)
      } catch {
        raw = { state: 'bad-output', reason: 'spawn-failed', shaped: null, schemaVersion: null }
      }
      const durationMs = Math.max(0, Date.now() - started)
      const readAt = new Date().toISOString()
      if (shutDown || generation !== statusReadGeneration) return buildPayload()

      state.state = raw.state
      state.reason = raw.reason ?? null
      state.readAt = readAt
      if (raw.state === 'ok' && raw.shaped) {
        state.shaped = raw.shaped
        if (isCompleteSnapshot(raw.shaped)) {
          state.lastGood = { shaped: raw.shaped, readAt }
        }
      } else {
        state.shaped = null
      }
      pruneRememberedApprovalReads()

      const payload = buildPayload()

      try {
        orca.log(
          `status ${state.state} reason ${state.reason ?? 'none'} durationMs ${durationMs}`,
        )
      } catch {
        // Logging must never break a read.
      }
      try {
        orca.panels.post('status.changed', payload)
        hasPosted = true
      } catch {
        // A panel may close while the read settles.
      }
      try {
        const result = orca.host.call('statusBar.update', statusBarItemFor(payload, now()))
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // A desktop-only or disabled status bar must never break a read.
      }
      if (raw.state === 'ok' && raw.shaped) {
        maybeRefreshTitles()
      }
      return payload
    })()
  }

  function readStatus() {
    if (inFlight) return inFlight
    const promise = beginStatusRead()
    inFlight = promise
    const clear = () => {
      if (inFlight === promise) inFlight = null
    }
    promise.then(clear, clear)
    return promise
  }

  function readStatusFresh() {
    const promise = beginStatusRead()
    inFlight = promise
    const clear = () => {
      if (inFlight === promise) inFlight = null
    }
    promise.then(clear, clear)
    return promise
  }

  const readDetail = deps.runTicketDetail ?? runTicketDetail

  function snapshotForClaims() {
    if (state.shaped && Array.isArray(state.shaped.claims)) return state.shaped
    if (state.lastGood && state.lastGood.shaped && Array.isArray(state.lastGood.shaped.claims)) {
      return state.lastGood.shaped
    }
    return state.shaped ?? (state.lastGood ? state.lastGood.shaped : null)
  }

  function pruneRememberedApprovalReads() {
    if (rememberedApprovalRead.size === 0) return
    const snapshot = state.state === 'ok' && state.shaped ? state.shaped : snapshotForClaims()
    if (!snapshot || !Array.isArray(snapshot.claims)) return
    const live = new Set()
    for (const claim of snapshot.claims) {
      if (claim && typeof claim.issue === 'string') live.add(claim.issue)
    }
    for (const issue of Array.from(rememberedApprovalRead.keys())) {
      if (!live.has(issue)) rememberedApprovalRead.delete(issue)
    }
  }

  function snapshotForQuestions() {
    const live = state.state === 'ok' ? state.shaped : null
    if (live && Array.isArray(live.questions)) return live
    if (state.lastGood && state.lastGood.shaped && Array.isArray(state.lastGood.shaped.questions)) {
      return state.lastGood.shaped
    }
    return live ?? (state.lastGood ? state.lastGood.shaped : null)
  }

  function hasFeature(snapshot, name) {
    return Boolean(
      snapshot && Array.isArray(snapshot.features) && snapshot.features.includes(name),
    )
  }

  function releaseFeatureSupported() {
    const live = state.state === 'ok' && state.shaped ? state.shaped : null
    if (live && Array.isArray(live.features)) return hasFeature(live, 'owner-release')
    const lastGood =
      state.lastGood && state.lastGood.shaped ? state.lastGood.shaped : null
    return hasFeature(lastGood, 'owner-release')
  }

  function featureSupported(snapshot) {
    return hasFeature(snapshot, 'ticket-detail')
  }

  function remoteFeatureSupported(snapshot) {
    return hasFeature(snapshot, 'ticket-detail-remote')
  }

  function findClaims(snapshot, issue) {
    if (!snapshot || !Array.isArray(snapshot.claims)) return []
    return snapshot.claims.filter((claim) => claim && claim.issue === issue)
  }

  function makeDetailLane() {
    let active = null
    let waiting = null

    function startEntry(entry) {
      active = entry
      Promise.resolve()
        .then(() => entry.task())
        .catch(() => ({
          state: 'unavailable',
          reason: 'read-failed',
          shaped: null,
          schemaVersion: null,
        }))
        .then((result) => {
          if (active === entry) active = null
          if (waiting) {
            const next = waiting
            waiting = null
            startEntry(next)
          }
          entry.resolve(result)
        })
    }

    function makeEntry(key, task) {
      let resolveEntry
      const promise = new Promise((resolve) => {
        resolveEntry = resolve
      })
      return { key, task, promise, resolve: resolveEntry }
    }

    function schedule(key, task) {
      if (active && active.key === key) return active.promise
      if (active) {
        if (waiting && waiting.key === key) return waiting.promise
        if (waiting) {
          const superseded = waiting
          waiting = null
          superseded.resolve({ state: 'busy', reason: null, shaped: null, schemaVersion: null })
        }
        const waitingEntry = makeEntry(key, task)
        waiting = waitingEntry
        return waitingEntry.promise
      }
      const entry = makeEntry(key, task)
      startEntry(entry)
      return entry.promise
    }

    return { schedule }
  }

  const detailLane = makeDetailLane()
  const remoteDetailLane = makeDetailLane()

  function scheduleDetailRead(key, task) {
    return detailLane.schedule(key, task)
  }

  function scheduleRemoteDetailRead(key, task) {
    return remoteDetailLane.schedule(key, task)
  }

  function workspaceKnownFor(claim) {
    return Boolean(
      claim &&
        claim.workspace &&
        typeof claim.workspace.branch === 'string' &&
        claim.workspace.branch.length > 0,
    )
  }

  function sessionsAnswer(stateWord, issue, claim, detail) {
    const workspaceKnown = workspaceKnownFor(claim)
    if (stateWord === 'ok' && detail) {
      const listed = Array.isArray(detail.sessions)
      const historyState =
        listed &&
        detail.sessionHistory &&
        typeof detail.sessionHistory.state === 'string'
          ? detail.sessionHistory.state
          : 'unknown'
      return {
        state: 'ok',
        issue,
        sessions: listed ? detail.sessions : null,
        sessionsOmitted:
          typeof detail.sessionsOmitted === 'number' ? detail.sessionsOmitted : 0,
        historyState,
        workspaceKnown,
      }
    }
    return {
      state: stateWord,
      issue,
      sessions: [],
      sessionsOmitted: 0,
      historyState: 'unknown',
      workspaceKnown,
    }
  }

  function errorCodeFor(raw) {
    if (!raw || !raw.shaped || !raw.shaped.error || typeof raw.shaped.error.code !== 'string') {
      return null
    }
    return raw.shaped.error.code
  }

  function detailStateFor(raw, issue) {
    if (raw.state === 'timed-out') return 'timed-out'
    if (raw.state === 'busy') return 'busy'
    if (raw.state === 'command-error') {
      const code = errorCodeFor(raw)
      if (code === 'not-found') return 'not-found'
      if (code === 'ambiguous') return 'ambiguous'
      return 'read-failed'
    }
    if (raw.state !== 'ok' || !raw.shaped) return 'read-failed'
    const code = errorCodeFor(raw)
    if (code) {
      if (code === 'not-found') return 'not-found'
      if (code === 'ambiguous') return 'ambiguous'
      return 'read-failed'
    }
    if (raw.shaped.issue !== issue) return 'read-failed'
    return 'ok'
  }

  function logSessions(handler, stateWord, startedAt) {
    const durationMs = Math.max(0, Date.now() - startedAt)
    try {
      orca.log(`${handler} ${stateWord} durationMs ${durationMs}`)
    } catch {
      // Logging must never break a handler.
    }
  }

  function callHost() {
    if (!orca.host || typeof orca.host.call !== 'function') {
      return Promise.reject(new Error('host unavailable'))
    }
    return orca.host.call(...arguments)
  }

  async function readSessions(input) {
    const startedAt = Date.now()
    const valid =
      isPlainObject(input) && Object.keys(input).length === 1 && validIssue(input.issue)
    if (!valid) {
      const answer = sessionsAnswer('unavailable', null, null, null)
      logSessions('sessions.read', answer.state, startedAt)
      return answer
    }
    const issue = input.issue
    const snapshot = snapshotForClaims()
    if (!snapshot) {
      const answer = sessionsAnswer('unavailable', issue, null, null)
      logSessions('sessions.read', answer.state, startedAt)
      return answer
    }
    const claims = findClaims(snapshot, issue)
    if (claims.length === 0) {
      const answer = sessionsAnswer('no-claim', issue, null, null)
      logSessions('sessions.read', answer.state, startedAt)
      return answer
    }
    if (claims.length > 1) {
      const answer = sessionsAnswer('ambiguous', issue, null, null)
      logSessions('sessions.read', answer.state, startedAt)
      return answer
    }
    const claim = claims[0]
    if (!featureSupported(snapshot)) {
      logSessions('sessions.read', 'unsupported', startedAt)
      return { state: 'unsupported' }
    }
    const repository = typeof claim.repository === 'string' ? claim.repository : undefined
    const raw = await scheduleDetailRead(issue, () =>
      readDetail({ ...deps, issue, repository }),
    )
    const stateWord = detailStateFor(raw, issue)
    const answer = sessionsAnswer(stateWord, issue, claim, stateWord === 'ok' ? raw.shaped : null)
    logSessions('sessions.read', answer.state, startedAt)
    return answer
  }


  function sourceFailed(shaped, name) {
    if (!shaped || !Array.isArray(shaped.sources)) return false
    return shaped.sources.some(
      (source) => source && source.name === name && source.state === 'failed',
    )
  }

  function claimPrNumber(claim) {
    if (!claim || !claim.pr || typeof claim.pr !== 'object') return null
    const number = claim.pr.number
    return Number.isSafeInteger(number) && number > 0 ? number : null
  }

  function reviewStateFor(raw, issue) {
    const stateWord = detailStateFor(raw, issue)
    return stateWord === 'not-found' ? 'no-claim' : stateWord
  }

  function reviewAnswer(stateWord, issue, review, factoryFilesOk, prNumber) {
    return {
      state: stateWord,
      issue,
      review: review ?? null,
      factoryFilesOk: factoryFilesOk === true,
      prNumber: prNumber ?? null,
    }
  }

  function remoteReviewAnswer(stateWord, issue, remote, forgeOk, approval, pullRequest) {
    return {
      state: stateWord,
      issue,
      remote: remote ?? null,
      forgeOk: forgeOk === true,
      approval: approval ?? null,
      pullRequest: pullRequest ?? null,
    }
  }

  async function readReview(input) {
    const startedAt = Date.now()
    const valid =
      isPlainObject(input) && Object.keys(input).length === 1 && validIssue(input.issue)
    if (!valid) {
      const answer = reviewAnswer('unavailable', null, null, false, null)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    const issue = input.issue
    const snapshot = snapshotForClaims()
    if (!snapshot) {
      const answer = reviewAnswer('unavailable', issue, null, false, null)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    const claims = findClaims(snapshot, issue)
    if (claims.length === 0) {
      const answer = reviewAnswer('no-claim', issue, null, false, null)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    if (claims.length > 1) {
      const answer = reviewAnswer('ambiguous', issue, null, false, null)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    const claim = claims[0]
    const prNumber = claimPrNumber(claim)
    if (!featureSupported(snapshot)) {
      const answer = reviewAnswer('unsupported', issue, null, false, prNumber)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    const repository = typeof claim.repository === 'string' ? claim.repository : undefined
    const raw = await scheduleDetailRead(issue, () =>
      readDetail({ ...deps, issue, repository }),
    )
    const stateWord = reviewStateFor(raw, issue)
    if (stateWord === 'ok' && raw.shaped) {
      const detail = raw.shaped
      const review = isPlainObject(detail.review) ? detail.review : null
      const factoryFilesOk = !sourceFailed(detail, 'factory-files')
      const answer = reviewAnswer('ok', issue, review, factoryFilesOk, prNumber)
      logSessions('review.read', answer.state, startedAt)
      return answer
    }
    const answer = reviewAnswer(stateWord, issue, null, false, prNumber)
    logSessions('review.read', answer.state, startedAt)
    return answer
  }

  async function readReviewRemote(input) {
    const startedAt = Date.now()
    const valid =
      isPlainObject(input) && Object.keys(input).length === 1 && validIssue(input.issue)
    if (!valid) {
      const answer = remoteReviewAnswer('unavailable', null, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    const issue = input.issue
    const snapshot = snapshotForClaims()
    if (!snapshot) {
      const answer = remoteReviewAnswer('unavailable', issue, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    const claims = findClaims(snapshot, issue)
    if (claims.length === 0) {
      const answer = remoteReviewAnswer('no-claim', issue, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    if (claims.length > 1) {
      const answer = remoteReviewAnswer('ambiguous', issue, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    const claim = claims[0]
    if (!featureSupported(snapshot) || !remoteFeatureSupported(snapshot)) {
      const answer = remoteReviewAnswer('unsupported', issue, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    if (claimPrNumber(claim) === null) {
      const answer = remoteReviewAnswer('no-pull-request', issue, null, false)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    const repository = typeof claim.repository === 'string' ? claim.repository : undefined
    const callDeps = { ...deps, issue, repository, remote: true }
    if (remoteAbort) callDeps.signal = remoteAbort.signal
    const raw = await scheduleRemoteDetailRead(issue, () => readDetail(callDeps))
    const stateWord = reviewStateFor(raw, issue)
    if (stateWord === 'ok' && raw.shaped) {
      const detail = raw.shaped
      const remote = isPlainObject(detail.remote) ? detail.remote : null
      const approval = remote && isPlainObject(remote.approval) ? remote.approval : null
      const pullRequest = remote && isPlainObject(remote.pullRequest) ? remote.pullRequest : null
      const forgeOk = !sourceFailed(detail, 'forge')
      const repository =
        typeof claim.repository === 'string' ? slug(claim.repository) : null
      rememberedApprovalRead.set(issue, {
        issue,
        repository,
        pullRequest:
          pullRequest &&
          Number.isSafeInteger(pullRequest.number) &&
          pullRequest.number >= 1
            ? pullRequest.number
            : null,
        headSha:
          pullRequest && typeof pullRequest.headSha === 'string' ? pullRequest.headSha : null,
        ready: approval && typeof approval.ready === 'boolean' ? approval.ready : null,
        headMatches:
          approval && typeof approval.headMatches === 'boolean' ? approval.headMatches : null,
        readAt: now(),
      })
      const answer = remoteReviewAnswer('ok', issue, remote, forgeOk, approval, pullRequest)
      logSessions('review.remote.read', answer.state, startedAt)
      return answer
    }
    const answer = remoteReviewAnswer(stateWord, issue, null, false)
    logSessions('review.remote.read', answer.state, startedAt)
    return answer
  }

  const APPROVE_CODE_WORDS = {
    approved: 'approved',
    'already-approved': 'already-approved',
    changed: 'changed',
    'switch-off': 'switch-off',
    'claim-busy': 'claim-busy',
    'label-left-behind': 'label-left-behind',
    'bot-merge-off': 'bot-merge-off',
    'wrong-stage': 'wrong-stage',
    'wrong-pull-request': 'wrong-pull-request',
    'pull-request-merged': 'pull-request-merged',
    'pull-request-closed': 'pull-request-closed',
  }

  function approveWordFor(result) {
    if (!result || typeof result !== 'object') return 'unclear'
    if (result.state === 'ok' || result.state === 'command-error') {
      const code = result.shaped && typeof result.shaped.code === 'string' ? result.shaped.code : null
      return code && Object.prototype.hasOwnProperty.call(APPROVE_CODE_WORDS, code)
        ? APPROVE_CODE_WORDS[code]
        : 'unclear'
    }
    if (result.state === 'missing-command') return 'unavailable'
    return 'unclear'
  }

  function approvalGateFor(issue, head, remembered, snapshot) {
    if (!snapshot) {
      return { word: snapshotForClaims() ? 'stale' : 'unavailable', issue }
    }
    const generatedMs =
      typeof snapshot.generatedAt === 'string' ? Date.parse(snapshot.generatedAt) : NaN
    if (!Number.isFinite(generatedMs) || now() - generatedMs > READ_FRESH_MS) {
      return { word: 'stale', issue }
    }
    if (
      !hasFeature(snapshot, 'ticket-detail') ||
      !hasFeature(snapshot, 'ticket-detail-remote') ||
      !hasFeature(snapshot, 'owner-approve')
    ) {
      return { word: 'unsupported', issue }
    }
    if (!snapshot.actions || snapshot.actions.approve !== true) {
      return { word: 'switch-off', issue }
    }
    const claims = findClaims(snapshot, issue)
    if (claims.length === 0) return { word: 'no-claim', issue }
    if (claims.length > 1) return { word: 'ambiguous', issue }
    if (!remembered || remembered.issue !== issue) {
      return { word: 'stale', issue }
    }
    if (typeof remembered.readAt !== 'number' || now() - remembered.readAt > READ_FRESH_MS) {
      return { word: 'stale', issue }
    }
    if (remembered.ready !== true || remembered.headMatches !== true) {
      return { word: 'not-ready', issue }
    }
    if (remembered.headSha !== head) {
      return { word: 'head-mismatch', issue }
    }
    if (
      !Number.isSafeInteger(remembered.pullRequest) ||
      remembered.pullRequest < 1 ||
      remembered.pullRequest > 999999 ||
      typeof remembered.repository !== 'string' ||
      remembered.repository.length === 0
    ) {
      return { word: 'unavailable', issue }
    }
    return { word: null, issue }
  }

  function approvalGate(input) {
    if (
      !isPlainObject(input) ||
      Object.keys(input).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(input, 'issue') ||
      !Object.prototype.hasOwnProperty.call(input, 'head') ||
      !validIssue(input.issue) ||
      typeof input.head !== 'string' ||
      !FULL_HEAD_PATTERN.test(input.head)
    ) {
      return { word: 'unavailable', issue: null }
    }
    const issue = input.issue
    const snapshot = state.state === 'ok' && state.shaped ? state.shaped : null
    return approvalGateFor(issue, input.head, rememberedApprovalRead.get(issue), snapshot)
  }

  async function approveRun(input) {
    const startedAt = Date.now()
    let answer = approvalGate(input)
    if (answer.word === null && approvalRunning) answer = { word: 'busy', issue: answer.issue }
    if (answer.word !== null) {
      logSessions('approve.run', answer.word, startedAt)
      return { state: answer.word, issue: answer.issue }
    }
    const issue = input.issue
    const remembered = rememberedApprovalRead.get(issue)
    approvalRunning = true
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    if (controller) approvalAbortController = controller
    const run = deps.runOwnerApprove ?? runOwnerApprove
    let result
    try {
      const callDeps = {
        ...deps,
        issue,
        pullRequest: remembered.pullRequest,
        head: input.head,
        repository: remembered.repository,
      }
      if (controller) callDeps.signal = controller.signal
      result = await run(callDeps)
    } catch {
      result = { state: 'bad-output', reason: 'spawn-failed', shaped: null, schemaVersion: null }
    } finally {
      approvalRunning = false
      if (approvalAbortController === controller) approvalAbortController = null
    }
    const word = approveWordFor(result)
    logSessions('approve.run', word, startedAt)
    return { state: word, issue }
  }

  function batchMergeModeFor(snapshot, repository) {
    if (typeof repository !== 'string' || repository.length === 0) return null
    const repositories =
      snapshot && Array.isArray(snapshot.repositories) ? snapshot.repositories : []
    for (const repo of repositories) {
      if (!repo || typeof repo !== 'object') continue
      if (repo.slug !== repository) continue
      return repo.mergeMode === 'auto' ||
        repo.mergeMode === 'onApproval' ||
        repo.mergeMode === 'never'
        ? repo.mergeMode
        : null
    }
    return null
  }

  function batchGate(input, snapshot) {
    const items = []
    for (let index = 0; index < input.entries.length; index += 1) {
      const entry = input.entries[index]
      const remembered = rememberedApprovalRead.get(entry.issue)
      const gate = approvalGateFor(entry.issue, entry.head, remembered, snapshot)
      let word = gate.word
      let detail = null
      if (word === null) {
        const claim = findClaims(snapshot, entry.issue)[0]
        const repository = typeof claim.repository === 'string' ? slug(claim.repository) : null
        const mode = batchMergeModeFor(snapshot, repository)
        if (mode === 'never') {
          word = 'bot-merge-off'
        } else if (mode !== 'auto' && mode !== 'onApproval') {
          word = 'unavailable'
        } else {
          detail = {
            issue: entry.issue,
            head: entry.head,
            pullRequest: remembered.pullRequest,
            repository: remembered.repository,
          }
        }
      }
      items.push({ index, issue: entry.issue, word, detail })
    }
    return { items, details: items.filter((item) => item.detail !== null) }
  }

  function rememberBatchId(confirmationId) {
    acceptedBatchIdSet.add(confirmationId)
    acceptedBatchIds.push(confirmationId)
    while (acceptedBatchIds.length > 200) {
      const oldest = acceptedBatchIds.shift()
      acceptedBatchIdSet.delete(oldest)
    }
  }

  function startBatchGroup(record, sendable, run, controller) {
    Promise.resolve().then(async () => {
      try {
        for (let position = 0; position < sendable.length; position += 1) {
          if (shutDown) break
          if (controller && controller.signal.aborted) break
          const item = sendable[position].detail
          let result
          try {
            const callDeps = {
              ...deps,
              issue: item.issue,
              pullRequest: item.pullRequest,
              head: item.head,
              repository: item.repository,
            }
            if (controller) callDeps.signal = controller.signal
            result = await run(callDeps)
          } catch {
            result = {
              state: 'bad-output',
              reason: 'spawn-failed',
              shaped: null,
              schemaVersion: null,
            }
          }
          const word = approveWordFor(result)
          record.entries[sendable[position].index].word = word
          record.done += 1
        }
      } finally {
        record.running = false
        if (approvalAbortController === controller) {
          approvalRunning = false
          approvalAbortController = null
        }
      }
    })
  }

  function approveBatchRun(input) {
    const startedAt = Date.now()
    function finish(answer, logWord) {
      logSessions('approve.batch.run', logWord ?? answer.state, startedAt)
      return answer
    }
    const checked = validateBatchInput(input)
    if (!checked.ok) return finish({ state: 'bad-input', reason: checked.reason })
    const confirmationId = checked.confirmationId
    if (acceptedBatchIdSet.has(confirmationId)) return finish({ state: 'already-used' })
    if (approvalRunning || (lastBatchRecord && lastBatchRecord.running)) {
      return finish({ state: 'busy' })
    }
    const snapshot = state.state === 'ok' && state.shaped ? state.shaped : null
    const gate = batchGate(checked, snapshot)
    approvalRunning = true
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    if (controller) approvalAbortController = controller
    rememberBatchId(confirmationId)
    const record = {
      confirmationId,
      running: true,
      total: gate.items.length,
      done: gate.items.filter((item) => item.word !== null).length,
      entries: gate.items.map((item) => ({ issue: item.issue, word: item.word })),
    }
    lastBatchRecord = record
    const run = deps.runOwnerApprove ?? runOwnerApprove
    startBatchGroup(record, gate.details, run, controller)
    return finish({ state: 'started', confirmationId, total: record.total })
  }

  function approveBatchRead(input) {
    const startedAt = Date.now()
    let answer = { state: 'unknown' }
    if (isPlainObject(input)) {
      const keys = Object.keys(input)
      if (keys.length === 0) {
        if (lastBatchRecord) answer = batchProgressAnswer(lastBatchRecord)
      } else if (
        keys.length === 1 &&
        keys[0] === 'confirmationId' &&
        typeof input.confirmationId === 'string' &&
        /^[A-Za-z0-9_-]{16,64}$/.test(input.confirmationId) &&
        lastBatchRecord &&
        lastBatchRecord.confirmationId === input.confirmationId
      ) {
        answer = batchProgressAnswer(lastBatchRecord)
      }
    }
    logSessions('approve.batch.read', answer.state, startedAt)
    return answer
  }

  async function openSession(input) {
    const startedAt = Date.now()
    const keys = isPlainObject(input) ? Object.keys(input) : []
    const valid =
      isPlainObject(input) &&
      keys.length === 2 &&
      Object.prototype.hasOwnProperty.call(input, 'issue') &&
      Object.prototype.hasOwnProperty.call(input, 'dispatchId') &&
      validIssue(input.issue) &&
      validDispatchId(input.dispatchId)

    let answer = 'unavailable'
    if (valid) {
      const issue = input.issue
      const requestedDispatchId = input.dispatchId
      const snapshot = snapshotForClaims()
      if (!snapshot) {
        answer = 'unavailable'
      } else {
        const claims = findClaims(snapshot, issue)
        if (claims.length === 0) {
          answer = 'not-found'
        } else if (claims.length > 1) {
          answer = 'ambiguous'
        } else if (!featureSupported(snapshot)) {
          answer = 'unsupported'
        } else {
          const claim = claims[0]
          const repository = typeof claim.repository === 'string' ? claim.repository : undefined
          const raw = await scheduleDetailRead(issue, () =>
            readDetail({ ...deps, issue, repository }),
          )
          const stateWord = detailStateFor(raw, issue)
          if (stateWord === 'not-found') {
            answer = 'not-found'
          } else if (stateWord === 'ambiguous') {
            answer = 'ambiguous'
          } else if (stateWord === 'busy') {
            answer = 'busy'
          } else if (stateWord === 'timed-out') {
            answer = 'timed-out'
          } else if (stateWord !== 'ok') {
            answer = 'read-failed'
          } else {
            const detail = raw.shaped
            const sessions = Array.isArray(detail.sessions) ? detail.sessions : null
            const session =
              sessions === null
                ? null
                : sessions.find((item) => item && item.dispatchId === requestedDispatchId)
            if (sessions === null) {
              answer = 'read-failed'
            } else if (!session) {
              answer = 'session-not-listed'
            } else {
              const workspace =
                claim.workspace && typeof claim.workspace === 'object' ? claim.workspace : {}
              const branch = typeof workspace.branch === 'string' ? workspace.branch : null
              const opened = await openTicketWorkspace({
                branch,
                repository: typeof claim.repository === 'string' ? claim.repository : null,
                hostCall: callHost,
              })
              if (opened === 'opened') {
                answer = session.running === 'no' ? 'opened-session-ended' : 'opened'
              } else if (
                opened === 'workspace-missing' ||
                opened === 'workspace-unchecked' ||
                opened === 'workspace-ambiguous' ||
                opened === 'unavailable'
              ) {
                answer = opened
              } else {
                answer = 'unavailable'
              }
            }
          }
        }
      }
    }
    logSessions('session.open', answer, startedAt)
    return answer
  }

  function settingsStoredToken(row) {
    if (!row || row.value === null || row.value === undefined) return 'unset'
    if (typeof row.value === 'boolean') return row.value ? 'true' : 'false'
    if (typeof row.value === 'number') return String(row.value)
    return typeof row.value === 'string' ? row.value : 'unset'
  }

  function findSettingsRow(rows, key, repository) {
    if (!Array.isArray(rows)) return null
    let match = null
    for (const row of rows) {
      if (!row || row.key !== key) continue
      const found =
        repository === null
          ? row.repository === null
          : Boolean(row.repository && row.repository.slug === repository)
      if (!found) continue
      if (match !== null) return null
      match = row
    }
    return match
  }

  function validateSettingsSetInput(input) {
    if (!isPlainObject(input)) return 'bad-arguments'
    const keys = Object.keys(input)
    if (
      keys.length !== 4 ||
      !Object.prototype.hasOwnProperty.call(input, 'key') ||
      !Object.prototype.hasOwnProperty.call(input, 'repository') ||
      !Object.prototype.hasOwnProperty.call(input, 'next') ||
      !Object.prototype.hasOwnProperty.call(input, 'shown')
    ) {
      return 'bad-arguments'
    }
    if (typeof input.key !== 'string') return 'bad-arguments'
    if (!SETTINGS_KEY_SET.has(input.key)) return 'unknown-key'
    const isLimit = LIMIT_KEYS.includes(input.key)
    if (isLimit) {
      if (input.repository !== null) return 'bad-arguments'
      if (
        typeof input.next !== 'string' ||
        input.next.length > 3 ||
        !SETTINGS_INT_TOKEN.test(input.next)
      ) {
        return 'bad-value'
      }
    } else {
      if (!validSettingsRepository(input.repository)) return 'bad-arguments'
      if (input.key === 'allowBotMerge') {
        if (input.next !== 'true' && input.next !== 'false') return 'bad-value'
      } else if (!SETTINGS_SHOT_TOKENS.includes(input.next)) {
        return 'bad-value'
      }
    }
    if (
      typeof input.shown !== 'string' ||
      input.shown.length === 0 ||
      input.shown.length > 64 ||
      CONTROL.test(input.shown)
    ) {
      return 'bad-arguments'
    }
    return null
  }

  function checkSettingsNext(row, token) {
    if (!row || typeof token !== 'string') return 'bad-value'
    if (row.type === 'integer') {
      if (token.length > 3 || !SETTINGS_INT_TOKEN.test(token)) return 'bad-value'
      const number = Number(token)
      if (!Number.isSafeInteger(number)) return 'bad-value'
      if (typeof row.min !== 'number' || typeof row.max !== 'number') return 'bad-value'
      if (number < row.min || number > row.max) return 'bad-value'
      return null
    }
    if (row.type === 'boolean') {
      if (token !== 'true' && token !== 'false') return 'bad-value'
      const desired = token === 'true'
      if (Array.isArray(row.options) && !row.options.includes(desired)) return 'bad-value'
      return null
    }
    if (row.type === 'string') {
      if (!SETTINGS_SHOT_TOKENS.includes(token)) return 'bad-value'
      if (Array.isArray(row.options) && !row.options.includes(token)) return 'bad-value'
      return null
    }
    return 'bad-value'
  }

  async function performSettingsShow(callDeps) {
    const runner = deps.runSettingsShow ?? runSettingsShow
    let result
    try {
      result = await runner(callDeps)
    } catch {
      result = null
    }
    if (result && result.state === 'ok' && result.shaped && result.shaped.ok === true) {
      const rows = Array.isArray(result.shaped.settings)
        ? result.shaped.settings.slice(0, SETTINGS_MAX_ROWS)
        : []
      const actionsEnabled = result.shaped.actionsEnabled === true
      rememberedSettings = { actionsEnabled, rows, readAt: now() }
      return { ok: true, state: 'ok', code: null, actionsEnabled, settings: rows }
    }
    let stateWord = 'read-failed'
    let code = null
    if (result && result.state === 'missing-command') stateWord = 'unsupported'
    else if (result && result.state === 'timed-out') stateWord = 'timed-out'
    else if (result && result.state === 'command-error') code = result.reason ?? null
    else if (result && typeof result.reason === 'string') code = result.reason
    return { ok: false, state: stateWord, code, actionsEnabled: false, settings: null }
  }

  async function readSettings() {
    const startedAt = Date.now()
    if (changeRunning) {
      const answer = { state: 'busy', actionsEnabled: false, settings: [] }
      logSessions('settings.read', answer.state, startedAt)
      return answer
    }
    if (settingsReadInFlight) return settingsReadInFlight
    const promise = (async () => {
      const read = await performSettingsShow({ ...deps })
      const answer = read.ok
        ? { state: 'ok', actionsEnabled: read.actionsEnabled, settings: read.settings }
        : { state: read.state, actionsEnabled: false, settings: [] }
      logSessions('settings.read', answer.state, startedAt)
      return answer
    })()
    settingsReadInFlight = promise
    const clear = () => {
      if (settingsReadInFlight === promise) settingsReadInFlight = null
    }
    promise.then(clear, clear)
    return promise
  }

  function settingsRefusalForRead(read) {
    if (read.code === 'policy-unreadable') return 'policy-unreadable'
    if (read.state === 'timed-out') return 'timeout'
    if (read.code === 'switch-off') return 'switch-off'
    return 'unclear'
  }

  function settingsSetStateForResult(result) {
    if (!result || typeof result !== 'object') return 'unclear'
    if (result.state === 'timed-out') return 'timeout'
    if (result.state === 'ok') {
      if (result.shaped && result.shaped.ok === true) return 'ok'
      const code = result.shaped && result.shaped.code
      return typeof code === 'string' && SETTINGS_REFUSAL_CODES.has(code) ? code : 'unclear'
    }
    if (result.state === 'command-error') {
      const code = result.shaped && result.shaped.code
      return typeof code === 'string' && SETTINGS_REFUSAL_CODES.has(code) ? code : 'unclear'
    }
    return 'unclear'
  }

  async function settingsSet(input) {
    const startedAt = Date.now()
    const invalid = validateSettingsSetInput(input)
    if (invalid) {
      logSessions('settings.set', invalid, startedAt)
      return { state: invalid, actionsEnabled: false, settings: [] }
    }
    if (changeRunning) {
      const post = await performSettingsShow({ ...deps })
      const answer = {
        state: 'busy',
        actionsEnabled: post.ok ? post.actionsEnabled : false,
        settings: post.ok ? post.settings : null,
      }
      logSessions('settings.set', answer.state, startedAt)
      return answer
    }
    changeRunning = true
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    if (controller) changeAbortController = controller
    let stateWord = 'unclear'
    let post = null
    let aborted = false
    try {
      const pre = await performSettingsShow(
        controller ? { ...deps, signal: controller.signal } : { ...deps },
      )
      if (!pre.ok) {
        stateWord = settingsRefusalForRead(pre)
      } else {
        const repository = input.repository
        const row = findSettingsRow(pre.settings, input.key, repository)
        let refusal = null
        if (!row) {
          refusal = 'value-changed'
          stateWord = refusal
        } else {
          const stored = settingsStoredToken(row)
          if (input.shown !== stored) refusal = 'value-changed'
          else if (pre.actionsEnabled !== true) refusal = 'switch-off'
          else if (row.locked === true || row.notEditableReason === 'locked') refusal = 'locked'
          else if (row.editable !== true) {
            refusal =
              row.notEditableReason === 'switch-off'
                ? 'switch-off'
                : row.notEditableReason === 'approval-not-required'
                  ? 'approval-not-required'
                  : 'bad-value'
          } else {
            refusal = checkSettingsNext(row, input.next)
          }
          if (refusal === null) {
            const runner = deps.runSettingsSet ?? runSettingsSet
            let result
            try {
              const callDeps = {
                ...deps,
                key: input.key,
                repo: row.repository ? row.repository.slug : null,
                old: stored,
                new: input.next,
              }
              if (controller) callDeps.signal = controller.signal
              result = await runner(callDeps)
            } catch {
              result = null
            }
            stateWord = settingsSetStateForResult(result)
          } else {
            stateWord = refusal
          }
        }
      }
      aborted = Boolean(controller && controller.signal.aborted)
      if (!aborted) post = await performSettingsShow({ ...deps })
    } finally {
      changeRunning = false
      if (changeAbortController === controller) changeAbortController = null
    }
    const answer = {
      state: stateWord,
      actionsEnabled: post && post.ok ? post.actionsEnabled : false,
      settings: post && post.ok ? post.settings : null,
    }
    logSessions('settings.set', answer.state, startedAt)
    return answer
  }

  function validatePauseInput(input) {
    if (!isPlainObject(input)) return false
    const keys = Object.keys(input)
    if (input.action === 'start') {
      if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(input, 'hours')) return false
      return PAUSE_HOURS.includes(input.hours)
    }
    if (input.action === 'stop') {
      return keys.length === 1
    }
    return false
  }

  function pauseWordFor(result) {
    if (typeof result !== 'string' || !PAUSE_WORDS.has(result)) return 'unclear'
    return result
  }

  function pauseIsLive(pause, currentNow) {
    if (!isPlainObject(pause)) return true
    if (typeof pause.expiresAt !== 'string') return true
    const expiresMs = Date.parse(pause.expiresAt)
    if (!Number.isFinite(expiresMs)) return true
    const nowValue =
      typeof currentNow === 'number' && Number.isFinite(currentNow) ? currentNow : Date.now()
    return expiresMs > nowValue
  }

  async function pauseRun(input) {
    const startedAt = Date.now()
    if (!validatePauseInput(input)) {
      logSessions('pause.run', 'bad-input', startedAt)
      return { state: 'bad-input', pauseStateRead: true }
    }
    const snapshot = state.state === 'ok' && state.shaped ? state.shaped : null
    const fallback =
      !snapshot && state.lastGood && state.lastGood.shaped ? state.lastGood.shaped : null
    const known = snapshot || fallback
    const knownFactory = known && isPlainObject(known.factory) ? known.factory : null
    if (knownFactory && knownFactory.intakePauseSupported !== true) {
      logSessions('pause.run', 'unsupported', startedAt)
      return { state: 'unsupported', pauseStateRead: true }
    }
    if (!snapshot || !knownFactory || knownFactory.intakePauseSupported !== true) {
      logSessions('pause.run', 'unclear', startedAt)
      return { state: 'unclear', pauseStateRead: false }
    }
    const factory = knownFactory
    if (factory.intakePause !== null && factory.intakePause !== undefined) {
      const pause = factory.intakePause
      const nowValue = now()
      const currentNow =
        typeof nowValue === 'number' && Number.isFinite(nowValue) ? nowValue : Date.now()
      if (pauseIsLive(pause, currentNow)) {
        const owner =
          isPlainObject(pause) && typeof pause.owner === 'string' ? pause.owner : null
        if (owner !== 'owner') {
          logSessions('pause.run', 'other-pause', startedAt)
          return { state: 'other-pause', pauseStateRead: true }
        }
      }
    }
    if (changeRunning) {
      logSessions('pause.run', 'busy', startedAt)
      return { state: 'busy', pauseStateRead: true }
    }
    changeRunning = true
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    if (controller) changeAbortController = controller
    let word = 'unclear'
    let pauseStateRead = false
    try {
      const runner = deps.runOwnerPause ?? runOwnerPause
      try {
        const callDeps = { ...deps, action: input.action }
        delete callDeps.hours
        if (input.action === 'start') callDeps.hours = input.hours
        if (controller) callDeps.signal = controller.signal
        word = pauseWordFor(await runner(callDeps))
      } catch {
        word = 'unclear'
      }
      if (!(controller && controller.signal.aborted)) {
        try {
          const payload = await readStatusFresh()
          pauseStateRead = Boolean(payload && payload.state === 'ok')
        } catch {
          pauseStateRead = false
        }
      }
    } finally {
      changeRunning = false
      if (changeAbortController === controller) changeAbortController = null
    }
    logSessions('pause.run', word, startedAt)
    return { state: word, pauseStateRead }
  }

  const CARD_STATES = [
    'sent',
    'refused',
    'missing-command',
    'timed-out',
    'not-listed',
    'unsupported',
    'unavailable',
  ]
  const runCard = (input) =>
    typeof deps.runCard === 'function' ? deps.runCard(input, deps) : runOpenCard(input, deps)
  const cardInFlight = new Map()

  function logCardOpen(state) {
    try {
      orca.log(`card open ${state}`)
    } catch {
      // Logging must never break a card open request.
    }
  }

  function openCardRequest(input) {
    const keys = isPlainObject(input) ? Object.keys(input) : []
    const valid =
      isPlainObject(input) &&
      keys.length === 2 &&
      Object.prototype.hasOwnProperty.call(input, 'botId') &&
      Object.prototype.hasOwnProperty.call(input, 'number') &&
      checkedBotId(input.botId) !== null &&
      Number.isSafeInteger(input.number) &&
      input.number > 0
    let immediate = null
    if (!valid) {
      immediate = 'unavailable'
    } else {
      const snapshot = snapshotForQuestions()
      if (!snapshot) {
        immediate = 'unavailable'
      } else if (!hasFeature(snapshot, 'questions')) {
        immediate = 'unsupported'
      } else {
        const questions = Array.isArray(snapshot.questions) ? snapshot.questions : []
        const row = questions.find(
          (question) =>
            question &&
            question.botId === input.botId &&
            question.number === input.number,
        )
        if (!row) immediate = 'not-listed'
      }
    }
    if (immediate !== null) {
      logCardOpen(immediate)
      return Promise.resolve({ state: immediate })
    }
    const flightKey = String(input.botId) + '\u0000' + String(input.number)
    if (cardInFlight.has(flightKey)) return cardInFlight.get(flightKey)
    const request = { botId: input.botId, number: input.number }
    const flight = Promise.resolve()
      .then(() => runCard(request))
      .then((result) => {
        const candidate = result && typeof result === 'object' ? result.state : null
        const answer = CARD_STATES.includes(candidate) ? candidate : 'unavailable'
        logCardOpen(answer)
        return { state: answer }
      })
      .catch(() => {
        logCardOpen('unavailable')
        return { state: 'unavailable' }
      })
      .finally(() => {
        if (cardInFlight.get(flightKey) === flight) cardInFlight.delete(flightKey)
      })
    cardInFlight.set(flightKey, flight)
    return flight
  }

  const runTab = deps.runTab ?? runOpenTab
  let tabInFlight = null
  function openWideTab() {
    if (tabInFlight) return tabInFlight
    tabInFlight = Promise.resolve()
      .then(() => runTab(deps))
      .then((result) => {
        const state =
          result && ['opened', 'refused', 'missing-command', 'timed-out'].includes(result.state)
            ? result.state
            : 'refused'
        try {
          orca.log(`tab open ${state}`)
        } catch {
          // Logging must never break opening the wide tab.
        }
        return { state }
      })
      .catch(() => ({ state: 'refused' }))
      .finally(() => {
        tabInFlight = null
      })
    return tabInFlight
  }

  orca.panels.handle('status.read', () => readStatus())
  orca.panels.handle('status.refresh', () => readStatus())
  orca.panels.handle('status.cached', () => (state.readAt === null ? null : buildPayload()))
  orca.panels.handle('surface.read', (_input, context) => {
    const surface = context && context.panel && context.panel.surface
    return surface === 'editor' ? 'editor' : 'panel'
  })
  orca.panels.handle('tab.open', () => openWideTab())
  orca.panels.handle('card.open', (input) => openCardRequest(input))
  orca.panels.handle('sessions.read', (input) => readSessions(input))
  orca.panels.handle('session.open', (input) => openSession(input))
  orca.panels.handle('review.read', (input) => readReview(input))
  orca.panels.handle('review.remote.read', (input) => readReviewRemote(input))
  orca.panels.handle('approve.run', (input) => approveRun(input))
  orca.panels.handle('approve.batch.run', (input) => approveBatchRun(input))
  orca.panels.handle('approve.batch.read', (input) => approveBatchRead(input))
  releaseStore = createReleaseStore({
    ...deps,
    runReleaseList: deps.runReleaseList ?? runReleaseList,
    runOwnerRelease: deps.runOwnerRelease ?? runOwnerRelease,
    featureSupported: releaseFeatureSupported,
    log: (message) => {
      try {
        orca.log(message)
      } catch {
        // Logging must never break a handler.
      }
    },
  })
  orca.panels.handle('release.list.start', (input) => releaseStore.listStart(input))
  orca.panels.handle('release.run', (input) => releaseStore.releaseRun(input))
  orca.panels.handle('release.read', (input) => releaseStore.read(input))
  orca.panels.handle('settings.read', (input) => readSettings(input))
  orca.panels.handle('settings.set', (input) => settingsSet(input))
  orca.panels.handle('pause.run', (input) => pauseRun(input))

  clearTimer = deps.clearInterval ?? clearInterval
  activeTimer = (deps.setInterval ?? setInterval)(() => {
    readStatus().catch(() => {})
  }, POLL_MS)
  timerSet = true
  if (activeTimer && typeof activeTimer.unref === 'function') activeTimer.unref()

  readStatus().catch(() => {})
}

export function deactivate() {
  if (shutdownActive) {
    const stop = shutdownActive
    shutdownActive = null
    try {
      stop()
    } catch {
      // Stopping an aborted read must never break shutdown.
    }
  }
  if (!timerSet) return
  timerSet = false
  try {
    (clearTimer ?? clearInterval)(activeTimer)
  } catch {
    // Clearing a timer that already stopped must never break shutdown.
  }
  activeTimer = undefined
  clearTimer = null
}
