// Worker entry for the Software Factory status panel. It keeps one read in flight
// at a time and holds the last good snapshot in memory only.

import { openTicketWorkspace } from './open-workspace.mjs'
import { runOpenTab } from './open-tab.mjs'
import { runTicketDetail } from './run-detail.mjs'
import { runStatus } from './run-status.mjs'
import { statusBarItemFor } from './status-bar.mjs'
import { createTitleStore } from './titles.mjs'

const LIST_FIELDS = ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']
const ISSUE_PATTERN = /^[A-Za-z0-9]+-[0-9]+$/
const DISPATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const CONTROL = /[\u0000-\u001f\u007f]/
export const POLL_MS = 60_000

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
  return LIST_FIELDS.every((key) => Array.isArray(snapshot[key]))
}

export default function activate(orca, deps = {}) {
  const state = {
    state: null,
    shaped: null,
    readAt: null,
    reason: null,
    lastGood: null,
  }
  let inFlight = null
  const read = deps.runStatus ?? runStatus
  const now = deps.now ?? Date.now
  const titles = createTitleStore({ now })
  let hasPosted = false
  let remoteInFlight = null
  let shutDown = false
  const remoteAbort = typeof AbortController === 'function' ? new AbortController() : null
  shutdownActive = () => {
    shutDown = true
    if (remoteAbort) remoteAbort.abort()
  }

  function buildPayload() {
    return {
      state: state.state,
      reason: state.reason,
      readAt: state.readAt,
      snapshot: state.state === 'ok' ? titles.apply(state.shaped) : null,
      lastGood: state.lastGood
        ? { snapshot: titles.apply(state.lastGood.shaped), readAt: state.lastGood.readAt }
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

  function readStatus() {
    if (inFlight) return inFlight
    inFlight = (async () => {
      const started = Date.now()
      let raw
      try {
        raw = await read(deps)
      } catch {
        raw = { state: 'bad-output', reason: 'spawn-failed', shaped: null, schemaVersion: null }
      }
      const durationMs = Math.max(0, Date.now() - started)
      const readAt = new Date().toISOString()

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

      const payload = buildPayload()
      if (shutDown) return payload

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
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  const readDetail = deps.runTicketDetail ?? runTicketDetail
  let detailActive = null
  let detailWaiting = null

  function snapshotForClaims() {
    if (state.shaped && Array.isArray(state.shaped.claims)) return state.shaped
    if (state.lastGood && state.lastGood.shaped && Array.isArray(state.lastGood.shaped.claims)) {
      return state.lastGood.shaped
    }
    return state.shaped ?? (state.lastGood ? state.lastGood.shaped : null)
  }

  function featureSupported(snapshot) {
    return Boolean(
      snapshot &&
        Array.isArray(snapshot.features) &&
        snapshot.features.includes('ticket-detail'),
    )
  }

  function findClaim(snapshot, issue) {
    if (!snapshot || !Array.isArray(snapshot.claims)) return null
    for (const claim of snapshot.claims) {
      if (claim && claim.issue === issue) return claim
    }
    return null
  }

  function startDetailEntry(entry) {
    detailActive = entry
    Promise.resolve()
      .then(() => entry.task())
      .catch(() => ({
        state: 'unavailable',
        reason: 'read-failed',
        shaped: null,
        schemaVersion: null,
      }))
      .then((result) => {
        if (detailActive === entry) detailActive = null
        if (detailWaiting) {
          const next = detailWaiting
          detailWaiting = null
          startDetailEntry(next)
        }
        entry.resolve(result)
      })
  }

  function makeDetailEntry(key, task) {
    let resolveEntry
    const promise = new Promise((resolve) => {
      resolveEntry = resolve
    })
    return { key, task, promise, resolve: resolveEntry }
  }

  function scheduleDetailRead(key, task) {
    if (detailActive && detailActive.key === key) return detailActive.promise
    if (detailActive) {
      if (detailWaiting && detailWaiting.key === key) return detailWaiting.promise
      if (detailWaiting) {
        const superseded = detailWaiting
        detailWaiting = null
        superseded.resolve({ state: 'busy', reason: null, shaped: null, schemaVersion: null })
      }
      const waitingEntry = makeDetailEntry(key, task)
      detailWaiting = waitingEntry
      return waitingEntry.promise
    }
    const entry = makeDetailEntry(key, task)
    startDetailEntry(entry)
    return entry.promise
  }

  function workspaceKnownFor(claim) {
    return Boolean(
      claim &&
        claim.workspace &&
        typeof claim.workspace.branch === 'string' &&
        claim.workspace.branch.length > 0 &&
        typeof claim.workspace.name === 'string' &&
        claim.workspace.name.length > 0,
    )
  }

  function sessionsAnswer(stateWord, issue, claim, detail) {
    const workspaceKnown = workspaceKnownFor(claim)
    if (stateWord === 'ok' && detail) {
      return {
        state: 'ok',
        issue,
        sessions: Array.isArray(detail.sessions) ? detail.sessions : [],
        sessionsOmitted:
          typeof detail.sessionsOmitted === 'number' ? detail.sessionsOmitted : 0,
        historyState:
          detail.sessionHistory && typeof detail.sessionHistory.state === 'string'
            ? detail.sessionHistory.state
            : 'unknown',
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

  function detailStateFor(raw, issue) {
    if (raw.state === 'timed-out') return 'timed-out'
    if (raw.state === 'busy') return 'busy'
    if (raw.state !== 'ok' || !raw.shaped) return 'unavailable'
    if (raw.shaped.error && raw.shaped.error.code) {
      return raw.shaped.error.code === 'not-found' ? 'not-found' : 'unavailable'
    }
    if (raw.shaped.issue !== issue) return 'unavailable'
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
    const claim = findClaim(snapshot, issue)
    if (!claim) {
      const answer = sessionsAnswer('not-found', issue, null, null)
      logSessions('sessions.read', answer.state, startedAt)
      return answer
    }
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
        const claim = findClaim(snapshot, issue)
        if (!claim) {
          answer = 'not-found'
        } else if (!featureSupported(snapshot)) {
          answer = 'unsupported'
        } else {
          const repository = typeof claim.repository === 'string' ? claim.repository : undefined
          const raw = await scheduleDetailRead(issue, () =>
            readDetail({ ...deps, issue, repository }),
          )
          const stateWord = detailStateFor(raw, issue)
          if (stateWord === 'not-found') {
            answer = 'not-found'
          } else if (stateWord === 'busy') {
            answer = 'busy'
          } else if (stateWord === 'timed-out') {
            answer = 'timed-out'
          } else if (stateWord !== 'ok') {
            answer = 'unavailable'
          } else {
            const detail = raw.shaped
            const sessions = Array.isArray(detail.sessions) ? detail.sessions : []
            const session = sessions.find(
              (item) => item && item.dispatchId === requestedDispatchId,
            )
            const workspace = claim.workspace && typeof claim.workspace === 'object' ? claim.workspace : {}
            const branch = typeof workspace.branch === 'string' ? workspace.branch : null
            const workspaceName = typeof workspace.name === 'string' ? workspace.name : null
            const opened = await openTicketWorkspace({
              branch,
              workspaceName,
              hostCall: callHost,
            })
            if (opened === 'opened') {
              answer = session && session.running === 'yes' ? 'opened' : 'opened-session-ended'
            } else if (
              opened === 'workspace-missing' ||
              opened === 'workspace-unchecked' ||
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
    logSessions('session.open', answer, startedAt)
    return answer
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
  orca.panels.handle('surface.read', (_input, context) => {
    const surface = context && context.panel && context.panel.surface
    return surface === 'editor' ? 'editor' : 'panel'
  })
  orca.panels.handle('tab.open', () => openWideTab())
  orca.panels.handle('sessions.read', (input) => readSessions(input))
  orca.panels.handle('session.open', (input) => openSession(input))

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
