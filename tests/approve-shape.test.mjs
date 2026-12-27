import assert from 'node:assert/strict'
import test from 'node:test'
import { APPROVE_CODES, shapeApproveAnswer } from '../worker/approve-shape.mjs'

function answer(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    approved: true,
    changed: false,
    code: 'approved',
    message: 'The approval label was added to the pull request.',
    ticket: 'ZZ-101',
    repository: 'example-org/example-app',
    pullRequest: 42,
    head: '0123456789abcdef0123456789abcdef01234567',
    diffSha: '0123456789abcdef',
    labelLeftBehind: false,
    ...overrides,
  }
}

test('every documented code shapes and drops message, repository, diffSha and unknown fields', () => {
  for (const code of APPROVE_CODES) {
    const shaped = shapeApproveAnswer(
      answer({ code, message: 'invented command message', extra: 'invented extra' }),
    )
    assert.ok(shaped, `code ${code}`)
    assert.deepEqual(Object.keys(shaped).sort(), [
      'approved',
      'changed',
      'code',
      'head',
      'labelLeftBehind',
      'ok',
      'pullRequest',
      'schemaVersion',
      'ticket',
    ])
    assert.equal(shaped.code, code)
    assert.equal(shaped.ticket, 'ZZ-101')
    assert.equal(shaped.pullRequest, 42)
    assert.equal(shaped.head, '0123456789abcdef0123456789abcdef01234567')
    const serialized = JSON.stringify(shaped)
    assert.equal(serialized.includes('invented command message'), false)
    assert.equal(serialized.includes('example-org/example-app'), false)
    assert.equal(serialized.includes('0123456789abcdef"'), false)
    assert.equal(serialized.includes('invented extra'), false)
  }
})

test('booleans survive only as JSON true and other fields are checked', () => {
  const shaped = shapeApproveAnswer(
    answer({
      ok: 'true',
      approved: 1,
      changed: true,
      labelLeftBehind: true,
      ticket: 'bad key',
      pullRequest: '42',
      head: 'ABCDEF0123456789abcdef0123456789abcdef01',
    }),
  )
  assert.equal(shaped.ok, false)
  assert.equal(shaped.approved, false)
  assert.equal(shaped.changed, true)
  assert.equal(shaped.labelLeftBehind, true)
  assert.equal(shaped.ticket, null)
  assert.equal(shaped.pullRequest, null)
  assert.equal(shaped.head, 'abcdef0123456789abcdef0123456789abcdef01')
  assert.equal(shapeApproveAnswer(answer({ pullRequest: 0 })).pullRequest, null)
  assert.equal(shapeApproveAnswer(answer({ pullRequest: -1 })).pullRequest, null)
  assert.equal(shapeApproveAnswer(answer({ head: 'abc123' })).head, null)
  assert.equal(shapeApproveAnswer(answer({ head: '/Users/example/secret' })).head, null)
})

test('hostile text in message or an unknown code never survives', () => {
  const hostile = shapeApproveAnswer(
    answer({ message: '<script>alert(1)</script>', code: 'approved' }),
  )
  assert.equal(JSON.stringify(hostile).includes('<script>'), false)
  assert.equal(shapeApproveAnswer(answer({ code: 'made-up-code' })), null)
  assert.equal(shapeApproveAnswer(answer({ code: '<script>alert(1)</script>' })), null)
  assert.equal(shapeApproveAnswer(answer({ code: null })), null)
  assert.equal(shapeApproveAnswer(answer({ code: 'approved\nchanged' })), null)
})

test('a wrong schemaVersion and non-objects are rejected', () => {
  assert.equal(shapeApproveAnswer(answer({ schemaVersion: 2 })), null)
  assert.equal(shapeApproveAnswer(answer({ schemaVersion: '1' })), null)
  for (const value of [null, undefined, [], 'text', 42, true]) {
    assert.equal(shapeApproveAnswer(value), null)
  }
})
