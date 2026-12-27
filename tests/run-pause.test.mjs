import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  PAUSE_KILL_GRACE_MS,
  PAUSE_TIMEOUT_MS,
  resolvePausePath,
  runOwnerPause,
} from '../worker/run-pause.mjs'

const HOME = '/home/example'
const PAUSE_PATH = resolvePausePath(HOME)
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
  const { exists = true, executable = true } = options
  return async (target) => {
    if (target === PAUSE_PATH) {
      if (!exists) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return { isFile: () => exists, isDirectory: () => false, mode: executable ? 0o755 : 0o644 }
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

function baseDeps(behaviors, stat) {
  const fakeClock = makeClock()
  const spawning = makeSpawn(behaviors)
  return {
    spawning,
    fakeClock,
    deps: {
      home: HOME,
      stat: stat ?? makeStat(),
      spawn: spawning.spawn,
      clock: fakeClock.clock,
      env: { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    },
  }
}

test('owner-pause start 1, 4 and 12 and stop use the frozen argument lists and discard text', async () => {
  for (const hours of [1, 4, 12]) {
    const { deps, spawning } = baseDeps((child) => {
      child.stdout.emit('data', 'new work is paused until 2026-01-15T13:00:00Z\n')
      child.stderr.emit('data', 'invented secret stderr\n')
      child.emit('close', 0)
    })
    const result = await runOwnerPause({ ...deps, action: 'start', hours })
    assert.equal(result, 'done')
    assert.equal(spawning.calls.length, 1)
    assert.equal(spawning.calls[0].command, PAUSE_PATH)
    assert.deepEqual(spawning.calls[0].args, ['start', String(hours)])
    assert.equal(spawning.calls[0].options.shell, false)
    assert.equal(Object.prototype.hasOwnProperty.call(spawning.calls[0].options.env, 'SECRET_TOKEN'), false)
  }

  const stop = baseDeps((child) => {
    child.stdout.emit('data', 'new work is no longer paused\n')
    child.emit('close', 0)
  })
  assert.equal(await runOwnerPause({ ...stop.deps, action: 'stop' }), 'done')
  assert.deepEqual(stop.spawning.calls[0].args, ['stop'])
})

test('every other duration or malformed pause input is refused before a spawn', async () => {
  const inputs = [
    { action: 'start', hours: 0 },
    { action: 'start', hours: 2 },
    { action: 'start', hours: 24 },
    { action: 'start', hours: '1' },
    { action: 'start' },
    { action: 'stop', hours: 1 },
    { action: 'other' },
    { action: null },
    {},
  ]
  for (const input of inputs) {
    const { deps, spawning } = baseDeps(() => {})
    const result = await runOwnerPause({ ...deps, ...input })
    assert.equal(result, 'bad-input', JSON.stringify(input))
    assert.equal(spawning.calls.length, 0, JSON.stringify(input))
  }
})

test('exit codes 0, 1 and 2 map to done, other-pause and failed and other codes are unclear', async () => {
  for (const [code, expected] of [
    [0, 'done'],
    [1, 'other-pause'],
    [2, 'failed'],
    [3, 'unclear'],
    [null, 'unclear'],
  ]) {
    const { deps } = baseDeps((child) => {
      child.stdout.emit('data', 'owned by someone else, message text\n')
      child.emit('close', code)
    })
    const result = await runOwnerPause({ ...deps, action: 'stop' })
    assert.equal(result, expected)
  }
})

test('the pause command gets 120 seconds, a 30 second stop grace and missing-command is reported', async () => {
  const { deps, spawning, fakeClock } = baseDeps(() => {})
  const pending = runOwnerPause({ ...deps, action: 'start', hours: 4 })
  await new Promise((resolve) => setImmediate(resolve))
  fakeClock.advance(PAUSE_TIMEOUT_MS - 1)
  assert.deepEqual(spawning.calls[0].signals, [])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(PAUSE_KILL_GRACE_MS - 1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  spawning.calls[0].child.emit('close', null)
  assert.equal(await pending, 'timed-out')
  assert.equal(PAUSE_TIMEOUT_MS, 120000)
  assert.equal(PAUSE_KILL_GRACE_MS, 30000)

  const missing = baseDeps(() => {}, makeStat({ exists: false }))
  assert.equal(await runOwnerPause({ ...missing.deps, action: 'stop' }), 'missing-command')
  assert.equal(missing.spawning.calls.length, 0)
})
