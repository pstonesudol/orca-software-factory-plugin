import assert from 'node:assert/strict'
import test from 'node:test'
import { STALE_AFTER_MS, statusBarItemFor } from '../worker/status-bar.mjs'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const FRESH_GENERATED = '2026-12-23T11:57:00Z'
const READ_AT = '2026-12-23T11:58:00Z'
const COUNT_TOOLTIP = `Software Factory status read at ${READ_AT}; the number counts tickets and questions that need you`

function snapshot(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: FRESH_GENERATED,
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
    ...overrides,
  }
}

function payload(overrides = {}) {
  return {
    state: 'ok',
    reason: null,
    readAt: READ_AT,
    snapshot: snapshot(),
    lastGood: null,
    ...overrides,
  }
}

test('fresh complete payload shows slots and owner count with warning tone', () => {
  const item = statusBarItemFor(payload(), NOW)
  assert.deepEqual(item, {
    id: 'factory-status',
    text: 'Factory 2/4, 1 needs you',
    tone: 'warning',
    tooltip: COUNT_TOOLTIP,
  })
})

test('fresh payload with no owner tickets uses neutral tone and 0 need you', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        claims: [
          { issue: 'ZZ-101', needsOwner: false },
          { issue: 'ZZ-102', needsOwner: false },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 2/4, 0 need you')
  assert.equal(item.tone, 'neutral')
})

test('fresh payload with missing owner data shows incomplete with no digit', () => {
  const allNull = statusBarItemFor(
    payload({
      snapshot: snapshot({
        claims: [
          { issue: 'ZZ-101', needsOwner: null },
          { issue: 'ZZ-102', needsOwner: null },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(allNull.text, 'Factory status incomplete')
  assert.equal(allNull.tone, 'warning')
  assert.doesNotMatch(allNull.text, /\d/)

  const mixed = statusBarItemFor(
    payload({
      snapshot: snapshot({
        claims: [
          { issue: 'ZZ-101', needsOwner: false },
          { issue: 'ZZ-102', needsOwner: null },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(mixed.text, 'Factory status incomplete')
  assert.equal(mixed.tone, 'warning')
  assert.doesNotMatch(mixed.text, /\d/)
})

test('released and done claims with null owner data do not make the status incomplete', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: 6, slots: 15 },
        claims: [
          { issue: 'ZZ-101', stage: 'released', status: null, needsOwner: null },
          { issue: 'ZZ-102', stage: 'done', status: 'done', needsOwner: null },
          { issue: 'ZZ-103', stage: 'fix', needsOwner: true },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 6/15, 1 needs you')
  assert.equal(item.tone, 'warning')
  assert.equal(item.tooltip, COUNT_TOOLTIP)
})

test('unfinished claim with null owner data alongside a released claim stays incomplete', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        claims: [
          { issue: 'ZZ-101', stage: 'released', status: null, needsOwner: null },
          { issue: 'ZZ-102', stage: 'review', needsOwner: null },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory status incomplete')
  assert.equal(item.tone, 'warning')
  assert.doesNotMatch(item.text, /\d/)
})

test('two or more owner tickets use the plural wording', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: 9, slots: 10 },
        claims: [
          { issue: 'ZZ-101', needsOwner: true },
          { issue: 'ZZ-102', needsOwner: true },
        ],
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 9/10, 2 need you')
  assert.equal(item.tone, 'warning')
})

test('two different payloads give two different status bar texts', () => {
  const first = statusBarItemFor(payload(), NOW)
  const second = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: 5, slots: 8 },
        claims: [{ issue: 'ZZ-101', needsOwner: true }],
      }),
    }),
    NOW,
  )
  assert.notEqual(first.text, second.text)
  assert.equal(second.text, 'Factory 5/8, 1 needs you')
})

test('failed read with lastGood snapshot shows stale text and last good read time', () => {
  const lastRead = '2026-12-23T11:30:00Z'
  const item = statusBarItemFor(
    {
      state: 'missing-command',
      reason: 'missing-command',
      readAt: READ_AT,
      snapshot: null,
      lastGood: { snapshot: snapshot(), readAt: lastRead },
    },
    NOW,
  )
  assert.equal(item.text, 'Factory stale')
  assert.equal(item.tone, 'warning')
  assert.doesNotMatch(item.text, /\d/)
  assert.equal(item.tooltip.includes(lastRead), true)
  assert.equal(item.tooltip.includes('missing-command'), true)
})

test('failed read with a zero-count lastGood snapshot still shows no digit', () => {
  const item = statusBarItemFor(
    {
      state: 'timed-out',
      reason: 'timed-out',
      readAt: READ_AT,
      snapshot: null,
      lastGood: {
        snapshot: snapshot({
          limits: { slotsUsed: 0, slots: 4 },
          claims: [{ issue: 'ZZ-101', needsOwner: false }],
        }),
        readAt: READ_AT,
      },
    },
    NOW,
  )
  assert.equal(item.text, 'Factory stale')
  assert.equal(item.tone, 'warning')
  assert.doesNotMatch(item.text, /\d/)
  assert.equal(item.text.includes('0'), false)
})

test('failed read with no lastGood shows unavailable with no digit', () => {
  const item = statusBarItemFor(
    {
      state: 'missing-command',
      reason: 'missing-command',
      readAt: READ_AT,
      snapshot: null,
      lastGood: null,
    },
    NOW,
  )
  assert.equal(item.text, 'Factory status unavailable')
  assert.equal(item.tone, 'danger')
  assert.doesNotMatch(item.text, /\d/)
  assert.equal(item.tooltip.includes('missing-command'), true)
})

test('ok with unusable slots or claims shows incomplete with no digit', () => {
  const noSlots = statusBarItemFor(
    payload({ snapshot: snapshot({ limits: { slotsUsed: 2, slots: null } }) }),
    NOW,
  )
  assert.equal(noSlots.text, 'Factory status incomplete')
  assert.equal(noSlots.tone, 'warning')
  assert.doesNotMatch(noSlots.text, /\d/)

  const noClaims = statusBarItemFor(payload({ snapshot: snapshot({ claims: null }) }), NOW)
  assert.equal(noClaims.text, 'Factory status incomplete')
  assert.equal(noClaims.tone, 'warning')
  assert.doesNotMatch(noClaims.text, /\d/)
})

test('ok snapshot older than STALE_AFTER_MS shows stale wording', () => {
  const oldGenerated = new Date(NOW - STALE_AFTER_MS - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const item = statusBarItemFor(
    payload({ snapshot: snapshot({ generatedAt: oldGenerated }) }),
    NOW,
  )
  assert.equal(item.text, 'Factory stale')
  assert.equal(item.tone, 'warning')
  assert.doesNotMatch(item.text, /\d/)
  assert.equal(item.tooltip.includes(oldGenerated), true)
})

test('ok snapshot older than STALE_AFTER_MS with zero counts shows no digit', () => {
  const oldGenerated = new Date(NOW - STALE_AFTER_MS - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        generatedAt: oldGenerated,
        limits: { slotsUsed: 0, slots: 4 },
        claims: [{ issue: 'ZZ-101', needsOwner: false }],
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory stale')
  assert.equal(item.tone, 'warning')
  assert.doesNotMatch(item.text, /\d/)
})

test('hostile payload stays within text and tooltip limits', () => {
  const huge = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: Number.MAX_SAFE_INTEGER, slots: Number.MAX_SAFE_INTEGER },
        claims: [],
      }),
      reason: 'x'.repeat(1000),
    }),
    NOW,
  )
  assert.ok(huge.text.length <= 64)
  assert.ok(huge.tooltip.length <= 256)
  assert.doesNotMatch(huge.text, /x{10}|ZZ-|Users|~\/|\\/)

  const longReason = statusBarItemFor(
    {
      state: 'bad-output',
      reason: 'r'.repeat(1000),
      readAt: READ_AT,
      snapshot: null,
      lastGood: null,
    },
    NOW,
  )
  assert.ok(longReason.text.length <= 64)
  assert.ok(longReason.tooltip.length <= 256)
  assert.equal(longReason.text, 'Factory status unavailable')
})

test('the owner count comes from ownerNeeds when present, not from claims alone', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        claims: [{ issue: 'ZZ-101', needsOwner: false }],
        ownerNeeds: {
          state: 'ok',
          count: 3,
          countKnown: true,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 2/4, 3 need you')
  assert.equal(item.tone, 'warning')
  assert.equal(item.tooltip, COUNT_TOOLTIP)
})

test('an unreadable questions list says at least and explains in the tooltip', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: 9, slots: 10 },
        claims: [
          { issue: 'ZZ-101', needsOwner: true },
          { issue: 'ZZ-102', needsOwner: true },
        ],
        ownerNeeds: {
          state: 'unreadable',
          count: 2,
          countKnown: true,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 9/10, at least 2 need you')
  assert.equal(item.tone, 'warning')
  assert.match(item.tooltip, /the number counts tickets and questions that need you/i)
  assert.match(item.tooltip, /questions could not be read/i)

  const one = statusBarItemFor(
    payload({
      snapshot: snapshot({
        ownerNeeds: {
          state: 'unreadable',
          count: 1,
          countKnown: true,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
    }),
    NOW,
  )
  assert.equal(one.text, 'Factory 2/4, at least 1 needs you')
})

test('an unsupported questions factory keeps the count wording and says so in the tooltip', () => {
  const item = statusBarItemFor(
    payload({
      snapshot: snapshot({
        ownerNeeds: {
          state: 'unsupported',
          count: 1,
          countKnown: true,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
    }),
    NOW,
  )
  assert.equal(item.text, 'Factory 2/4, 1 needs you')
  assert.equal(item.tone, 'warning')
  assert.match(item.tooltip, /the number counts tickets and questions that need you/i)
  assert.match(item.tooltip, /questions are not counted/i)
})

test('an unknown owner count keeps the incomplete wording and new long texts stay capped', () => {
  const unknown = statusBarItemFor(
    payload({
      snapshot: snapshot({
        ownerNeeds: {
          state: 'ok',
          count: 0,
          countKnown: false,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
    }),
    NOW,
  )
  assert.equal(unknown.text, 'Factory status incomplete')
  assert.doesNotMatch(unknown.text, /\d/)

  const capped = statusBarItemFor(
    payload({
      snapshot: snapshot({
        limits: { slotsUsed: Number.MAX_SAFE_INTEGER, slots: Number.MAX_SAFE_INTEGER },
        ownerNeeds: {
          state: 'unreadable',
          count: Number.MAX_SAFE_INTEGER,
          countKnown: true,
          byIssue: {},
          unlinked: [],
          orphanIssues: [],
        },
      }),
      readAt: 'r'.repeat(1000),
    }),
    NOW,
  )
  assert.ok(capped.text.length <= 64)
  assert.ok(capped.tooltip.length <= 256)
  assert.equal(capped.text, 'Factory 9007199254740991/9007199254740991, at least 900719925474')
})
