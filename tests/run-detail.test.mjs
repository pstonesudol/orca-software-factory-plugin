import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  DETAIL_TIMEOUT_MS,
  MAX_DETAIL_OUTPUT_BYTES,
  REMOTE_DETAIL_TIMEOUT_MS,
  detailArgs,
  resolveDetailPath,
  runTicketDetail,
} from '../worker/run-detail.mjs'
import { KILL_GRACE_MS, CLOSE_FALLBACK_MS } from '../worker/run-status.mjs'

const HOME = '/home/example'
const DETAIL_PATH = resolveDetailPath(HOME)
const sample = {
  schemaVersion: 1,
  generatedAt: '2026-01-15T10:00:00Z',
  issue: 'ZZ-101',
  repository: 'example-app',
  stage: 'dev',
  sessions: [
    {
      dispatchId: 'ctx_sample_101a',
      role: 'developer',
      stage: 'dev',
      model: 'example-provider/example-model',
      startedAt: '2026-01-15T09:30:00Z',
      running: 'yes',
    },
  ],
  sessionsOmitted: 0,
  sessionHistory: { state: 'complete' },
  error: null,
}
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
}

function flushRounds(rounds = 20) {
  let pending = Promise.resolve()
  for (let index = 0; index < rounds; index += 1) {
    pending = pending.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return pending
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
  const { exists = true, isFile = true, executable = true, dirs = EXISTING_DIRS } = options
  return async (target) => {
    if (target === DETAIL_PATH) {
      if (!exists) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return { isFile: () => isFile, isDirectory: () => false, mode: executable ? 0o755 : 0o644 }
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

function baseDeps(overrides = {}) {
  const fakeClock = makeClock()
  const spawning = makeSpawn(
    overrides.behaviors ??
      ((child) => {
        child.stdout.emit('data', JSON.stringify(sample))
        child.emit('close', 0)
      }),
  )
  const killed = []
  const deps = {
    home: HOME,
    issue: Object.prototype.hasOwnProperty.call(overrides, 'issue')
      ? overrides.issue
      : 'ZZ-101',
    repository: overrides.repository,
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

test('detail read uses a fixed path, frozen argument order and a clean environment', async () => {
  const { deps, spawning } = baseDeps()
  const result = await runTicketDetail(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.shaped.issue, 'ZZ-101')
  assert.equal(result.shaped.sessions[0].dispatchId, 'ctx_sample_101a')
  assert.equal(spawning.calls.length, 1)

  const record = spawning.calls[0]
  assert.equal(record.command, DETAIL_PATH)
  assert.equal(record.command, `${HOME}/.orca/software-factory/bin/ticket-detail.sh`)
  assert.deepEqual(record.args, ['ZZ-101', '--json'])
  assert.deepEqual(detailArgs('ZZ-101'), ['ZZ-101', '--json'])
  assert.equal(record.options.shell, false)
  assert.equal(record.options.windowsHide, true)
  assert.equal(record.options.detached, true)
  assert.equal(record.options.cwd, HOME)
  assert.deepEqual(Object.keys(record.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(JSON.stringify(record.options.env).includes('invented-secret'), false)
  assert.equal(record.options.timeoutMs, undefined)
})

test('repository adds --repo only when a valid repository slug is given', async () => {
  const { deps, spawning } = baseDeps({ repository: 'example-app' })
  await runTicketDetail(deps)
  assert.deepEqual(spawning.calls[0].args, ['ZZ-101', '--json', '--repo', 'example-app'])
  assert.deepEqual(detailArgs('ZZ-101', 'example-app'), ['ZZ-101', '--json', '--repo', 'example-app'])
  assert.deepEqual(detailArgs('ZZ-101', null), ['ZZ-101', '--json'])
})

test('invalid issue keys and repository slugs are rejected before any child starts', async () => {
  const badIssues = [
    '',
    'ZZ-',
    'ZZ-101; rm -rf /',
    'ZZ-101 --repo evil',
    '../ZZ-101',
    'ZZ-101\n',
    'A'.repeat(70) + '-1',
    null,
    42,
  ]
  for (const issue of badIssues) {
    const { deps, spawning } = baseDeps({ issue })
    const result = await runTicketDetail(deps)
    assert.equal(result.state, 'bad-input')
    assert.equal(result.reason, 'invalid-issue')
    assert.equal(spawning.calls.length, 0)
  }
  const badRepos = [
    '',
    '-start',
    'bad slug',
    'repo/name',
    '../repo',
    'repo;echo hi',
    'R'.repeat(70),
    42,
  ]
  for (const repository of badRepos) {
    const { deps, spawning } = baseDeps({ repository })
    const result = await runTicketDetail(deps)
    assert.equal(result.state, 'bad-input')
    assert.equal(result.reason, 'invalid-repository')
    assert.equal(spawning.calls.length, 0)
  }
})

test('no page value reaches the arguments or the environment', async () => {
  const { deps, spawning } = baseDeps({
    issue: 'ZZ-101',
    repository: 'example-app',
    env: { TMPDIR: '/tmp/invented-tmp', PAGE_INPUT: 'page-value-secret' },
  })
  await runTicketDetail(deps)
  const record = spawning.calls[0]
  assert.deepEqual(record.args, ['ZZ-101', '--json', '--repo', 'example-app'])
  assert.equal(JSON.stringify(record.options.env).includes('page-value-secret'), false)
  assert.equal(JSON.stringify(record.args).includes('page-value-secret'), false)
})

test('missing command, bad output and unsupported version keep the status outcomes', async () => {
  const missing = baseDeps({ stat: makeStat({ exists: false }) })
  const missingResult = await runTicketDetail(missing.deps)
  assert.equal(missingResult.state, 'missing-command')
  assert.equal(missingResult.reason, 'missing-command')
  assert.equal(missing.spawning.calls.length, 0)

  const notExecutable = baseDeps({ stat: makeStat({ executable: false }) })
  assert.equal((await runTicketDetail(notExecutable.deps)).state, 'missing-command')

  const notJson = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'not json')
      child.emit('close', 0)
    },
  })
  const notJsonResult = await runTicketDetail(notJson.deps)
  assert.equal(notJsonResult.state, 'bad-output')
  assert.equal(notJsonResult.reason, 'not-json')

  const exitCode = baseDeps({
    behaviors: (child) => child.emit('close', 1),
  })
  assert.equal((await runTicketDetail(exitCode.deps)).reason, 'exit-code')

  const oversized = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', Buffer.alloc(MAX_DETAIL_OUTPUT_BYTES + 1, 0x61))
    },
  })
  const oversizedPending = runTicketDetail(oversized.deps)
  await flushRounds()
  assert.deepEqual(oversized.killed, [{ pid: -4321, signal: 'SIGTERM' }])
  oversized.fakeClock.advance(KILL_GRACE_MS)
  await flushRounds()
  assert.deepEqual(oversized.killed, [
    { pid: -4321, signal: 'SIGTERM' },
    { pid: -4321, signal: 'SIGKILL' },
  ])
  oversized.fakeClock.advance(CLOSE_FALLBACK_MS)
  const oversizedResult = await oversizedPending
  assert.equal(oversizedResult.state, 'bad-output')
  assert.equal(oversizedResult.reason, 'output-too-large')

  const unsupported = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify({ ...sample, schemaVersion: 7 }))
      child.emit('close', 0)
    },
  })
  const unsupportedResult = await runTicketDetail(unsupported.deps)
  assert.equal(unsupportedResult.state, 'unsupported-version')
  assert.equal(unsupportedResult.schemaVersion, 7)
  assert.equal(unsupportedResult.shaped, null)

  const badShape = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify({ ...sample, issue: '/Users/example/secret' }))
      child.emit('close', 0)
    },
  })
  const badShapeResult = await runTicketDetail(badShape.deps)
  assert.equal(badShapeResult.state, 'ok')
  assert.equal(badShapeResult.shaped.issue, null)

  const rejectedShape = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify({ schemaVersion: 2 }))
      child.emit('close', 0)
    },
  })
  assert.equal((await runTicketDetail(rejectedShape.deps)).state, 'unsupported-version')
})

test('real non-zero exits carry the script error JSON and bad error output fails', async () => {
  const cases = [
    [1, 'factory-unreadable'],
    [3, 'not-found'],
    [4, 'ambiguous'],
  ]
  for (const [code, errorCode] of cases) {
    const payload = {
      schemaVersion: 1,
      generatedAt: '2026-01-15T10:00:00Z',
      error: {
        code: errorCode,
        message: 'invented error message /Users/example/secret',
        repositories: errorCode === 'ambiguous' ? ['example-app', 'other-app'] : null,
      },
    }
    const run = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify(payload))
        child.stderr.emit('data', 'invented error message /Users/example/secret')
        child.emit('close', code)
      },
    })
    const result = await runTicketDetail(run.deps)
    assert.equal(result.state, 'command-error')
    assert.equal(result.reason, errorCode)
    assert.equal(result.schemaVersion, 1)
    assert.deepEqual(result.shaped.error, { code: errorCode })
    assert.equal(JSON.stringify(result).includes('/Users/example/secret'), false)
  }

  const unknownExit = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify({ schemaVersion: 1, error: { code: 'not-found' } }))
      child.emit('close', 2)
    },
  })
  const unknownResult = await runTicketDetail(unknownExit.deps)
  assert.equal(unknownResult.state, 'command-error')
  assert.equal(unknownResult.reason, 'not-found')

  const badErrorJson = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', 'not json')
      child.emit('close', 3)
    },
  })
  const badErrorResult = await runTicketDetail(badErrorJson.deps)
  assert.equal(badErrorResult.state, 'bad-output')
  assert.equal(badErrorResult.reason, 'exit-code')

  const noError = baseDeps({
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify({ schemaVersion: 1, issue: 'ZZ-101' }))
      child.emit('close', 3)
    },
  })
  const noErrorResult = await runTicketDetail(noError.deps)
  assert.equal(noErrorResult.state, 'bad-output')
  assert.equal(noErrorResult.reason, 'exit-code')
})

test('detail timeout has the 20 second limit, signals the group and holds until close', async () => {
  const { deps, spawning, fakeClock, killed } = baseDeps({
    behaviors: () => {},
  })
  const pending = runTicketDetail(deps)
  await flushRounds()
  assert.equal(DETAIL_TIMEOUT_MS, 20000)
  assert.equal(spawning.calls.length, 1)
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(DETAIL_TIMEOUT_MS - 1)
  await flush()
  assert.equal(settled, false)
  fakeClock.advance(1)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(killed, [{ pid: -4321, signal: 'SIGTERM' }])
  fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.deepEqual(killed, [
    { pid: -4321, signal: 'SIGTERM' },
    { pid: -4321, signal: 'SIGKILL' },
  ])
  assert.equal(settled, false)
  fakeClock.advance(CLOSE_FALLBACK_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.shaped, null)
  assert.equal(result.durationMs, DETAIL_TIMEOUT_MS)
})

test('the remote detail read uses the frozen --remote argument list and the 60 second limit', async () => {
  assert.deepEqual(detailArgs('ZZ-101', null, true), ['ZZ-101', '--json', '--remote'])
  assert.deepEqual(detailArgs('ZZ-101', 'example-app', true), [
    'ZZ-101',
    '--json',
    '--remote',
    '--repo',
    'example-app',
  ])
  assert.deepEqual(detailArgs('ZZ-101', undefined, false), ['ZZ-101', '--json'])

  const local = baseDeps()
  await runTicketDetail(local.deps)
  assert.deepEqual(local.spawning.calls[0].args, ['ZZ-101', '--json'])

  const { deps, spawning, fakeClock, killed } = baseDeps({
    repository: 'example-app',
    behaviors: () => {},
  })
  deps.remote = true
  const pending = runTicketDetail(deps)
  await flushRounds()
  assert.deepEqual(spawning.calls[0].args, [
    'ZZ-101',
    '--json',
    '--remote',
    '--repo',
    'example-app',
  ])
  assert.equal(spawning.calls[0].options.shell, false)
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(REMOTE_DETAIL_TIMEOUT_MS - 1)
  await flush()
  assert.equal(settled, false)
  fakeClock.advance(1)
  await flush()
  assert.equal(settled, false)
  assert.deepEqual(killed, [{ pid: -4321, signal: 'SIGTERM' }])
  fakeClock.advance(KILL_GRACE_MS)
  await flush()
  assert.deepEqual(killed, [
    { pid: -4321, signal: 'SIGTERM' },
    { pid: -4321, signal: 'SIGKILL' },
  ])
  fakeClock.advance(CLOSE_FALLBACK_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.durationMs, REMOTE_DETAIL_TIMEOUT_MS)
  assert.equal(REMOTE_DETAIL_TIMEOUT_MS, 60000)
  assert.equal(DETAIL_TIMEOUT_MS, 20000)
})

test('the remote detail read passes an abort signal through to the process group', async () => {
  const controller = new AbortController()
  const { deps, spawning, killed } = baseDeps({ behaviors: () => {} })
  deps.remote = true
  deps.signal = controller.signal
  const pending = runTicketDetail(deps)
  await flushRounds()
  assert.equal(spawning.calls.length, 1)
  controller.abort()
  await flushRounds()
  assert.deepEqual(killed, [{ pid: -4321, signal: 'SIGTERM' }])
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'aborted')

  const already = new AbortController()
  already.abort()
  const pre = baseDeps({ behaviors: () => {} })
  pre.deps.remote = true
  pre.deps.signal = already.signal
  const preResult = await runTicketDetail(pre.deps)
  assert.equal(preResult.state, 'aborted')
  assert.equal(pre.spawning.calls.length, 0)
})
