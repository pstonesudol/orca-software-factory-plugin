import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  MAX_RELEASE_OUTPUT_BYTES,
  RELEASE_KILL_GRACE_MS,
  RELEASE_LIST_ARGS,
  RELEASE_LIST_TIMEOUT_MS,
  RELEASE_TIMEOUT_MS,
  releaseArgs,
  resolveReleasePath,
  runOwnerRelease,
  runReleaseList,
} from '../worker/run-release.mjs'
import { CLOSE_FALLBACK_MS, MAX_OUTPUT_BYTES } from '../worker/run-status.mjs'

const HOME = '/home/example'
const RELEASE_PATH = resolveReleasePath(HOME)
const EXISTING_DIRS = [
  '/opt/homebrew/bin',
  '/Applications/Orca.app/Contents/Resources/bin',
  '/usr/bin',
  '/bin',
]

function sampleList(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    code: 'ok',
    message: 'invented list message',
    generatedAt: '2026-01-15T10:00:00Z',
    releaseEnabled: true,
    blockersComplete: true,
    failedProjects: [],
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
        questionsNote: null,
        releasable: true,
      },
    ],
    ...overrides,
  }
}

function sampleAnswer(overrides = {}) {
  return {
    schemaVersion: 1,
    ok: true,
    changed: true,
    code: 'released',
    message: 'invented release message',
    ticket: 'ZZ-201',
    project: 'Example App',
    steps: { state: 'done', planApproval: 'done', agentReady: 'done' },
    remainingExcludedLabels: [],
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
    if (target === RELEASE_PATH) {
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
        child.stdout.emit('data', JSON.stringify(overrides.payload ?? sampleList()))
        child.emit('close', 0)
      }),
  )
  const deps = {
    home: HOME,
    stat: overrides.stat ?? makeStat(),
    spawn: spawning.spawn,
    clock: fakeClock.clock,
    env: overrides.env ?? { TMPDIR: '/tmp/invented-tmp', SECRET_TOKEN: 'invented-secret' },
    issue: 'ZZ-201',
    ...overrides.deps,
  }
  return { deps, spawning, fakeClock }
}

test('the release command path, argument lists, timeouts, grace and output limit are fixed', () => {
  assert.equal(RELEASE_PATH, '/home/example/.orca/software-factory/bin/owner-release.sh')
  assert.deepEqual(RELEASE_LIST_ARGS, ['list', '--json'])
  assert.equal(Object.isFrozen(RELEASE_LIST_ARGS), true)
  assert.deepEqual(releaseArgs('ZZ-201'), ['release', 'ZZ-201', '--json'])
  assert.equal(RELEASE_LIST_TIMEOUT_MS, 150000)
  assert.equal(RELEASE_TIMEOUT_MS, 180000)
  assert.equal(RELEASE_KILL_GRACE_MS, 30000)
  assert.equal(MAX_RELEASE_OUTPUT_BYTES, 1000000)
  assert.equal(MAX_RELEASE_OUTPUT_BYTES, MAX_OUTPUT_BYTES)
})

test('list runs the frozen list arguments with no shell, clean environment and no --sf', async () => {
  const { deps, spawning } = baseDeps()
  const result = await runReleaseList(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.shaped.code, 'ok')
  assert.equal(result.shaped.tickets[0].key, 'ZZ-201')
  assert.equal(spawning.calls.length, 1)
  const call = spawning.calls[0]
  assert.equal(call.command, RELEASE_PATH)
  assert.deepEqual(call.args, ['list', '--json'])
  assert.equal(call.args.includes('--sf'), false)
  assert.equal(call.options.shell, false)
  assert.equal(call.options.cwd, HOME)
  assert.deepEqual(Object.keys(call.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(call.options.env.HOME, HOME)
  assert.equal(call.options.env.TMPDIR, '/tmp/invented-tmp')
  assert.equal(JSON.stringify(call.options.env).includes('SECRET_TOKEN'), false)
  assert.equal(JSON.stringify(result).includes('invented list message'), false)
})

test('release runs the frozen release arguments with no shell and only the checked key', async () => {
  const { deps, spawning } = baseDeps({
    payload: sampleAnswer(),
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify(sampleAnswer()))
      child.emit('close', 0)
    },
  })
  const result = await runOwnerRelease(deps)
  assert.equal(result.state, 'ok')
  assert.equal(result.shaped.code, 'released')
  assert.equal(spawning.calls.length, 1)
  const call = spawning.calls[0]
  assert.equal(call.command, RELEASE_PATH)
  assert.deepEqual(call.args, ['release', 'ZZ-201', '--json'])
  assert.equal(call.args.includes('--sf'), false)
  assert.equal(call.options.shell, false)
  assert.equal(call.options.cwd, HOME)
  assert.deepEqual(Object.keys(call.options.env).sort(), ['HOME', 'PATH', 'TMPDIR'])
  assert.equal(JSON.stringify(call.options.env).includes('SECRET_TOKEN'), false)
  assert.equal(JSON.stringify(result).includes('invented release message'), false)
})

test('a rejected key returns bad-input before stat or spawn', async () => {
  let statCalls = 0
  const stat = async () => {
    statCalls += 1
    throw new Error('ENOENT')
  }
  for (const issue of [
    'zz-201',
    'ZZ 201',
    'ZZ-201;rm -rf /',
    '$(ZZ-201)',
    '--sf',
    'ZZ-1\n',
    'A'.repeat(63) + '-1',
    null,
    42,
    '',
  ]) {
    const { deps, spawning } = baseDeps({ stat, deps: { issue } })
    const result = await runOwnerRelease(deps)
    assert.equal(result.state, 'bad-input', JSON.stringify(issue))
    assert.equal(result.reason, 'invalid-key', JSON.stringify(issue))
    assert.equal(spawning.calls.length, 0, JSON.stringify(issue))
  }
  assert.equal(statCalls, 0)
})

test('ticket text in unused inputs never changes the release command', async () => {
  const hostile = 'ZZ-201 --sf /tmp ; rm -rf /'
  const { deps, spawning } = baseDeps({
    deps: { title: hostile, project: hostile, state: hostile, message: hostile },
    behaviors: (child) => {
      child.stdout.emit('data', JSON.stringify(sampleAnswer()))
      child.emit('close', 0)
    },
  })
  const result = await runOwnerRelease(deps)
  assert.equal(result.state, 'ok')
  assert.deepEqual(spawning.calls[0].args, ['release', 'ZZ-201', '--json'])
})

test('the list read has a 150 second limit and the default short stop grace', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runReleaseList(deps)
  await flush()
  fakeClock.advance(149999)
  assert.deepEqual(spawning.calls[0].signals, [])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1999)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  fakeClock.advance(CLOSE_FALLBACK_MS)
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
  assert.equal(result.durationMs, 150000)
})

test('a release has a 180 second limit and a 30 second stop grace and uses the close fallback', async () => {
  const { deps, spawning, fakeClock } = baseDeps({ behaviors: () => {} })
  const pending = runOwnerRelease(deps)
  await flush()
  fakeClock.advance(179999)
  assert.deepEqual(spawning.calls[0].signals, [])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(29999)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
  fakeClock.advance(1)
  assert.deepEqual(spawning.calls[0].signals, ['SIGTERM', 'SIGKILL'])
  let settled = false
  pending.then(() => {
    settled = true
  })
  await flush()
  assert.equal(settled, false)
  fakeClock.advance(CLOSE_FALLBACK_MS)
  spawning.calls[0].child.emit('close', null)
  const result = await pending
  assert.equal(result.state, 'timed-out')
  assert.equal(result.reason, 'timeout')
  assert.equal(result.durationMs, 180000)
})

test('the 1 MB output limit applies to both list and release', async () => {
  for (const [runner, extra] of [
    [runReleaseList, {}],
    [runOwnerRelease, { issue: 'ZZ-201' }],
  ]) {
    const { deps, spawning, fakeClock } = baseDeps({
      behaviors: () => {},
      deps: extra,
    })
    const pending = runner(deps)
    await flush()
    spawning.calls[0].child.stdout.emit('data', 'a'.repeat(MAX_RELEASE_OUTPUT_BYTES + 1))
    await flush()
    assert.deepEqual(spawning.calls[0].signals, ['SIGTERM'])
    fakeClock.advance(30000)
    assert.equal(spawning.calls[0].signals.includes('SIGKILL'), true)
    spawning.calls[0].child.emit('close', null)
    const result = await pending
    assert.equal(result.state, 'bad-output')
    assert.equal(result.reason, 'output-too-large')
  }
})

test('list success, failed reads and bad output map to the documented states', async () => {
  const ok = await runReleaseList(
    baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify(sampleList()))
        child.emit('close', 0)
      },
    }).deps,
  )
  assert.equal(ok.state, 'ok')

  const failed = await runReleaseList(
    baseDeps({
      behaviors: (child) => {
        child.stdout.emit(
          'data',
          JSON.stringify(
            sampleList({
              ok: false,
              code: 'linear-unreadable',
              blockersComplete: false,
              failedProjects: ['Example App'],
              tickets: null,
            }),
          ),
        )
        child.emit('close', 6)
      },
    }).deps,
  )
  assert.equal(failed.state, 'command-error')
  assert.equal(failed.reason, 'linear-unreadable')
  assert.deepEqual(failed.shaped.failedProjects, ['Example App'])
  assert.equal(failed.shaped.tickets, null)

  const badShape = await runReleaseList(
    baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify({ schemaVersion: 1, ok: true }))
        child.emit('close', 0)
      },
    }).deps,
  )
  assert.equal(badShape.state, 'command-error')
  assert.equal(badShape.reason, null)
  const missingShape = await runReleaseList(
    baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify({ schemaVersion: 1 }))
        child.emit('close', 0)
      },
    }).deps,
  )
  assert.equal(missingShape.state, 'command-error')

  const notJson = await runReleaseList(
    baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', 'not json')
        child.emit('close', 0)
      },
    }).deps,
  )
  assert.equal(notJson.state, 'bad-output')
})

test('every release exit code maps to its answer state and code', async () => {
  const cases = [
    [0, sampleAnswer({ code: 'released' }), 'ok', 'released'],
    [0, sampleAnswer({ code: 'already-released', changed: false }), 'ok', 'already-released'],
    [7, sampleAnswer({ code: 'partly-released', ok: false }), 'command-error', 'partly-released'],
    [6, sampleAnswer({ code: 'release-failed', ok: false, changed: false }), 'command-error', 'release-failed'],
    [7, sampleAnswer({ code: 'unconfirmed', ok: false, changed: null, steps: { state: 'unknown', planApproval: 'unknown', agentReady: 'unknown' } }), 'command-error', 'unconfirmed'],
    [4, sampleAnswer({ code: 'needs-human', ok: false, changed: false }), 'command-error', 'needs-human'],
    [4, sampleAnswer({ code: 'idea', ok: false, changed: false }), 'command-error', 'idea'],
    [4, sampleAnswer({ code: 'already-started', ok: false, changed: false }), 'command-error', 'already-started'],
    [4, sampleAnswer({ code: 'finished', ok: false, changed: false }), 'command-error', 'finished'],
    [4, sampleAnswer({ code: 'not-owner-ticket', ok: false, changed: false }), 'command-error', 'not-owner-ticket'],
    [4, sampleAnswer({ code: 'unknown-project', ok: false, changed: false }), 'command-error', 'unknown-project'],
    [4, sampleAnswer({ code: 'update-running', ok: false, changed: false }), 'command-error', 'update-running'],
    [4, sampleAnswer({ code: 'switch-off', ok: false, changed: false }), 'command-error', 'switch-off'],
    [2, sampleAnswer({ code: 'bad-arguments', ok: false, changed: false, ticket: null }), 'command-error', 'bad-arguments'],
    [3, sampleAnswer({ code: 'claim-unreadable', ok: false, changed: false }), 'command-error', 'claim-unreadable'],
    [129, sampleAnswer({ code: 'interrupted', ok: false, changed: false }), 'command-error', 'interrupted'],
  ]
  for (const [exitCode, payload, state, code] of cases) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify(payload))
        child.emit('close', exitCode)
      },
    })
    const result = await runOwnerRelease(deps)
    assert.equal(result.state, state, code + ' state')
    assert.equal(result.reason, state === 'ok' ? null : code, code + ' reason')
    assert.equal(result.shaped.code, code, code + ' shaped code')
  }
})

test('a success code on a bad exit, a wrong ticket or a missing ok flag is unclear', async () => {
  const cases = [
    [0, sampleAnswer({ ticket: 'ZZ-202' }), 'ok'],
    [0, sampleAnswer({ ok: false }), 'ok'],
    [0, sampleAnswer({ code: 'released', ok: true }), 'ok'],
    [6, sampleAnswer({ code: 'released', ok: true }), 'command-error'],
    [6, sampleAnswer({ code: 'already-released', ok: true }), 'command-error'],
    [6, sampleAnswer({ code: 'needs-human', ok: false, ticket: 'ZZ-202' }), 'command-error'],
  ]
  for (const [exitCode, payload, state] of cases) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', JSON.stringify(payload))
        child.emit('close', exitCode)
      },
    })
    const result = await runOwnerRelease(deps)
    if (exitCode === 0 && payload.ticket === 'ZZ-202') {
      assert.equal(result.state, 'unclear', JSON.stringify(payload))
    } else if (exitCode === 0 && payload.ok === false) {
      assert.equal(result.state, 'unclear', JSON.stringify(payload))
    } else if (exitCode === 6) {
      assert.equal(result.state, 'unclear', JSON.stringify(payload))
    } else {
      assert.equal(result.state, state, JSON.stringify(payload))
      assert.equal(result.shaped.ok, true)
    }
  }
})

test('malformed release JSON is bad-output with no shaped answer', async () => {
  for (const stdout of [
    'not json',
    JSON.stringify({ schemaVersion: 1, ok: true, code: 'released' }),
    JSON.stringify({ schemaVersion: 1, ok: true, code: 'made-up', remainingExcludedLabels: [] }),
  ]) {
    const { deps } = baseDeps({
      behaviors: (child) => {
        child.stdout.emit('data', stdout)
        child.emit('close', 0)
      },
    })
    const result = await runOwnerRelease(deps)
    assert.equal(result.state, 'bad-output')
    assert.equal(result.shaped, null)
  }
})

test('a missing or non-executable script spawns nothing for both commands', async () => {
  for (const opts of [{ exists: false }, { executable: false }, { isFile: false }]) {
    const list = baseDeps({ stat: makeStat(opts) })
    const listResult = await runReleaseList(list.deps)
    assert.equal(listResult.state, 'missing-command')
    assert.equal(list.spawning.calls.length, 0)
    const release = baseDeps({ stat: makeStat(opts) })
    const releaseResult = await runOwnerRelease(release.deps)
    assert.equal(releaseResult.state, 'missing-command')
    assert.equal(release.spawning.calls.length, 0)
  }
})
