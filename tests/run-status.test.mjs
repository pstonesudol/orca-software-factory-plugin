import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import activate from '../worker/index.mjs'
import {
  KILL_GRACE_MS,
  MAX_OUTPUT_BYTES,
  TIMEOUT_MS,
  resolveStatusPath,
  runStatus,
} from '../worker/run-status.mjs'

const HOME = '/home/example'
const STATUS_PATH = resolveStatusPath(HOME)
const sample = JSON.parse(
  readFileSync(new URL('./fixtures/status-sample.json', import.meta.url), 'utf8'),
)
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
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

function makeStat(options = {}) {
  const {
    exists = true,
    isFile = true,
    executable = true,
    dirs = EXISTING_DIRS,
  } = options
  return async (target) => {
    if (target === STATUS_PATH) {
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
    if (dirs.includes(target)) {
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

function okBehavior(child) {
  child.stdout.emit('data', JSON.stringify(sample))
  child.emit('close', 0)
}

function baseDeps(overrides = {}) {
  const fakeClock = makeClock()
  const spawning = makeSpawn(overrides.behaviors ?? okBehavior)
  const deps = {
    home: HOME,
    stat: overrides.stat ?? makeStat(),
    spawn: spawning.spawn,
    clock: fakeClock.clock,
    env: overrides.env ?? { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
  }
  return { deps, spawning, fakeClock }
}

function assertNoLeak(result, extraSecrets = []) {
  for (const key of ['stdout', 'stderr', 'path', 'statusPath', 'command', 'args', 'cmd', 'env']) {
    assert.equal(Object.prototype.hasOwnProperty.call(result, key), false, `unexpected key ${key}`)
  }
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(STATUS_PATH), false)
  assert.equal(serialized.includes('invented worker prompt'), false)
  for (const secret of extraSecrets) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`)
  }
}

test('ok: exit 0 with version 1 JSON gives a shaped snapshot', async () => {
  const { deps } = baseDeps()
  const result = await runStatus(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.reason, null)
  assert.equal(result.schemaVersion, 1)
  assert.equal(result.shaped.schemaVersion, 1)
  assert.equal(result.shaped.generatedAt, '2026-01-15T10:00:00Z')
  assert.equal(result.shaped.claims[0].issue, 'ZZ-101')
  assert.equal(result.shaped.claims[1].title, null)
  assertNoLeak(result)
})

test('missing-command: absent path and even a spawn ENOENT give missing-command', async () => {
  const absent = baseDeps({ stat: makeStat({ exists: false }) })
  const absentResult = await runStatus(absent.deps)
  assert.equal(absentResult.state, 'missing-command')
  assert.equal(absentResult.shaped, null)
  assert.equal(absent.spawning.calls.length, 0)
  assertNoLeak(absentResult)

  const notExecutable = baseDeps({ stat: makeStat({ executable: false }) })
  const notExecutableResult = await runStatus(notExecutable.deps)
  assert.equal(notExecutableResult.state, 'missing-command')
  assert.equal(notExecutable.spawning.calls.length, 0)

  const spawnError = baseDeps({
    behaviors: (child) => {
      const error = new Error('not found')
      error.code = 'ENOENT'
      child.emit('error', error)
    },
  })
  const spawnResult = await runStatus(spawnError.deps)
  assert.equal(spawnResult.state, 'missing-command')
  assert.equal(spawnResult.shaped, null)
  assertNoLeak(spawnResult)
})

test('timed-out: a child that never exits gets SIGTERM and then SIGKILL', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runStatus(deps)
  await flush()
  assert.equal(spawning.calls.length, 1)
  fakeClock.advance(TIMEOUT_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
  assert.equal(result.durationMs, TIMEOUT_MS)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  assertNoLeak(result)
})

test('bad-output: non-zero exit, non-JSON, oversized output and missing version each have a reason', async () => {
  const exitCode = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'invented stdout secret')
      child.emit('close', 3)
    },
  })
  const exitResult = await runStatus(exitCode.deps)
  assert.equal(exitResult.state, 'bad-output')
  assert.equal(exitResult.reason, 'exit-code')
  assert.equal(exitResult.shaped, null)
  assertNoLeak(exitResult, ['invented stdout secret'])

  const notJson = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'not json')
      child.emit('close', 0)
    },
  })
  const notJsonResult = await runStatus(notJson.deps)
  assert.equal(notJsonResult.state, 'bad-output')
  assert.equal(notJsonResult.reason, 'not-json')

  const notObject = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', '[]')
      child.emit('close', 0)
    },
  })
  const notObjectResult = await runStatus(notObject.deps)
  assert.equal(notObjectResult.state, 'bad-output')
  assert.equal(notObjectResult.reason, 'not-an-object')

  const noVersion = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', '{"generatedAt":"2026-01-15T10:00:00Z"}')
      child.emit('close', 0)
    },
  })
  const noVersionResult = await runStatus(noVersion.deps)
  assert.equal(noVersionResult.state, 'bad-output')
  assert.equal(noVersionResult.reason, 'no-schema-version')

  const tooLarge = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'x'.repeat(MAX_OUTPUT_BYTES + 1))
    },
  })
  const tooLargeResult = await runStatus(tooLarge.deps)
  assert.equal(tooLargeResult.state, 'bad-output')
  assert.equal(tooLargeResult.reason, 'output-too-large')
  assert.deepEqual(tooLarge.spawning.calls[0].signals, ['SIGTERM'])
  tooLarge.fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(tooLarge.spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  assertNoLeak(tooLargeResult)

  const stderrTooLarge = baseDeps({
    behaviors: (child) => {
      child.stderr.emit('data', 'y'.repeat(MAX_OUTPUT_BYTES + 1))
    },
  })
  const stderrResult = await runStatus(stderrTooLarge.deps)
  assert.equal(stderrResult.state, 'bad-output')
  assert.equal(stderrResult.reason, 'output-too-large')
})

test('unsupported-version: schemaVersion 7 reports only the number and no snapshot', async () => {
  const { deps } = baseDeps({
    behaviors: (child) => {
      child.stdout.emit(
        'data',
        JSON.stringify({ schemaVersion: 7, prompt: 'invented prompt text', token: 'invented-secret' }),
      )
      child.emit('close', 0)
    },
  })
  const result = await runStatus(deps)
  assert.equal(result.state, 'unsupported-version')
  assert.equal(result.schemaVersion, 7)
  assert.equal(result.shaped, null)
  assertNoLeak(result, ['invented prompt text', 'invented-secret'])
})

test('resolved path, arguments, clean environment and search path are fixed', async () => {
  const { deps, spawning } = baseDeps()
  await runStatus(deps)
  const record = spawning.calls[0]
  assert.equal(record.command, `${HOME}/.orca/software-factory/bin/status.sh`)
  assert.equal(record.command, STATUS_PATH)
  assert.deepEqual(record.args, ['--json'])
  assert.equal(record.options.shell, false)
  assert.equal(record.options.windowsHide, true)
  assert.equal(record.options.cwd, HOME)
  assert.deepEqual(Object.keys(record.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(record.options.env.HOME, HOME)
  assert.equal(record.options.env.TMPDIR, '/tmp/invented-tmp')
  const dirs = record.options.env.PATH.split(path.delimiter)
  assert.equal(dirs.includes('/opt/homebrew/bin'), true)
  assert.equal(dirs.includes('/Applications/Orca.app/Contents/Resources/bin'), true)
  assert.deepEqual(dirs, EXISTING_DIRS)
  assert.equal(JSON.stringify(record.options.env).includes('invented-secret'), false)

  const relativeTmp = baseDeps({ env: { TMPDIR: 'relative/tmp' } })
  await runStatus(relativeTmp.deps)
  assert.equal(relativeTmp.spawning.calls[0].options.env.TMPDIR, '/tmp')
})

function makeOrca() {
  const handlers = new Map()
  const posts = []
  const logs = []
  return {
    handlers,
    posts,
    logs,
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
  }
}

test('worker single-flight: two concurrent reads spawn once, failures keep lastGood', async () => {
  const orca = makeOrca()
  const fakeClock = makeClock()
  const records = []
  const children = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, signals: [] }
    records.push(record)
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      record.signals.push(signal)
      return true
    }
    children.push(child)
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
  }
  activate(orca, deps)
  const read = orca.handlers.get('status.read')
  const refresh = orca.handlers.get('status.refresh')
  assert.equal(typeof read, 'function')
  assert.equal(typeof refresh, 'function')

  const first = read(null, {})
  const second = read(null, {})
  await flush()
  assert.equal(records.length, 1)
  assert.equal(children.length, 1)

  children[0].stdout.emit('data', JSON.stringify(sample))
  children[0].emit('close', 0)
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.state, 'ok')
  assert.deepEqual(a, b)
  assert.equal(a.snapshot.claims[0].issue, 'ZZ-101')
  assert.equal(a.lastGood.snapshot.claims[0].issue, 'ZZ-101')
  assert.equal(typeof a.readAt, 'string')
  assert.equal(typeof a.lastGood.readAt, 'string')
  assert.equal(orca.posts.length, 1)
  assert.equal(orca.posts[0].event, 'status.changed')
  assert.deepEqual(orca.posts[0].payload, a)
  assert.equal(orca.logs.length, 1)
  assert.match(orca.logs[0], /status ok/)
  assert.match(orca.logs[0], /reason none/)
  assert.match(orca.logs[0], /durationMs \d+/)
  assert.equal(orca.logs[0].includes(STATUS_PATH), false)

  const failed = refresh({ command: '/bin/sh', args: ['-c', 'echo nope'] }, {})
  await flush()
  assert.equal(records.length, 2)
  assert.equal(records[1].command, STATUS_PATH)
  assert.deepEqual(records[1].args, ['--json'])
  children[1].emit('close', 1)
  const failure = await failed
  assert.equal(failure.state, 'bad-output')
  assert.equal(failure.reason, 'exit-code')
  assert.equal(failure.snapshot, null)
  assert.deepEqual(failure.lastGood.snapshot, a.snapshot)
  assert.equal(failure.lastGood.readAt, a.lastGood.readAt)
  assert.equal(orca.posts.length, 2)
  assert.equal(orca.posts[1].payload.state, 'bad-output')
  assert.equal(orca.logs.length, 2)
  assert.match(orca.logs[1], /status bad-output/)
  assert.match(orca.logs[1], /reason exit-code/)
})

test('worker keeps lastGood when an ok read has unreadable null lists', async () => {
  const orca = makeOrca()
  const fakeClock = makeClock()
  const records = []
  const children = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, signals: [] }
    records.push(record)
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      record.signals.push(signal)
      return true
    }
    children.push(child)
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
  }
  activate(orca, deps)
  const read = orca.handlers.get('status.read')

  const goodPromise = read(null, {})
  await flush()
  children[0].stdout.emit('data', JSON.stringify(sample))
  children[0].emit('close', 0)
  const good = await goodPromise
  assert.equal(good.state, 'ok')

  const partialPromise = read(null, {})
  await flush()
  children[1].stdout.emit(
    'data',
    JSON.stringify({
      ...sample,
      repositories: null,
      claims: null,
      ownerQueue: null,
      sweeps: null,
      recent: null,
    }),
  )
  children[1].emit('close', 0)
  const partial = await partialPromise
  assert.equal(partial.state, 'ok')
  assert.equal(partial.snapshot.claims, null)
  assert.equal(partial.snapshot.ownerQueue, null)
  assert.deepEqual(partial.lastGood.snapshot, good.snapshot)
  assert.equal(partial.lastGood.readAt, good.lastGood.readAt)
})
