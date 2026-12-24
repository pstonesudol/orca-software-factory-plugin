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
  const ever = new Set()
  return {
    setInterval(callback, ms) {
      ever.add({ callback, ms })
      return { unref() {} }
    },
    ever,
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
    clearInterval: () => {},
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
  assert.equal(timer.ever.size, 1)
  assert.equal([...timer.ever][0].ms, 60000)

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
