import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MIN_ATTEMPT_GAP_MS,
  REFRESH_MS,
  createTitleStore,
} from '../worker/titles.mjs'

function claim(overrides = {}) {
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

function queueItem(overrides = {}) {
  return {
    type: 'decision',
    issue: 'AA-2',
    title: null,
    since: '2026-02-01T11:00:00Z',
    url: null,
    ...overrides,
  }
}

function shaped(overrides = {}) {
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
    claims: [],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
    ...overrides,
  }
}

test('remember copies only title and links keyed by issue key and ignores every other remote field', () => {
  const store = createTitleStore({ now: () => 0 })
  const fast = shaped({
    claims: [claim({ issue: 'AA-1' })],
    ownerQueue: [queueItem({ issue: 'AA-2' })],
  })
  const remote = shaped({
    generatedAt: '2030-01-01T00:00:00Z',
    limits: { slots: 99, slotsUsed: 99 },
    claims: [
      claim({
        issue: 'AA-1',
        title: 'Remote title',
        issueUrl: 'https://linear.app/example/issue/AA-1',
        stage: 'qa',
        status: 'stuck',
        needsOwner: true,
        pr: {
          number: 99,
          url: 'https://github.com/example-org/alpha/pull/99',
          state: 'open',
          checks: 'failing',
        },
        worker: { role: 'qa', live: false, model: null },
      }),
    ],
    ownerQueue: [
      queueItem({
        issue: 'AA-2',
        title: 'Remote queue title',
        url: 'https://linear.app/example/issue/AA-2',
        type: 'approve-merge',
        since: '2030-01-01T00:00:00Z',
      }),
    ],
  })
  store.remember(remote)

  const applied = store.apply(fast)
  assert.equal(applied.claims[0].title, 'Remote title')
  assert.equal(applied.claims[0].issueUrl, 'https://linear.app/example/issue/AA-1')
  assert.equal(applied.ownerQueue[0].title, 'Remote queue title')
  assert.equal(applied.ownerQueue[0].url, 'https://linear.app/example/issue/AA-2')

  assert.equal(applied.generatedAt, fast.generatedAt)
  assert.deepEqual(applied.limits, fast.limits)
  assert.equal(applied.claims[0].stage, 'dev')
  assert.equal(applied.claims[0].status, 'working')
  assert.equal(applied.claims[0].needsOwner, false)
  assert.deepEqual(applied.claims[0].pr, fast.claims[0].pr)
  assert.deepEqual(applied.claims[0].worker, fast.claims[0].worker)
  assert.equal(applied.ownerQueue[0].type, 'decision')
  assert.equal(applied.ownerQueue[0].since, '2026-02-01T11:00:00Z')
})

test('apply fills only null titles and links and leaves known values and every other field alone', () => {
  const store = createTitleStore({ now: () => 0 })
  const fast = shaped({
    claims: [
      claim({ issue: 'AA-1', title: null, issueUrl: null }),
      claim({ issue: 'AA-2', title: 'Fast title', issueUrl: 'https://linear.app/example/issue/AA-2' }),
    ],
    ownerQueue: [
      queueItem({ issue: 'AA-3', title: 'Queue fast', url: 'https://linear.app/example/issue/AA-3' }),
      queueItem({ issue: 'AA-4', title: null, url: null }),
    ],
  })
  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          title: 'Remote one',
          issueUrl: 'https://linear.app/example/issue/AA-1',
        }),
        claim({
          issue: 'AA-2',
          title: 'Remote two',
          issueUrl: 'https://linear.app/example/issue/AA-22',
        }),
      ],
      ownerQueue: [
        queueItem({
          issue: 'AA-3',
          title: 'Remote queue three',
          url: 'https://linear.app/example/issue/AA-33',
        }),
        queueItem({
          issue: 'AA-4',
          title: 'Remote queue four',
          url: 'https://linear.app/example/issue/AA-4',
        }),
      ],
    }),
  )

  const applied = store.apply(fast)
  assert.equal(applied.claims[0].title, 'Remote one')
  assert.equal(applied.claims[0].issueUrl, 'https://linear.app/example/issue/AA-1')
  assert.equal(applied.claims[1].title, 'Fast title')
  assert.equal(applied.claims[1].issueUrl, 'https://linear.app/example/issue/AA-2')
  assert.equal(applied.ownerQueue[0].title, 'Queue fast')
  assert.equal(applied.ownerQueue[0].url, 'https://linear.app/example/issue/AA-3')
  assert.equal(applied.ownerQueue[1].title, 'Remote queue four')
  assert.equal(applied.ownerQueue[1].url, 'https://linear.app/example/issue/AA-4')

  const fastCopy = JSON.parse(JSON.stringify(fast))
  const appliedCopy = JSON.parse(JSON.stringify(applied))
  delete fastCopy.claims[0].title
  delete fastCopy.claims[0].issueUrl
  delete fastCopy.ownerQueue[1].title
  delete fastCopy.ownerQueue[1].url
  assert.deepEqual(appliedCopy, { ...fastCopy, claims: [appliedCopy.claims[0], fast.claims[1]], ownerQueue: [fast.ownerQueue[0], appliedCopy.ownerQueue[1]] })
  assert.notEqual(applied, fast)
  assert.notEqual(applied.claims, fast.claims)
  assert.notEqual(applied.ownerQueue, fast.ownerQueue)
})

test('shouldAttempt is once at first, respects the gap, new keys, completed attempts and five minutes', () => {
  let now = 1000
  const store = createTitleStore({ now: () => now })
  const first = shaped({ claims: [claim({ issue: 'AA-1' })] })

  assert.equal(store.shouldAttempt(first), true)
  assert.equal(store.shouldAttempt(first, { inFlight: true }), false)

  store.startAttempt()
  assert.equal(store.shouldAttempt(first, { inFlight: true }), false)
  store.completeAttempt(first)

  now += MIN_ATTEMPT_GAP_MS - 1
  assert.equal(store.shouldAttempt(first), false)
  now += 1
  assert.equal(store.shouldAttempt(first), false)

  const withNew = shaped({
    claims: [claim({ issue: 'AA-1' }), claim({ issue: 'AA-2' })],
  })
  assert.equal(store.shouldAttempt(withNew), true)
  assert.equal(store.shouldAttempt(withNew, { inFlight: true }), false)
  store.startAttempt()
  store.completeAttempt(withNew)

  now += MIN_ATTEMPT_GAP_MS - 1
  assert.equal(store.shouldAttempt(withNew), false)
  now += 1
  assert.equal(store.shouldAttempt(withNew), false)

  now = 1000 + MIN_ATTEMPT_GAP_MS + REFRESH_MS - 1
  assert.equal(store.shouldAttempt(withNew), false)
  now += 1
  assert.equal(store.shouldAttempt(withNew), true)
  assert.equal(store.shouldAttempt(withNew, { inFlight: true }), false)
})

test('a new ticket without a title triggers an attempt once the gap has passed', () => {
  let now = 0
  const store = createTitleStore({ now: () => now })
  const first = shaped({ claims: [claim({ issue: 'AA-1' })] })
  store.startAttempt()
  store.completeAttempt(first)
  now += MIN_ATTEMPT_GAP_MS
  store.startAttempt()
  store.completeAttempt(first)
  now += 10_000
  const newTicket = shaped({
    claims: [claim({ issue: 'AA-1' }), claim({ issue: 'AA-2' })],
  })
  assert.equal(store.shouldAttempt(newTicket), false)
  now += MIN_ATTEMPT_GAP_MS - 10_001
  assert.equal(store.shouldAttempt(newTicket), false)
  now += 1
  assert.equal(store.shouldAttempt(newTicket), true)
})

test('mergeLine passes through a title merge unchanged', () => {
  const store = createTitleStore({ now: () => 0 })
  const line = [
    {
      place: 1,
      status: 'merging',
      issue: 'AA-1',
      repository: 'alpha',
      pr: 12,
      waitingSince: '2026-02-01T11:00:00Z',
    },
  ]
  const fast = shaped({
    features: ['ticket-detail', 'merge-line'],
    mergeLine: line,
    claims: [claim({ issue: 'AA-1', title: null })],
  })
  store.remember(shaped({ claims: [claim({ issue: 'AA-1', title: 'Remote title' })] }))
  const applied = store.apply(fast)
  assert.deepEqual(applied.mergeLine, line)
  assert.equal(applied.mergeLine, fast.mergeLine)
  assert.equal(applied.claims[0].title, 'Remote title')
})

test('line counts are remembered per pull request and applied only with the line-counts feature', () => {
  const store = createTitleStore({ now: () => 0 })
  const fast = shaped({
    features: ['line-counts'],
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
      claim({
        issue: 'AA-1',
        repository: 'beta',
        pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        pr: { number: 13, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
    ],
  })
  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 12, url: null, state: 'open', checks: null, additions: 42, deletions: 0 },
        }),
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 13, url: null, state: 'open', checks: null, additions: 7, deletions: 3 },
        }),
      ],
    }),
  )

  const applied = store.apply(fast)
  assert.deepEqual(applied.claims[0].pr, {
    number: 12,
    url: null,
    state: null,
    checks: null,
    additions: 42,
    deletions: 0,
  })
  assert.deepEqual(applied.claims[1].pr, fast.claims[1].pr, 'another repository is not filled')
  assert.deepEqual(applied.claims[2].pr, {
    number: 13,
    url: null,
    state: null,
    checks: null,
    additions: 7,
    deletions: 3,
  })
  assert.notEqual(applied.claims[0].pr, fast.claims[0].pr)
  assert.deepEqual(fast.claims[0].pr, {
    number: 12,
    url: null,
    state: null,
    checks: null,
    additions: null,
    deletions: null,
  })

  const noFeature = shaped({
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
    ],
  })
  assert.deepEqual(store.apply(noFeature).claims[0].pr, noFeature.claims[0].pr)
})

test('line counts survive a failed forge read and clear when the forge answers with unknown size', () => {
  const store = createTitleStore({ now: () => 0 })
  const fast = shaped({
    features: ['line-counts'],
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
    ],
  })
  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 12, url: null, state: 'open', checks: null, additions: 10, deletions: 4 },
        }),
      ],
    }),
  )
  assert.equal(store.apply(fast).claims[0].pr.additions, 10)

  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
        }),
      ],
    }),
  )
  assert.equal(store.apply(fast).claims[0].pr.additions, 10, 'failed read keeps counts')

  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 12, url: null, state: 'open', checks: null, additions: null, deletions: null },
        }),
      ],
    }),
  )
  assert.equal(store.apply(fast).claims[0].pr.additions, null, 'answered unknown clears counts')
})

test('line count entries for gone claims are dropped', () => {
  const store = createTitleStore({ now: () => 0 })
  const fast = shaped({
    features: ['line-counts'],
    claims: [
      claim({
        issue: 'AA-1',
        repository: 'alpha',
        pr: { number: 12, url: null, state: null, checks: null, additions: null, deletions: null },
      }),
    ],
  })
  store.remember(
    shaped({
      claims: [
        claim({
          issue: 'AA-1',
          repository: 'alpha',
          pr: { number: 12, url: null, state: 'open', checks: null, additions: 10, deletions: 4 },
        }),
      ],
    }),
  )
  assert.equal(store.apply(fast).claims[0].pr.additions, 10)
  store.remember(shaped({ claims: [] }))
  assert.equal(store.apply(fast).claims[0].pr.additions, null)
})

test('shipped null titles are filled from the remembered title and shipped null stays null', () => {
  const store = createTitleStore({ now: () => 0 })
  store.remember(
    shaped({
      claims: [
        claim({ issue: 'AA-1', title: 'Remembered title', issueUrl: null }),
        claim({ issue: 'AA-2', title: null, issueUrl: null }),
      ],
    }),
  )
  const fast = shaped({
    shipped: [
      {
        issue: 'AA-1',
        title: null,
        repository: 'alpha',
        pr: 1,
        url: null,
        mergedAt: '2026-02-01T11:00:00Z',
        additions: null,
        deletions: null,
      },
      {
        issue: 'AA-2',
        title: null,
        repository: 'alpha',
        pr: 2,
        url: null,
        mergedAt: '2026-02-01T10:00:00Z',
        additions: null,
        deletions: null,
      },
      {
        issue: 'AA-3',
        title: 'Already known',
        repository: 'alpha',
        pr: 3,
        url: null,
        mergedAt: '2026-02-01T09:00:00Z',
        additions: null,
        deletions: null,
      },
    ],
  })
  const applied = store.apply(fast)
  assert.equal(applied.shipped[0].title, 'Remembered title')
  assert.equal(applied.shipped[1].title, null)
  assert.equal(applied.shipped[2].title, 'Already known')
  assert.equal(fast.shipped[0].title, null)
  assert.notEqual(applied.shipped[0], fast.shipped[0])
  assert.equal(store.apply(shaped({ shipped: null })).shipped, null)
})

test('shipped rows do not trigger a remote attempt and apply never mutates its input', () => {
  let now = 0
  const store = createTitleStore({ now: () => now })
  const first = shaped({
    features: ['shipped', 'line-counts'],
    claims: [claim({ issue: 'AA-1', title: 'Known' })],
    shipped: [
      {
        issue: 'AA-2',
        title: null,
        repository: 'alpha',
        pr: 1,
        url: null,
        mergedAt: '2026-02-01T11:00:00Z',
        additions: null,
        deletions: null,
      },
    ],
  })
  store.startAttempt()
  store.completeAttempt(first)
  now += MIN_ATTEMPT_GAP_MS
  assert.equal(store.shouldAttempt(first), false, 'a shipped row with no title starts no read')
  const input = JSON.parse(JSON.stringify(first))
  const applied = store.apply(first)
  assert.deepEqual(first, input)
  assert.notEqual(applied, first)
})
