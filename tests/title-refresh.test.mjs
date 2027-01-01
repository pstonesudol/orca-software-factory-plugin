import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { shapeStatus } from '../worker/shape.mjs'
import { MIN_ATTEMPT_GAP_MS, REFRESH_MS } from '../worker/titles.mjs'

function flush(rounds = 3) {
  let pending = Promise.resolve()
  for (let index = 0; index < rounds; index += 1) {
    pending = pending.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return pending
}

function rawClaim(overrides = {}) {
  return {
    issue: 'AA-1',
    title: null,
    issueUrl: null,
    kind: 'impl',
    repository: 'alpha',
    stage: 'dev',
    status: 'working',
    statusReason: null,
    needsOwner: false,
    ownerAction: null,
    attempts: 1,
    skipped: [],
    startedAt: null,
    stageStartedAt: null,
    lastProgressAt: null,
    waitingSince: null,
    timeoutAt: null,
    blockedBy: { pr: null, issue: null },
    review: { route: null, verdict: null, approved: null, waitUntil: null },
    pr: { number: null, url: null, state: null, checks: null },
    worker: { role: 'developer', live: true, model: 'example/model' },
    workspace: { name: null, branch: null },
    ...overrides,
  }
}

function rawStatus(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-01T12:00:00Z',
    factory: { enabled: true, templateCommit: 'abc123' },
    limits: {
      slots: 4,
      slotsUsed: 2,
      held: 0,
      maxHeld: 2,
      stageTimeoutMinutes: 240,
      ciWaitMaxMinutes: 60,
      maxAttempts: 3,
    },
    repositories: [],
    claims: [rawClaim()],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [
      { name: 'linear', state: 'not-requested', readAt: null, message: 'remote not requested' },
    ],
    ...overrides,
  }
}

function shaped(raw) {
  const result = shapeStatus(raw)
  assert.ok(result, 'invented raw status shapes cleanly')
  return result
}

function ok(shapedSnapshot) {
  return { state: 'ok', reason: null, shaped: shapedSnapshot, schemaVersion: 1 }
}

function makeHarness({ fast = [], remote = [], start = 1_000_000 } = {}) {
  let now = start
  const fastQueue = fast.slice()
  const remoteQueue = remote.slice()
  const fastCalls = []
  const remoteCalls = []
  const posts = []
  const logs = []
  const statusBarCalls = []
  const handlers = new Map()
  let timerCallback = null

  const orca = {
    handlers,
    posts,
    logs,
    statusBarCalls,
    panels: {
      handle(name, handler) {
        handlers.set(name, handler)
        return { dispose() {} }
      },
      post(event, payload) {
        posts.push({ event, payload })
      },
    },
    log(message) {
      logs.push(message)
    },
    host: {
      call(method, params) {
        statusBarCalls.push({ method, params })
        return Promise.resolve()
      },
    },
  }

  const deps = {
    runStatus(callDeps) {
      const isRemote = !!(callDeps && callDeps.remote === true)
      const calls = isRemote ? remoteCalls : fastCalls
      calls.push(callDeps)
      const queue = isRemote ? remoteQueue : fastQueue
      assert.ok(queue.length > 0, `unexpected ${isRemote ? 'remote' : 'fast'} status read`)
      const behavior = queue.length > 1 ? queue.shift() : queue[0]
      if (typeof behavior === 'function') return behavior(callDeps)
      return behavior
    },
    now: () => now,
    setInterval(callback) {
      timerCallback = callback
      return { unref() {} }
    },
    clearInterval() {},
  }

  activate(orca, deps)

  return {
    orca,
    handlers,
    fastCalls,
    remoteCalls,
    posts,
    logs,
    statusBarCalls,
    runFast() {
      return handlers.get('status.read')(null, {})
    },
    setNow(value) {
      now = value
    },
    advance(ms) {
      now += ms
    },
    runTimer() {
      assert.equal(typeof timerCallback, 'function')
      timerCallback()
    },
  }
}

test('first display posts before the background remote read settles, then titles stay through fast reads', async () => {
  const fastShaped = shaped(
    rawStatus({
      claims: [rawClaim({ issue: 'AA-1', title: null, issueUrl: null })],
      ownerQueue: [
        {
          type: 'decision',
          issue: 'AA-2',
          title: null,
          since: '2026-02-01T11:00:00Z',
          url: null,
        },
      ],
    }),
  )
  const remoteShaped = shaped(
    rawStatus({
      generatedAt: '2030-01-01T00:00:00Z',
      factory: { enabled: false, templateCommit: 'zzz999' },
      limits: { slots: 99, slotsUsed: 9, held: 8, maxHeld: 7 },
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Real ticket title',
          issueUrl: 'https://linear.app/example/issue/AA-1',
          stage: 'qa',
          status: 'stuck',
          needsOwner: true,
          statusReason: 'remote stage reason',
          worker: { role: 'qa', live: false, model: null },
        }),
      ],
      ownerQueue: [
        {
          type: 'approve-merge',
          issue: 'AA-2',
          title: 'Real queue title',
          since: '2030-01-01T00:00:00Z',
          url: 'https://linear.app/example/issue/AA-2',
        },
      ],
      sources: [
        { name: 'linear', state: 'ok', readAt: '2030-01-01T00:00:00Z', message: 'remote ok' },
      ],
    }),
  )

  let resolveRemote
  const remotePromise = new Promise((resolve) => {
    resolveRemote = resolve
  })
  const harness = makeHarness({
    fast: [ok(fastShaped)],
    remote: [() => remotePromise],
  })
  try {
    await flush()

    assert.equal(harness.fastCalls.length, 1)
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.remoteCalls[0].remote, true)
    assert.equal(harness.posts.length, 1)
    const first = harness.posts[0].payload
    assert.equal(first.state, 'ok')
    assert.equal(first.snapshot.claims[0].title, null)
    assert.equal(first.snapshot.claims[0].issueUrl, null)
    assert.equal(first.snapshot.ownerQueue[0].title, null)
    assert.equal(first.snapshot.ownerQueue[0].url, null)

    resolveRemote(ok(remoteShaped))
    await flush()

    assert.equal(harness.posts.length, 2)
    const refreshed = harness.posts[1].payload
    assert.equal(refreshed.state, 'ok')
    assert.equal(refreshed.reason, null)
    assert.equal(refreshed.readAt, first.readAt)
    assert.equal(refreshed.snapshot.claims[0].title, 'Real ticket title')
    assert.equal(refreshed.snapshot.claims[0].issueUrl, 'https://linear.app/example/issue/AA-1')
    assert.equal(refreshed.snapshot.ownerQueue[0].title, 'Real queue title')
    assert.equal(refreshed.snapshot.ownerQueue[0].url, 'https://linear.app/example/issue/AA-2')
    assert.equal(
      refreshed.lastGood.snapshot.claims[0].title,
      'Real ticket title',
    )

    assert.equal(refreshed.snapshot.generatedAt, fastShaped.generatedAt)
    assert.deepEqual(refreshed.snapshot.factory, fastShaped.factory)
    assert.deepEqual(refreshed.snapshot.limits, fastShaped.limits)
    assert.deepEqual(refreshed.snapshot.sources, fastShaped.sources)
    assert.equal(refreshed.snapshot.claims[0].stage, 'dev')
    assert.equal(refreshed.snapshot.claims[0].status, 'working')
    assert.equal(refreshed.snapshot.claims[0].needsOwner, false)
    assert.equal(refreshed.snapshot.claims[0].statusReason, null)
    assert.deepEqual(refreshed.snapshot.claims[0].worker, fastShaped.claims[0].worker)
    assert.equal(refreshed.snapshot.ownerQueue[0].type, 'decision')
    assert.equal(refreshed.snapshot.ownerQueue[0].since, '2026-02-01T11:00:00Z')
    assert.equal(harness.statusBarCalls.length, 1, 'title refresh does not resend the status bar')
    assert.match(harness.statusBarCalls[0].params.text, /2\/4/)
    assert.equal(harness.statusBarCalls[0].params.text.includes('99'), false)

    const next = harness.orca.handlers.get('status.read')
    await next(null, {})
    await flush()
    assert.equal(harness.posts.length, 3)
    const latest = harness.posts[2].payload
    assert.equal(latest.snapshot.claims[0].title, 'Real ticket title')
    assert.equal(latest.snapshot.claims[0].issueUrl, 'https://linear.app/example/issue/AA-1')
    assert.equal(latest.snapshot.ownerQueue[0].title, 'Real queue title')
    assert.equal(latest.snapshot.claims[0].stage, 'dev')
    assert.deepEqual(latest.snapshot.limits, fastShaped.limits)
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.statusBarCalls.length, 2)
  } finally {
    deactivate()
  }
})

test('a failed remote read keeps known titles, posts nothing extra and leaves state and readAt untouched', async () => {
  const fastShaped = shaped(rawStatus())
  const remoteShaped = shaped(
    rawStatus({
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Known title',
          issueUrl: 'https://linear.app/example/issue/AA-1',
        }),
      ],
    }),
  )
  const harness = makeHarness({
    fast: [ok(fastShaped)],
    remote: [
      ok(remoteShaped),
      { state: 'bad-output', reason: 'exit-code', shaped: null, schemaVersion: null },
    ],
  })
  try {
    await flush()
    assert.equal(harness.posts.length, 2)
    assert.equal(harness.posts[1].payload.snapshot.claims[0].title, 'Known title')

    harness.advance(REFRESH_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 2)
    assert.equal(harness.posts.length, 3)
    const beforeFailure = harness.posts[2].payload
    assert.equal(beforeFailure.state, 'ok')
    assert.equal(beforeFailure.snapshot.claims[0].title, 'Known title')

    await flush()
    assert.equal(harness.posts.length, 3, 'a failed remote read posts nothing extra')
    assert.equal(harness.posts[2].payload.readAt, beforeFailure.readAt)
    assert.equal(harness.posts[2].payload.state, 'ok')
    assert.equal(harness.posts[2].payload.snapshot.claims[0].title, 'Known title')
    assert.equal(
      harness.logs.some((line) => /titles bad-output reason exit-code/.test(line)),
      true,
    )
    assert.equal(JSON.stringify(harness.posts).includes('Known title'), true)
  } finally {
    deactivate()
  }
})

test('a timed-out or thrown remote read keeps known titles, posts nothing extra and logs one line', async () => {
  const fastShaped = shaped(rawStatus())
  const remoteShaped = shaped(
    rawStatus({
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Still known',
          issueUrl: 'https://linear.app/example/issue/AA-1',
        }),
      ],
    }),
  )
  const harness = makeHarness({
    fast: [ok(fastShaped)],
    remote: [
      ok(remoteShaped),
      { state: 'timed-out', reason: 'timeout', shaped: null, schemaVersion: null },
      () => {
        throw new Error('invented failure')
      },
    ],
  })
  try {
    await flush()
    assert.equal(harness.posts.length, 2)
    assert.equal(harness.posts[1].payload.snapshot.claims[0].title, 'Still known')

    harness.advance(REFRESH_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 2)
    assert.equal(harness.posts.length, 3)
    const afterTimeoutFast = harness.posts[2].payload
    assert.equal(afterTimeoutFast.snapshot.claims[0].title, 'Still known')
    assert.equal(
      harness.logs.filter((line) => /titles timed-out reason timeout/.test(line)).length,
      1,
    )
    assert.equal(harness.posts[2].payload.readAt, afterTimeoutFast.readAt)

    harness.advance(REFRESH_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 3)
    assert.equal(harness.posts.length, 4)
    assert.equal(harness.posts[3].payload.snapshot.claims[0].title, 'Still known')
    assert.equal(
      harness.logs.filter((line) => /titles bad-output reason spawn-failed/.test(line)).length,
      1,
    )
    assert.equal(JSON.stringify(harness.logs).includes('invented failure'), false)
  } finally {
    deactivate()
  }
})

test('only one remote read runs at a time even when another fast read arrives', async () => {
  const fastShaped = shaped(rawStatus())
  const remoteShaped = shaped(
    rawStatus({
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Single flight title',
          issueUrl: 'https://linear.app/example/issue/AA-1',
        }),
      ],
    }),
  )
  let resolveRemote
  const remotePromise = new Promise((resolve) => {
    resolveRemote = resolve
  })
  const harness = makeHarness({
    fast: [ok(fastShaped)],
    remote: [() => remotePromise],
  })
  try {
    await flush()
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.posts.length, 1)

    harness.advance(REFRESH_MS + MIN_ATTEMPT_GAP_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.fastCalls.length, 2)
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.posts.length, 2)

    harness.runTimer()
    await flush()
    assert.equal(harness.fastCalls.length, 3)
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.posts.length, 3)

    resolveRemote(ok(remoteShaped))
    await flush()
    assert.equal(harness.posts.length, 4)
    assert.equal(harness.posts[3].payload.snapshot.claims[0].title, 'Single flight title')
  } finally {
    deactivate()
  }
})

test('a new ticket without a title triggers one attempt after the gap and then waits five minutes', async () => {
  const base = rawStatus({ claims: [rawClaim({ issue: 'AA-1' })] })
  const withNew = rawStatus({
    claims: [rawClaim({ issue: 'AA-1' }), rawClaim({ issue: 'AA-2' })],
  })
  const failure = { state: 'bad-output', reason: 'exit-code', shaped: null, schemaVersion: null }
  let currentFast = shaped(base)
  let remoteAttempts = 0
  const harness = makeHarness({
    fast: [() => ok(currentFast)],
    remote: [
      () => {
        remoteAttempts += 1
        return failure
      },
    ],
    start: 2_000_000,
  })
  try {
    await flush()
    assert.equal(harness.remoteCalls.length, 1)

    harness.advance(MIN_ATTEMPT_GAP_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 1, 'same untitled key waits for the five minute rule')

    currentFast = shaped(withNew)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 2, 'new untitled key triggers an attempt')

    harness.advance(MIN_ATTEMPT_GAP_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 2, 'the new key is recorded as attempted')

    harness.advance(REFRESH_MS - MIN_ATTEMPT_GAP_MS - 1)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 2, 'routine attempt waits five minutes')

    harness.advance(1)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 3, 'routine attempt starts at five minutes')
    assert.equal(remoteAttempts, 3)
  } finally {
    deactivate()
  }
})

test('deactivate aborts an in-flight remote read and posts nothing after shutdown', async () => {
  const fastShaped = shaped(rawStatus())
  const remoteShaped = shaped(
    rawStatus({
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Too late to show',
          issueUrl: 'https://linear.app/example/issue/AA-1',
        }),
      ],
    }),
  )
  let capturedSignal = null
  let resolveRemote
  const remotePromise = new Promise((resolve) => {
    resolveRemote = resolve
  })
  const harness = makeHarness({
    fast: [ok(fastShaped)],
    remote: [
      (callDeps) => {
        capturedSignal = callDeps.signal
        return remotePromise
      },
    ],
  })
  try {
    await flush()
    assert.equal(harness.remoteCalls.length, 1)
    assert.ok(capturedSignal)
    assert.equal(capturedSignal.aborted, false)
    assert.equal(harness.posts.length, 1)

    deactivate()
    assert.equal(capturedSignal.aborted, true)

    resolveRemote(ok(remoteShaped))
    await flush()
    assert.equal(harness.posts.length, 1, 'no status.changed post after shutdown')
    assert.equal(
      harness.logs.some((line) => line.startsWith('titles ')),
      false,
    )
  } finally {
    deactivate()
  }
})

test('line counts from a remote read are posted and survive the next fast read without another remote read', async () => {
  const fastRaw = () =>
    rawStatus({
      features: ['line-counts'],
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: null,
          pr: { number: 12, url: null, state: 'open', checks: null, additions: null, deletions: null },
        }),
      ],
    })
  const remoteShaped = shaped(
    rawStatus({
      features: ['line-counts'],
      claims: [
        rawClaim({
          issue: 'AA-1',
          title: 'Remote title with counts',
          pr: { number: 12, url: null, state: 'open', checks: null, additions: 42, deletions: 0 },
        }),
      ],
    }),
  )
  let currentFast = shaped(fastRaw())
  const harness = makeHarness({
    fast: [() => ok(currentFast)],
    remote: [ok(remoteShaped)],
  })
  try {
    await flush()
    assert.equal(harness.remoteCalls.length, 1)
    assert.equal(harness.posts.length, 2)
    const posted = harness.posts[1].payload
    assert.equal(posted.snapshot.claims[0].pr.additions, 42)
    assert.equal(posted.snapshot.claims[0].pr.deletions, 0)

    harness.advance(MIN_ATTEMPT_GAP_MS)
    await harness.runFast()
    await flush()
    assert.equal(harness.remoteCalls.length, 1, 'the next fast read makes no extra remote read')
    const latest = harness.posts[harness.posts.length - 1].payload
    assert.equal(latest.snapshot.claims[0].pr.additions, 42)
    assert.equal(latest.snapshot.claims[0].pr.deletions, 0)
    assert.equal(latest.snapshot.claims[0].title, 'Remote title with counts')
    assert.equal(harness.remoteCalls.length, 1)
  } finally {
    deactivate()
  }
})
