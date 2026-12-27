import assert from 'node:assert/strict'
import test from 'node:test'
import { ownerNeedsFor } from '../worker/owner-needs.mjs'

function question(overrides = {}) {
  return {
    botId: 'factory-lead',
    number: 1,
    title: 'A question',
    text: 'What should happen?',
    askCount: 1,
    issue: null,
    since: '2026-02-01T11:00:00Z',
    ...overrides,
  }
}

function snapshot(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-01T12:00:00Z',
    features: ['questions'],
    claims: [],
    questions: [],
    ...overrides,
  }
}

test('no questions counts each needs-owner claim once and reads as ok', () => {
  const result = ownerNeedsFor(
    snapshot({
      claims: [
        { issue: 'A-1', stage: 'awaiting-approval', needsOwner: true },
        { issue: 'A-2', stage: 'dev', needsOwner: false },
      ],
    }),
  )
  assert.equal(result.state, 'ok')
  assert.equal(result.count, 1)
  assert.equal(result.countKnown, true)
  assert.deepEqual(result.byIssue, {})
  assert.deepEqual(result.unlinked, [])
  assert.deepEqual(result.orphanIssues, [])
})

test('several questions on one listed ticket count once and group under it', () => {
  const result = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'A-1', stage: 'dev', needsOwner: false }],
      questions: [
        question({ number: 1, issue: 'A-1', since: '2026-02-01T11:00:00Z' }),
        question({ number: 2, issue: 'A-1', since: '2026-02-01T10:00:00Z' }),
        question({ number: 3, issue: 'A-1', since: null }),
      ],
    }),
  )
  assert.equal(result.count, 1)
  assert.deepEqual(Object.keys(result.byIssue), ['A-1'])
  assert.deepEqual(
    result.byIssue['A-1'].map((item) => item.number),
    [2, 1, 3],
  )
  assert.deepEqual(result.orphanIssues, ['A-1'])
})

test('approval and question on the same ticket count once and keep every question', () => {
  const result = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'A-1', stage: 'awaiting-approval', needsOwner: true }],
      questions: [question({ number: 4, issue: 'A-1' }), question({ number: 5, issue: 'A-1' })],
    }),
  )
  assert.equal(result.count, 1)
  assert.equal(result.byIssue['A-1'].length, 2)
  assert.deepEqual(result.orphanIssues, [])
})

test('a question with no ticket counts once each and stays unlinked', () => {
  const result = ownerNeedsFor(
    snapshot({
      questions: [
        question({ number: 1, issue: null }),
        question({ number: 2, issue: null }),
      ],
    }),
  )
  assert.equal(result.count, 2)
  assert.deepEqual(result.unlinked.map((item) => item.number), [1, 2])
  assert.deepEqual(result.byIssue, {})
  assert.deepEqual(result.orphanIssues, [])
})

test('a question whose ticket is not listed or is finished groups under its key and counts once', () => {
  const unlisted = ownerNeedsFor(
    snapshot({
      questions: [
        question({ number: 1, issue: 'X-9' }),
        question({ number: 2, issue: 'X-9' }),
      ],
    }),
  )
  assert.equal(unlisted.count, 1)
  assert.deepEqual(unlisted.orphanIssues, ['X-9'])
  assert.equal(unlisted.byIssue['X-9'].length, 2)

  const finished = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'D-1', stage: 'done', status: 'done', needsOwner: false }],
      questions: [question({ number: 3, issue: 'D-1' })],
    }),
  )
  assert.equal(finished.count, 1)
  assert.deepEqual(finished.orphanIssues, ['D-1'])
})

test('different tickets with questions count once each', () => {
  const result = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'A-1', stage: 'dev', needsOwner: true }],
      questions: [
        question({ number: 1, issue: 'A-1' }),
        question({ number: 2, issue: 'B-2' }),
        question({ number: 3, issue: 'C-3' }),
        question({ number: 4, issue: null }),
      ],
    }),
  )
  assert.equal(result.count, 4)
  assert.deepEqual(result.orphanIssues.sort(), ['B-2', 'C-3'])
})

test('a failed questions read is unreadable and counts only approvals', () => {
  const result = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'A-1', stage: 'awaiting-approval', needsOwner: true }],
      questions: null,
    }),
  )
  assert.equal(result.state, 'unreadable')
  assert.equal(result.count, 1)
  assert.equal(result.countKnown, true)
  assert.deepEqual(result.byIssue, {})
  assert.deepEqual(result.unlinked, [])
  assert.deepEqual(result.orphanIssues, [])
})

test('a factory without the questions feature is unsupported and counts approvals only', () => {
  const result = ownerNeedsFor(
    snapshot({
      features: ['merge-line'],
      claims: [{ issue: 'A-1', stage: 'awaiting-approval', needsOwner: true }],
      questions: [question({ issue: 'B-2' })],
    }),
  )
  assert.equal(result.state, 'unsupported')
  assert.equal(result.count, 1)
  assert.equal(result.countKnown, true)
})

test('unreadable claims or a missing live needsOwner make the count unknown', () => {
  const unreadable = ownerNeedsFor(snapshot({ claims: null, questions: [] }))
  assert.equal(unreadable.countKnown, false)
  const missing = ownerNeedsFor(
    snapshot({
      claims: [{ issue: 'A-1', stage: 'dev', needsOwner: null }],
      questions: [],
    }),
  )
  assert.equal(missing.countKnown, false)
  const doneNull = ownerNeedsFor(
    snapshot({
      claims: [
        { issue: 'A-1', stage: 'done', needsOwner: null },
        { issue: 'A-2', stage: 'released', needsOwner: null },
        { issue: 'A-3', stage: 'dev', needsOwner: false },
      ],
      questions: [],
    }),
  )
  assert.equal(doneNull.countKnown, true)
})
