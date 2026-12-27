import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  APPROVE_KILL_GRACE_MS,
  APPROVE_TIMEOUT_MS,
  MAX_APPROVE_OUTPUT_BYTES,
  approveArgs,
  resolveApprovePath,
  runOwnerApprove,
} from '../worker/run-approve.mjs'
import { CLOSE_FALLBACK_MS, MAX_OUTPUT_BYTES } from '../worker/run-status.mjs'

const HOME = '/home/example'
const APPROVE_PATH = resolveApprovePath(HOME)
const HEAD = '0123456789abcdef0123456789abcdef01234567'
const SLUG = 'example-app'
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

function sampleAnswer(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    approved: true,
    changed: false,
    code: 'approved',
    message: 'The approval label was added to the pull request.',
    ticket: 'ZZ-101',
    repository: 'example-org/example-app',
    pullRequest: 42,
    head: HEAD,
    diffSha: '0123456789abcdef',
    labelLeftBehind: false,
    ...overrides,
  }
}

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
  const { exists = true, isFile = true, executable = true, dirs = EXISTING_DIRS } = options
  return async (target) => {
    if (target === APPROVE_PATH) {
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
      else if (next && typeof next === 'object' && 'code' in next) {
        if (next.stdout !== undefined) child.stdout.emit('data', next.stdout)
        child.emit('close', next.code)
      }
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
        child.stdout.emit('data', JSON.stringify(sampleAnswer()))
        child.emit('close', 0)
      }),
  )
  const deps = {
    home: HOME,
    stat: overrides.stat ?? makeStat(),
    spawn: spawning.spawn,
    clock: fakeClock.clock,
    env: overrides.env ?? { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    issue: 'ZZ-101',
    pullRequest: 42,
    head: HEAD,
    repository: SLUG,
    ...overrides.deps,
  }
  return { deps, spawning, fakeClock }
}

test('the command path, timeout, output limit and kill grace are the documented constants', () => {
  assert.equal(APPROVE_PATH, '/home/example/.orca/software-factory/bin/owner-approve.sh')
  assert.equal(APPROVE_TIMEOUT_MS, 120000)
  assert.equal(APPROVE_KILL_GRACE_MS, 30000)
  assert.equal(MAX_APPROVE_OUTPUT_BYTES, MAX_OUTPUT_BYTES)
  assert.equal(MAX_APPROVE_OUTPUT_BYTES, 1000000)
})

test('ok: frozen path and argument order, no shell, clean environment and no --sf', async () => {
  const { deps, spawning } = baseDeps()
  const result = await runOwnerApprove(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.schemaVersion, 1)
  assert.equal(result.shaped.code, 'approved')
  assert.equal(result.shaped.ticket, 'ZZ-101')
  assert.equal(spawning.calls.length, 1)
  const call = spawning.calls[0]
  assert.equal(call.command, APPROVE_PATH)
  assert.deepEqual(call.args, [
    'ZZ-101',
    '--pr',
    '42',
    '--head',
    HEAD,
    '--json',
    '--repo',
    'example-app',
  ])
  assert.equal(call.args.includes('--sf'), false)
  assert.equal(approveArgs('ZZ-101', 42, HEAD, 'example-app').join(' '), call.args.join(' '))
  assert.equal(call.options.shell, false)
  assert.equal(call.options.cwd, HOME)
  assert.deepEqual(Object.keys(call.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(call.options.env.HOME, HOME)
  assert.equal(call.options.env.TMPDIR, '/tmp/invented-tmp')
  assert.equal(JSON.stringify(call.options.env).includes('SECRET_TOKEN'), false)
  assert.equal(JSON.stringify(call.options.env).includes('invented-secret'), false)
  assert.equal(result.shaped.message, undefined)
  assert.equal(JSON.stringify(result).includes('invented command message'), false)
})

test('a bad key, pull request number, commit or slug returns bad-input and spawns nothing', async () => {
  const cases = [
    [{ issue: 'bad key' }, 'invalid-issue'],
    [{ issue: 'ZZ-101\n' }, 'invalid-issue'],
    [{ issue: 'A'.repeat(65) + '-1' }, 'invalid-issue'],
    [{ pullRequest: 0 }, 'invalid-pull-request'],
    [{ pullRequest: -3 }, 'invalid-pull-request'],
    [{ pullRequest: 1.5 }, 'invalid-pull-request'],
    [{ pullRequest: '42' }, 'invalid-pull-request'],
    [{ pullRequest: 1000000 }, 'invalid-pull-request'],
    [{ head: 'abc1234' }, 'invalid-head'],
    [{ head: 'A'.repeat(40) }, 'invalid-head'],
    [{ head: HEAD + 'a'.repeat(25) }, 'invalid-head'],
    [{ head: HEAD + '\n' }, 'invalid-head'],
    [{ head: null }, 'invalid-head'],
    [{ repository: '' }, 'invalid-repository'],
    [{ repository: '-bad' }, 'invalid-repository'],
    [{ repository: 'a/b' }, 'invalid-repository'],
    [{ repository: 'a'.repeat(65) }, 'invalid-repository'],
    [{ repository: null }, 'invalid-repository'],
  ]
  for (const [override, reason] of cases) {
    const { deps, spawning } = baseDeps({ deps: override })
    const result = await runOwnerApprove(deps)
    assert.equal(result.state, 'bad-input', JSON.stringify(override))
    assert.equal(result.reason, reason, JSON.stringify(override))
    assert.equal(spawning.calls.length, 0, JSON.stringify(override))
  }
})

test('ticket text, a title or a reason string in any input cannot change the command or its order', async () => {
  const hostile = 'ZZ-101 --head ffff --repo evil/repo ; rm -rf /'
  const { deps, spawning } = baseDeps()
  deps.title = hostile
  deps.reason = hostile
  deps.message = hostile
  deps.ticketText = hostile
  const result = await runOwnerApprove(deps)
  assert.equal(result.state, 'ok')
  assert.deepEqual(spawning.calls[0].args, [
    'ZZ-101',
    '--pr',
    '42',
    '--head',
    HEAD,
    '--json',
    '--repo',
    'example-app',
  ])
  assert.equal(spawning.calls[0].args.length, 8)
})

test('the 120 second time limit sends SIGTERM then SIGKILL only after 30 seconds and uses the 2 second close fallback', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runOwnerApprove(deps)
  await flush()
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(119999)
  assert.deepEqual(spawning.calls[0].signals, [])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(29999)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  assert.equal(settled, false)
  fakeClock.advance(CLOSE_FALLBACK_MS)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
  assert.equal(result.durationMs, 120000)
})

test('leader closing 1 ms after SIGTERM with a child alive keeps the full 30 second grace before SIGKILL', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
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
  const pending = runOwnerApprove(deps)
  await flush()
  fakeClock.advance(APPROVE_TIMEOUT_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(1)
  spawning.calls[0].child.emit('close', null)
  await flush()
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(APPROVE_KILL_GRACE_MS - 2)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(1)
  assert.deepEqual(signals, [
    [-4321, 'SIGTERM'],
    [-4321, 'SIGKILL'],
  ])
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
})

test('leader closing 1 ms after SIGTERM with an empty process group ends at once without SIGKILL', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const signals = []
  deps.killProcess = (pid, signal) => {
    if (signal === 0) {
      const error = new Error('ESRCH')
      error.code = 'ESRCH'
      throw error
    }
    signals.push([pid, signal])
    return true
  }
  const pending = runOwnerApprove(deps)
  await flush()
  fakeClock.advance(APPROVE_TIMEOUT_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(1)
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(APPROVE_KILL_GRACE_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
})

test('leader closing early stops waiting as soon as the process group is empty before the grace', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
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
    return true
  }
  const pending = runOwnerApprove(deps)
  await flush()
  fakeClock.advance(APPROVE_TIMEOUT_MS + 1)
  spawning.calls[0].child.emit('close', null)
  await flush()
  let settled = false
  pending.then(() => {
    settled = true
  })
  fakeClock.advance(1000)
  assert.equal(settled, false)
  groupAlive = false
  fakeClock.advance(100)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
  fakeClock.advance(APPROVE_KILL_GRACE_MS)
  assert.deepEqual(signals, [[-4321, 'SIGTERM']])
})

test('the 1 MB output limit applies and stops the child', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runOwnerApprove(deps)
  await flush()
  spawning.calls[0].child.stdout.emit('data', 'a'.repeat(MAX_APPROVE_OUTPUT_BYTES + 1))
  await flush()
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(APPROVE_KILL_GRACE_MS)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'bad-output')
  assert.equal(result.reason, 'output-too-large')
})

test('each documented exit code carries its answer JSON and unparseable output is bad-output', async () => {
  const cases = [
    [0, sampleAnswer({ code: 'approved' }), 'ok', 'approved'],
    [0, sampleAnswer({ code: 'already-approved' }), 'ok', 'already-approved'],
    [5, sampleAnswer({ code: 'changed', changed: true, approved: false, ok: false }), 'command-error', 'changed'],
    [4, sampleAnswer({ code: 'claim-busy', approved: false, ok: false }), 'command-error', 'claim-busy'],
    [4, sampleAnswer({ code: 'switch-off', approved: false, ok: false }), 'command-error', 'switch-off'],
    [7, sampleAnswer({ code: 'label-left-behind', approved: false, ok: false, labelLeftBehind: true }), 'command-error', 'label-left-behind'],
    [6, sampleAnswer({ code: 'forge-unreadable', approved: false, ok: false }), 'command-error', 'forge-unreadable'],
    [2, sampleAnswer({ code: 'bad-arguments', approved: false, ok: false }), 'command-error', 'bad-arguments'],
    [3, sampleAnswer({ code: 'policy-unreadable', approved: false, ok: false }), 'command-error', 'policy-unreadable'],
  ]
  for (const [exitCode, payload, state, code] of cases) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify(payload))
        child.emit('close', exitCode)
      },
    })
    const result = await runOwnerApprove(deps)
    assert.equal(result.state, state, `${code} state`)
    assert.equal(result.shaped.code, code, `${code} code`)
  }

  for (const stdout of ['not json', JSON.stringify({ schemaVersion: 1 }), JSON.stringify({ code: 'approved' })]) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', stdout)
        child.emit('close', 0)
      },
    })
    const result = await runOwnerApprove(deps)
    assert.equal(result.state, 'bad-output')
    assert.equal(result.shaped, null)
  }

  const exitOne = baseDeps({
    behaviors: (child) => {
      child.stderr.emit('data', 'jq missing')
      child.emit('close', 1)
    },
  })
  const missing = await runOwnerApprove(exitOne.deps)
  assert.equal(missing.state, 'bad-output')
  assert.equal(missing.reason, 'exit-code')
})

test('a missing or non-executable command spawns nothing and answers missing-command', async () => {
  for (const opts of [{ exists: false }, { executable: false }, { isFile: false }]) {
    const { deps, spawning } = baseDeps({ stat: makeStat(opts) })
    const result = await runOwnerApprove(deps)
    assert.equal(result.state, 'missing-command')
    assert.equal(result.shaped, null)
    assert.equal(spawning.calls.length, 0)
  }
})
