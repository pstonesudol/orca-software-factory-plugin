import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_BATCH_ENTRIES,
  batchProgressAnswer,
  validateBatchInput,
} from '../worker/batch-approve.mjs'

const ID = 'batch_confirmation_id_1234'
const HEAD = '0123456789abcdef0123456789abcdef01234567'
const OTHER_HEAD = 'fedcba9876543210fedcba9876543210fedcba98'

function entry(issue, head = HEAD) {
  return { issue, head }
}

test('validateBatchInput accepts 1 to 50 plain ticket and commit entries and nothing else', () => {
  assert.equal(MAX_BATCH_ENTRIES, 50)
  const one = validateBatchInput({ confirmationId: ID, entries: [entry('ZZ-101')] })
  assert.deepEqual(one, {
    ok: true,
    reason: null,
    confirmationId: ID,
    entries: [{ issue: 'ZZ-101', head: HEAD }],
  })

  const fiftyEntries = []
  for (let index = 0; index < 50; index += 1) {
    fiftyEntries.push(entry(`ZZ-${100 + index}`))
  }
  const fifty = validateBatchInput({ confirmationId: ID, entries: fiftyEntries })
  assert.equal(fifty.ok, true)
  assert.equal(fifty.entries.length, 50)

  const fiftyOne = validateBatchInput({
    confirmationId: ID,
    entries: fiftyEntries.concat([entry('ZZ-200')]),
  })
  assert.equal(fiftyOne.ok, false)
  assert.equal(fiftyOne.reason, 'bad-entries-count')
  assert.deepEqual(fiftyOne.entries, [])
})

test('validateBatchInput refuses the whole call on any bad entry, key or duplicate', () => {
  const cases = [
    [null, 'bad-input'],
    [[], 'bad-input'],
    [{ confirmationId: ID }, 'bad-input'],
    [{ entries: [entry('ZZ-101')] }, 'bad-input'],
    [{ confirmationId: ID, entries: [entry('ZZ-101')], extra: true }, 'bad-input'],
    [{ confirmationId: 'short', entries: [entry('ZZ-101')] }, 'bad-confirmation-id'],
    [{ confirmationId: 'has a space in the id', entries: [entry('ZZ-101')] }, 'bad-confirmation-id'],
    [{ confirmationId: ID, entries: 'nope' }, 'bad-entries'],
    [{ confirmationId: ID, entries: [] }, 'bad-entries-count'],
    [{ confirmationId: ID, entries: [entry('ZZ-101'), 'no'] }, 'bad-entry'],
    [{ confirmationId: ID, entries: [entry('ZZ-101'), { issue: 'ZZ-102' }] }, 'bad-entry'],
    [
      { confirmationId: ID, entries: [entry('ZZ-101'), { issue: 'ZZ-102', head: HEAD, pr: 1 }] },
      'bad-entry',
    ],
    [{ confirmationId: ID, entries: [entry('bad key')] }, 'bad-issue'],
    [{ confirmationId: ID, entries: [entry('ZZ-101', 'abc123')] }, 'bad-head'],
    [{ confirmationId: ID, entries: [entry('ZZ-101', HEAD.toUpperCase())] }, 'bad-head'],
    [
      {
        confirmationId: ID,
        entries: [entry('ZZ-101'), entry('ZZ-101')],
      },
      'duplicate-issue',
    ],
    [
      {
        confirmationId: ID,
        entries: [entry('ZZ-101'), entry('ZZ-102', OTHER_HEAD.slice(0, 39))],
      },
      'bad-head',
    ],
  ]
  for (const [input, reason] of cases) {
    const result = validateBatchInput(input)
    assert.equal(result.ok, false, JSON.stringify(input))
    assert.equal(result.reason, reason, JSON.stringify(input))
    assert.deepEqual(result.entries, [], `no valid part is kept for ${JSON.stringify(input)}`)
  }
})

test('a valid entry beside a bad entry is not shortened into an approval', () => {
  const result = validateBatchInput({
    confirmationId: ID,
    entries: [entry('ZZ-101'), entry('ZZ-102', 'not-a-commit')],
  })
  assert.equal(result.ok, false)
  assert.deepEqual(result.entries, [])
})

test('batchProgressAnswer rebuilds only allowed fields and drops command output and identifiers', () => {
  const answer = batchProgressAnswer({
    confirmationId: ID,
    running: true,
    total: 2,
    done: 1,
    state: 'running',
    message: 'invented command message',
    repository: 'example-app',
    pullRequest: 42,
    head: HEAD,
    command: 'owner-approve.sh',
    entries: [
      {
        issue: 'ZZ-101',
        word: 'approved',
        message: 'invented message',
        slug: 'example-app',
        pr: 42,
        head: HEAD,
        output: 'invented command output',
      },
      { issue: 'ZZ-102', word: null, message: 'more output' },
      { issue: '<b>bad</b>', word: 'approved' },
    ],
  })
  assert.deepEqual(answer, {
    state: 'running',
    confirmationId: ID,
    running: true,
    total: 2,
    done: 1,
    entries: [
      { issue: 'ZZ-101', word: 'approved' },
      { issue: 'ZZ-102', word: null },
    ],
  })
  const text = JSON.stringify(answer)
  for (const leaked of [
    'invented command message',
    'invented command output',
    'invented message',
    'example-app',
    'owner-approve.sh',
    HEAD,
    '42',
  ]) {
    assert.equal(text.includes(leaked), false, `dropped ${leaked}`)
  }

  const done = batchProgressAnswer({
    confirmationId: ID,
    running: false,
    total: 1,
    done: 1,
    entries: [{ issue: 'ZZ-101', word: 'changed' }],
  })
  assert.equal(done.state, 'done')
  assert.equal(done.running, false)
  assert.deepEqual(done.entries, [{ issue: 'ZZ-101', word: 'changed' }])

  assert.deepEqual(batchProgressAnswer(null), { state: 'unknown' })
  assert.deepEqual(batchProgressAnswer({ confirmationId: 'bad' }), { state: 'unknown' })
})
