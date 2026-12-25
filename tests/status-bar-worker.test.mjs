import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate, POLL_MS } from '../worker/index.mjs'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const GENERATED = '2026-12-23T11:57:00Z'

function shapedSnapshot() {
  return {
    schemaVersion: 1,
    generatedAt: GENERATED,
    factory: { enabled: true, templateCommit: 'abc123' },
    limits: { slotsUsed: 2, slots: 4, held: 0, maxHeld: 0 },
    repositories: [],
    claims: [
      { issue: 'ZZ-101', needsOwner: true },
      { issue: 'ZZ-102', needsOwner: false },
    ],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve))
}

test('worker timer refreshes the status bar and deactivate clears it', async () => {
  let reads = 0
  let timerCallback = null
  let timerMs = null
  let timerHandle = null
  let unrefCalled = false
  const cleared = []
  const hostCalls = []

  const orca = {
    log() {},
    panels: {
      handle() {
        return { dispose() {} }
      },
      post() {},
    },
    host: {
      call(method, params) {
        hostCalls.push({ method, params })
        return Promise.resolve({ ok: true })
      },
    },
  }

  const deps = {
    runStatus: async (callDeps) => {
      if (callDeps && callDeps.remote === true) return new Promise(() => {})
      reads += 1
      return {
        state: 'ok',
        reason: null,
        shaped: shapedSnapshot(),
        schemaVersion: 1,
      }
    },
    now: () => NOW,
    setInterval(callback, ms) {
      timerCallback = callback
      timerMs = ms
      timerHandle = {
        unref() {
          unrefCalled = true
        },
      }
      return timerHandle
    },
    clearInterval(handle) {
      cleared.push(handle)
    },
  }

  activate(orca, deps)
  await settle()

  assert.equal(timerMs, POLL_MS)
  assert.equal(timerMs, 60000)
  assert.equal(unrefCalled, true)
  assert.equal(reads, 1)
  assert.equal(hostCalls.filter((call) => call.method === 'statusBar.update').length, 1)
  assert.equal(hostCalls[0].params.text, 'Factory 2/4, 1 needs you')

  timerCallback()
  await settle()

  assert.equal(reads, 2)
  assert.equal(hostCalls.filter((call) => call.method === 'statusBar.update').length, 2)

  deactivate()
  assert.deepEqual(cleared, [timerHandle])
  deactivate()
  assert.equal(cleared.length, 1)
})
