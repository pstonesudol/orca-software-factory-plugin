import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import activate, { deactivate } from '../worker/index.mjs'
import {
  CLOSE_FALLBACK_MS,
  KILL_GRACE_MS,
  MAX_OUTPUT_BYTES,
  REMOTE_ARGS,
  REMOTE_TIMEOUT_MS,
  TIMEOUT_MS,
  resolveStatusPath,
  runJsonCommand,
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

test('timed-out: the read holds until close, then reports SIGTERM and SIGKILL', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runStatus(deps)
  await flush()
  let settled = false
  pending.then(() => {
    settled = true
  })
  assert.equal(spawning.calls.length, 1)
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  await flush()
  assert.equal(settled, false)
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
  assert.equal(result.durationMs, TIMEOUT_MS)
  assertNoLeak(result)
})

test('the default kill grace stays two seconds and an injected killGraceMs is honoured', async () => {
  assert.equal(KILL_GRACE_MS, 2000)
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  deps.killGraceMs = 30000
  const pending = runStatus(deps)
  await flush()
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(29999)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  spawning.calls[0].child.emit('close', null)
  assert.equal((await pending).state, 'timed-out')
})

test('timed-out: a child that never closes settles through the bounded fallback', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runStatus(deps)
  await flush()
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.equal(settled, false)
  fakeClock.advance(CLOSE_FALLBACK_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
})

test('timeout signals the child process group on POSIX', async () => {
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const childSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      childSignals.push(signal)
      return true
    }
    record.child = child
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  const pending = runStatus(deps)
  await flush()
  assert.equal(records[0].options.detached, true)
  fakeClock.advance(TIMEOUT_MS)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  assert.deepEqual(childSignals, [])
  records[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
})

test('timed-out: the process group is still signalled after the leader exits', async () => {
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    record.child = child
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  const pending = runStatus(deps)
  await flush()
  records[0].child.emit('exit', 0, null)
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  fakeClock.advance(CLOSE_FALLBACK_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
})

test('timed-out: close before kill grace still sends group SIGKILL before settling', async () => {
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    record.child = child
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  const pending = runStatus(deps)
  await flush()
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  records[0].child.emit('exit', null, 'SIGTERM')
  records[0].child.emit('close', null, 'SIGTERM')
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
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
  const tooLargePending = runStatus(tooLarge.deps)
  await flush()
  let tooLargeSettled = false
  tooLargePending.then(() => {
    tooLargeSettled = true
  })
  await flush()
  assert.equal(tooLargeSettled, false)
  assert.deepEqual(tooLarge.spawning.calls[0].signals, ['SIGTERM'])
  tooLarge.spawning.calls[0].child.emit('close', null)
  const tooLargeResult = await tooLargePending
  assert.equal(tooLargeResult.state, 'bad-output')
  assert.equal(tooLargeResult.reason, 'output-too-large')
  assertNoLeak(tooLargeResult)

  const tooLargeFallback = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'x'.repeat(MAX_OUTPUT_BYTES + 1))
    },
  })
  const fallbackPending = runStatus(tooLargeFallback.deps)
  await flush()
  let fallbackSettled = false
  fallbackPending.then(() => {
    fallbackSettled = true
  })
  tooLargeFallback.fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.equal(fallbackSettled, false)
  assert.deepEqual(tooLargeFallback.spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  tooLargeFallback.fakeClock.advance(CLOSE_FALLBACK_MS)
  const fallbackResult = await fallbackPending
  assert.equal(fallbackResult.state, 'bad-output')
  assert.equal(fallbackResult.reason, 'output-too-large')

  const stderrTooLarge = baseDeps({
    behaviors: (child) => {
      child.stderr.emit('data', 'y'.repeat(MAX_OUTPUT_BYTES + 1))
    },
  })
  const stderrPending = runStatus(stderrTooLarge.deps)
  await flush()
  stderrTooLarge.spawning.calls[0].child.emit('close', null)
  const stderrResult = await stderrPending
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

test('remote read uses the same path, fixed remote arguments, clean environment and output limit', async () => {
  const { deps, spawning } = baseDeps({
    behaviors: [
      (child) => {
        child.stdout.emit('data', JSON.stringify(sample))
        child.emit('close', 0)
      },
      (child) => {
        child.stdout.emit('data', 'x'.repeat(MAX_OUTPUT_BYTES + 1))
      },
    ],
  })
  const result = await runStatus({ ...deps, remote: true })
  assert.equal(result.state, 'ok')
  assert.equal(result.shaped.claims[0].issue, 'ZZ-101')
  const record = spawning.calls[0]
  assert.equal(record.command, STATUS_PATH)
  assert.deepEqual(record.args, ['--json', '--remote'])
  assert.deepEqual(record.args, REMOTE_ARGS)
  assert.equal(record.options.shell, false)
  assert.equal(record.options.windowsHide, true)
  assert.equal(record.options.cwd, HOME)
  assert.equal(record.options.detached, true)
  assert.deepEqual(Object.keys(record.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(record.options.env.HOME, HOME)
  assert.equal(record.options.env.TMPDIR, '/tmp/invented-tmp')
  assert.equal(JSON.stringify(record.options.env).includes('invented-secret'), false)
  assertNoLeak(result)

  const tooLargePending = runStatus({ ...deps, remote: true })
  await flush()
  assert.deepEqual(spawning.calls[1].args, ['--json', '--remote'])
  assert.deepEqual(spawning.calls[1].signals, ['SIGTERM'])
  spawning.calls[1].child.emit('close', null)
  const tooLargeResult = await tooLargePending
  assert.equal(tooLargeResult.state, 'bad-output')
  assert.equal(tooLargeResult.reason, 'output-too-large')
})

test('remote read times out at REMOTE_TIMEOUT_MS, not TIMEOUT_MS, and signals the process group', async () => {
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    record.child = child
    return child
  }
  const controller = new AbortController()
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    remote: true,
    signal: controller.signal,
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  const pending = runStatus(deps)
  await flush()
  assert.equal(records.length, 1)
  assert.deepEqual(records[0].args, ['--json', '--remote'])
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [])
  fakeClock.advance(REMOTE_TIMEOUT_MS - TIMEOUT_MS)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  records[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
  assert.equal(result.durationMs, REMOTE_TIMEOUT_MS)
  assertNoLeak(result)
})

test('aborting a running read stops the child process group and settles as aborted', async () => {
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 4321
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    record.child = child
    return child
  }
  const controller = new AbortController()
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    remote: true,
    signal: controller.signal,
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  const pending = runStatus(deps)
  await flush()
  assert.equal(records.length, 1)
  assert.deepEqual(records[0].args, ['--json', '--remote'])
  let settled = false
  pending.then(() => {
    settled = true
  })
  controller.abort()
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(groupSignals, [[-4321, 'SIGTERM']])
  fakeClock.advance(KILL_GRACE_MS)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  records[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'aborted')
  assert.equal(result.reason, 'aborted')
  assert.equal(result.shaped, null)
  assertNoLeak(result)
  fakeClock.advance(CLOSE_FALLBACK_MS)
  assert.deepEqual(groupSignals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
})

test('an already aborted signal spawns no child', async () => {
  const { deps, spawning } = baseDeps()
  const controller = new AbortController()
  controller.abort()
  const result = await runStatus({ ...deps, signal: controller.signal })
  assert.equal(result.state, 'aborted')
  assert.equal(result.reason, 'aborted')
  assert.equal(result.shaped, null)
  assert.equal(spawning.calls.length, 0)
  assertNoLeak(result)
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
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    if (args.includes('--remote')) {
      child.kill = () => true
      return child
    }
    const record = { command, args, options, signals: [] }
    records.push(record)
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
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    if (args.includes('--remote')) {
      child.kill = () => true
      return child
    }
    const record = { command, args, options, signals: [] }
    records.push(record)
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


test('worker deactivate aborts a running background remote read and stops its child process group', async () => {
  const orca = makeOrca()
  const fakeClock = makeClock()
  const records = []
  const groupSignals = []
  const spawn = (command, args, options) => {
    const record = { command, args, options, signals: [], child: null }
    records.push(record)
    const child = new EventEmitter()
    child.pid = 7000 + records.length
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      record.signals.push(signal)
      return true
    }
    record.child = child
    return child
  }
  const deps = {
    home: HOME,
    stat: makeStat(),
    spawn,
    clock: fakeClock.clock,
    env: { TMPDIR: '/tmp/invented-tmp' },
    platform: 'darwin',
    killProcess: (pid, signal) => {
      groupSignals.push([pid, signal])
    },
  }
  activate(orca, deps)
  await flush()
  assert.equal(records.length, 1)
  assert.deepEqual(records[0].args, ['--json'])
  records[0].child.stdout.emit('data', JSON.stringify(sample))
  records[0].child.emit('close', 0)
  await flush()
  assert.equal(records.length, 2)
  assert.deepEqual(records[1].args, ['--json', '--remote'])
  assert.equal(orca.posts.length, 1)

  const remotePid = records[1].child.pid
  deactivate()
  await flush()
  assert.deepEqual(groupSignals, [[-remotePid, 'SIGTERM']])
  records[1].child.emit('close', null)
  await flush()
  assert.deepEqual(groupSignals, [
    [-remotePid, 'SIGTERM'],
    [-remotePid, 'SIGKILL'],
  ])
  assert.equal(orca.posts.length, 1)
  assert.equal(
    orca.logs.some((line) => line.startsWith('titles ')),
    false,
  )
})

test('worker single-flight holds a timed-out read until the child closes', async () => {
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

  const first = read(null, {})
  await flush()
  let firstSettled = false
  first.then(() => {
    firstSettled = true
  })
  fakeClock.advance(TIMEOUT_MS)
  await flush()
  assert.equal(records.length, 1)
  assert.equal(firstSettled, false)
  assert.deepEqual(records[0].signals, ['SIGTERM'])

  const second = refresh(null, {})
  await flush()
  assert.equal(records.length, 1)
  assert.equal(firstSettled, false)

  children[0].emit('close', null)
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.state, 'timed-out')
  assert.deepEqual(a, b)
  assert.equal(records.length, 1)
  assert.equal(orca.posts.length, 1)
  assert.equal(orca.posts[0].payload.state, 'timed-out')

  const third = refresh(null, {})
  await flush()
  assert.equal(records.length, 2)
  children[1].emit('close', 1)
  const failure = await third
  assert.equal(failure.state, 'bad-output')
  assert.equal(failure.reason, 'exit-code')
})

test('exitCodeOnly keeps no stdout, maps 0, 1 and 2 and still enforces the byte cap', async () => {
  for (const code of [0, 1, 2]) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', 'plain text output that is never parsed\n')
        child.stderr.emit('data', 'plain error text\n')
        child.emit('close', code)
      },
    })
    const result = await runJsonCommand({
      ...deps,
      commandPath: STATUS_PATH,
      args: [],
      exitCodeOnly: true,
    })
    assert.equal(result.state, 'ok')
    assert.deepEqual(result.payload, { exitCode: code })
    assert.equal(result.schemaVersion, null)
    assert.equal(JSON.stringify(result).includes('plain text'), false)
  }

  const other = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', '{}')
      child.emit('close', 3)
    },
  })
  const otherResult = await runJsonCommand({
    ...other.deps,
    commandPath: STATUS_PATH,
    args: [],
    exitCodeOnly: true,
  })
  assert.equal(otherResult.state, 'bad-output')
  assert.equal(otherResult.reason, 'exit-code')

  const large = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'x'.repeat(20))
      child.emit('close', 0)
    },
  })
  const pending = runJsonCommand({
    ...large.deps,
    commandPath: STATUS_PATH,
    args: [],
    exitCodeOnly: true,
    maxOutputBytes: 10,
  })
  await flush()
  large.spawning.calls[0].child.emit('close', 0)
  const largeResult = await pending
  assert.equal(largeResult.state, 'bad-output')
  assert.equal(largeResult.reason, 'output-too-large')
})

test('status.cached answers null before any read, returns the settled payload, spawns nothing and leaves a read in flight', async () => {
  const orca = makeOrca()
  const fakeClock = makeClock()
  const records = []
  const children = []
  const spawn = (command, args, options) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    if (args.includes('--remote')) {
      child.kill = () => true
      return child
    }
    const record = { command, args, options, signals: [] }
    records.push(record)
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
  const cached = orca.handlers.get('status.cached')
  const read = orca.handlers.get('status.read')
  assert.equal(typeof cached, 'function')
  assert.equal(typeof read, 'function')

  const first = read(null, {})
  await flush()
  assert.equal(records.length, 1)
  assert.equal(cached(null, {}), null, 'nothing remembered while the first read is in flight')

  children[0].stdout.emit('data', JSON.stringify(sample))
  children[0].emit('close', 0)
  const settled = await first
  assert.equal(settled.state, 'ok')
  const hit = cached(null, {})
  assert.equal(records.length, 1, 'status.cached spawned nothing')
  assert.deepEqual(Object.keys(hit).sort(), Object.keys(settled).sort())
  assert.equal(hit.state, settled.state)
  assert.equal(hit.readAt, settled.readAt)
  assert.deepEqual(hit.snapshot, settled.snapshot)
  assert.deepEqual(hit.lastGood, settled.lastGood)

  const second = read(null, {})
  await flush()
  assert.equal(records.length, 2)
  const whileInFlight = cached(null, {})
  assert.equal(records.length, 2, 'status.cached did not start another read')
  assert.equal(whileInFlight.readAt, settled.readAt)
  children[1].emit('close', 1)
  const failure = await second
  assert.equal(failure.state, 'bad-output')
  assert.equal(orca.posts.length, 2)
})
