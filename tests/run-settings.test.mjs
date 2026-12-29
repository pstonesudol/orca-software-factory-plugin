import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  MAX_SETTINGS_OUTPUT_BYTES,
  SETTINGS_KILL_GRACE_MS,
  SETTINGS_SET_TIMEOUT_MS,
  SETTINGS_SHOW_TIMEOUT_MS,
  resolveSettingsPath,
  runSettingsSet,
  runSettingsShow,
} from '../worker/run-settings.mjs'

const HOME = '/home/example'
const SETTINGS_PATH = resolveSettingsPath(HOME)
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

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

function makeStat(options = {}) {
  const { exists = true, isFile = true, executable = true } = options
  return async (target) => {
    if (target === SETTINGS_PATH) {
      if (!exists) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return {
        isFile: () => isFile,
        isDirectory: () => false,
        mode: executable ? 0o755 : 0o644,
      }
    }
    if (EXISTING_DIRS.includes(target)) {
      return { isFile: () => false, isDirectory: () => true, mode: 0o755 }
    }
    const error = new Error('ENOENT')
    error.code = 'ENOENT'
    throw error
  }
}

function makeSpawn(behavior) {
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
    const next = Array.isArray(behavior) ? behavior.shift() : behavior
    queueMicrotask(() => {
      if (typeof next === 'function') next(child, record)
    })
    return child
  }
  return { spawn, calls }
}

const showAnswer = {
  schemaVersion: 1,
  ok: true,
  actionsEnabled: true,
  settings: [
    {
      key: 'limits.maxConcurrentImplementations',
      repository: null,
      type: 'integer',
      min: 1,
      max: 20,
      value: 5,
      effective: 5,
      source: 'policy',
      locked: false,
      editable: true,
      notEditableReason: null,
    },
  ],
}

const setAnswer = {
  schemaVersion: 1,
  ok: true,
  changed: true,
  key: 'limits.maxConcurrentImplementations',
  repository: null,
  old: 5,
  new: 6,
  effective: 6,
  message: 'invented command message',
}

function baseDeps(behaviors) {
  const fakeClock = makeClock()
  const spawning = makeSpawn(behaviors)
  return {
    spawning,
    fakeClock,
    deps: {
      home: HOME,
      stat: makeStat(),
      spawn: spawning.spawn,
      clock: fakeClock.clock,
      env: { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    },
  }
}

test('show uses the frozen show --json list with a 20 second limit and shapes the answer', async () => {
  const { deps, spawning } = baseDeps((child) => {
    child.stdout.emit('data', JSON.stringify(showAnswer))
    child.emit('close', 0)
  })
  const result = await runSettingsShow(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.shaped.actionsEnabled, true)
  assert.equal(result.shaped.settings[0].effective, 5)
  assert.equal(spawning.calls.length, 1)
  assert.equal(spawning.calls[0].command, SETTINGS_PATH)
  assert.deepEqual(spawning.calls[0].args, ['show', '--json'])
  assert.equal(spawning.calls[0].options.shell, false)
  assert.equal(Object.prototype.hasOwnProperty.call(spawning.calls[0].options.env, 'SECRET_TOKEN'), false)
  assert.equal(JSON.stringify(result).includes('invented'), false)
  assert.equal(SETTINGS_SHOW_TIMEOUT_MS, 20000)
  assert.equal(MAX_SETTINGS_OUTPUT_BYTES, 1000000)
})

test('set uses the frozen argument order for a factory limit and a project setting', async () => {
  const limit = baseDeps((child) => {
    child.stdout.emit('data', JSON.stringify(setAnswer))
    child.emit('close', 0)
  })
  const limitResult = await runSettingsSet({
    ...limit.deps,
    key: 'limits.maxConcurrentImplementations',
    old: '5',
    new: '6',
  })
  assert.equal(limitResult.state, 'ok')
  assert.equal(limitResult.shaped.changed, true)
  assert.equal(JSON.stringify(limitResult).includes('invented command message'), false)
  assert.deepEqual(limit.spawning.calls[0].args, [
    'set',
    '--json',
    '--key',
    'limits.maxConcurrentImplementations',
    '--old',
    '5',
    '--new',
    '6',
  ])

  const project = baseDeps((child) => {
    child.stdout.emit('data', JSON.stringify({
      schemaVersion: 1,
      ok: true,
      changed: true,
      key: 'allowBotMerge',
      repository: { slug: 'example-app', name: 'Example App' },
      old: false,
      new: true,
      effective: true,
    }))
    child.emit('close', 0)
  })
  const projectResult = await runSettingsSet({
    ...project.deps,
    key: 'allowBotMerge',
    repo: 'example-app',
    old: 'false',
    new: 'true',
  })
  assert.equal(projectResult.state, 'ok')
  assert.deepEqual(project.spawning.calls[0].args, [
    'set',
    '--json',
    '--key',
    'allowBotMerge',
    '--repo',
    'example-app',
    '--old',
    'false',
    '--new',
    'true',
  ])
  assert.equal(SETTINGS_SET_TIMEOUT_MS, 60000)
  assert.equal(SETTINGS_KILL_GRACE_MS, 30000)
})

test('refused inputs spawn nothing', async () => {
  const cases = [
    { key: 'limits.maxConcurrentImplementations', old: '5', new: '6', repo: 'example-app' },
    { key: 'limits.maxConcurrentImplementations', old: '5', new: '0' },
    { key: 'limits.maxConcurrentImplementations', old: '5', new: '21' },
    { key: 'limits.maxConcurrentImplementations', old: 'x', new: '5' },
    { key: 'limits.maxRemediationAttempts', old: '3', new: '6' },
    { key: 'allowBotMerge', repo: '../bad', old: 'false', new: 'true' },
    { key: 'allowBotMerge', old: 'false', new: 'yes' },
    { key: 'allowBotMerge', old: 'maybe', new: 'true' },
    { key: 'prScreenshots', repo: 'example-app', old: 'unset', new: 'sometimes' },
    { key: 'prScreenshots', repo: 'example-app', old: 'bad', new: 'off' },
    { key: 'unknown', old: '1', new: '2' },
    { key: 'prScreenshots', repo: 'x'.repeat(65), old: 'unset', new: 'off' },
  ]
  for (const input of cases) {
    const { deps, spawning } = baseDeps(() => {})
    const result = await runSettingsSet({ ...deps, ...input })
    assert.equal(result.state, 'bad-input', JSON.stringify(input))
    assert.equal(spawning.calls.length, 0, JSON.stringify(input))
  }
})

test('a stored limit above the maximum is accepted as --old while --new stays inside min and max', async () => {
  const { deps, spawning } = baseDeps((child) => {
    child.stdout.emit('data', JSON.stringify({
      schemaVersion: 1,
      ok: true,
      changed: true,
      key: 'limits.maxRemediationAttempts',
      repository: null,
      old: 10,
      new: 5,
      effective: 5,
    }))
    child.emit('close', 0)
  })
  const result = await runSettingsSet({
    ...deps,
    key: 'limits.maxRemediationAttempts',
    repo: null,
    old: '10',
    new: '5',
  })
  assert.equal(result.state, 'ok')
  assert.equal(spawning.calls.length, 1)
  assert.deepEqual(spawning.calls[0].args, [
    'set',
    '--json',
    '--key',
    'limits.maxRemediationAttempts',
    '--old',
    '10',
    '--new',
    '5',
  ])

  for (const old of ['01', '-1', '1000', 'ten', '']) {
    const refused = baseDeps(() => {})
    const answer = await runSettingsSet({
      ...refused.deps,
      key: 'limits.maxConcurrentImplementations',
      repo: null,
      old,
      new: '5',
    })
    assert.equal(answer.state, 'bad-input', old)
    assert.equal(refused.spawning.calls.length, 0, old)
  }
})

test('every settings exit code maps and a missing command or timeout is reported', async () => {
  for (const [code, errorCode] of [
    [1, 'switch-off'],
    [2, 'bad-arguments'],
    [3, 'policy-unreadable'],
  ]) {
    const { deps } = baseDeps((child) => {
      child.stdout.emit('data', JSON.stringify({
        schemaVersion: 1,
        ok: false,
        changed: false,
        code: errorCode,
        message: 'invented command message',
      }))
      child.emit('close', code)
    })
    const result = await runSettingsSet({
      ...deps,
      key: 'limits.maxConcurrentImplementations',
      old: '5',
      new: '6',
    })
    assert.equal(result.state, 'command-error')
    assert.equal(result.reason, errorCode)
    assert.equal(result.shaped.code, errorCode)
    assert.equal(JSON.stringify(result).includes('invented command message'), false)
  }

  const missing = baseDeps(() => {})
  missing.deps.stat = makeStat({ exists: false })
  const missingResult = await runSettingsShow(missing.deps)
  assert.equal(missingResult.state, 'missing-command')
  assert.equal(missing.spawning.calls.length, 0)

  const timeout = baseDeps(() => {})
  const pending = runSettingsShow(timeout.deps)
  await new Promise((resolve) => setImmediate(resolve))
  timeout.fakeClock.advance(SETTINGS_SHOW_TIMEOUT_MS)
  assert.deepEqual(timeout.spawning.calls[0].signals, ['SIGTERM'])
  timeout.fakeClock.advance(2000 - 1)
  assert.deepEqual(timeout.spawning.calls[0].signals, ['SIGTERM'])
  timeout.fakeClock.advance(1)
  assert.deepEqual(timeout.spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  timeout.spawning.calls[0].child.emit('close', null)
  const timedOut = await pending
  assert.equal(timedOut.state, 'timed-out')
})

test('show maps an error exit carrying a code and keeps the allow-listed code on the shaped payload', async () => {
  const { deps } = baseDeps((child) => {
    child.stdout.emit('data', JSON.stringify({
      schemaVersion: 1,
      ok: false,
      changed: false,
      code: 'policy-unreadable',
      message: 'invented command message',
    }))
    child.emit('close', 3)
  })
  const result = await runSettingsShow(deps)
  assert.equal(result.state, 'command-error')
  assert.equal(result.reason, 'policy-unreadable')
  assert.equal(result.shaped.code, 'policy-unreadable')
  assert.equal(JSON.stringify(result).includes('invented command message'), false)
})

test('a set answer keeps going after the leader closes early while a child lives', async () => {
  const { deps, spawning, fakeClock } = baseDeps(() => {})
  const signals = []
  let groupAlive = true
  deps.killProcess = (pid, signal) => {
    if (signal === 0) {
      if (!groupAlive) {
        const error = new Error('ESRCH')
        error.code = 'ESRCH'
        throw error
      }
      return true
    }
    signals.push([pid, signal])
    if (signal === 'SIGKILL') groupAlive = false
    return true
  }
  const pending = runSettingsSet({
    ...deps,
    key: 'limits.maxConcurrentImplementations',
    old: '5',
    new: '6',
  })
  await new Promise((resolve) => setImmediate(resolve))
  fakeClock.advance(SETTINGS_SET_TIMEOUT_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(1)
  let settled = false
  pending.then(() => {
    settled = true
  })
  spawning.calls[0].child.emit('close', null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  assert.equal(settled, false)
  groupAlive = false
  fakeClock.advance(100)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(SETTINGS_KILL_GRACE_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
})
