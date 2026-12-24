// Worker entry for the Software Factory status panel. It keeps one read in flight
// at a time and holds the last good snapshot in memory only.

import { runOpenTab } from './open-tab.mjs'
import { runStatus } from './run-status.mjs'
import { statusBarItemFor } from './status-bar.mjs'

const LIST_FIELDS = ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']
export const POLL_MS = 60_000

let activeTimer
let clearTimer = null
let timerSet = false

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

      const payload = {
        state: state.state,
        reason: state.reason,
        readAt: state.readAt,
        snapshot: raw.state === 'ok' ? state.shaped : null,
        lastGood: state.lastGood
          ? { snapshot: state.lastGood.shaped, readAt: state.lastGood.readAt }
          : null,
      }

      try {
        orca.log(
          `status ${state.state} reason ${state.reason ?? 'none'} durationMs ${durationMs}`,
        )
      } catch {
        // Logging must never break a read.
      }
      try {
        orca.panels.post('status.changed', payload)
      } catch {
        // A panel may close while the read settles.
      }
      try {
        const result = orca.host.call('statusBar.update', statusBarItemFor(payload, now()))
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // A desktop-only or disabled status bar must never break a read.
      }
      return payload
    })().finally(() => {
      inFlight = null
    })
    return inFlight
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

  clearTimer = deps.clearInterval ?? clearInterval
  activeTimer = (deps.setInterval ?? setInterval)(() => {
    readStatus().catch(() => {})
  }, POLL_MS)
  timerSet = true
  if (activeTimer && typeof activeTimer.unref === 'function') activeTimer.unref()

  readStatus().catch(() => {})
}

export function deactivate() {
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
