import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import activate from '../worker/index.mjs'
import {
  TAB_ARGS,
  TAB_CLOSE_FALLBACK_MS,
  TAB_KILL_GRACE_MS,
  TAB_PLUGIN_KEY,
  TAB_TIMEOUT_MS,
  WIDE_TAB_FILE,
  orcaCandidates,
  resolveOrcaPath,
  runOpenTab,
} from '../worker/open-tab.mjs'

const HOME = '/home/example'
const ORCA_PATH = '/Applications/Orca.app/Contents/Resources/bin/orca'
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
  let now = 0
  let nextId = 0
  const timers = new Map()
  const clock = {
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
  const { orcaExists = true, orcaExecutable = true, dirs = EXISTING_DIRS } = options
  return async (target) => {
    if (target === ORCA_PATH) {
      if (!orcaExists) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return {
        isFile: () => true,
        isDirectory: () => false,
        mode: orcaExecutable ? 0o755 : 0o644,
      }
    }
    if (dirs.includes(target)) {
      return { isFile: () => false, isDirectory: () => true }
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
    child.pid = 4242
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

function baseDeps(overrides = {}) {
  const fakeClock = makeClock()
  const spawning = makeSpawn(overrides.behaviors ?? ((child) => child.emit('close', 0)))
  const killed = []
  const deps = {
    home: HOME,
    stat: overrides.stat ?? makeStat(),
    spawn: overrides.spawn ?? spawning.spawn,
    clock: fakeClock.clock,
    env: overrides.env ?? { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    killProcess: (pid, signal) => {
      killed.push({ pid, signal })
    },
  }
  return { deps, spawning, fakeClock, killed }
}

function assertNoLeak(result) {
  assert.deepEqual(Object.keys(result), ['state'])
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(WIDE_TAB_FILE), false)
  assert.equal(serialized.includes(ORCA_PATH), false)
  assert.equal(serialized.includes('invented-secret'), false)
}

test('open tab runs one fixed command with fixed arguments and a clean environment', async () => {
  const { deps, spawning, fakeClock } = baseDeps()
  const pending = runOpenTab(deps)
  await flush()
  assert.equal(spawning.calls.length, 1)
  const record = spawning.calls[0]
  assert.equal(record.command, ORCA_PATH)
  assert.deepEqual(record.args, [
    'plugin',
    'open',
    'pstonesudol.software-factory',
    '--editor',
    WIDE_TAB_FILE,
    '--json',
  ])
  assert.equal(record.args, TAB_ARGS)
  assert.equal(Object.isFrozen(TAB_ARGS), true)
  assert.equal(TAB_PLUGIN_KEY, 'pstonesudol.software-factory')
  assert.equal(WIDE_TAB_FILE, fileURLToPath(new URL('../view/software-factory.factoryboard', import.meta.url)))
  assert.equal(record.options.shell, false)
  assert.equal(record.options.cwd, HOME)
  assert.equal(record.options.stdio, 'ignore')
  assert.deepEqual(Object.keys(record.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(record.options.env.HOME, HOME)
  assert.equal(record.options.env.TMPDIR, '/tmp/invented-tmp')
  assert.equal(JSON.stringify(record.options.env).includes('invented-secret'), false)
  const result = await pending
  assert.deepEqual(result, { state: 'opened' })
  assertNoLeak(result)
})

test('open tab falls back to the home Applications Orca path and reports missing-command', async () => {
  const homeOrca = path.join(HOME, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
  assert.deepEqual(orcaCandidates(HOME), [ORCA_PATH, homeOrca])
  const stat = async (target) => {
    if (target === homeOrca) {
      return { isFile: () => true, isDirectory: () => false, mode: 0o755 }
    }
    if (EXISTING_DIRS.includes(target)) return { isFile: () => false, isDirectory: () => true }
    const error = new Error('ENOENT')
    error.code = 'ENOENT'
    throw error
  }
  const { deps, spawning } = baseDeps({ stat })
  const result = await runOpenTab(deps)
  assert.deepEqual(result, { state: 'opened' })
  assert.equal(spawning.calls[0].command, homeOrca)

  const missing = baseDeps({ stat: makeStat({ orcaExists: false }) })
  const missingResult = await runOpenTab(missing.deps)
  assert.deepEqual(missingResult, { state: 'missing-command' })
  assert.equal(missing.spawning.calls.length, 0)
  assert.equal(await resolveOrcaPath(HOME, makeStat({ orcaExists: false })), null)
})

test('open tab classifies refused, missing-command and spawn errors without leaking details', async () => {
  const refused = baseDeps({ behaviors: (child) => child.emit('close', 1) })
  const refusedResult = await runOpenTab(refused.deps)
  assert.deepEqual(refusedResult, { state: 'refused' })
  assertNoLeak(refusedResult)

  const spawnError = baseDeps({
    behaviors: (child) => {
      const error = new Error(`cannot run ${ORCA_PATH}`)
      error.code = 'ENOENT'
      child.emit('error', error)
    },
  })
  const missingSpawn = await runOpenTab(spawnError.deps)
  assert.deepEqual(missingSpawn, { state: 'missing-command' })
  assertNoLeak(missingSpawn)

  const genericError = baseDeps({
    behaviors: (child) => {
      const error = new Error('permission denied at /secret/path')
      error.code = 'EPERM'
      child.emit('error', error)
    },
  })
  const failed = await runOpenTab(genericError.deps)
  assert.deepEqual(failed, { state: 'refused' })
  assertNoLeak(failed)

  const throwing = baseDeps({
    spawn: () => {
      const error = new Error('spawn failed')
      error.code = 'EPERM'
      throw error
    },
  })
  assert.deepEqual(await runOpenTab(throwing.deps), { state: 'refused' })
})

test('open tab requires an executable Orca file and treats spawn EACCES as missing-command', async () => {
  const notExecutable = await runOpenTab(baseDeps({ stat: makeStat({ orcaExecutable: false }) }).deps)
  assert.deepEqual(notExecutable, { state: 'missing-command' })
  assert.equal(await resolveOrcaPath(HOME, makeStat({ orcaExecutable: false })), null)

  const homeOrca = path.join(HOME, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
  const stat = async (target) => {
    if (target === ORCA_PATH) {
      return { isFile: () => true, isDirectory: () => false, mode: 0o644 }
    }
    if (target === homeOrca) {
      return { isFile: () => true, isDirectory: () => false, mode: 0o755 }
    }
    if (EXISTING_DIRS.includes(target)) {
      return { isFile: () => false, isDirectory: () => true, mode: 0o755 }
    }
    const error = new Error('ENOENT')
    error.code = 'ENOENT'
    throw error
  }
  assert.equal(await resolveOrcaPath(HOME, stat), homeOrca)

  const spawnEventEacces = baseDeps({
    behaviors: (child) => {
      const error = new Error('permission denied')
      error.code = 'EACCES'
      child.emit('error', error)
    },
  })
  assert.deepEqual(await runOpenTab(spawnEventEacces.deps), { state: 'missing-command' })

  const spawnThrowEacces = baseDeps({
    spawn: () => {
      const error = new Error('spawn EACCES')
      error.code = 'EACCES'
      throw error
    },
  })
  assert.deepEqual(await runOpenTab(spawnThrowEacces.deps), { state: 'missing-command' })
})

test('open tab times out after 10 seconds, sends SIGTERM then SIGKILL and resolves timed-out', async () => {
  const { deps, fakeClock, killed, spawning } = baseDeps({ behaviors: () => {} })
  const pending = runOpenTab(deps)
  await flush()
  fakeClock.advance(TAB_TIMEOUT_MS - 1)
  await flush()
  assert.equal(killed.length, 0)
  fakeClock.advance(1)
  await flush()
  assert.deepEqual(killed, [{ pid: -4242, signal: 'SIGTERM' }])
  assert.equal(spawning.calls[0].signals.length, 0)
  fakeClock.advance(TAB_KILL_GRACE_MS)
  await flush()
  assert.deepEqual(killed[1], { pid: -4242, signal: 'SIGKILL' })
  fakeClock.advance(TAB_CLOSE_FALLBACK_MS)
  await flush()
  const result = await pending
  assert.deepEqual(result, { state: 'timed-out' })
  assertNoLeak(result)
})

test('open tab closes as timed-out when the child exits during the timeout', async () => {
  const { deps, fakeClock, spawning, killed } = baseDeps({ behaviors: () => {} })
  const pending = runOpenTab(deps)
  await flush()
  fakeClock.advance(TAB_TIMEOUT_MS)
  await flush()
  assert.deepEqual(killed, [{ pid: -4242, signal: 'SIGTERM' }])
  spawning.calls[0].child.emit('close', 0)
  await flush()
  assert.deepEqual(await pending, { state: 'timed-out' })
  assert.deepEqual(killed, [
    { pid: -4242, signal: 'SIGTERM' },
    { pid: -4242, signal: 'SIGKILL' },
  ])
})

function makeWorkerOrca() {
  const handlers = new Map()
  const logs = []
  return {
    handlers,
    logs,
    panels: {
      handle(name, handler) {
        handlers.set(name, handler)
        return { dispose() {} }
      },
      post() {},
    },
    host: { call() {} },
    log(message) {
      logs.push(message)
    },
  }
}

function workerDeps(overrides = {}) {
  return {
    runStatus: async () => ({ state: 'missing-command', reason: 'missing-command', shaped: null }),
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    ...overrides,
  }
}

test('surface.read returns editor or panel from the request context and panel when missing', () => {
  const orca = makeWorkerOrca()
  activate(orca, workerDeps())
  const surface = orca.handlers.get('surface.read')
  assert.equal(typeof surface, 'function')
  assert.equal(surface(null, { panel: { surface: 'editor' } }), 'editor')
  assert.equal(surface({ surface: 'editor' }, { panel: { surface: 'panel' } }), 'panel')
  assert.equal(surface(null, {}), 'panel')
  assert.equal(surface(null, null), 'panel')
  assert.equal(surface(null, { panel: { surface: 'mystery' } }), 'panel')
})

test('tab.open runs one fixed command for two presses at once and returns only a state', async () => {
  const orca = makeWorkerOrca()
  let calls = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const received = []
  const deps = workerDeps({
    runTab: async (value) => {
      calls += 1
      received.push(value)
      await gate
      return { state: 'opened', path: '/secret/path', stdout: 'invented output' }
    },
  })
  activate(orca, deps)
  const open = orca.handlers.get('tab.open')
  const first = open({ command: '/bin/sh', args: ['-c', 'echo bad'] })
  const second = open({ anything: true })
  await flush()
  assert.equal(calls, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, { state: 'opened' })
  assert.deepEqual(b, { state: 'opened' })
  assert.equal(received.length, 1)
  assert.equal(received[0], deps)
  assert.equal(orca.logs.some((line) => line.includes('/secret') || line.includes('invented output')), false)

  const third = await open(null)
  assert.deepEqual(third, { state: 'opened' })
  assert.equal(calls, 2)
})

test('tab.open reports refused for unknown states and thrown runners', async () => {
  const orca = makeWorkerOrca()
  let mode = 'unknown'
  activate(
    orca,
    workerDeps({
      runTab: async () => {
        if (mode === 'throw') throw new Error('boom /secret')
        if (mode === 'missing') return { state: 'missing-command', path: '/secret' }
        if (mode === 'timeout') return { state: 'timed-out' }
        if (mode === 'refused') return { state: 'refused' }
        return { state: 'invented-state', path: '/secret' }
      },
    }),
  )
  const open = orca.handlers.get('tab.open')
  assert.deepEqual(await open(null), { state: 'refused' })
  mode = 'throw'
  assert.deepEqual(await open(null), { state: 'refused' })
  mode = 'missing'
  assert.deepEqual(await open(null), { state: 'missing-command' })
  mode = 'timeout'
  assert.deepEqual(await open(null), { state: 'timed-out' })
  mode = 'refused'
  assert.deepEqual(await open(null), { state: 'refused' })
})
