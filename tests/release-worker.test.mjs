import assert from 'node:assert/strict'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { shapeStatus } from '../worker/shape.mjs'

const HOME = '/home/example'

function flush(rounds = 6) {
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
    features:
      options.features === undefined
        ? ['ticket-detail', 'ticket-detail-remote', 'owner-approve', 'owner-release']
        : options.features,
    actions: { approve: true },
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
    claims: [],
    ownerQueue: [],
    sweeps: [],
    recent: [],
    sources: [],
    ...options.raw,
  }
}

function listShaped(overrides = {}) {
  return {
    ok: true,
    code: 'ok',
    generatedAt: '2026-01-15T10:00:00Z',
    releaseEnabled: true,
    blockersComplete: true,
    failedProjects: [],
    total: 1,
    tickets: [
      {
        key: 'ZZ-201',
        title: 'An invented ticket',
        url: 'https://linear.app/example/issue/ZZ-201',
        project: 'Example App',
        state: 'Todo',
        blockers: [],
        needsHuman: false,
        questions: [],
        questionsOmitted: 0,
        questionsNote: false,
        releasable: true,
      },
    ],
    ...overrides,
  }
}

function listResult(overrides = {}) {
  return {
    state: 'ok',
    reason: null,
    shaped: listShaped(overrides),
    schemaVersion: 1,
    durationMs: 1,
  }
}

function releaseResult(state, code, shapedOverrides = {}) {
  const ok = state === 'ok'
  const shaped = {
    ok,
    changed: ok,
    code,
    ticket: 'ZZ-201',
    steps: { state: 'done', planApproval: 'done', agentReady: 'done' },
    remainingExcludedLabels: [],
    remainingExcludedLabelsOmitted: 0,
    ...shapedOverrides,
  }
  return {
    state,
    reason: ok ? null : code,
    shaped,
    schemaVersion: 1,
    durationMs: 1,
  }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const listCalls = []
  const releaseCalls = []
  const statusCalls = []
  let intervalCallback = null
  let currentFeatures = options.features
  const statusState = {
    shaped: shapeStatus(rawStatus(currentFeatures === undefined ? {} : { features: currentFeatures })),
  }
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
      statusCalls.push(true)
      return { state: 'ok', reason: null, shaped: statusState.shaped, schemaVersion: 1 }
    },
    setInterval(callback) {
      intervalCallback = callback
      return { unref() {} }
    },
    clearInterval() {},
    ...(options.deps || {}),
  }
  deps.runReleaseList = (call) => {
    listCalls.push(call)
    if (typeof options.runReleaseList === 'function') return options.runReleaseList(call, listCalls.length)
    return listResult()
  }
  deps.runOwnerRelease = (call) => {
    releaseCalls.push(call)
    if (typeof options.runOwnerRelease === 'function') return options.runOwnerRelease(call, releaseCalls.length)
    return releaseResult('ok', 'released')
  }
  activate(orca, deps)
  return {
    handlers,
    logs,
    listCalls,
    releaseCalls,
    statusCalls,
    call(name, input) {
      const handler = handlers.get(name)
      assert.ok(handler, `handler ${name} is registered`)
      return handler(input, { panel: { surface: 'editor' } })
    },
    tickTimer() {
      if (intervalCallback) intervalCallback()
    },
    setFeatures(features) {
      currentFeatures = features
      statusState.shaped = shapeStatus(
        rawStatus(features === undefined ? {} : { features }),
      )
    },
  }
}

test('missing feature runs no list command and both handlers answer unsupported', async () => {
  const harness = makeHarness({ features: ['ticket-detail', 'owner-approve'] })
  await flush()
  assert.equal(harness.call('release.list.start', null).state, 'unsupported')
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'unsupported')
  await flush()
  assert.equal(harness.listCalls.length, 0)
  assert.equal(harness.releaseCalls.length, 0)
  const read = harness.call('release.read', null)
  assert.equal(read.list.answer.state, 'unsupported')
  assert.equal(read.list.reading, false)
  assert.equal(read.run, null)
  deactivate()
})

test('the release gate returns bad-input, unsupported, busy, not-listed, switch-off and not-releasable in order', async () => {
  let list = listResult()
  let releaseDeferred = null
  const harness = makeHarness({
    runReleaseList: () => list,
    runOwnerRelease: () => {
      releaseDeferred = deferred()
      return releaseDeferred.promise
    },
  })
  await flush()
  for (const input of [null, {}, { issue: 'ZZ-201', extra: true }, { issue: 'zz-201' }, { issue: 'ZZ 201' }, { issue: null }]) {
    assert.equal(harness.call('release.run', input).state, 'bad-input', JSON.stringify(input))
  }
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'not-listed')

  harness.call('release.list.start', null)
  await flush()
  assert.equal(harness.listCalls.length, 1)
  assert.equal(harness.call('release.run', { issue: 'ZZ-999' }).state, 'not-listed')

  list = listResult({ releaseEnabled: false })
  harness.call('release.list.start', null)
  await flush()
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'switch-off')

  list = listResult({
    releaseEnabled: true,
    tickets: [listShaped().tickets[0], { ...listShaped().tickets[0], key: 'ZZ-202', releasable: false, needsHuman: true }],
    total: 2,
  })
  harness.call('release.list.start', null)
  await flush()
  assert.equal(harness.call('release.run', { issue: 'ZZ-202' }).state, 'not-releasable')

  const started = harness.call('release.run', { issue: 'ZZ-201' })
  assert.equal(started.state, 'started')
  assert.equal(typeof started.runId, 'string')
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'busy')
  await flush()
  assert.equal(harness.releaseCalls.length, 1)
  releaseDeferred.resolve(releaseResult('ok', 'released'))
  await flush()

  harness.call('release.list.start', null)
  await flush()
  harness.call('release.list.start', null)
  await flush()
  const missing = makeHarness({
    runReleaseList: () => ({ state: 'missing-command', reason: 'missing-command', shaped: null, schemaVersion: null, durationMs: 1 }),
  })
  await flush()
  missing.call('release.list.start', null)
  await flush()
  assert.equal(missing.call('release.run', { issue: 'ZZ-201' }).state, 'unsupported')
  deactivate()
  deactivate()
})

test('two list starts join one child and a failing read does not replace the gate list', async () => {
  let firstList = deferred()
  const harness = makeHarness({
    runReleaseList: () => firstList.promise,
  })
  await flush()
  assert.equal(harness.call('release.list.start', null).state, 'started')
  assert.equal(harness.call('release.list.start', null).state, 'started')
  await flush()
  assert.equal(harness.listCalls.length, 1)
  assert.equal(harness.call('release.read', null).list.reading, true)
  firstList.resolve(listResult())
  await flush()
  const read = harness.call('release.read', null)
  assert.equal(read.list.reading, false)
  assert.equal(read.list.answer.state, 'ok')
  assert.equal(read.list.answer.tickets[0].key, 'ZZ-201')

  let secondList = deferred()
  firstList = secondList
  harness.call('release.list.start', null)
  assert.equal(harness.call('release.read', null).list.answer.state, 'ok', 'old rows stay while reading')
  secondList.resolve({
    state: 'command-error',
    reason: 'linear-unreadable',
    shaped: listShaped({
      ok: false,
      code: 'linear-unreadable',
      tickets: null,
      total: null,
      failedProjects: ['Example App'],
    }),
    schemaVersion: 1,
    durationMs: 1,
  })
  await flush()
  const failed = harness.call('release.read', null)
  assert.equal(failed.list.answer.state, 'read-failed')
  assert.deepEqual(failed.list.answer.failedProjects, ['Example App'])
  assert.equal(failed.list.answer.tickets, null)
  assert.equal(failed.list.answer.total, null)
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'started', 'the gate keeps using the last good list after a failed read')
  deactivate()
})

test('list reads that overlap a release are discarded and one new read runs after the release', async () => {
  const lists = []
  const releaseGate = deferred()
  const harness = makeHarness({
    runReleaseList: () => {
      const item = deferred()
      lists.push(item)
      return item.promise
    },
    runOwnerRelease: () => releaseGate.promise,
  })
  await flush()
  harness.call('release.list.start', null)
  await flush()
  lists[0].resolve(listResult())
  await flush()
  assert.equal(lists.length, 1)

  harness.call('release.list.start', null)
  await flush()
  assert.equal(lists.length, 2)
  const started = harness.call('release.run', { issue: 'ZZ-201' })
  assert.equal(started.state, 'started')
  await flush()
  assert.equal(harness.releaseCalls.length, 1)
  assert.equal(harness.call('release.list.start', null).state, 'started')
  assert.equal(lists.length, 2, 'a list start during a release starts no child')
  lists[1].resolve(
    listResult({
      tickets: [{ ...listShaped().tickets[0], state: 'Changed Old State' }],
    }),
  )
  await flush()
  assert.equal(lists.length, 2, 'no read starts while the release still runs')
  releaseGate.resolve(releaseResult('ok', 'released'))
  await flush()
  assert.equal(lists.length, 3, 'exactly one new read starts after the release')
  lists[2].resolve(listResult({ tickets: [], total: 0 }))
  await flush()
  const read = harness.call('release.read', null)
  assert.equal(read.list.answer.state, 'ok')
  assert.equal(read.list.answer.tickets.length, 0)
  assert.equal(read.run.running, false)
  assert.equal(read.run.answer.state, 'released')
  deactivate()
})

test('a release success removes the key from the gate list and a new list read starts once', async () => {
  const lists = []
  const harness = makeHarness({
    runReleaseList: () => {
      const item = deferred()
      lists.push(item)
      return item.promise
    },
    runOwnerRelease: () => releaseResult('ok', 'released', { remainingExcludedLabels: ['security'] }),
  })
  await flush()
  harness.call('release.list.start', null)
  await flush()
  lists[0].resolve(listResult())
  await flush()
  const started = harness.call('release.run', { issue: 'ZZ-201' })
  assert.equal(started.state, 'started')
  await flush()
  assert.equal(lists.length, 2)
  const read = harness.call('release.read', null)
  assert.equal(read.list.answer.state, 'ok')
  assert.equal(read.list.answer.tickets.length, 0)
  assert.equal(read.list.answer.total, 0)
  assert.equal(read.run.answer.state, 'released')
  assert.deepEqual(read.run.answer.remainingExcludedLabels, ['security'])
  assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'not-listed')
  lists[1].resolve(listResult({ tickets: [], total: 0 }))
  await flush()
  assert.equal(lists.length, 2)
  deactivate()
})

test('a release failure leaves the key listed and maps every worker result word', async () => {
  const cases = [
    [releaseResult('command-error', 'partly-released', { ok: false }), 'partly-released'],
    [releaseResult('command-error', 'release-failed', { ok: false, changed: false }), 'release-failed'],
    [releaseResult('command-error', 'needs-human', { ok: false, changed: false }), 'needs-human'],
    [releaseResult('command-error', 'idea', { ok: false, changed: false }), 'idea'],
    [releaseResult('command-error', 'switch-off', { ok: false, changed: false }), 'switch-off'],
    [releaseResult('command-error', 'already-started', { ok: false, changed: false }), 'already-started'],
    [releaseResult('command-error', 'update-running', { ok: false, changed: false }), 'update-running'],
    [{ state: 'timed-out', reason: 'timeout', shaped: null, schemaVersion: null, durationMs: 1 }, 'timed-out'],
    [{ state: 'missing-command', reason: 'missing-command', shaped: null, schemaVersion: null, durationMs: 1 }, 'unsupported'],
    [{ state: 'bad-output', reason: 'shape-rejected', shaped: null, schemaVersion: null, durationMs: 1 }, 'unclear'],
    [{ state: 'aborted', reason: 'aborted', shaped: null, schemaVersion: null, durationMs: 1 }, 'unclear'],
  ]
  for (const [result, word] of cases) {
    const harness = makeHarness({
      runReleaseList: () => listResult(),
      runOwnerRelease: () => result,
    })
    await flush()
    harness.call('release.list.start', null)
    await flush()
    assert.equal(harness.call('release.run', { issue: 'ZZ-201' }).state, 'started')
    await flush()
    const read = harness.call('release.read', null)
    assert.equal(read.run.answer.state, word, JSON.stringify(result))
    assert.equal(read.list.answer.tickets.length, 1, 'the failed ticket stays listed')
    deactivate()
  }
})

test('the 60 second timer starts no release read and a slow list does not delay status.read', async () => {
  let listRead = deferred()
  const harness = makeHarness({
    runReleaseList: () => listRead.promise,
  })
  await flush()
  const statusBefore = harness.statusCalls.length
  harness.call('release.list.start', null)
  await flush()
  assert.equal(harness.listCalls.length, 1)
  const status = await harness.call('status.read', null)
  assert.equal(status.state, 'ok')
  assert.ok(harness.statusCalls.length >= statusBefore)
  harness.tickTimer()
  harness.tickTimer()
  await flush()
  assert.equal(harness.listCalls.length, 1, 'the timer starts no list read')
  listRead.resolve(listResult())
  await flush()
  harness.tickTimer()
  await flush()
  assert.equal(harness.listCalls.length, 1)
  deactivate()
})

test('deactivate aborts both the list read and the release and starts no read after the abort', async () => {
  let listSignal = null
  let releaseSignal = null
  const releaseGate = deferred()
  const harness = makeHarness({
    runReleaseList: (call) => {
      listSignal = call.signal
      return listResult()
    },
    runOwnerRelease: (call) => {
      releaseSignal = call.signal
      return releaseGate.promise
    },
  })
  await flush()
  harness.call('release.list.start', null)
  await flush()
  assert.equal(listSignal.aborted, false)
  harness.call('release.run', { issue: 'ZZ-201' }).state
  await flush()
  assert.equal(releaseSignal.aborted, false)
  deactivate()
  assert.equal(releaseSignal.aborted, true)
  releaseGate.resolve(releaseResult('ok', 'released'))
  await flush()
  assert.equal(harness.listCalls.length, 1, 'no list read follows an aborted release')

  const listOnly = makeHarness({
    runReleaseList: (call) => {
      listSignal = call.signal
      return new Promise(() => {})
    },
  })
  await flush()
  listOnly.call('release.list.start', null)
  await flush()
  assert.equal(listSignal.aborted, false)
  deactivate()
  assert.equal(listSignal.aborted, true)
})

test('logs contain only the handler, word and duration, never a key, title or project', async () => {
  const harness = makeHarness({
    runReleaseList: () => listResult(),
    runOwnerRelease: () => releaseResult('ok', 'released'),
  })
  await flush()
  harness.call('release.list.start', null)
  await flush()
  harness.call('release.run', { issue: 'ZZ-201' })
  await flush()
  const text = harness.logs.join('\n')
  assert.match(text, /release\.list\.start started durationMs \d+/)
  assert.match(text, /release\.run started durationMs \d+/)
  assert.doesNotMatch(text, /ZZ-201|An invented ticket|Example App|linear\.app/)
  for (const line of harness.logs.filter((item) => item.startsWith('release.'))) {
    assert.match(line, /^release\.[a-z.]+ [a-z-]+ durationMs \d+$/)
  }
  deactivate()
})
