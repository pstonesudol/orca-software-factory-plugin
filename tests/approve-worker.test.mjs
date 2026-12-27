import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { APPROVE_KILL_GRACE_MS, resolveApprovePath, runOwnerApprove } from '../worker/run-approve.mjs'
import { shapeStatus } from '../worker/shape.mjs'

const HOME = '/home/example'
const APPROVE_PATH = resolveApprovePath(HOME)
const HEAD = '0123456789abcdef0123456789abcdef01234567'
const OTHER_HEAD = 'fedcba9876543210fedcba9876543210fedcba98'
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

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
  const features =
    options.features === undefined
      ? ['ticket-detail', 'ticket-detail-remote', 'owner-approve']
      : options.features
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? '2026-01-15T10:00:00Z',
    ...(features === null ? {} : { features }),
    ...(options.actions === undefined ? { actions: { approve: true } } : options.actions === null ? {} : { actions: options.actions }),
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
    claims:
      options.claims ?? [
        {
          issue: 'ZZ-101',
          title: 'An invented ticket',
          repository: 'example-app',
          stage: 'awaiting-approval',
          status: 'needs-you-approve-merge',
          needsOwner: true,
          pr: { number: 42, url: 'https://github.com/example-org/example-app/pull/42' },
          workspace: { name: 'zz-101-banner', branch: 'factory/ZZ-101' },
        },
      ],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function detailFor(issue, options = {}) {
  const head = options.head ?? HEAD
  const approval =
    options.approval === undefined
      ? { ready: true, reason: null, headMatches: true }
      : options.approval
  const pullRequest =
    options.pullRequest === undefined
      ? {
          number: options.number ?? 42,
          state: 'open',
          headSha: head,
          headShaShort: head.slice(0, 12),
        }
      : options.pullRequest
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

function makeClock() {
  let now = 1000000
  let nextId = 0
  const timers = new Map()
  const clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      nextId += 1
      timers.set(nextId, { fn, at: now + ms })
      return nextId
    },
    clearTimeout: (id) => {
      timers.delete(id)
    },
  }
  function advance(ms) {
    now += ms
    for (;;) {
      let dueId = null
      let dueAt = Infinity
      for (const [id, timer] of timers) {
        if (timer.at <= now && timer.at < dueAt) {
          dueId = id
          dueAt = timer.at
        }
      }
      if (dueId === null) break
      const timer = timers.get(dueId)
      timers.delete(dueId)
      timer.fn()
    }
  }
  return { clock, advance }
}

function makeStat() {
  return async (target) => {
    if (target === APPROVE_PATH) {
      return { isFile: () => true, isDirectory: () => false, mode: 0o755 }
    }
    if (EXISTING_DIRS.includes(target)) {
      return { isFile: () => false, isDirectory: () => true, mode: 0o755 }
    }
    const error = new Error('ENOENT')
    error.code = 'ENOENT'
    throw error
  }
}

function makeSpawn() {
  const calls = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, signals: [] }
    calls.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      record.signals.push(signal)
      return true
    }
    record.child = child
    return child
  }
  return { spawn, calls }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const detailCalls = []
  const approveCalls = []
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
      detailCalls.push(call)
      if (typeof options.runTicketDetail === 'function') return options.runTicketDetail(call)
      return Promise.resolve(detailFor(call.issue, options.detail || {}))
    },
    now: () => currentNow,
    setInterval() {
      return { unref() {} }
    },
    clearInterval() {},
    ...(options.deps || {}),
  }
  if (options.realApprove) {
    const spawning = makeSpawn()
    const fakeClock = makeClock()
    deps.stat = makeStat()
    deps.spawn = spawning.spawn
    deps.clock = fakeClock.clock
    deps.env = { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' }
    activate(orca, deps)
    return {
      handlers,
      logs,
      detailCalls,
      approveCalls,
      spawning,
      fakeClock,
      setNow(value) {
        currentNow = value
      },
      setStatusGeneratedAt(iso) {
        const raw = rawStatus({ ...options, generatedAt: iso })
        statusState.shaped = shapeStatus(raw)
      },
      call(name, input) {
        return handlers.get(name)(input, {
          panel: { id: 'p', surface: 'panel', contributionId: 'software-factory' },
        })
      },
    }
  }
  deps.runOwnerApprove = async (call) => {
    approveCalls.push(call)
    if (typeof options.runOwnerApprove === 'function') return options.runOwnerApprove(call)
    return {
      state: 'ok',
      reason: null,
      schemaVersion: 1,
      durationMs: 1,
      shaped: {
        schemaVersion: 1,
        ok: true,
        approved: true,
        changed: false,
        code: 'approved',
        ticket: call.issue,
        pullRequest: call.pullRequest,
        head: call.head,
        labelLeftBehind: false,
      },
    }
  }
  activate(orca, deps)
  return {
    handlers,
    logs,
    detailCalls,
    approveCalls,
    setNow(value) {
      currentNow = value
    },
    setStatusGeneratedAt(iso) {
      const raw = rawStatus({ ...options, generatedAt: iso })
      statusState.shaped = shapeStatus(raw)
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
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(remote.state, 'ok')
  return h
}

test('approve.run needs the owner-approve feature, the switch, fresh data, one claim and a ready remembered read', async (t) => {
  t.after(() => deactivate())

  const unsupported = await readyHarness({ features: ['ticket-detail', 'ticket-detail-remote'] })
  assert.deepEqual(await unsupported.call('approve.run', { issue: 'ZZ-101', head: HEAD }), {
    state: 'unsupported',
    issue: 'ZZ-101',
  })
  assert.equal(unsupported.approveCalls.length, 0)
  deactivate()

  const off = await readyHarness({ actions: { approve: false } })
  assert.equal((await off.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'switch-off')
  assert.equal(off.approveCalls.length, 0)
  deactivate()

  const missingActions = await readyHarness({ actions: null })
  assert.equal(
    (await missingActions.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'switch-off',
  )
  assert.equal(missingActions.approveCalls.length, 0)
  deactivate()

  const staleSnapshot = await readyHarness({
    now: Date.parse('2026-01-15T10:11:00Z'),
  })
  const fresh = await staleSnapshot.call('status.refresh', null)
  assert.equal(fresh.state, 'ok')
  assert.equal(
    (await staleSnapshot.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'stale',
  )
  assert.equal(staleSnapshot.approveCalls.length, 0)
  deactivate()

  const staleDetail = await readyHarness()
  staleDetail.setNow(Date.parse('2026-01-15T10:11:00Z'))
  staleDetail.setStatusGeneratedAt('2026-01-15T10:11:00Z')
  await staleDetail.call('status.refresh', null)
  assert.equal(
    (await staleDetail.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'stale',
  )
  assert.equal(staleDetail.approveCalls.length, 0)
  deactivate()

  const noMemory = makeHarness()
  await flush()
  assert.equal(
    (await noMemory.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'stale',
  )
  assert.equal(noMemory.approveCalls.length, 0)
  deactivate()

  for (const approval of [
    { ready: false, reason: 'checks are failing', headMatches: true },
    { ready: null, reason: 'the forge read could not be completed', headMatches: true },
    { ready: true, reason: null, headMatches: false },
    { ready: true, reason: null, headMatches: null },
    { ready: null, reason: null, headMatches: null },
  ]) {
    deactivate()
    const gate = await readyHarness({ detail: { approval } })
    assert.equal(
      (await gate.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
      'not-ready',
      JSON.stringify(approval),
    )
    assert.equal(gate.approveCalls.length, 0)
  }
  deactivate()

  const noClaim = makeHarness({ claims: [] })
  await flush()
  assert.equal((await noClaim.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'no-claim')
  assert.equal(noClaim.approveCalls.length, 0)
  deactivate()

  const twoClaims = makeHarness({
    claims: [
      {
        issue: 'ZZ-101',
        title: 'One',
        repository: 'example-app',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        pr: { number: 42 },
      },
      {
        issue: 'ZZ-101',
        title: 'Two',
        repository: 'example-app',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        pr: { number: 42 },
      },
    ],
  })
  await flush()
  assert.equal(
    (await twoClaims.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'ambiguous',
  )
  assert.equal(twoClaims.approveCalls.length, 0)
  deactivate()

  const unknownSlug = await readyHarness({
    claims: [
      {
        issue: 'ZZ-101',
        title: 'No repository',
        repository: null,
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        pr: { number: 42 },
      },
    ],
  })
  assert.equal(
    (await unknownSlug.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'unavailable',
  )
  assert.equal(unknownSlug.approveCalls.length, 0)
  deactivate()

  const mismatch = await readyHarness()
  assert.equal(
    (await mismatch.call('approve.run', { issue: 'ZZ-101', head: OTHER_HEAD })).state,
    'head-mismatch',
  )
  assert.equal(mismatch.approveCalls.length, 0)
  deactivate()

  const extra = await readyHarness()
  for (const input of [
    null,
    [],
    {},
    { issue: 'ZZ-101' },
    { issue: 'ZZ-101', head: HEAD, extra: true },
    { issue: 'ZZ-101', head: HEAD, pullRequest: 42 },
    { issue: 'bad key', head: HEAD },
    { issue: 'ZZ-101', head: 'abc123' },
    { issue: 'ZZ-101', head: HEAD.toUpperCase() },
  ]) {
    assert.equal((await extra.call('approve.run', input)).state, 'unavailable', JSON.stringify(input))
  }
  assert.equal(extra.approveCalls.length, 0)
})

test('two surfaces share one remembered read and a stale answer recovers after reading the ticket again', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness({
    claims: [
      {
        issue: 'ZZ-101',
        title: 'An invented ticket',
        repository: 'example-app',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        pr: { number: 42 },
      },
      {
        issue: 'ZZ-102',
        title: 'Another invented ticket',
        repository: 'example-app',
        stage: 'awaiting-approval',
        status: 'needs-you-approve-merge',
        needsOwner: true,
        pr: { number: 43 },
      },
    ],
  })
  await flush()
  assert.equal((await h.call('review.remote.read', { issue: 'ZZ-101' })).state, 'ok')
  assert.equal((await h.call('review.remote.read', { issue: 'ZZ-102' })).state, 'ok')
  assert.deepEqual(await h.call('approve.run', { issue: 'ZZ-101', head: HEAD }), {
    state: 'stale',
    issue: 'ZZ-101',
  })
  assert.equal(h.approveCalls.length, 0)
  assert.equal((await h.call('review.remote.read', { issue: 'ZZ-101' })).state, 'ok')
  assert.deepEqual(await h.call('approve.run', { issue: 'ZZ-101', head: HEAD }), {
    state: 'approved',
    issue: 'ZZ-101',
  })
  assert.equal(h.approveCalls.length, 1)
  assert.equal(h.approveCalls[0].issue, 'ZZ-101')
  assert.equal(h.approveCalls[0].pullRequest, 42)
})

test('exactly the remembered commit, number and slug are sent and one confirmed press runs one child', async (t) => {
  t.after(() => deactivate())
  const pending = deferred()
  const child = detailFor('ZZ-101')
  const h = makeHarness({
    runTicketDetail: () => Promise.resolve(child),
    runOwnerApprove(call) {
      return pending.promise.then(() => ({
        state: 'ok',
        reason: null,
        schemaVersion: 1,
        durationMs: 1,
        shaped: {
          schemaVersion: 1,
          ok: true,
          approved: true,
          changed: false,
          code: 'approved',
          ticket: 'ZZ-101',
          pullRequest: call.pullRequest,
          head: call.head,
          labelLeftBehind: false,
        },
      }))
    },
  })
  await flush()
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(remote.pullRequest.number, 42)
  assert.equal(remote.approval.ready, true)

  const first = h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  assert.equal((await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'busy')
  await flush()
  assert.equal(h.approveCalls.length, 1)
  const call = h.approveCalls[0]
  assert.equal(call.issue, 'ZZ-101')
  assert.equal(call.pullRequest, 42)
  assert.equal(call.head, HEAD)
  assert.equal(call.repository, 'example-app')
  assert.ok(call.signal)
  assert.equal(call.title, undefined)

  pending.resolve()
  assert.deepEqual(await first, { state: 'approved', issue: 'ZZ-101' })
  assert.equal(h.approveCalls.length, 1)
})

test('command answer codes map to fixed words and the command message is never returned', async (t) => {
  t.after(() => deactivate())
  const mapping = [
    ['approved', 'approved'],
    ['already-approved', 'already-approved'],
    ['changed', 'changed'],
    ['claim-busy', 'claim-busy'],
    ['label-left-behind', 'label-left-behind'],
    ['switch-off', 'switch-off'],
    ['bot-merge-off', 'bot-merge-off'],
    ['wrong-stage', 'wrong-stage'],
    ['wrong-pull-request', 'wrong-pull-request'],
    ['pull-request-merged', 'pull-request-merged'],
    ['pull-request-closed', 'pull-request-closed'],
    ['bad-arguments', 'unclear'],
    ['policy-unreadable', 'unclear'],
    ['claim-unreadable', 'unclear'],
    ['agent-session', 'unclear'],
    ['wrong-repository', 'unclear'],
    ['forge-unreadable', 'unclear'],
  ]
  for (const [code, word] of mapping) {
    deactivate()
    const h = await readyHarness({
      runOwnerApprove(call) {
        return {
          state: code === 'approved' || code === 'already-approved' ? 'ok' : 'command-error',
          reason: code,
          schemaVersion: 1,
          durationMs: 1,
          shaped: {
            schemaVersion: 1,
            ok: code === 'approved' || code === 'already-approved',
            approved: code === 'approved' || code === 'already-approved',
            changed: code === 'changed',
            code,
            ticket: call.issue,
            pullRequest: call.pullRequest,
            head: call.head,
            labelLeftBehind: code === 'label-left-behind',
          },
        }
      },
    })
    const answer = await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
    assert.equal(answer.state, word, code)
    assert.equal(JSON.stringify(answer).includes('invented command message'), false)
    const logLine = h.logs.filter((line) => line.startsWith('approve.run ')).pop()
    assert.match(logLine, new RegExp(`^approve\\.run ${word} durationMs \\d+$`))
  }
  deactivate()

  const bad = await readyHarness({
    runOwnerApprove: () => ({
      state: 'bad-output',
      reason: 'not-json',
      shaped: null,
      schemaVersion: null,
      durationMs: 1,
    }),
  })
  assert.equal((await bad.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'unclear')
  deactivate()

  const timedOut = await readyHarness({
    runOwnerApprove: () => ({
      state: 'timed-out',
      reason: 'timeout',
      shaped: null,
      schemaVersion: null,
      durationMs: 1,
    }),
  })
  assert.equal(
    (await timedOut.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state,
    'unclear',
  )
})

test('deactivate aborts a running approval with SIGTERM then SIGKILL only after 30 seconds', async (t) => {
  t.after(() => deactivate())
  const stdout = JSON.stringify({
    schemaVersion: 1,
    ok: true,
    approved: true,
    changed: false,
    code: 'approved',
    message: 'The approval label was added to the pull request.',
    ticket: 'ZZ-101',
    repository: 'example-org/example-app',
    pullRequest: 42,
    head: HEAD,
    diffSha: '0123456789abcdef',
    labelLeftBehind: false,
  })
  const h = makeHarness({ realApprove: true })
  await flush()
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(remote.state, 'ok')
  const pending = h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  await flush()
  assert.equal(h.spawning.calls.length, 1)
  assert.equal(h.spawning.calls[0].command, APPROVE_PATH)
  assert.equal(h.spawning.calls[0].options.shell, false)
  deactivate()
  await flush()
  assert.deepEqual(h.spawning.calls[0].signals, ['SIGTERM'])
  h.fakeClock.advance(APPROVE_KILL_GRACE_MS - 1)
  assert.deepEqual(h.spawning.calls[0].signals, ['SIGTERM'])
  h.fakeClock.advance(1)
  assert.deepEqual(h.spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  h.spawning.calls[0].child.stdout.emit('data', stdout)
  h.spawning.calls[0].child.emit('close', 0)
  assert.equal((await pending).state, 'unclear')
  assert.deepEqual(h.spawning.calls[0].args, [
    'ZZ-101',
    '--pr',
    '42',
    '--head',
    HEAD,
    '--json',
    '--repo',
    'example-app',
  ])
})

test('deactivate keeps the full 30 second grace when the leader closes early with a child alive and stays busy until the group is gone', async (t) => {
  t.after(() => deactivate())
  const groupSignals = []
  let groupAlive = true
  const h = makeHarness({
    realApprove: true,
    deps: {
      killProcess(pid, signal) {
        if (signal === 0) {
          if (!groupAlive) {
            const error = new Error('ESRCH')
            error.code = 'ESRCH'
            throw error
          }
          return true
        }
        groupSignals.push([pid, signal])
        if (signal === 'SIGKILL') groupAlive = false
        return true
      },
    },
  })
  await flush()
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(remote.state, 'ok')
  const pending = h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  await flush()
  deactivate()
  await flush()
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  h.fakeClock.advance(1)
  h.spawning.calls[0].child.emit('close', null)
  await flush()
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  assert.equal((await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'busy')
  h.fakeClock.advance(APPROVE_KILL_GRACE_MS - 2)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  assert.equal((await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })).state, 'busy')
  h.fakeClock.advance(1)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  assert.equal((await pending).state, 'unclear')
})

test('deactivate ends at once without SIGKILL when the leader closes early with an empty process group', async (t) => {
  t.after(() => deactivate())
  const groupSignals = []
  const h = makeHarness({
    realApprove: true,
    deps: {
      killProcess(pid, signal) {
        if (signal === 0) {
          const error = new Error('ESRCH')
          error.code = 'ESRCH'
          throw error
        }
        groupSignals.push([pid, signal])
        return true
      },
    },
  })
  await flush()
  const remote = await h.call('review.remote.read', { issue: 'ZZ-101' })
  assert.equal(remote.state, 'ok')
  const pending = h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  await flush()
  deactivate()
  await flush()
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  h.fakeClock.advance(1)
  h.spawning.calls[0].child.emit('close', null)
  assert.equal((await pending).state, 'unclear')
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  h.fakeClock.advance(APPROVE_KILL_GRACE_MS)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
})

test('approve.run log lines carry no key, commit, pull request number or command text', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness({
    runOwnerApprove: () => ({
      state: 'command-error',
      reason: 'approved',
      schemaVersion: 1,
      durationMs: 1,
      shaped: {
        schemaVersion: 1,
        ok: false,
        approved: false,
        changed: false,
        code: 'label-left-behind',
        ticket: 'ZZ-101',
        pullRequest: 42,
        head: HEAD,
        labelLeftBehind: true,
      },
    }),
  })
  const answer = await h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  assert.equal(answer.state, 'label-left-behind')
  const lines = h.logs.filter((line) => line.startsWith('approve.run '))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^approve\.run label-left-behind durationMs \d+$/)
  for (const leaked of ['ZZ-101', HEAD, '42', 'example-app', 'owner-approve', 'message']) {
    assert.equal(lines[0].includes(leaked), false, `leaked ${leaked}`)
  }
})

test('the real runOwnerApprove is wired with the remembered values and takes the 120 second limit', async () => {
  const h = makeHarness({ realApprove: true })
  await flush()
  await h.call('review.remote.read', { issue: 'ZZ-101' })
  const pending = h.call('approve.run', { issue: 'ZZ-101', head: HEAD })
  await flush()
  assert.equal(h.spawning.calls.length, 1)
  h.fakeClock.advance(119999)
  assert.deepEqual(h.spawning.calls[0].signals, [])
  spawnDone(h, 0)
  assert.equal((await pending).state, 'approved')
  deactivate()
})

function spawnDone(h, code) {
  h.spawning.calls[0].child.stdout.emit(
    'data',
    JSON.stringify({
      schemaVersion: 1,
      ok: true,
      approved: true,
      changed: false,
      code: 'approved',
      message: 'invented command message',
      ticket: 'ZZ-101',
      repository: 'example-org/example-app',
      pullRequest: 42,
      head: HEAD,
      diffSha: '0123456789abcdef',
      labelLeftBehind: false,
    }),
  )
  h.spawning.calls[0].child.emit('close', code)
}
