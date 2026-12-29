import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import { runSettingsShow } from '../worker/run-settings.mjs'
import { shapeStatus } from '../worker/shape.mjs'

function flush(rounds = 4) {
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
  const factory =
    options.factory === undefined
      ? { enabled: true, templateCommit: 'abc123', intakePause: null }
      : options.factory
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-15T10:00:00Z',
    features: ['ticket-detail'],
    actions: { approve: true },
    factory,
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
  }
}

function defaultRows(options = {}) {
  return [
    {
      key: 'limits.maxConcurrentImplementations',
      repository: null,
      type: 'integer',
      min: 1,
      max: 20,
      options: null,
      value: 5,
      effective: 5,
      source: 'policy',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
    {
      key: 'limits.maxRemediationAttempts',
      repository: null,
      type: 'integer',
      min: 1,
      max: 5,
      options: null,
      value: 3,
      effective: 3,
      source: 'policy',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
    {
      key: 'allowBotMerge',
      repository: { slug: 'example-app', name: 'Example App' },
      type: 'boolean',
      min: null,
      max: null,
      options: options.mergeOptions ?? [true, false],
      value: options.mergeValue === undefined ? false : options.mergeValue,
      effective: options.mergeEffective === undefined ? false : options.mergeEffective,
      source: 'policy',
      locked: options.mergeLocked === true,
      editable: options.mergeEditable !== false,
      notEditableReason: options.mergeLocked === true ? 'locked' : null,
    },
    {
      key: 'prScreenshots',
      repository: { slug: 'example-app', name: 'Example App' },
      type: 'string',
      min: null,
      max: null,
      options: ['off', 'ui-only', 'always'],
      value: null,
      effective: 'off',
      source: 'default',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
  ]
}

function showResult(options = {}) {
  return {
    state: options.state ?? 'ok',
    reason: options.reason ?? null,
    schemaVersion: 1,
    durationMs: 1,
    shaped:
      options.state && options.state !== 'ok'
        ? null
        : {
            schemaVersion: 1,
            ok: true,
            actionsEnabled: options.actionsEnabled !== false,
            settings: options.rows ?? defaultRows(options),
          },
  }
}

function makeHarness(options = {}) {
  const handlers = new Map()
  const logs = []
  const posts = []
  const calls = {
    status: [],
    show: [],
    set: [],
    pause: [],
  }
  let statusShaped = shapeStatus(rawStatus(options))
  assert.ok(statusShaped, 'invented status shapes cleanly')
  const orca = {
    panels: {
      handle(name, handler) {
        handlers.set(name, handler)
        return { dispose() {} }
      },
      post(name, payload) {
        posts.push({ name, payload })
      },
    },
    host: { call() { return Promise.resolve() } },
    log(message) {
      logs.push(message)
    },
  }
  let currentToggle = options
  const deps = {
    home: '/home/example',
    runStatus(call) {
      if (call && call.remote === true) {
        return { state: 'ok', reason: null, shaped: statusShaped, schemaVersion: 1 }
      }
      calls.status.push(call)
      if (typeof options.runStatus === 'function') return options.runStatus(call, calls.status.length)
      return { state: 'ok', reason: null, shaped: statusShaped, schemaVersion: 1 }
    },
    runSettingsShow(call) {
      calls.show.push(call)
      if (typeof options.runSettingsShow === 'function') return options.runSettingsShow(call, calls.show.length)
      return showResult(currentToggle)
    },
    runSettingsSet(call) {
      calls.set.push(call)
      if (typeof options.runSettingsSet === 'function') return options.runSettingsSet(call, calls.set.length)
      return {
        state: 'ok',
        reason: null,
        schemaVersion: 1,
        durationMs: 1,
        shaped: {
          schemaVersion: 1,
          ok: true,
          changed: true,
          code: null,
          key: call.key,
          repository: call.repo ? { slug: call.repo, name: 'Example App' } : null,
          old: call.old === 'unset' ? null : call.old === 'true' ? true : call.old === 'false' ? false : Number(call.old),
          new: call.new === 'true' ? true : call.new === 'false' ? false : Number(call.new),
          current: null,
          effective: null,
        },
      }
    },
    runOwnerPause(call) {
      calls.pause.push(call)
      if (typeof options.runOwnerPause === 'function') return options.runOwnerPause(call, calls.pause.length)
      return 'done'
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
    posts,
    calls,
    setOptions(next) {
      currentToggle = next
      if (next.factory !== undefined) statusShaped = shapeStatus(rawStatus(next))
    },
    setStatusShaped(next) {
      statusShaped = next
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
  return h
}

test('settings.read returns the shaped rows, supports unsupported, joins one open read and logs no values', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness()
  const answer = await h.call('settings.read', null)
  assert.equal(answer.state, 'ok')
  assert.equal(answer.actionsEnabled, true)
  assert.equal(answer.settings.length, 4)
  assert.equal(h.calls.show.length, 1)
  const line = h.logs.find((entry) => entry.startsWith('settings.read '))
  assert.match(line, /^settings\.read ok durationMs \d+$/)
  for (const leaked of ['limits.', 'example-app', 'Example App', 'off', 'policy']) {
    assert.equal(line.includes(leaked), false, `leaked ${leaked}`)
  }

  const pending = deferred()
  const joining = makeHarness({
    runSettingsShow() {
      return pending.promise
    },
  })
  await flush()
  const first = joining.call('settings.read', null)
  const second = joining.call('settings.read', null)
  assert.equal(joining.calls.show.length, 1)
  pending.resolve(showResult())
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, b)
  assert.equal(a.state, 'ok')
  deactivate()
})

test('settings.read maps unsupported, failed and timed-out reads and busy while changing', async (t) => {
  t.after(() => deactivate())
  for (const [options, expected] of [
    [{ runSettingsShow: () => ({ state: 'missing-command' }) }, 'unsupported'],
    [{ runSettingsShow: () => { throw new Error('boom') } }, 'read-failed'],
    [{ runSettingsShow: () => ({ state: 'timed-out', reason: 'timeout' }) }, 'timed-out'],
    [
      {
        runSettingsShow: () => ({
          state: 'command-error',
          reason: 'policy-unreadable',
          shaped: { schemaVersion: 1, ok: false, actionsEnabled: false, settings: [] },
        }),
      },
      'read-failed',
    ],
  ]) {
    const h = await readyHarness(options)
    const answer = await h.call('settings.read', null)
    assert.equal(answer.state, expected)
    assert.equal(answer.actionsEnabled, false)
    assert.deepEqual(answer.settings, [])
    deactivate()
  }

  const pendingShow = deferred()
  const pendingPauseRun = deferred()
  const busy = await readyHarness({
    runSettingsShow: () => pendingShow.promise,
    runOwnerPause: () => pendingPauseRun.promise,
  })
  const firstRead = busy.call('settings.read', null)
  await flush()
  const pendingPause = busy.call('pause.run', { action: 'stop' })
  await flush()
  assert.equal(busy.calls.pause.length, 1)
  const readWhileChanging = await busy.call('settings.read', null)
  assert.equal(readWhileChanging.state, 'busy')
  pendingPauseRun.resolve('done')
  pendingShow.resolve(showResult())
  await Promise.all([pendingPause, firstRead])
})

test('settings.set validates input before any spawn and refuses bad keys and values', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness()
  const badInputs = [
    [null, 'bad-arguments'],
    [{}, 'bad-arguments'],
    [{ key: 'unknown.key', repository: null, next: '5', shown: '5' }, 'unknown-key'],
    [{ key: 'limits.maxConcurrentImplementations', repository: 'example-app', next: '5', shown: '5' }, 'bad-arguments'],
    [{ key: 'limits.maxConcurrentImplementations', repository: null, next: 'abc', shown: '5' }, 'bad-value'],
    [{ key: 'allowBotMerge', repository: 'example-app', next: 'yes', shown: 'false' }, 'bad-value'],
    [{ key: 'prScreenshots', repository: '../bad', next: 'off', shown: 'unset' }, 'bad-arguments'],
    [{ key: 'prScreenshots', repository: 'example-app', next: 'off', shown: 'unset', extra: 1 }, 'bad-arguments'],
  ]
  for (const [input, expected] of badInputs) {
    const answer = await h.call('settings.set', input)
    assert.equal(answer.state, expected, JSON.stringify(input))
    assert.equal(h.calls.set.length, 0)
    assert.equal(h.calls.show.length, 0)
  }
})

test('settings.set reads show first, takes repo and old from its own read and re-reads after the answer', async (t) => {
  t.after(() => deactivate())
  const firstRows = defaultRows({ mergeValue: null, mergeEffective: false })
  firstRows[2].editable = true
  const secondRows = defaultRows({ mergeValue: true, mergeEffective: true })
  let showCount = 0
  const h = await readyHarness({
    runSettingsShow() {
      showCount += 1
      return showResult({ rows: showCount === 1 ? firstRows : secondRows })
    },
  })
  const answer = await h.call('settings.set', {
    key: 'allowBotMerge',
    repository: 'example-app',
    next: 'true',
    shown: 'unset',
  })
  assert.equal(answer.state, 'ok')
  assert.equal(showCount, 2)
  assert.equal(h.calls.set.length, 1)
  assert.equal(h.calls.set[0].key, 'allowBotMerge')
  assert.equal(h.calls.set[0].repo, 'example-app')
  assert.equal(h.calls.set[0].old, 'unset')
  assert.equal(h.calls.set[0].new, 'true')
  assert.equal(answer.settings[2].value, true)
  assert.equal(h.calls.set[0].signal instanceof AbortSignal, true)
  const line = h.logs.filter((entry) => entry.startsWith('settings.set ')).pop()
  assert.match(line, /^settings\.set ok durationMs \d+$/)
  for (const leaked of ['allowBotMerge', 'example-app', 'true', 'Example App']) {
    assert.equal(line.includes(leaked), false, `leaked ${leaked}`)
  }
})

test('settings.set refuses value-changed, locked, switch-off, approval-not-required and outside ranges without running the command', async (t) => {
  t.after(() => deactivate())
  const cases = [
      { showOptions: {}, input: { key: 'limits.maxConcurrentImplementations', repository: null, next: '6', shown: '4' }, expected: 'value-changed' },
      { showOptions: { mergeLocked: true, mergeValue: false, mergeEffective: false }, input: { key: 'allowBotMerge', repository: 'example-app', next: 'true', shown: 'false' }, expected: 'locked' },
      { showOptions: { actionsEnabled: false }, input: { key: 'limits.maxConcurrentImplementations', repository: null, next: '6', shown: '5' }, expected: 'switch-off' },
      { showOptions: { mergeOptions: [false], mergeValue: false, mergeEffective: false }, input: { key: 'allowBotMerge', repository: 'example-app', next: 'true', shown: 'false' }, expected: 'bad-value' },
      { showOptions: {}, input: { key: 'limits.maxConcurrentImplementations', repository: null, next: '21', shown: '5' }, expected: 'bad-value' },
      { showOptions: {}, input: { key: 'prScreenshots', repository: 'example-app', next: 'sometimes', shown: 'unset' }, expected: 'bad-value', reads: 0 },
      { showOptions: {}, input: { key: 'prScreenshots', repository: 'example-site', next: 'off', shown: 'unset' }, expected: 'value-changed' },
  ]

  for (const { showOptions, input, expected, reads } of cases) {
    let count = 0
    const h = await readyHarness({
      runSettingsShow() {
        count += 1
        return showResult(showOptions)
      },
    })
    const answer = await h.call('settings.set', input)
    assert.equal(answer.state, expected, JSON.stringify(input))
    assert.equal(h.calls.set.length, 0, JSON.stringify(input))
    assert.equal(count, reads === undefined ? 2 : reads, `pre-read and re-read for ${expected}`)
    assert.ok(Array.isArray(answer.settings))
    deactivate()
  }
})

test('settings.set maps command errors to fixed codes and reports a failed re-read without old rows', async (t) => {
  t.after(() => deactivate())
  const commandCases = [
    ['switch-off', 'command-error'],
    ['locked', 'command-error'],
    ['approval-not-required', 'command-error'],
    ['value-changed', 'command-error'],
    ['busy', 'command-error'],
    ['unknown-repository', 'command-error'],
    ['policy-unreadable', 'command-error'],
    ['policy-check-failed', 'command-error'],
    ['write-failed', 'command-error'],
    ['bad-arguments', 'command-error'],
    ['bad-value', 'command-error'],
    ['unknown-key', 'command-error'],
    ['invented-code', 'command-error'],
  ]
  for (const [code, state] of commandCases) {
    let count = 0
    const h = await readyHarness({
      runSettingsShow() {
        count += 1
        return showResult()
      },
      runSettingsSet() {
        return {
          state,
          reason: code,
          schemaVersion: 1,
          durationMs: 1,
          shaped: { schemaVersion: 1, ok: false, changed: false, code, key: 'limits.maxConcurrentImplementations', repository: null },
        }
      },
    })
    const answer = await h.call('settings.set', {
      key: 'limits.maxConcurrentImplementations',
      repository: null,
      next: '6',
      shown: '5',
    })
    assert.equal(answer.state, code === 'invented-code' ? 'unclear' : code)
    assert.equal(count, 2)
    assert.ok(Array.isArray(answer.settings))
    deactivate()
  }

  let showCount = 0
  const failedRefresh = await readyHarness({
    runSettingsShow() {
      showCount += 1
      if (showCount === 1) return showResult()
      return { state: 'timed-out', reason: 'timeout', shaped: null, schemaVersion: null, durationMs: 1 }
    },
  })
  const answer = await failedRefresh.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  assert.equal(answer.state, 'ok')
  assert.equal(answer.settings, null)
  assert.equal(answer.actionsEnabled, false)

  const timedOut = await readyHarness({
    runSettingsSet: () => ({ state: 'timed-out', reason: 'timeout', shaped: null }),
  })
  const timeoutAnswer = await timedOut.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  assert.equal(timeoutAnswer.state, 'timeout')
})

test('settings.set reports policy-unreadable from the real show runner and never the command message', async (t) => {
  t.after(() => deactivate())
  function realShowRunner() {
    const stat = async (target) => {
      if (target === '/home/example/.orca/software-factory/bin/settings.sh') {
        return { isFile: () => true, isDirectory: () => false, mode: 0o755 }
      }
      const error = new Error('ENOENT')
      error.code = 'ENOENT'
      throw error
    }
    const spawn = () => {
      const child = new EventEmitter()
      child.pid = 4321
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => true
      queueMicrotask(() => {
        child.stdout.emit('data', JSON.stringify({
          schemaVersion: 1,
          ok: false,
          changed: false,
          code: 'policy-unreadable',
          message: 'invented command message',
        }))
        child.emit('close', 3)
      })
      return child
    }
    const clock = {
      now: () => 1000,
      setTimeout: () => 1,
      clearTimeout: () => {},
    }
    return runSettingsShow({
      home: '/home/example',
      stat,
      spawn,
      clock,
      env: {},
    })
  }
  const h = await readyHarness({
    runSettingsShow() {
      return realShowRunner()
    },
  })
  const answer = await h.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  assert.equal(answer.state, 'policy-unreadable')
  assert.equal(h.calls.set.length, 0)
  assert.equal(JSON.stringify(answer).includes('invented command message'), false)
})

test('the shared changing gate answers busy for settings and pause and is not queued', async (t) => {
  t.after(() => deactivate())
  const pendingSet = deferred()
  const h = await readyHarness({
    runSettingsSet: () => pendingSet.promise,
  })
  const first = h.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  await flush()
  assert.equal(h.calls.set.length, 1)
  const second = await h.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '7',
    shown: '5',
  })
  assert.equal(second.state, 'busy')
  const pause = await h.call('pause.run', { action: 'start', hours: 1 })
  assert.equal(pause.state, 'busy')
  assert.equal(pause.pauseStateRead, true)
  assert.equal(h.calls.pause.length, 0)
  pendingSet.resolve({
    state: 'ok',
    reason: null,
    schemaVersion: 1,
    durationMs: 1,
    shaped: { schemaVersion: 1, ok: true, changed: true, code: null, key: 'limits.maxConcurrentImplementations', repository: null },
  })
  assert.equal((await first).state, 'ok')
  assert.equal(h.calls.set.length, 1)
})

test('pause.run checks the snapshot, refuses other owners and bad durations and treats null as not paused', async (t) => {
  t.after(() => deactivate())
  const absent = await readyHarness({ factory: { enabled: true, templateCommit: 'abc123' } })
  assert.equal((await absent.call('pause.run', { action: 'start', hours: 1 })).state, 'unsupported')
  assert.equal(absent.calls.pause.length, 0)
  deactivate()

  for (const input of [
    { action: 'start', hours: 2 },
    { action: 'start', hours: '1' },
    { action: 'start' },
    { action: 'stop', hours: 1 },
    { action: 'other' },
    null,
    { action: 'start', hours: 1, extra: true },
  ]) {
    const h = await readyHarness()
    const answer = await h.call('pause.run', input)
    assert.equal(answer.state, 'bad-input', JSON.stringify(input))
    assert.equal(h.calls.pause.length, 0)
    deactivate()
  }

  const otherOwner = await readyHarness({
    factory: {
      enabled: true,
      intakePause: {
        owner: 'orca-factory-update:example',
        reason: 'invented reason',
        setAt: '2026-01-15T09:00:00Z',
        expiresAt: '2026-01-15T13:00:00Z',
      },
    },
  })
  for (const action of [{ action: 'start', hours: 1 }, { action: 'stop' }]) {
    const answer = await otherOwner.call('pause.run', action)
    assert.equal(answer.state, 'other-pause')
    assert.equal(answer.pauseStateRead, true)
  }
  assert.equal(otherOwner.calls.pause.length, 0)
  deactivate()

  const nullPause = await readyHarness()
  const started = await nullPause.call('pause.run', { action: 'start', hours: 4 })
  assert.equal(started.state, 'done')
  assert.equal(nullPause.calls.pause.length, 1)
  assert.equal(nullPause.calls.pause[0].action, 'start')
  assert.equal(nullPause.calls.pause[0].hours, 4)
  assert.equal(started.pauseStateRead, true)
})

test('pause.run starts a fresh status read instead of joining one already running and always re-reads after a command', async (t) => {
  t.after(() => deactivate())
  const oldPending = deferred()
  const pausedShaped = shapeStatus(
    rawStatus({
      factory: {
        enabled: true,
        intakePause: {
          owner: 'owner',
          reason: 'owner paused new work',
          setAt: '2026-01-15T09:00:00Z',
          expiresAt: '2026-01-15T13:00:00Z',
        },
      },
    }),
  )
  const h = await readyHarness({
    runStatus(call, count) {
      if (count === 1) return { state: 'ok', reason: null, shaped: shapeStatus(rawStatus()), schemaVersion: 1 }
      if (count === 2) return oldPending.promise
      return { state: 'ok', reason: null, shaped: pausedShaped, schemaVersion: 1 }
    },
  })
  const oldRead = h.call('status.read', null)
  await flush()
  assert.equal(h.calls.status.length, 2)
  const answer = await h.call('pause.run', { action: 'stop' })
  assert.equal(answer.state, 'done')
  assert.equal(answer.pauseStateRead, true)
  assert.equal(h.calls.status.length, 3)
  assert.ok(h.posts.length >= 1)
  const lastPost = h.posts[h.posts.length - 1]
  assert.equal(lastPost.name, 'status.changed')
  assert.equal(lastPost.payload.snapshot.factory.intakePause.owner, 'owner')
  oldPending.resolve({ state: 'ok', reason: null, shaped: shapeStatus(rawStatus()), schemaVersion: 1 })
  await oldRead
  const line = h.logs.filter((entry) => entry.startsWith('pause.run ')).pop()
  assert.match(line, /^pause\.run done durationMs \d+$/)
  for (const leaked of ['owner', 'stop', 'intakePause', 'example-app']) {
    assert.equal(line.includes(leaked), false, `leaked ${leaked}`)
  }
})

test('pause.run does not report unsupported when the latest status read failed', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness({
    runStatus(call, count) {
      if (count === 1) {
        return { state: 'ok', reason: null, shaped: shapeStatus(rawStatus()), schemaVersion: 1 }
      }
      return { state: 'timed-out', reason: 'timeout', shaped: null, schemaVersion: 1 }
    },
  })
  await h.call('status.read', null)
  const answer = await h.call('pause.run', { action: 'start', hours: 1 })
  assert.equal(answer.state, 'unclear')
  assert.equal(answer.pauseStateRead, false)
  assert.equal(h.calls.pause.length, 0)
})

test('pause.run allows a start when another owners pause has expired', async (t) => {
  t.after(() => deactivate())
  const h = await readyHarness({
    factory: {
      enabled: true,
      templateCommit: 'abc123',
      intakePause: {
        owner: 'orca-factory-update:example',
        reason: 'expired reason',
        setAt: '2026-01-15T08:00:00Z',
        expiresAt: '2026-01-15T09:00:00Z',
      },
    },
  })
  const answer = await h.call('pause.run', { action: 'start', hours: 1 })
  assert.equal(answer.state, 'done')
  assert.equal(answer.pauseStateRead, true)
  assert.equal(h.calls.pause.length, 1)
  assert.equal(h.calls.pause[0].action, 'start')
  assert.equal(h.calls.pause[0].hours, 1)
})

test('settings.set refuses a repository slug shared by two project rows', async (t) => {
  t.after(() => deactivate())
  const rows = defaultRows()
  rows.push({
    ...rows[2],
    repository: { slug: 'example-app', name: 'Second App' },
    value: false,
    effective: false,
  })
  const h = await readyHarness({ rows })
  const answer = await h.call('settings.set', {
    key: 'allowBotMerge',
    repository: 'example-app',
    next: 'true',
    shown: 'false',
  })
  assert.equal(answer.state, 'value-changed')
  assert.equal(h.calls.set.length, 0)
})

test('pause.run maps missing commands, failures and other owners from the command', async (t) => {
  t.after(() => deactivate())
  for (const [word, expected] of [
    ['missing-command', 'missing-command'],
    ['other-pause', 'other-pause'],
    ['failed', 'failed'],
    ['timed-out', 'timed-out'],
    ['unclear', 'unclear'],
    ['bad-input', 'unclear'],
  ]) {
    const h = await readyHarness({
      runOwnerPause: () => word,
    })
    const answer = await h.call('pause.run', { action: 'start', hours: 1 })
    assert.equal(answer.state, expected)
    assert.equal(answer.pauseStateRead, true)
    deactivate()
  }
})

test('deactivate aborts a running setting or pause with the same 30 second grace', async (t) => {
  t.after(() => deactivate())
  const settingAborted = deferred()
  const h = await readyHarness({
    runSettingsSet(call) {
      return new Promise((resolve) => {
        call.signal.addEventListener('abort', () => {
          settingAborted.resolve()
          resolve({ state: 'aborted', reason: 'aborted', shaped: null })
        })
      })
    },
  })
  const pendingSet = h.call('settings.set', {
    key: 'limits.maxConcurrentImplementations',
    repository: null,
    next: '6',
    shown: '5',
  })
  await flush()
  deactivate()
  await settingAborted.promise
  const setAnswer = await pendingSet
  assert.equal(setAnswer.state, 'unclear')
  assert.equal(h.calls.show.length, 1)
  deactivate()

  const pauseAborted = deferred()
  const p = await readyHarness({
    runOwnerPause(call) {
      return new Promise((resolve) => {
        call.signal.addEventListener('abort', () => {
          pauseAborted.resolve()
          resolve('unclear')
        })
      })
    },
  })
  const pendingPause = p.call('pause.run', { action: 'start', hours: 1 })
  await flush()
  const statusCallsBefore = p.calls.status.length
  deactivate()
  await pauseAborted.promise
  const pauseAnswer = await pendingPause
  assert.equal(pauseAnswer.state, 'unclear')
  assert.equal(pauseAnswer.pauseStateRead, false)
  assert.equal(p.calls.status.length, statusCallsBefore)
})
