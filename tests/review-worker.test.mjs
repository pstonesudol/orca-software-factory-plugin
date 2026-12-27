import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { shapeStatus } from '../worker/shape.mjs'

function flush(rounds = 3) {
  let pending = Promise.resolve()
  for (let index = 0; index < rounds; index += 1) {
    pending = pending.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return pending
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function rawStatus(options = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-15T10:00:00Z',
    ...(options.features === undefined
      ? {}
      : { features: options.features }),
    factory: { enabled: true, templateCommit: 'abc123' },
    limits: {
      slots: 4,
      slotsUsed: 1,
      held: 0,
      maxHeld: 2,
      stageTimeoutMinutes: 240,
      ciWaitMaxMinutes: 60,
      maxAttempts: 3,
    },
    repositories: [
      {
        name: 'Example App',
        slug: 'example-app',
        forge: 'github',
        url: 'https://github.com/example-org/example-app',
        mergeMode: 'onApproval',
      },
    ],
    claims: options.claims ?? [
      {
        issue: 'ZZ-101',
        title: 'An invented ticket',
        repository: 'example-app',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
        pr: { number: 42, url: 'https://github.com/example-org/example-app/pull/42' },
        workspace: { name: 'zz-101-banner', branch: 'factory/ZZ-101' },
      },
      {
        issue: 'ZZ-102',
        title: 'Another invented ticket',
        repository: 'example-app',
        stage: 'qa',
        status: 'working',
        needsOwner: false,
        pr: { number: 43 },
        workspace: { name: 'zz-102-footer', branch: 'factory/ZZ-102' },
      },
      {
        issue: 'ZZ-103',
        title: 'A third invented ticket',
        repository: 'example-app',
        stage: 'review',
        status: 'working',
        needsOwner: false,
        pr: { number: 44 },
        workspace: { name: 'zz-103-notes', branch: 'factory/ZZ-103' },
      },
      {
        issue: 'ZZ-104',
        title: 'A ticket without a pull request',
        repository: 'example-app',
        stage: 'architect',
        status: 'working',
        needsOwner: false,
        pr: { number: null },
        workspace: { name: 'zz-104-notes', branch: 'factory/ZZ-104' },
      },
    ],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function sampleReview() {
  return {
    pr: 42,
    stopped: false,
    rounds: [
      {
        round: 1,
        verdict: 'approved',
        head: '0123456789abcdef0123456789abcdef01234567',
        at: '2026-01-15T09:45:00Z',
        count: 1,
        blocking: 0,
        new: 1,
        repeated: 0,
      },
    ],
    roundsOmitted: 0,
    findings: [
      {
        id: 'F1',
        blocking: false,
        status: 'open',
        text: 'Please add a test for the empty cart',
        textShortened: false,
        answer: 'fixed - added a test',
        answerShortened: false,
        note: 'Verified in the next round',
        noteShortened: false,
        firstRound: 1,
        lastRound: 1,
      },
    ],
    findingsOmitted: 0,
  }
}

function sampleRemote() {
  return {
    pullRequest: {
      number: 42,
      state: 'open',
      headSha: '0123456789abcdef0123456789abcdef01234567',
      headShaShort: '0123456789ab',
    },
    diff: { files: 3, additions: 42, deletions: 7 },
    checks: [{ name: 'build', state: 'pass', at: '2026-01-15T09:30:00Z' }],
    checksOmitted: 0,
    checksSummary: 'passing',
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
    ],
    threadsOmitted: 0,
    unresolvedThreads: 1,
    approval: {
      ready: false,
      reason: 'review threads are unresolved',
      headMatches: true,
    },
  }
}

function detailFor(issue, overrides = {}) {
  return {
    state: 'ok',
    reason: null,
    schemaVersion: 1,
    durationMs: 1,
    shaped: {
      schemaVersion: 1,
      generatedAt: '2026-01-15T10:00:00Z',
      issue,
      repository: 'example-app',
      stage: 'dev',
      sessions: overrides.sessions ?? [
        {
          dispatchId: 'ctx_review_101',
          role: 'developer',
          stage: 'dev',
          model: 'example-provider/example-model',
          startedAt: '2026-01-15T09:30:00Z',
          running: 'yes',
        },
      ],
      sessionsOmitted: 0,
      sessionHistory: { state: 'complete' },
      review: Object.prototype.hasOwnProperty.call(overrides, 'review')
        ? overrides.review
        : sampleReview(),
      remote: Object.prototype.hasOwnProperty.call(overrides, 'remote')
        ? overrides.remote
        : sampleRemote(),
      sources: overrides.sources ?? [
        { name: 'factory-files', state: 'ok' },
        { name: 'factory-log', state: 'ok' },
        { name: 'orca', state: 'ok' },
        { name: 'forge', state: 'ok' },
      ],
      error: overrides.error ?? null,
    },
  }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const detailCalls = []
  const panels = {
    handle(name, handler) {
      handlers.set(name, handler)
      return { dispose() {} }
    },
    post() {},
  }
  const orca = {
    panels,
    host: { call() { return Promise.resolve() } },
    log(message) {
      logs.push(message)
    },
  }
  const shaped = shapeStatus(
    rawStatus({
      features:
        options.features === undefined
          ? ['ticket-detail', 'ticket-detail-remote']
          : options.features,
      ...(options.claims ? { claims: options.claims } : {}),
    }),
  )
  assert.ok(shaped, 'invented status shapes cleanly')
  const deps = {
    runStatus(callDeps) {
      if (callDeps && callDeps.remote === true) return new Promise(() => {})
      return { state: 'ok', reason: null, shaped, schemaVersion: 1 }
    },
    runTicketDetail(call) {
      detailCalls.push(call)
      if (typeof options.runTicketDetail === 'function') return options.runTicketDetail(call)
      return Promise.resolve(detailFor(call.issue, options.detailOverrides || {}))
    },
    now: () => Date.parse('2026-01-15T10:00:00Z'),
    setInterval() {
      return { unref() {} }
    },
    clearInterval() {},
  }
  activate(orca, deps)
  return {
    handlers,
    logs,
    detailCalls,
    call(name, input) {
      return handlers.get(name)(input, {
        panel: { id: 'p', surface: 'panel', contributionId: 'software-factory' },
      })
    },
  }
}

test('review.read validates input, checks the key and needs ticket-detail', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness()
  await flush()

  for (const input of [
    null,
    [],
    'ZZ-101',
    {},
    { issue: null },
    { issue: 'bad key' },
    { issue: 'ZZ-101', extra: true },
    { issue: 'ZZ-101', dispatchId: 'ctx_x' },
  ]) {
    const answer = await h.call('review.read', input)
    assert.deepEqual(answer, {
      state: 'unavailable',
      issue: null,
      review: null,
      factoryFilesOk: false,
      prNumber: null,
    })
  }
  assert.equal(h.detailCalls.length, 0)

  const noClaim = await h.call('review.read', { issue: 'ZZ-999' })
  assert.equal(noClaim.state, 'no-claim')
  assert.equal(noClaim.issue, 'ZZ-999')
  assert.equal(noClaim.review, null)
  assert.equal(noClaim.prNumber, null)
  assert.equal(h.detailCalls.length, 0)

  const ambiguous = makeHarness({
    claims: [
      {
        issue: 'ZZ-101',
        title: 'One',
        repository: 'example-app',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
        pr: { number: 42 },
      },
      {
        issue: 'ZZ-101',
        title: 'Two',
        repository: 'other-app',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
        pr: { number: 43 },
      },
    ],
  })
  await flush()
  const ambiguousAnswer = await ambiguous.call('review.read', { issue: 'ZZ-101' })
  assert.equal(ambiguousAnswer.state, 'ambiguous')
  assert.equal(ambiguousAnswer.issue, 'ZZ-101')
  assert.equal(ambiguousAnswer.prNumber, null)
  assert.equal(ambiguous.detailCalls.length, 0)
  deactivate()

  const missing = makeHarness({ features: null })
  await flush()
  const unsupported = await missing.call('review.read', { issue: 'ZZ-101' })
  assert.equal(unsupported.state, 'unsupported')
  assert.equal(unsupported.issue, 'ZZ-101')
  assert.equal(unsupported.review, null)
  assert.equal(unsupported.prNumber, 42)
  assert.equal(missing.detailCalls.length, 0)
  assert.equal((await missing.call('review.remote.read', { issue: 'ZZ-101' })).state, 'unsupported')
  assert.equal(missing.detailCalls.length, 0)
  deactivate()
})

test('review.read answers the shaped review, factory files state and claim pull request number', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness()
  await flush()
  const answer = await h.call('review.read', { issue: 'ZZ-101' })
  assert.deepEqual(answer, {
    state: 'ok',
    issue: 'ZZ-101',
    review: sampleReview(),
    factoryFilesOk: true,
    prNumber: 42,
  })
  assert.equal(h.detailCalls.length, 1)
  assert.equal(h.detailCalls[0].issue, 'ZZ-101')
  assert.equal(h.detailCalls[0].repository, 'example-app')
  assert.equal(h.detailCalls[0].remote, undefined)
  const logLine = h.logs.find((line) => line.startsWith('review.read '))
  assert.match(logLine, /review\.read ok durationMs \d+/)
  assert.equal(logLine.includes('ZZ-101'), false)

  const failedFiles = makeHarness({
    detailOverrides: {
      review: null,
      sources: [
        { name: 'factory-files', state: 'failed' },
        { name: 'factory-log', state: 'ok' },
        { name: 'orca', state: 'ok' },
        { name: 'forge', state: 'not-requested' },
      ],
    },
  })
  await flush()
  const failedAnswer = await failedFiles.call('review.read', { issue: 'ZZ-101' })
  assert.equal(failedAnswer.state, 'ok')
  assert.equal(failedAnswer.review, null)
  assert.equal(failedAnswer.factoryFilesOk, false)
  deactivate()
})

test('review.read maps failed, timed out and malformed detail reads to fixed states', async (t) => {
  t.after(() => deactivate())
  const cases = [
    ['read-failed', { state: 'bad-output', reason: 'exit-code', shaped: null }],
    ['timed-out', { state: 'timed-out', reason: 'timeout', shaped: null }],
    ['read-failed', { state: 'ok', reason: null, shaped: { schemaVersion: 1, error: { code: 'factory-unreadable' } } }],
    ['read-failed', { state: 'ok', reason: null, shaped: null }],
  ]
  for (const [expected, result] of cases) {
    const h = makeHarness({
      runTicketDetail: () => Promise.resolve({ ...result, schemaVersion: 1, durationMs: 1 }),
    })
    await flush()
    const answer = await h.call('review.read', { issue: 'ZZ-101' })
    assert.equal(answer.state, expected)
    assert.equal(answer.review, null)
    assert.equal(answer.issue, 'ZZ-101')
    deactivate()
  }
})

test('review.remote.read needs its feature, short circuits no pull request and answers the shaped remote part', async (t) => {
  t.after(() => deactivate())
  const localOnly = makeHarness({ features: ['ticket-detail'] })
  await flush()
  const localAnswer = await localOnly.call('review.read', { issue: 'ZZ-101' })
  assert.equal(localAnswer.state, 'ok')
  const unsupported = await localOnly.call('review.remote.read', { issue: 'ZZ-101' })
  assert.deepEqual(unsupported, {
    state: 'unsupported',
    issue: 'ZZ-101',
    remote: null,
    forgeOk: false,
    approval: null,
    pullRequest: null,
  })
  assert.equal(localOnly.detailCalls.filter((call) => call.remote === true).length, 0)
  deactivate()

  const h = makeHarness()
  await flush()
  for (const input of [null, [], {}, { issue: 'bad key' }, { issue: 'ZZ-101', extra: 1 }]) {
    const answer = await h.call('review.remote.read', input)
    assert.equal(answer.state, 'unavailable')
  }
  assert.equal(h.detailCalls.length, 0)

  const noPullRequest = await h.call('review.remote.read', { issue: 'ZZ-104' })
  assert.deepEqual(noPullRequest, {
    state: 'no-pull-request',
    issue: 'ZZ-104',
    remote: null,
    forgeOk: false,
    approval: null,
    pullRequest: null,
  })
  assert.equal(h.detailCalls.length, 0)

  const answer = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.deepEqual(answer, {
    state: 'ok',
    issue: 'ZZ-101',
    remote: sampleRemote(),
    forgeOk: true,
    approval: sampleRemote().approval,
    pullRequest: sampleRemote().pullRequest,
  })
  assert.equal(h.detailCalls.length, 1)
  assert.equal(h.detailCalls[0].remote, true)
  assert.equal(h.detailCalls[0].repository, 'example-app')
  assert.equal(h.detailCalls[0].issue, 'ZZ-101')
  const logLine = h.logs.filter((line) => line.startsWith('review.remote.read ')).pop()
  assert.match(logLine, /review\.remote\.read ok durationMs \d+/)
  assert.equal(logLine.includes('ZZ-101'), false)

  const failedForge = makeHarness({
    detailOverrides: {
      sources: [
        { name: 'factory-files', state: 'ok' },
        { name: 'factory-log', state: 'ok' },
        { name: 'orca', state: 'ok' },
        { name: 'forge', state: 'failed' },
      ],
    },
  })
  await flush()
  const forgeAnswer = await failedForge.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(forgeAnswer.state, 'ok')
  assert.equal(forgeAnswer.forgeOk, false)
  deactivate()
})

test('review.remote.read maps failed, timed out and malformed reads to fixed states', async (t) => {
  t.after(() => deactivate())
  const cases = [
    ['read-failed', { state: 'bad-output', reason: 'exit-code', shaped: null }],
    ['timed-out', { state: 'timed-out', reason: 'timeout', shaped: null }],
    ['read-failed', { state: 'ok', reason: null, shaped: null }],
    ['read-failed', { state: 'ok', reason: null, shaped: { schemaVersion: 1, error: { code: 'factory-unreadable' } } }],
  ]
  for (const [expected, result] of cases) {
    const h = makeHarness({
      runTicketDetail: () => Promise.resolve({ ...result, schemaVersion: 1, durationMs: 1 }),
    })
    await flush()
    const answer = await h.call('review.remote.read', { issue: 'ZZ-101' })
    assert.equal(answer.state, expected)
    assert.equal(answer.remote, null)
    assert.equal(answer.forgeOk, false)
    deactivate()
  }
})

test('a slow remote detail read does not delay the local review read or sessions.read', async (t) => {
  t.after(() => deactivate())
  const pending = []
  const h = makeHarness({
    runTicketDetail(call) {
      const entry = deferred()
      pending.push({ call, entry })
      return entry.promise
    },
  })
  await flush()
  const remoteRead = h.call('review.remote.read', { issue: 'ZZ-101' })
  await flush()
  assert.equal(h.detailCalls.length, 1)
  assert.equal(pending[0].call.remote, true)
  assert.ok(pending[0].call.signal)

  const localRead = h.call('review.read', { issue: 'ZZ-101' })
  await flush()
  assert.equal(h.detailCalls.length, 2)
  assert.notEqual(pending[1].call.remote, true)
  assert.equal(pending[1].call.issue, 'ZZ-101')

  pending[1].entry.resolve(detailFor('ZZ-101'))
  assert.equal((await localRead).state, 'ok')

  const sessionsRead = h.call('sessions.read', { issue: 'ZZ-102' })
  await flush()
  assert.equal(h.detailCalls.length, 3)
  assert.notEqual(pending[2].call.remote, true)
  assert.equal(pending[2].call.issue, 'ZZ-102')
  pending[2].entry.resolve(detailFor('ZZ-102'))
  assert.equal((await sessionsRead).state, 'ok')
  assert.equal((await Promise.race([remoteRead.then(() => 'settled'), Promise.resolve('pending')])), 'pending')

  pending[0].entry.resolve(detailFor('ZZ-101'))
  assert.equal((await remoteRead).state, 'ok')
})

test('the remote lane is single flight with a queue of one and newer keys supersede waiters', async (t) => {
  t.after(() => deactivate())
  const pending = []
  const h = makeHarness({
    runTicketDetail(call) {
      const entry = deferred()
      pending.push({ issue: call.issue, entry })
      return entry.promise
    },
  })
  await flush()
  const first = h.call('review.remote.read', { issue: 'ZZ-101' })
  const joined = h.call('review.remote.read', { issue: 'ZZ-101' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'the same key joins the open remote read')
  const waiting102 = h.call('review.remote.read', { issue: 'ZZ-102' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'another key waits behind the open remote read')
  const waiting103 = h.call('review.remote.read', { issue: 'ZZ-103' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'a third key supersedes the waiting one')
  const busy = await waiting102
  assert.equal(busy.state, 'busy')
  assert.equal(busy.issue, 'ZZ-102')
  assert.equal(busy.remote, null)

  pending[0].entry.resolve(detailFor('ZZ-101'))
  const [a, b] = await Promise.all([first, joined])
  assert.equal(a.state, 'ok')
  assert.equal(b.state, 'ok')
  await flush()
  assert.equal(h.detailCalls.length, 2)
  assert.equal(pending[1].issue, 'ZZ-103')
  pending[1].entry.resolve(detailFor('ZZ-103'))
  assert.equal((await waiting103).state, 'ok')
})

test('the same remote key joins the waiting remote read instead of superseding it', async (t) => {
  t.after(() => deactivate())
  const pending = []
  const h = makeHarness({
    runTicketDetail(call) {
      const entry = deferred()
      pending.push({ issue: call.issue, entry })
      return entry.promise
    },
  })
  await flush()
  const first = h.call('review.remote.read', { issue: 'ZZ-101' })
  await flush()
  const waiting = h.call('review.remote.read', { issue: 'ZZ-102' })
  await flush()
  const sameWaiting = h.call('review.remote.read', { issue: 'ZZ-102' })
  await flush()
  pending[0].entry.resolve(detailFor('ZZ-101'))
  await first
  await flush()
  assert.equal(pending.length, 2)
  assert.equal(pending[1].issue, 'ZZ-102')
  pending[1].entry.resolve(detailFor('ZZ-102'))
  const [a, b] = await Promise.all([waiting, sameWaiting])
  assert.equal(a.state, 'ok')
  assert.equal(b.state, 'ok')
  assert.equal(h.detailCalls.length, 2)
})

test('deactivate aborts an in-flight remote detail read through its signal', async (t) => {
  const pending = []
  const h = makeHarness({
    runTicketDetail(call) {
      const entry = deferred()
      pending.push({ call, entry })
      return entry.promise
    },
  })
  await flush()
  const read = h.call('review.remote.read', { issue: 'ZZ-101' })
  await flush()
  const signal = pending[0].call.signal
  assert.ok(signal)
  assert.equal(signal.aborted, false)
  deactivate()
  assert.equal(signal.aborted, true)
  pending[0].entry.resolve({ state: 'aborted', reason: 'aborted', shaped: null, schemaVersion: null })
  const answer = await read
  assert.equal(answer.state, 'read-failed')
  assert.equal(answer.remote, null)
})

test('review answers carry no URL, thread id, approval label, path or command output', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness()
  await flush()
  const local = await h.call('review.read', { issue: 'ZZ-101' })
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  for (const answer of [local, remote]) {
    const serialized = JSON.stringify(answer)
    for (const leaked of [
      'https://',
      'PRRT_',
      'approvalLabel',
      '/Users/',
      'command output',
      'workspace-secret',
      'example-app',
    ]) {
      assert.equal(serialized.includes(leaked), false, `leaked ${leaked} in ${serialized}`)
    }
  }
  assert.deepEqual(Object.keys(local).sort(), [
    'factoryFilesOk',
    'issue',
    'prNumber',
    'review',
    'state',
  ])
  assert.deepEqual(Object.keys(remote).sort(), [
    'approval',
    'forgeOk',
    'issue',
    'pullRequest',
    'remote',
    'state',
  ])
})
