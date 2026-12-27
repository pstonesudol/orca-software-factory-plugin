import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  CARD_OPEN_COMMAND,
  CARD_OPEN_FALLBACK_MS,
  CARD_OPEN_KILL_GRACE_MS,
  CARD_OPEN_STATES,
  CARD_OPEN_TIMEOUT_MS,
  cardLink,
  runOpenCard,
} from '../worker/open-card.mjs'

const HOME = '/home/example'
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
  const { exists = true, executable = true, dirs = EXISTING_DIRS } = options
  return async (target) => {
    if (target === CARD_OPEN_COMMAND) {
      if (!exists) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return {
        isFile: () => true,
        isDirectory: () => false,
        mode: executable ? 0o755 : 0o644,
      }
    }
    if (dirs.includes(target)) return { isFile: () => false, isDirectory: () => true }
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
    platform: 'darwin',
    home: HOME,
    stat: overrides.stat ?? makeStat(),
    spawn: overrides.spawn ?? spawning.spawn,
    clock: fakeClock.clock,
    env: overrides.env ?? { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    killProcess: (pid, signal) => {
      killed.push({ pid, signal })
    },
  }
  return { deps, fakeClock, killed, spawning }
}

const INPUT = { botId: 'factory-lead', number: 42 }
const LINK = 'orca://bot/factory-lead?botItem=42'

function assertNoLeak(result) {
  assert.deepEqual(Object.keys(result), ['state'])
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('/usr/bin/open'), false)
  assert.equal(serialized.includes('orca://'), false)
  assert.equal(serialized.includes('factory-lead'), false)
  assert.equal(CARD_OPEN_STATES.includes(result.state), true)
}

test('cardLink builds Orca card links only from a checked bot id and positive integer', () => {
  assert.equal(cardLink('factory-lead', 42), LINK)
  assert.equal(cardLink('Factory.Lead_1:a-b', 7), 'orca://bot/Factory.Lead_1:a-b?botItem=7')
  for (const badId of [
    '../escape',
    'a/b',
    'a?b',
    'a#b',
    'a&b',
    'a%20b',
    'a b',
    'a..b',
    '',
    '/Users/example',
    42,
    null,
  ]) {
    assert.equal(cardLink(badId, 42), null, `bad id ${JSON.stringify(badId)}`)
  }
  for (const badNumber of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(cardLink('factory-lead', badNumber), null, `bad number ${badNumber}`)
  }
})

test('open card runs one fixed command and one link argument in a clean environment and detached group', async () => {
  const { deps, spawning } = baseDeps()
  const result = await runOpenCard(INPUT, deps)
  assert.deepEqual(result, { state: 'sent' })
  assertNoLeak(result)
  assert.equal(spawning.calls.length, 1)
  const call = spawning.calls[0]
  assert.equal(call.command, '/usr/bin/open')
  assert.deepEqual(call.args, [LINK])
  assert.equal(call.options.cwd, HOME)
  assert.equal(call.options.shell, false)
  assert.equal(call.options.detached, true)
  assert.equal(call.options.stdio, 'ignore')
  assert.equal(call.options.windowsHide, true)
  assert.deepEqual(Object.keys(call.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(call.options.env.HOME, HOME)
  assert.equal(call.options.env.TMPDIR, '/tmp/invented-tmp')
  assert.equal(call.options.env.PATH, EXISTING_DIRS.join(':'))
  assert.equal(JSON.stringify(call.options.env).includes('invented-secret'), false)
})

test('open card refuses a non-zero exit, unknown state and spawn errors', async () => {
  const refused = baseDeps({ behaviors: (child) => child.emit('close', 1) })
  assert.deepEqual(await runOpenCard(INPUT, refused.deps), { state: 'refused' })

  const missingEvent = baseDeps({
    behaviors: (child) => {
      const error = new Error('ENOENT')
      error.code = 'ENOENT'
      child.emit('error', error)
    },
  })
  assert.deepEqual(await runOpenCard(INPUT, missingEvent.deps), { state: 'missing-command' })

  const eaccesEvent = baseDeps({
    behaviors: (child) => {
      const error = new Error('EACCES')
      error.code = 'EACCES'
      child.emit('error', error)
    },
  })
  assert.deepEqual(await runOpenCard(INPUT, eaccesEvent.deps), { state: 'missing-command' })

  const genericEvent = baseDeps({
    behaviors: (child) => {
      const error = new Error('boom /secret')
      child.emit('error', error)
    },
  })
  const generic = await runOpenCard(INPUT, genericEvent.deps)
  assert.deepEqual(generic, { state: 'refused' })
  assertNoLeak(generic)

  const genericThrow = baseDeps({
    spawn: () => {
      throw new Error('boom /secret')
    },
  })
  assert.deepEqual(await runOpenCard(INPUT, genericThrow.deps), { state: 'refused' })

  const eaccesThrow = baseDeps({
    spawn: () => {
      const error = new Error('spawn EACCES')
      error.code = 'EACCES'
      throw error
    },
  })
  assert.deepEqual(await runOpenCard(INPUT, eaccesThrow.deps), { state: 'missing-command' })
})

test('open card reports missing command for a missing or non-executable /usr/bin/open', async () => {
  const missing = baseDeps({ stat: makeStat({ exists: false }) })
  assert.deepEqual(await runOpenCard(INPUT, missing.deps), { state: 'missing-command' })
  assert.equal(missing.spawning.calls.length, 0)

  const notExecutable = baseDeps({ stat: makeStat({ executable: false }) })
  assert.deepEqual(await runOpenCard(INPUT, notExecutable.deps), { state: 'missing-command' })
  assert.equal(notExecutable.spawning.calls.length, 0)
})

test('open card refuses bad input and reports unsupported off macOS without running anything', async () => {
  for (const input of [
    null,
    {},
    { botId: 'factory-lead' },
    { botId: 'factory-lead', number: 0 },
    { botId: 'factory-lead', number: -2 },
    { botId: 'factory-lead', number: 1.5 },
    { botId: 'factory-lead', number: '1' },
    { botId: '../escape', number: 1 },
    { botId: 'a b', number: 1 },
  ]) {
    const { deps, spawning } = baseDeps()
    const result = await runOpenCard(input, deps)
    assert.deepEqual(result, { state: 'unavailable' }, `bad input ${JSON.stringify(input)}`)
    assert.equal(spawning.calls.length, 0)
  }
  const other = baseDeps({ platform: 'linux' })
  assert.deepEqual(await runOpenCard(INPUT, { ...other.deps, platform: 'linux' }), {
    state: 'unsupported',
  })
  const otherCalls = other.spawning.calls.length
  assert.equal(otherCalls, 0)
})

test('open card times out after 10 seconds and sends SIGTERM then SIGKILL to the group', async () => {
  const { deps, fakeClock, killed, spawning } = baseDeps({ behaviors: () => {} })
  const pending = runOpenCard(INPUT, deps)
  await flush()
  fakeClock.advance(CARD_OPEN_TIMEOUT_MS - 1)
  await flush()
  assert.equal(killed.length, 0)
  fakeClock.advance(1)
  await flush()
  assert.deepEqual(killed, [{ pid: -4242, signal: 'SIGTERM' }])
  assert.equal(spawning.calls[0].signals.length, 0)
  fakeClock.advance(CARD_OPEN_KILL_GRACE_MS)
  await flush()
  assert.deepEqual(killed[1], { pid: -4242, signal: 'SIGKILL' })
  fakeClock.advance(CARD_OPEN_FALLBACK_MS)
  await flush()
  const result = await pending
  assert.deepEqual(result, { state: 'timed-out' })
  assertNoLeak(result)
})

test('open card closes as timed-out when the child exits during timeout clean-up', async () => {
  const { deps, fakeClock, spawning, killed } = baseDeps({ behaviors: () => {} })
  const pending = runOpenCard(INPUT, deps)
  await flush()
  fakeClock.advance(CARD_OPEN_TIMEOUT_MS)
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
