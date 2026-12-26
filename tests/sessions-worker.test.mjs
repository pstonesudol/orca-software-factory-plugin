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
    ...(options.features === undefined ? {} : { features: options.features }),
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
    claims: [
      {
        issue: 'ZZ-101',
        title: 'An invented ticket',
        repository: 'example-app',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
        workspace: { name: 'zz-101-banner', branch: 'factory/ZZ-101' },
      },
      {
        issue: 'ZZ-102',
        title: 'Another invented ticket',
        repository: 'example-app',
        stage: 'qa',
        status: 'working',
        needsOwner: false,
        workspace: { name: 'zz-102-footer', branch: 'factory/ZZ-102' },
      },
      {
        issue: 'ZZ-103',
        title: 'A third invented ticket',
        repository: 'example-app',
        stage: 'review',
        status: 'working',
        needsOwner: false,
        workspace: { name: 'zz-103-notes', branch: 'factory/ZZ-103' },
      },
    ],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
  }
}

function detailFor(issue, sessions, overrides = {}) {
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
      sessions,
      sessionsOmitted: overrides.sessionsOmitted ?? 0,
      sessionHistory: { state: overrides.historyState ?? 'complete' },
      error: overrides.error ?? null,
    },
  }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const hostCalls = []
  const detailCalls = []
  const panels = {
    handle(name, handler) {
      handlers.set(name, handler)
      return { dispose() {} }
    },
    post() {},
  }
  const host = {
    call(method, params) {
      hostCalls.push({ method, params })
      if (typeof options.hostCall === 'function') return options.hostCall(method, params)
      if (method === 'workspace.list') {
        return Promise.resolve({
          workspaces: [
            {
              id: 'workspace-secret-id-101',
              kind: 'worktree',
              name: 'zz-101-banner',
              path: '/Users/example/secret/worktree',
              branch: 'factory/ZZ-101',
              hostId: 'local',
            },
            {
              id: 'workspace-secret-id-102',
              kind: 'worktree',
              name: 'zz-102-footer',
              path: '/Users/example/secret/worktree-2',
              branch: 'factory/ZZ-102',
              hostId: 'local',
            },
          ],
          truncated: false,
        })
      }
      if (method === 'workspace.open') return Promise.resolve({ opened: true })
      return Promise.resolve({ ok: true })
    },
  }
  const orca = {
    panels,
    host,
    log(message) {
      logs.push(message)
    },
  }
  const shaped = shapeStatus(
    rawStatus({
      features: options.features === undefined ? ['ticket-detail'] : options.features,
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
      return Promise.resolve(
        detailFor(call.issue, [
          {
            dispatchId: 'ctx_running_101',
            role: 'developer',
            stage: 'dev',
            model: 'example-provider/example-model',
            startedAt: '2026-01-15T09:30:00Z',
            running: 'yes',
          },
          {
            dispatchId: 'ctx_finished_101',
            role: 'architect',
            stage: 'architect',
            model: 'example-provider/example-model',
            startedAt: '2026-01-15T09:00:00Z',
            running: 'no',
          },
        ]),
      )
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
    hostCalls,
    detailCalls,
    call(name, input) {
      return handlers.get(name)(input, { panel: { id: 'p', surface: 'panel', contributionId: 'software-factory' } })
    },
  }
}

function assertNoSecrets(value) {
  const serialized = JSON.stringify(value)
  for (const secret of [
    'ZZ-101',
    'ZZ-102',
    'ctx_running_101',
    'ctx_finished_101',
    'workspace-secret-id-101',
    '/Users/example/secret',
    'zz-101-banner',
    'factory/ZZ-101',
    'example-app',
  ]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret} in ${serialized}`)
  }
}

test('sessions.read validates its input, checks the key and needs the feature', async (t) => {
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
    const answer = await h.call('sessions.read', input)
    assert.equal(answer.state, 'unavailable')
  }
  assert.equal(h.detailCalls.length, 0)

  const notFound = await h.call('sessions.read', { issue: 'ZZ-999' })
  assert.equal(notFound.state, 'not-found')
  assert.equal(notFound.issue, 'ZZ-999')
  assert.equal(h.detailCalls.length, 0)

  const missingFeature = makeHarness({ features: null })
  await flush()
  assert.deepEqual(await missingFeature.call('sessions.read', { issue: 'ZZ-101' }), {
    state: 'unsupported',
  })
  assert.equal(await missingFeature.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'unsupported')
  assert.equal(missingFeature.detailCalls.length, 0)
  deactivate()
})

test('sessions.read answers the allow-listed fields and takes the claim repository', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness()
  await flush()
  const answer = await h.call('sessions.read', { issue: 'ZZ-101' })
  assert.deepEqual(answer, {
    state: 'ok',
    issue: 'ZZ-101',
    sessions: [
      {
        dispatchId: 'ctx_running_101',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:30:00Z',
        running: 'yes',
      },
      {
        dispatchId: 'ctx_finished_101',
        role: 'architect',
        stage: 'architect',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:00:00Z',
        running: 'no',
      },
    ],
    sessionsOmitted: 0,
    historyState: 'complete',
    workspaceKnown: true,
  })
  assert.equal(h.detailCalls.length, 1)
  assert.equal(h.detailCalls[0].issue, 'ZZ-101')
  assert.equal(h.detailCalls[0].repository, 'example-app')
  const logLine = h.logs.find((line) => line.startsWith('sessions.read '))
  assert.match(logLine, /sessions\.read ok durationMs \d+/)
  assertNoSecrets(logLine)
})

test('session.open validates input and returns one word with no id, name or path', async (t) => {
  t.after(() => deactivate())
  const h = makeHarness()
  await flush()
  for (const input of [
    null,
    {},
    { issue: 'ZZ-101' },
    { dispatchId: 'ctx_running_101' },
    { issue: 'ZZ-101', dispatchId: 'bad id!' },
    { issue: 'ZZ-101', dispatchId: 'ctx_running_101', extra: true },
  ]) {
    assert.equal(await h.call('session.open', input), 'unavailable')
  }
  assert.equal(h.detailCalls.length, 0)

  assert.equal(await h.call('session.open', { issue: 'ZZ-999', dispatchId: 'ctx_running_101' }), 'not-found')
  assert.equal(h.detailCalls.length, 0)

  const answer = await h.call('session.open', {
    issue: 'ZZ-101',
    dispatchId: 'ctx_running_101',
  })
  assert.equal(answer, 'opened')
  assert.equal(typeof answer, 'string')
  assertNoSecrets(answer)
  const openCall = h.hostCalls.find((call) => call.method === 'workspace.open')
  assert.deepEqual(openCall, {
    method: 'workspace.open',
    params: { workspaceId: 'workspace-secret-id-101' },
  })
  const listCall = h.hostCalls.find((call) => call.method === 'workspace.list')
  assert.equal(listCall.params, undefined)
  const logLine = h.logs.filter((line) => line.startsWith('session.open ')).pop()
  assert.match(logLine, /session\.open opened durationMs \d+/)
  assertNoSecrets(logLine)
})

test('session.open re-checks the session and reports ended, missing or unchecked workspace', async (t) => {
  t.after(() => deactivate())
  let sessions = [
    {
      dispatchId: 'ctx_running_101',
      role: 'developer',
      stage: 'dev',
      model: 'example-provider/example-model',
      startedAt: '2026-01-15T09:30:00Z',
      running: 'yes',
    },
  ]
  const ended = makeHarness({ runTicketDetail: (call) => Promise.resolve(detailFor(call.issue, sessions)) })
  await flush()
  sessions = [{ ...sessions[0], running: 'no' }]
  assert.equal(await ended.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'opened-session-ended')
  assert.ok(ended.hostCalls.some((call) => call.method === 'workspace.open'))

  sessions = []
  assert.equal(await ended.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'opened-session-ended')

  const missing = makeHarness({
    hostCall(method) {
      if (method === 'workspace.list') return Promise.resolve({ workspaces: [], truncated: false })
      return Promise.resolve({ opened: true })
    },
  })
  await flush()
  assert.equal(await missing.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'workspace-missing')

  const truncated = makeHarness({
    hostCall(method) {
      if (method === 'workspace.list') return Promise.resolve({ workspaces: [], truncated: true })
      return Promise.resolve({ opened: true })
    },
  })
  await flush()
  assert.equal(await truncated.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'workspace-unchecked')

  const refused = makeHarness({
    hostCall(method) {
      if (method === 'workspace.list') return Promise.resolve({ workspaces: [], truncated: false })
      return Promise.reject(new Error('refused'))
    },
  })
  await flush()
  assert.equal(await refused.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'workspace-missing')

  const openRefused = makeHarness({
    hostCall(method) {
      if (method === 'workspace.list') {
        return Promise.resolve({
          workspaces: [
            {
              id: 'id',
              kind: 'worktree',
              name: 'zz-101-banner',
              path: '/tmp/x',
              branch: 'factory/ZZ-101',
              hostId: 'local',
            },
          ],
          truncated: false,
        })
      }
      return Promise.reject(new Error('refused'))
    },
  })
  await flush()
  assert.equal(await openRefused.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' }), 'unavailable')
})

test('detail reads are single flight for one key with a queue depth of one that newer keys supersede', async (t) => {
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

  const first = h.call('sessions.read', { issue: 'ZZ-101' })
  const second = h.call('sessions.read', { issue: 'ZZ-101' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'the same key joins the open read')
  assert.equal(pending.length, 1)

  const waiting102 = h.call('sessions.read', { issue: 'ZZ-102' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'another key waits behind the open read')

  const waiting103 = h.call('sessions.read', { issue: 'ZZ-103' })
  await flush()
  assert.equal(h.detailCalls.length, 1, 'a third key supersedes the waiting one')
  const busy102 = await waiting102
  assert.equal(busy102.state, 'busy')
  assert.equal(busy102.issue, 'ZZ-102')

  pending[0].entry.resolve(detailFor('ZZ-101', []))
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.state, 'ok')
  assert.equal(b.state, 'ok')
  await flush()
  assert.equal(h.detailCalls.length, 2, 'the waiting key starts after the first finishes')
  assert.equal(pending[1].issue, 'ZZ-103')
  pending[1].entry.resolve(detailFor('ZZ-103', []))
  assert.equal((await waiting103).state, 'ok')
})

test('a request for the waiting key joins it instead of superseding it', async (t) => {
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
  const first = h.call('sessions.read', { issue: 'ZZ-101' })
  await flush()
  const waiting = h.call('sessions.read', { issue: 'ZZ-102' })
  await flush()
  const sameWaiting = h.call('sessions.read', { issue: 'ZZ-102' })
  await flush()
  pending[0].entry.resolve(detailFor('ZZ-101', []))
  await first
  await flush()
  assert.equal(pending.length, 2)
  assert.equal(pending[1].issue, 'ZZ-102')
  pending[1].entry.resolve(detailFor('ZZ-102', []))
  const [a, b] = await Promise.all([waiting, sameWaiting])
  assert.equal(a.state, 'ok')
  assert.equal(b.state, 'ok')
  assert.equal(h.detailCalls.length, 2)
})

test('session.open uses the shared single-flight detail read', async (t) => {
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
  const read = h.call('sessions.read', { issue: 'ZZ-101' })
  await flush()
  const open = h.call('session.open', { issue: 'ZZ-101', dispatchId: 'ctx_running_101' })
  await flush()
  assert.equal(h.detailCalls.length, 1)
  pending[0].entry.resolve(
    detailFor('ZZ-101', [
      {
        dispatchId: 'ctx_running_101',
        role: 'developer',
        stage: 'dev',
        model: 'example-provider/example-model',
        startedAt: '2026-01-15T09:30:00Z',
        running: 'yes',
      },
    ]),
  )
  assert.equal((await read).state, 'ok')
  assert.equal(await open, 'opened')
})
