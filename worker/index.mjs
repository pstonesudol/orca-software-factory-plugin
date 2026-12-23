// Worker entry for the Software Factory status panel. It keeps one read in flight
// at a time and holds the last good snapshot in memory only.

import { runStatus } from './run-status.mjs'

const LIST_FIELDS = ['repositories', 'claims', 'ownerQueue', 'sweeps', 'recent', 'sources']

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

  function readStatus() {
    if (inFlight) return inFlight
    inFlight = (async () => {
      const started = Date.now()
      let raw
      try {
        raw = await runStatus(deps)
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
      return payload
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  orca.panels.handle('status.read', () => readStatus())
  orca.panels.handle('status.refresh', () => readStatus())
}
