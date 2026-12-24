import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'

let testing = null
let loadError = null
try {
  testing = await import('orca/testing')
} catch (error) {
  loadError = error
}

const skip = testing ? false : `orca/testing is not available outside orca plugin test (${loadError?.code ?? 'unresolved'})`

const NOW = Date.parse('2026-12-23T12:00:00Z')
const GENERATED = '2026-12-23T11:57:00Z'

function shapedSnapshot(slotsUsed, slots, claims) {
  return {
    schemaVersion: 1,
    generatedAt: GENERATED,
    factory: { enabled: true, templateCommit: 'abc123' },
    limits: { slotsUsed, slots, held: 0, maxHeld: 0 },
    repositories: [],
    claims,
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function fakeInterval() {
  const ever = []
  const cleared = []
  return {
    setInterval(callback, ms) {
      const handle = {
        callback,
        ms,
        unrefCalled: false,
        unref() {
          this.unrefCalled = true
        },
      }
      ever.push(handle)
      return handle
    },
    clearInterval(handle) {
      cleared.push(handle)
    },
    ever,
    cleared,
  }
}

test('status bar item updates through the plugin test kit with no capability', { skip }, async () => {
  const host = testing.mockHost()
  const timer = fakeInterval()
  let answer = {
    state: 'ok',
    reason: null,
    shaped: shapedSnapshot(2, 4, [
      { issue: 'ZZ-101', needsOwner: true },
      { issue: 'ZZ-102', needsOwner: false },
    ]),
    schemaVersion: 1,
  }
  const deps = {
    runStatus: async () => answer,
    now: () => NOW,
    setInterval: timer.setInterval,
    clearInterval: timer.clearInterval,
  }
  const worker = await testing.mountWorker(
    { default: (orca) => activate(orca, deps), deactivate },
    { host },
  )
  await worker.request('status.read')

  const firstCalls = worker.host.callsOf('statusBar.update')
  assert.equal(firstCalls.length >= 1, true)
  assert.equal(firstCalls[0].id, 'factory-status')
  assert.equal(firstCalls[0].text, 'Factory 2/4, 1 needs you')
  assert.equal(firstCalls[0].tone, 'warning')
  assert.match(firstCalls[0].tooltip, /^Software Factory status read at /)
  assert.equal(worker.refusals.length, 0)
  assert.equal(timer.ever.length, 1)
  assert.equal(timer.ever[0].ms, 60000)
  assert.equal(timer.ever[0].unrefCalled, true)

  answer = {
    state: 'ok',
    reason: null,
    shaped: shapedSnapshot(9, 10, [
      { issue: 'ZZ-101', needsOwner: true },
      { issue: 'ZZ-102', needsOwner: false },
      { issue: 'ZZ-103', needsOwner: true },
    ]),
    schemaVersion: 1,
  }
  await worker.request('status.refresh')

  const secondCalls = worker.host.callsOf('statusBar.update')
  assert.equal(secondCalls.length > firstCalls.length, true)
  const second = secondCalls[secondCalls.length - 1]
  assert.equal(second.id, 'factory-status')
  assert.equal(second.text, 'Factory 9/10, 2 need you')
  assert.notEqual(second.text, firstCalls[0].text)
  assert.equal(worker.refusals.length, 0)

  const beforeTimer = worker.host.callsOf('statusBar.update').length
  timer.ever[0].callback()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(worker.host.callsOf('statusBar.update').length > beforeTimer, true)

  await worker.deactivate()
  assert.equal(timer.cleared.length, 1)
  assert.equal(timer.cleared[0], timer.ever[0])
  await worker.deactivate()
  assert.equal(timer.cleared.length, 1)
})

test('released claim with a null owner flag through the plugin test kit shows the count', { skip }, async () => {
  const host = testing.mockHost()
  const answer = {
    state: 'ok',
    reason: null,
    shaped: shapedSnapshot(6, 15, [
      { issue: 'ZZ-101', stage: 'released', status: null, needsOwner: null },
      { issue: 'ZZ-102', stage: 'fix', needsOwner: true },
      { issue: 'ZZ-103', stage: 'review', needsOwner: false },
    ]),
    schemaVersion: 1,
  }
  const deps = {
    runStatus: async () => answer,
    now: () => NOW,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  }
  const worker = await testing.mountWorker(
    { default: (orca) => activate(orca, deps), deactivate },
    { host },
  )
  await worker.request('status.read')

  const calls = worker.host.callsOf('statusBar.update')
  assert.equal(calls.length >= 1, true)
  const last = calls[calls.length - 1]
  assert.equal(last.id, 'factory-status')
  assert.equal(last.text, 'Factory 6/15, 1 needs you')
  assert.equal(last.tone, 'warning')
  assert.equal(worker.refusals.length, 0)
  await worker.deactivate()
})

test('status bar item shows unavailable with no digit when the read is missing', { skip }, async () => {
  const host = testing.mockHost()
  const deps = {
    runStatus: async () => ({
      state: 'missing-command',
      reason: 'missing-command',
      shaped: null,
      schemaVersion: null,
    }),
    now: () => NOW,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  }
  const worker = await testing.mountWorker(
    { default: (orca) => activate(orca, deps), deactivate },
    { host },
  )
  await worker.request('status.refresh')

  const calls = worker.host.callsOf('statusBar.update')
  assert.equal(calls.length >= 1, true)
  const last = calls[calls.length - 1]
  assert.equal(last.id, 'factory-status')
  assert.equal(last.text, 'Factory status unavailable')
  assert.equal(last.tone, 'danger')
  assert.doesNotMatch(last.text, /\d/)
  assert.equal(worker.refusals.length, 0)
  await worker.deactivate()
})

test('out of date ok data through the plugin test kit shows stale with no digit', { skip }, async () => {
  const host = testing.mockHost()
  const oldGenerated = new Date(NOW - 20 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const answer = {
    state: 'ok',
    reason: null,
    shaped: {
      ...shapedSnapshot(0, 4, [{ issue: 'ZZ-101', needsOwner: false }]),
      generatedAt: oldGenerated,
    },
    schemaVersion: 1,
  }
  const deps = {
    runStatus: async () => answer,
    now: () => NOW,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  }
  const worker = await testing.mountWorker(
    { default: (orca) => activate(orca, deps), deactivate },
    { host },
  )
  await worker.request('status.read')

  const calls = worker.host.callsOf('statusBar.update')
  assert.equal(calls.length >= 1, true)
  const last = calls[calls.length - 1]
  assert.equal(last.id, 'factory-status')
  assert.equal(last.text, 'Factory stale')
  assert.equal(last.tone, 'warning')
  assert.doesNotMatch(last.text, /\d/)
  assert.equal(last.tooltip.includes(oldGenerated), true)
  assert.equal(worker.refusals.length, 0)
  await worker.deactivate()
})

test('failed read after a good read through the plugin test kit shows stale with no digit', { skip }, async () => {
  const host = testing.mockHost()
  let answer = {
    state: 'ok',
    reason: null,
    shaped: shapedSnapshot(2, 4, [
      { issue: 'ZZ-101', needsOwner: true },
      { issue: 'ZZ-102', needsOwner: false },
    ]),
    schemaVersion: 1,
  }
  const deps = {
    runStatus: async () => answer,
    now: () => NOW,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  }
  const worker = await testing.mountWorker(
    { default: (orca) => activate(orca, deps), deactivate },
    { host },
  )
  await worker.request('status.read')

  const goodCalls = worker.host.callsOf('statusBar.update')
  assert.equal(goodCalls[goodCalls.length - 1].text, 'Factory 2/4, 1 needs you')

  answer = {
    state: 'missing-command',
    reason: 'missing-command',
    shaped: null,
    schemaVersion: null,
  }
  await worker.request('status.refresh')

  const calls = worker.host.callsOf('statusBar.update')
  assert.equal(calls.length > goodCalls.length, true)
  const last = calls[calls.length - 1]
  assert.equal(last.id, 'factory-status')
  assert.equal(last.text, 'Factory stale')
  assert.equal(last.tone, 'warning')
  assert.doesNotMatch(last.text, /\d/)
  assert.equal(last.tooltip.includes('missing-command'), true)
  assert.equal(last.tooltip.includes('last good read at'), true)
  assert.equal(worker.refusals.length, 0)
  await worker.deactivate()
})
