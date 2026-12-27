import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { shapeTicketDetail } from '../worker/detail-shape.mjs'

const sample = JSON.parse(
  readFileSync(new URL('./fixtures/ticket-detail-sample.json', import.meta.url), 'utf8'),
)

test('ticket detail shapes into exactly the allow-listed keys', () => {
  const shaped = shapeTicketDetail(sample)
  assert.deepEqual(shaped, {
    schemaVersion: 1,
    generatedAt: '2026-01-15T10:00:00Z',
    issue: 'ZZ-101',
    repository: 'example-app',
    stage: 'dev',
    sessions: [
      {
        dispatchId: 'ctx_sample_101a',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:30:00Z',
        running: 'yes',
      },
      {
        dispatchId: 'ctx_sample_101b',
        role: 'architect',
        stage: 'architect',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:00:00Z',
        running: 'no',
      },
      {
        dispatchId: 'ctx_sample_101c',
        role: 'triage',
        stage: 'triage',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T08:45:00Z',
        running: 'unknown',
      },
    ],
    sessionsOmitted: 2,
    sessionHistory: { state: 'incomplete' },
    review: {
      pr: 42,
      stopped: false,
      rounds: [
        {
          round: 1,
          verdict: 'approved',
          head: 'abc1234def56',
          at: '2026-01-15T09:45:00Z',
          count: 2,
          blocking: 1,
          new: 2,
          repeated: 0,
        },
        {
          round: null,
          verdict: null,
          head: null,
          at: null,
          count: null,
          blocking: null,
          new: null,
          repeated: null,
        },
      ],
      roundsOmitted: 1,
      findings: [
        {
          id: 'F2',
          blocking: false,
          status: 'open',
          text: 'Open finding that must come first',
          textShortened: false,
          answer: null,
          answerShortened: false,
          note: null,
          noteShortened: false,
          firstRound: 2,
          lastRound: 2,
        },
        {
          id: 'F1',
          blocking: true,
          status: 'closed',
          text: null,
          textShortened: false,
          answer: 'fixed - done',
          answerShortened: false,
          note: 'invented note',
          noteShortened: false,
          firstRound: 1,
          lastRound: 1,
        },
      ],
      findingsOmitted: 2,
    },
    remote: {
      pullRequest: {
        number: 42,
        state: 'open',
        headSha: 'abcdef0123456789abcdef0123456789abcdef01',
        headShaShort: 'abcdef012345',
      },
      diff: { files: 3, additions: 42, deletions: 7 },
      checks: [
        { name: 'build', state: 'pass', at: '2026-01-15T09:30:00Z' },
        { name: '<b onclick=alert(1)>hostile</b>', state: null, at: null },
      ],
      checksOmitted: 1,
      checksSummary: 'none',
      threads: [
        {
          author: 'reviewer',
          authorIsBot: false,
          path: 'bin/example.sh',
          line: 12,
          body: 'Please add a test for this branch',
          bodyShortened: false,
          replyCount: 1,
          repliesOk: true,
        },
        {
          author: null,
          authorIsBot: false,
          path: null,
          line: null,
          body: 'invented comment body',
          bodyShortened: false,
          replyCount: 0,
          repliesOk: false,
        },
      ],
      threadsOmitted: 1,
      unresolvedThreads: 2,
      approval: { ready: false, reason: null, headMatches: true },
    },
    sources: [
      { name: 'factory-files', state: 'ok' },
      { name: 'factory-log', state: 'failed' },
      { name: 'orca', state: 'not-requested' },
      { name: 'forge', state: 'failed' },
    ],
    error: null,
  })
})

test('unknown fields and hostile text never reach the page', () => {
  const shaped = shapeTicketDetail(sample)
  const serialized = JSON.stringify(shaped)
  for (const leaked of [
    'invented prompt',
    'invented worker prompt',
    'invented log line',
    'invented message text',
    'invented raw output',
    'invented history message',
    'invented-top-secret',
    'term_invented_1',
    '/Users/example/secret',
    'invented review secret',
    'invented why missed',
    'invented finding prompt',
    'invented review extra',
    'invented remote secret',
    'invented check secret',
    'invented approval secret',
    'invented approval reason',
    'invented source message',
    'invented source extra',
    'invented fifth source',
    'PRRT_secret_thread_id',
    'https://evil.example',
    'https://github.com/example-org/example-app/pull/42',
  ]) {
    assert.equal(serialized.includes(leaked), false, `leaked ${leaked}`)
  }
  const keys = new Set()
  const collect = (value) => {
    if (Array.isArray(value)) value.forEach(collect)
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        keys.add(key)
        collect(child)
      }
    }
  }
  collect(shaped)
  for (const forbidden of [
    'prompt',
    'terminalId',
    'logLine',
    'message',
    'rawLog',
    'url',
    'approvalLabel',
    'secret',
    'secretField',
    'whyMissed',
  ]) {
    assert.equal(keys.has(forbidden), false, `leaked key ${forbidden}`)
  }
  assert.deepEqual(Object.keys(shaped.remote.approval).sort(), ['headMatches', 'ready', 'reason'])
})

test('sessions are capped at 20 and bad fields become null', () => {
  const many = Array.from({ length: 25 }, (_, index) => ({
    dispatchId: `ctx_sample_${index}`,
    role: 'developer',
    stage: 'dev',
    model: 'example-provider/example-model',
    startedAt: '2026-01-15T09:30:00Z',
    running: 'yes',
  }))
  const capped = shapeTicketDetail({
    schemaVersion: 1,
    issue: 'ZZ-101',
    sessions: many,
  })
  assert.equal(capped.sessions.length, 20)
  assert.equal(capped.sessionsOmitted, 5)

  const extraOmitted = shapeTicketDetail({
    schemaVersion: 1,
    issue: 'ZZ-101',
    sessions: many,
    sessionsOmitted: 2,
  })
  assert.equal(extraOmitted.sessions.length, 20)
  assert.equal(extraOmitted.sessionsOmitted, 7)

  const shaped = shapeTicketDetail({
    schemaVersion: 1,
    issue: 'ZZ-101',
    repository: 'example-app',
    stage: 'dev',
    sessions: [
      {
        dispatchId: '/Users/example/secret',
        role: 'bad role!',
        stage: 'file:/tmp/x',
        model: 'https://evil.example/model',
        startedAt: '2026-01-15T09:30:00Z extra',
        running: 'maybe',
      },
      {
        dispatchId: 'ctx_sample_good',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:30:00Z',
        running: 'no',
      },
    ],
  })
  assert.equal(shaped.sessions[0].dispatchId, null)
  assert.equal(shaped.sessions[0].role, null)
  assert.equal(shaped.sessions[0].stage, null)
  assert.equal(shaped.sessions[0].model, null)
  assert.equal(shaped.sessions[0].startedAt, null)
  assert.equal(shaped.sessions[0].running, null)
  assert.deepEqual(shaped.sessions[1], {
    dispatchId: 'ctx_sample_good',
    role: 'developer',
    stage: 'dev',
    model: 'example-provider/example-model',
    startedAt: '2026-01-15T09:30:00Z',
    running: 'no',
  })
})

test('running is enumerated and session history states and error codes are kept', () => {
  for (const value of ['yes', 'no', 'unknown']) {
    const shaped = shapeTicketDetail({
      schemaVersion: 1,
      sessions: [{ dispatchId: 'ctx_a', running: value }],
    })
    assert.equal(shaped.sessions[0].running, value)
  }
  for (const state of ['complete', 'incomplete', 'unknown']) {
    assert.equal(
      shapeTicketDetail({ schemaVersion: 1, sessionHistory: { state } }).sessionHistory.state,
      state,
    )
  }
  assert.equal(
    shapeTicketDetail({ schemaVersion: 1, sessionHistory: { state: 'other' } }).sessionHistory.state,
    'unknown',
  )
  for (const code of ['factory-unreadable', 'not-found', 'ambiguous']) {
    assert.deepEqual(
      shapeTicketDetail({ schemaVersion: 1, error: { code, message: '/Users/example/secret' } }).error,
      { code },
    )
  }
  assert.equal(shapeTicketDetail({ schemaVersion: 1, error: { code: 'other' } }).error, null)
  assert.equal(shapeTicketDetail({ schemaVersion: 1, features: null }).error, null)
})

test('missing fields and bad top-level values stay null or unknown', () => {
  const shaped = shapeTicketDetail({ schemaVersion: 1 })
  assert.equal(shaped.generatedAt, null)
  assert.equal(shaped.issue, null)
  assert.equal(shaped.repository, null)
  assert.equal(shaped.stage, null)
  assert.equal(shaped.sessions, null)
  assert.equal(shaped.sessionsOmitted, null)
  assert.deepEqual(shaped.sessionHistory, { state: 'unknown' })
  assert.equal(shaped.error, null)

  for (const payload of [null, undefined, [], 'text', 42, { schemaVersion: 2 }]) {
    assert.equal(shapeTicketDetail(payload), null)
  }
})

test('a malformed review or remote becomes null without losing the session fields', () => {
  const shaped = shapeTicketDetail({
    schemaVersion: 1,
    issue: 'ZZ-101',
    sessions: [
      {
        dispatchId: 'ctx_sample_101a',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:30:00Z',
        running: 'yes',
      },
    ],
    review: 'not an object',
    remote: ['not', 'an', 'object'],
    sources: 'not a list',
  })
  assert.equal(shaped.review, null)
  assert.equal(shaped.remote, null)
  assert.equal(shaped.sources, null)
  assert.equal(shaped.sessions.length, 1)
  assert.equal(shaped.sessions[0].dispatchId, 'ctx_sample_101a')
  assert.equal(shaped.sessionsOmitted, null)
})

test('the well formed invented remote sample shapes cleanly', () => {
  const sampleRemote = JSON.parse(
    readFileSync(new URL('./fixtures/ticket-detail-remote-sample.json', import.meta.url), 'utf8'),
  )
  const shaped = shapeTicketDetail(sampleRemote)
  assert.equal(shaped.review.rounds.length, 2)
  assert.equal(shaped.review.findings[0].id, 'F1')
  assert.equal(shaped.review.findings[0].status, 'open')
  assert.equal(shaped.remote.pullRequest.headShaShort, '0123456789ab')
  assert.equal(shaped.remote.checks.length, 2)
  assert.equal(shaped.remote.threads.length, 1)
  assert.equal(shaped.remote.threads[0].author, 'reviewer')
  assert.equal(shaped.sources.length, 4)
  assert.equal(shaped.sources[3].name, 'forge')
})
