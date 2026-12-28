import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { approveArgs } from '../worker/run-approve.mjs'
import { shapeStatus } from '../worker/shape.mjs'

const HOME = '/home/example'
const HEAD = '0123456789abcdef0123456789abcdef01234567'
const HEAD_B = '1111111111111111111111111111111111111111'
const HEAD_C = '2222222222222222222222222222222222222222'
const BATCH_ID = 'batch_worker_test_0001'

function flush(rounds = 5) {
  let pending = Promise.resolve()
  for (let index = 0; index < rounds; index += 1) {
    pending = pending.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return pending
}

function deferred() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function claimFor(issue, overrides = {}) {
  return {
    issue,
    title: 'Invented ticket ' + issue,
    repository: 'example-app',
    stage: 'awaiting-approval',
    status: 'needs-you-approve-merge',
    needsOwner: true,
    pr: { number: overrides.prNumber ?? Number(String(issue).split('-')[1]) + 30 },
    workspace: { name: issue.toLowerCase() + '-work', branch: 'factory/' + issue },
    ...overrides,
  }
}

function rawStatus(options = {}) {
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? '2026-01-15T10:00:00Z',
    features:
      options.features === undefined
        ? ['ticket-detail', 'ticket-detail-remote', 'owner-approve']
        : options.features,
    ...(options.actions === undefined
      ? { actions: { approve: true } }
      : options.actions === null
        ? {}
        : { actions: options.actions }),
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
    repositories: options.repositories ?? [
      {
        name: 'Example App',
        slug: 'example-app',
        forge: 'github',
        url: 'https://github.com/example-org/example-app',
        mergeMode: 'onApproval',
      },
      {
        name: 'Example Beta',
        slug: 'example-beta',
        forge: 'github',
        url: 'https://github.com/example-org/example-beta',
        mergeMode: 'auto',
      },
    ],
    claims: options.claims ?? [claimFor('ZZ-101')],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function detailFor(issue, options = {}) {
  const head = options.headByIssue?.[issue] ?? options.head ?? HEAD
  const approval =
    options.approvalByIssue?.[issue] ??
    options.approval ?? { ready: true, reason: null, headMatches: true }
  const number = options.prByIssue?.[issue] ?? options.number ?? 42
  const pullRequest = {
    number,
    state: 'open',
    headSha: head,
    headShaShort: head.slice(0, 12),
  }
  return {
    state: 'ok',
    reason: null,
    schemaVersion: 1,
    durationMs: 1,
    shaped: {
      schemaVersion: 1,
      generatedAt: '2026-01-15T10:00:00Z',
      issue,
      repository: options.repository ?? 'example-app',
      stage: 'awaiting-approval',
      sessions: [],
      sessionsOmitted: 0,
      sessionHistory: { state: 'complete' },
      review: null,
      remote: {
        pullRequest,
        diff: { files: 3, additions: 42, deletions: 7 },
        checks: [],
        checksOmitted: 0,
        checksSummary: 'passing',
        threads: [],
        threadsOmitted: 0,
        unresolvedThreads: 0,
        approval,
      },
      sources: [
        { name: 'factory-files', state: 'ok' },
        { name: 'factory-log', state: 'ok' },
        { name: 'orca', state: 'ok' },
        { name: 'forge', state: 'ok' },
      ],
      error: null,
    },
  }
}

function shapedResult(code, call, overrides = {}) {
  const ok = code === 'approved' || code === 'already-approved'
  return {
    state: ok ? 'ok' : 'command-error',
    reason: code,
    schemaVersion: 1,
    durationMs: 1,
    shaped: {
      schemaVersion: 1,
      ok,
      approved: ok,
      changed: code === 'changed',
      code,
      ticket: call.issue,
      pullRequest: call.pullRequest,
      head: call.head,
      labelLeftBehind: code === 'label-left-behind',
      message: 'invented command message',
      repository: 'invented/repository',
      diffSha: 'invented-diff',
      ...overrides,
    },
  }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const approveCalls = []
  const logsByMethod = []
  let currentNow = options.now ?? Date.parse('2026-01-15T10:00:00Z')
  const statusState = { shaped: shapeStatus(rawStatus(options)) }
  assert.ok(statusState.shaped, 'invented status shapes cleanly')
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
  const deps = {
    home: HOME,
    runStatus() {
      return { state: 'ok', reason: null, shaped: statusState.shaped, schemaVersion: 1 }
    },
    runTicketDetail(call) {
      return Promise.resolve(detailFor(call.issue, options.detail || {}))
    },
    now: () => currentNow,
    setInterval() {
      return { unref() {} }
    },
    clearInterval() {},
    ...(options.deps || {}),
  }
  deps.runOwnerApprove = async (call) => {
    approveCalls.push(call)
    logsByMethod.push(call)
    if (typeof options.runOwnerApprove === 'function') return options.runOwnerApprove(call)
    return shapedResult('approved', call)
  }
  activate(orca, deps)
  return {
    handlers,
    logs,
    approveCalls,
    logsByMethod,
    setNow(value) {
      currentNow = value
    },
    setClaims(claims) {
      statusState.shaped = shapeStatus(rawStatus({ ...options, claims }))
    },
    call(name, input) {
      return handlers.get(name)(input, {
        panel: { id: 'p', surface: 'panel', contributionId: 'software-factory' },
      })
    },
  }
}

async function readyHarness(options = {}) {
  const h = makeHarness(options)
  await flush()
  if (options.read !== false) {
    const claims = options.claims ?? [claimFor('ZZ-101')]
    for (const claim of claims) {
      const answer = await h.call('review.remote.read', { issue: claim.issue })
      assert.equal(answer.state, 'ok', `remote read for ${claim.issue}`)
    }
  }
  return h
}

test('approve.batch.run runs exactly the sent entries one by one in order with worker-owned pulls and slugs', async (t) => {
  t.after(() => deactivate())
  const claims = [
    claimFor('ZZ-101', { repository: 'example-app', prNumber: 42 }),
    claimFor('ZZ-102', { repository: 'example-beta', prNumber: 43 }),
  ]
  const heads = { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B }
  const h = await readyHarness({
    claims,
    detail: { prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43 }, headByIssue: heads },
    runOwnerApprove(call) {
      return shapedResult(call.issue === 'ZZ-101' ? 'approved' : 'already-approved', call)
    },
  })

  const started = h.call('approve.batch.run', {
    confirmationId: BATCH_ID,
    entries: [
      { issue: 'ZZ-101', head: HEAD },
      { issue: 'ZZ-102', head: HEAD_B },
    ],
  })
  assert.deepEqual(started, { state: 'started', confirmationId: BATCH_ID, total: 2 })
  await flush(8)
  assert.equal(h.approveCalls.length, 2)
  assert.equal(h.approveCalls[0].issue, 'ZZ-101')
  assert.equal(h.approveCalls[0].pullRequest, 42)
  assert.equal(h.approveCalls[0].head, HEAD)
  assert.equal(h.approveCalls[0].repository, 'example-app')
  assert.equal(h.approveCalls[1].issue, 'ZZ-102')
  assert.equal(h.approveCalls[1].pullRequest, 43)
  assert.equal(h.approveCalls[1].head, HEAD_B)
  assert.equal(h.approveCalls[1].repository, 'example-beta')
  assert.equal(h.approveCalls[0].title, undefined)
  assert.deepEqual(
    approveArgs(
      h.approveCalls[0].issue,
      h.approveCalls[0].pullRequest,
      h.approveCalls[0].head,
      h.approveCalls[0].repository,
    ),
    ['ZZ-101', '--pr', '42', '--head', HEAD, '--json', '--repo', 'example-app'],
  )
  const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.deepEqual(progress, {
    state: 'done',
    confirmationId: BATCH_ID,
    running: false,
    total: 2,
    done: 2,
    entries: [
      { issue: 'ZZ-101', word: 'approved' },
      { issue: 'ZZ-102', word: 'already-approved' },
    ],
  })
})

test('a mixed group continues after one failure and reports one word per ticket without command text', async (t) => {
  t.after(() => deactivate())
  const claims = [
    claimFor('ZZ-101'),
    claimFor('ZZ-102'),
    claimFor('ZZ-103'),
  ]
  const heads = { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B, 'ZZ-103': HEAD_C }
  const h = await readyHarness({
    claims,
    detail: {
      prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43, 'ZZ-103': 44 },
      headByIssue: heads,
    },
    runOwnerApprove(call) {
      if (call.issue === 'ZZ-101') return shapedResult('approved', call)
      if (call.issue === 'ZZ-102') return shapedResult('changed', call)
      if (call.issue === 'ZZ-103') return shapedResult('label-left-behind', call)
      return shapedResult('unclear', call)
    },
  })
  const answer = h.call('approve.batch.run', {
    confirmationId: BATCH_ID,
    entries: [
      { issue: 'ZZ-101', head: HEAD },
      { issue: 'ZZ-102', head: HEAD_B },
      { issue: 'ZZ-103', head: HEAD_C },
    ],
  })
  assert.equal(answer.state, 'started')
  await flush(12)
  assert.deepEqual(
    h.approveCalls.map((call) => call.issue),
    ['ZZ-101', 'ZZ-102', 'ZZ-103'],
  )
  const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.equal(progress.state, 'done')
  assert.deepEqual(progress.entries, [
    { issue: 'ZZ-101', word: 'approved' },
    { issue: 'ZZ-102', word: 'changed' },
    { issue: 'ZZ-103', word: 'label-left-behind' },
  ])
  assert.equal(JSON.stringify(progress).includes('invented command message'), false)
  assert.equal(JSON.stringify(progress).includes('invented/repository'), false)
  assert.equal(JSON.stringify(progress).includes('invented-diff'), false)
  for (const line of h.logs.filter((item) => item.startsWith('approve.batch.'))) {
    assert.match(line, /^approve\.batch\.(run|read) [a-z-]+ durationMs \d+$/)
    for (const leaked of ['ZZ-101', HEAD, '42', 'example-app', 'invented command message']) {
      assert.equal(line.includes(leaked), false, `log leaked ${leaked}: ${line}`)
    }
  }
})

test('a second batch run or single approval while a group runs answers busy, and a reused confirmation id is refused', async (t) => {
  t.after(() => deactivate())
  const pending = deferred()
  const claims = [claimFor('ZZ-101'), claimFor('ZZ-102')]
  const heads = { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B }
  const h = await readyHarness({
    claims,
    detail: { prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43 }, headByIssue: heads },
    runOwnerApprove(call) {
      if (call.issue === 'ZZ-101') return pending.promise
      return shapedResult('approved', call)
    },
  })
  const input = {
    confirmationId: BATCH_ID,
    entries: [
      { issue: 'ZZ-101', head: HEAD },
      { issue: 'ZZ-102', head: HEAD_B },
    ],
  }
  assert.equal(h.call('approve.batch.run', input).state, 'started')
  await flush()
  assert.equal(h.approveCalls.length, 1)
  assert.equal(h.call('approve.batch.run', { ...input, confirmationId: 'another_batch_id_0001' }).state, 'busy')
  assert.equal((await h.call('approve.run', { issue: 'ZZ-102', head: HEAD_B })).state, 'busy')
  assert.equal(h.approveCalls.length, 1)

  pending.resolve(shapedResult('approved', h.approveCalls[0]))
  await flush(8)
  assert.equal(h.approveCalls.length, 2)
  assert.equal(h.call('approve.batch.run', input).state, 'already-used')
  assert.equal(h.call('approve.batch.run', input).state, 'already-used')
  await flush(4)
  assert.equal(h.approveCalls.length, 2)
})

test('approve.batch.run gives a repository problem to its own ticket and still sends the others', async (t) => {
  t.after(() => deactivate())
  const repositories = [
    {
      name: 'Example App',
      slug: 'example-app',
      forge: 'github',
      url: 'https://github.com/example-org/example-app',
      mergeMode: 'onApproval',
    },
    {
      name: 'Example Hand',
      slug: 'example-hand',
      forge: 'github',
      url: 'https://github.com/example-org/example-hand',
      mergeMode: 'never',
    },
    {
      name: 'Example Null',
      slug: 'example-null',
      forge: 'github',
      url: 'https://github.com/example-org/example-null',
      mergeMode: null,
    },
    {
      name: 'Example Unknown',
      slug: 'example-unknown',
      forge: 'github',
      url: 'https://github.com/example-org/example-unknown',
      mergeMode: 'mystery',
    },
  ]
  const cases = [
    ['never', 'ZZ-101', 'example-hand', 'bot-merge-off'],
    ['null mode', 'ZZ-101', 'example-null', 'unavailable'],
    ['unmatched repository', 'ZZ-101', 'missing-repo', 'unavailable'],
    ['unknown mode', 'ZZ-101', 'example-unknown', 'unavailable'],
  ]
  for (const [label, issue, repository, expected] of cases) {
    deactivate()
    const claims = [
      claimFor(issue, { repository }),
      claimFor('ZZ-102', { repository: 'example-app' }),
    ]
    const h = makeHarness({
      claims,
      repositories,
      detail: { headByIssue: { 'ZZ-102': HEAD_B } },
    })
    await flush()
    for (const claim of claims) {
      const remote = await h.call('review.remote.read', { issue: claim.issue })
      assert.equal(remote.state, 'ok', `${label} read ${claim.issue}`)
    }
    const answer = h.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [
        { issue, head: HEAD },
        { issue: 'ZZ-102', head: HEAD_B },
      ],
    })
    assert.equal(answer.state, 'started', label)
    await flush(8)
    assert.deepEqual(
      h.approveCalls.map((call) => call.issue),
      ['ZZ-102'],
      `${label} sends only the other ticket`,
    )
    const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
    assert.equal(progress.state, 'done', label)
    assert.deepEqual(progress.entries, [
      { issue, word: expected },
      { issue: 'ZZ-102', word: 'approved' },
    ], label)
  }
})

test('F1: one ticket with a problem gets its own result word and the others are still sent', async (t) => {
  t.after(() => deactivate())
  const repositories = [
    {
      name: 'Example App',
      slug: 'example-app',
      forge: 'github',
      url: 'https://github.com/example-org/example-app',
      mergeMode: 'onApproval',
    },
    {
      name: 'Example Hand',
      slug: 'example-hand',
      forge: 'github',
      url: 'https://github.com/example-org/example-hand',
      mergeMode: 'never',
    },
  ]
  const claims = [
    claimFor('ZZ-101', { repository: 'example-app' }),
    claimFor('ZZ-102', { repository: 'example-hand' }),
    claimFor('ZZ-103', { repository: 'example-app' }),
    claimFor('ZZ-104', { repository: 'example-app' }),
    claimFor('ZZ-106', { repository: 'missing-repo' }),
  ]
  const h = await readyHarness({
    claims,
    repositories,
    detail: {
      headByIssue: { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B, 'ZZ-103': HEAD_C, 'ZZ-104': HEAD_C, 'ZZ-106': HEAD_C },
      approvalByIssue: {
        'ZZ-103': { ready: false, reason: 'checks are failing', headMatches: true },
      },
      prByIssue: { 'ZZ-101': 41, 'ZZ-102': 42, 'ZZ-103': 43, 'ZZ-104': 44, 'ZZ-106': 45 },
    },
    runOwnerApprove(call) {
      return shapedResult('approved', call)
    },
  })
  const answer = h.call('approve.batch.run', {
    confirmationId: BATCH_ID,
    entries: [
      { issue: 'ZZ-101', head: HEAD_B },
      { issue: 'ZZ-102', head: HEAD_B },
      { issue: 'ZZ-103', head: HEAD_C },
      { issue: 'ZZ-104', head: HEAD_C },
      { issue: 'ZZ-105', head: HEAD_C },
      { issue: 'ZZ-106', head: HEAD_C },
    ],
  })
  assert.equal(answer.state, 'started')
  await flush(8)
  assert.deepEqual(h.approveCalls.map((call) => call.issue), ['ZZ-104'])
  const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.equal(progress.state, 'done')
  assert.deepEqual(progress.entries, [
    { issue: 'ZZ-101', word: 'head-mismatch' },
    { issue: 'ZZ-102', word: 'bot-merge-off' },
    { issue: 'ZZ-103', word: 'not-ready' },
    { issue: 'ZZ-104', word: 'approved' },
    { issue: 'ZZ-105', word: 'no-claim' },
    { issue: 'ZZ-106', word: 'unavailable' },
  ])
})

test('remembered approval reads keep one record per ticket and drop tickets that leave the snapshot', async (t) => {
  t.after(() => deactivate())
  const claims = [claimFor('ZZ-101'), claimFor('ZZ-102')]
  const h = await readyHarness({
    claims,
    detail: { prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43 } },
  })
  assert.equal(
    (await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'approved',
  )
  assert.equal(
    (await h.call('approve.run', { issue: 'ZZ-102', head: HEAD })).state,
    'approved',
  )
  assert.equal(h.approveCalls.length, 2)

  h.setClaims([claimFor('ZZ-101')])
  await h.call('status.refresh', null)
  await flush()
  h.setClaims([claimFor('ZZ-101'), claimFor('ZZ-102')])
  await h.call('status.refresh', null)
  await flush()
  assert.equal(
    (await h.call('approve.run', { issue: 'ZZ-102', head: HEAD })).state,
    'stale',
  )
  assert.equal(h.approveCalls.length, 2)
})

test('a null merge mode or unreadable claim is refused before any child runs and hostile ticket text stays out of arguments', async (t) => {
  t.after(() => deactivate())
  const hostile =
    '<b onclick=alert(1)>title</b> --head ffff --repo evil ; rm -rf / [link](https://example.invalid/x)'
  const claims = [claimFor('ZZ-101', { title: hostile })]
  const h = await readyHarness({ claims })
  const answer = h.call('approve.batch.run', {
    confirmationId: BATCH_ID,
    entries: [{ issue: 'ZZ-101', head: HEAD }],
  })
  assert.equal(answer.state, 'started')
  await flush(6)
  assert.equal(h.approveCalls.length, 1)
  const call = h.approveCalls[0]
  assert.equal(call.issue, 'ZZ-101')
  assert.equal(call.head, HEAD)
  assert.equal(call.pullRequest, 42)
  assert.equal(call.repository, 'example-app')
  assert.equal(call.title, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(call, 'title'), false)
  const serialised = JSON.stringify({
    issue: call.issue,
    head: call.head,
    pullRequest: call.pullRequest,
    repository: call.repository,
    title: call.title,
  })
  assert.equal(serialised.includes('--head ffff'), false)
  assert.equal(serialised.includes('rm -rf'), false)
  const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.equal(JSON.stringify(progress).includes('alert(1)'), false)
})

test('approve.batch.run refuses malformed input whole and approve.batch.read never starts anything', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness()
  const badInputs = [
    null,
    { confirmationId: BATCH_ID, entries: [] },
    { confirmationId: BATCH_ID, entries: [{ issue: 'ZZ-101', head: HEAD, pr: 99 }] },
    { confirmationId: BATCH_ID, entries: [{ issue: 'ZZ-101', head: 'abc' }] },
    { confirmationId: BATCH_ID, entries: [{ issue: 'ZZ-101', head: HEAD }, { issue: 'ZZ-101', head: HEAD }] },
    { confirmationId: 'short', entries: [{ issue: 'ZZ-101', head: HEAD }] },
  ]
  for (const input of badInputs) {
    const answer = h.call('approve.batch.run', input)
    assert.equal(answer.state, 'bad-input', JSON.stringify(input))
    assert.equal(typeof answer.reason, 'string')
  }
  assert.equal(h.approveCalls.length, 0)
  assert.deepEqual(h.call('approve.batch.read', { confirmationId: BATCH_ID }), { state: 'unknown' })
  assert.deepEqual(h.call('approve.batch.read', { confirmationId: BATCH_ID, extra: true }), {
    state: 'unknown',
  })
  assert.deepEqual(h.call('approve.batch.read', null), { state: 'unknown' })
  assert.equal(h.approveCalls.length, 0)
})

test('approve.batch.read after the group finishes returns the same result and starts nothing', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness({
    runOwnerApprove(call) {
      return shapedResult('approved', call)
    },
  })
  assert.deepEqual(h.call('approve.batch.read', {}), { state: 'unknown' })
  assert.equal(
    h.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [{ issue: 'ZZ-101', head: HEAD }],
    }).state,
    'started',
  )
  await flush(8)
  const first = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  const second = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.deepEqual(second, first)
  assert.equal(second.state, 'done')
  assert.deepEqual(h.call('approve.batch.read', {}), first)
  assert.equal(h.approveCalls.length, 1)
})

test('F2: a fresh page can read a running or finished group without a confirmation id', async (t) => {
  t.after(() => deactivate())
  const pending = deferred()
  const claims = [claimFor('ZZ-101'), claimFor('ZZ-102')]
  const h = await readyHarness({
    claims,
    detail: {
      headByIssue: { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B },
      prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43 },
    },
    runOwnerApprove(call) {
      if (call.issue === 'ZZ-101') return pending.promise
      return shapedResult('approved', call)
    },
  })
  assert.equal(
    h.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [
        { issue: 'ZZ-101', head: HEAD },
        { issue: 'ZZ-102', head: HEAD_B },
      ],
    }).state,
    'started',
  )
  await flush()
  const running = h.call('approve.batch.read', {})
  assert.equal(running.state, 'running')
  assert.equal(running.confirmationId, BATCH_ID)
  assert.equal(running.running, true)
  assert.equal(running.total, 2)
  assert.equal(running.done, 0)
  assert.equal(h.approveCalls.length, 1)
  pending.resolve(shapedResult('approved', h.approveCalls[0]))
  await flush(8)
  const done = h.call('approve.batch.read', {})
  assert.equal(done.state, 'done')
  assert.equal(done.confirmationId, BATCH_ID)
  assert.deepEqual(done.entries, [
    { issue: 'ZZ-101', word: 'approved' },
    { issue: 'ZZ-102', word: 'approved' },
  ])
  assert.equal(h.approveCalls.length, 2)
  const again = h.call('approve.batch.read', {})
  assert.deepEqual(again, done)
  assert.equal(h.approveCalls.length, 2)
  assert.deepEqual(h.call('approve.batch.read', { extra: true }), { state: 'unknown' })
})

test('deactivate aborts a running group and never sends the remaining tickets', async (t) => {
  t.after(() => deactivate())
  const pending = deferred()
  const claims = [claimFor('ZZ-101'), claimFor('ZZ-102')]
  const heads = { 'ZZ-101': HEAD, 'ZZ-102': HEAD_B }
  const h = await readyHarness({
    claims,
    detail: { prByIssue: { 'ZZ-101': 42, 'ZZ-102': 43 }, headByIssue: heads },
    runOwnerApprove(call) {
      if (call.issue === 'ZZ-101') return pending.promise
      return shapedResult('approved', call)
    },
  })
  assert.equal(
    h.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [
        { issue: 'ZZ-101', head: HEAD },
        { issue: 'ZZ-102', head: HEAD_B },
      ],
    }).state,
    'started',
  )
  await flush()
  assert.equal(h.approveCalls.length, 1)
  assert.equal(h.approveCalls[0].signal.aborted, false)
  deactivate()
  assert.equal(h.approveCalls[0].signal.aborted, true)
  pending.resolve(shapedResult('approved', h.approveCalls[0]))
  await flush(10)
  assert.equal(h.approveCalls.length, 1)
  const progress = h.call('approve.batch.read', { confirmationId: BATCH_ID })
  assert.equal(progress.running, false)
  assert.deepEqual(progress.entries, [
    { issue: 'ZZ-101', word: 'approved' },
    { issue: 'ZZ-102', word: null },
  ])
})

test('a group entry whose remembered read is too old or unready gets its own fixed word and sends nothing for it', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness()
  h.setNow(Date.parse('2026-01-15T10:11:00Z'))
  h.setClaims([claimFor('ZZ-101')])
  await h.call('status.refresh', null)
  await flush()
  assert.equal(
    h.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [{ issue: 'ZZ-101', head: HEAD }],
    }).state,
    'started',
  )
  await flush(6)
  assert.deepEqual(
    h.call('approve.batch.read', { confirmationId: BATCH_ID }).entries,
    [{ issue: 'ZZ-101', word: 'stale' }],
  )
  assert.equal(h.approveCalls.length, 0)

  deactivate()
  const unready = await readyHarness({
    detail: { approval: { ready: false, reason: 'checks are failing', headMatches: true } },
  })
  assert.equal(
    unready.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [{ issue: 'ZZ-101', head: HEAD }],
    }).state,
    'started',
  )
  await flush(6)
  assert.deepEqual(
    unready.call('approve.batch.read', { confirmationId: BATCH_ID }).entries,
    [{ issue: 'ZZ-101', word: 'not-ready' }],
  )
  assert.equal(unready.approveCalls.length, 0)

  deactivate()
  const ready = await readyHarness()
  assert.equal(
    ready.call('approve.batch.run', {
      confirmationId: BATCH_ID,
      entries: [{ issue: 'ZZ-101', head: HEAD_B }],
    }).state,
    'started',
  )
  await flush(6)
  assert.deepEqual(
    ready.call('approve.batch.read', { confirmationId: BATCH_ID }).entries,
    [{ issue: 'ZZ-101', word: 'head-mismatch' }],
  )
  assert.equal(ready.approveCalls.length, 0)
})
