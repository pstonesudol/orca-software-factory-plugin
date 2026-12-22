import assert from 'node:assert/strict'
import test from 'node:test'
import { PROBE_MAX_BUFFER, PROBE_TIMEOUT_MS, PROBES, runProbe } from '../worker/probe.mjs'

function fakeRunner(handler) {
  const calls = []
  const impl = (file, args, options, callback) => {
    calls.push({ file, args, options })
    handler(file, args, options, callback)
  }
  impl.calls = calls
  return impl
}

test('allow-list is exactly the two fixed commands with fixed arguments', () => {
  assert.deepEqual(Object.keys(PROBES).sort(), ['gh', 'orca'])
  assert.equal(Object.keys(PROBES).length, 2)

  assert.equal(PROBES.orca.file, 'orca')
  assert.deepEqual([...PROBES.orca.args], ['--version'])
  assert.equal(PROBES.gh.file, 'gh')
  assert.deepEqual([...PROBES.gh.args], ['--version'])

  assert.ok(Object.isFrozen(PROBES))
  assert.ok(Object.isFrozen(PROBES.orca))
  assert.ok(Object.isFrozen(PROBES.orca.args))
  assert.ok(Object.isFrozen(PROBES.gh))
  assert.ok(Object.isFrozen(PROBES.gh.args))
})

test('runProbe passes shell false, a timeout and the fixed command to execFile', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    callback(null, 'orca 9.9.9\nsecond line\n', '')
  })
  const result = await runProbe('orca', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'found', version: 'orca 9.9.9' })

  assert.equal(runner.calls.length, 1)
  const call = runner.calls[0]
  assert.equal(call.file, 'orca')
  assert.deepEqual(call.args, ['--version'])
  assert.equal(call.options.shell, false)
  assert.equal(call.options.windowsHide, true)
  assert.equal(call.options.timeout, PROBE_TIMEOUT_MS)
  assert.equal(call.options.timeout, 5000)
  assert.equal(call.options.maxBuffer, PROBE_MAX_BUFFER)
  assert.equal(call.options.maxBuffer, 64 * 1024)
})

test('a missing command gives not-found instead of an error', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    const error = Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
    callback(error, '', '')
  })
  const result = await runProbe('orca', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'not-found' })
  assert.equal(runner.calls.length, 1)
})

test('a timeout kill gives timed-out instead of an error', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    const error = Object.assign(new Error('Command failed: gh --version'), {
      killed: true,
      signal: 'SIGTERM',
      code: null,
    })
    callback(error, '', '')
  })
  const result = await runProbe('gh', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'timed-out' })
  assert.equal(runner.calls.length, 1)
})

test('the ETIMEDOUT code also gives timed-out', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    const error = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
    callback(error, '', '')
  })
  const result = await runProbe('gh', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'timed-out' })
})

test('a non-zero exit gives failed with a detail', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    const error = Object.assign(new Error('Command failed'), { code: 1 })
    callback(error, '', 'gh: not logged in\n')
  })
  const result = await runProbe('gh', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'failed', detail: 'gh: not logged in' })
})

test('a clean run gives found with the version line', async () => {
  const runner = fakeRunner((file, args, options, callback) => {
    callback(null, '\ngh version 2.40.1\nhttps://example.invalid\n', '')
  })
  const result = await runProbe('gh', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'found', version: 'gh version 2.40.1' })
})

test('an id outside the allow-list is refused without spawning anything', async () => {
  const runner = fakeRunner(() => {
    throw new Error('should not spawn')
  })
  for (const id of ['rm', 'constructor', '__proto__', 'ORCA', '']) {
    assert.throws(() => runProbe(id, { execFileImpl: runner }), /unknown probe/)
  }
  assert.equal(runner.calls.length, 0)
})

test('a synchronous runner throw gives failed instead of rejecting', async () => {
  const runner = fakeRunner(() => {
    throw new Error('spawn blew up')
  })
  const result = await runProbe('orca', { execFileImpl: runner })
  assert.deepEqual(result, { status: 'failed', detail: 'spawn blew up' })
})
