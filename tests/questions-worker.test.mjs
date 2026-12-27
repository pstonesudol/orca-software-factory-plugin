import assert from 'node:assert/strict'
import test from 'node:test'
import { ownerNeedsFor } from '../worker/owner-needs.mjs'
import activate from '../worker/index.mjs'
import { shapeStatus } from '../worker/shape.mjs'

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
}

function makeOrca() {
  const handlers = new Map()
  const logs = []
  const posts = []
  const hostCalls = []
  return {
    handlers,
    logs,
    posts,
    hostCalls,
    panels: {
      handle(name, handler) {
        handlers.set(name, handler)
        return { dispose() {} }
      },
      post(name, payload) {
        posts.push({ name, payload })
      },
    },
    host: {
      call(method, args) {
        hostCalls.push({ method, args })
        return Promise.resolve()
      },
    },
    log(message) {
      logs.push(message)
    },
  }
}

function rawSnapshot(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-02-01T12:00:00Z',
    features: ['ticket-detail', 'merge-line', 'questions'],
    repositories: [],
    claims: [
      {
        issue: 'AA-1',
        kind: 'impl',
        repository: 'alpha',
        stage: 'dev',
        status: 'working',
        needsOwner: false,
      },
    ],
    ownerQueue: [],
    mergeLine: [],
    questions: [
      {
        botId: 'factory-lead',
        number: 41,
        title: 'First question card',
        text: 'What should happen?',
        askCount: 1,
        issue: 'AA-1',
        since: '2026-02-01T11:00:00Z',
      },
      {
        botId: 'factory-lead',
        number: 42,
        title: 'Second question card',
        text: 'Which option?',
        askCount: 2,
        issue: null,
        since: null,
      },
    ],
    sweeps: [],
    recent: [],
    sources: [
      { name: 'factory-files', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
      { name: 'orca', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
      { name: 'orca-questions', state: 'ok', readAt: '2026-02-01T12:00:00Z', message: null },
    ],
    ...overrides,
  }
}

function workerDeps(overrides = {}) {
  return {
    runStatus: async () => ({
      state: 'ok',
      reason: null,
      shaped: shapeStatus(rawSnapshot()),
      schemaVersion: 1,
    }),
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    ...overrides,
  }
}

function shapedSnapshot(overrides = {}) {
  return shapeStatus(rawSnapshot(overrides))
}

test('the worker attaches ownerNeeds to the live snapshot and the last good snapshot', async () => {
  const orca = makeOrca()
  const shaped = shapedSnapshot()
  activate(orca, {
    ...workerDeps(),
    runStatus: async () => ({ state: 'ok', reason: null, shaped, schemaVersion: 1 }),
  })
  await flush()
  await flush()
  const post = orca.posts.find((item) => item.name === 'status.changed')
  assert.ok(post)
  assert.deepEqual(post.payload.snapshot.ownerNeeds, ownerNeedsFor(shaped))
  assert.equal(post.payload.snapshot.ownerNeeds.state, 'ok')
  assert.equal(post.payload.snapshot.ownerNeeds.count, 2)
  assert.deepEqual(post.payload.lastGood.snapshot.ownerNeeds, ownerNeedsFor(shaped))
  assert.equal(orca.hostCalls.some((call) => call.method === 'statusBar.update'), true)
})

test('a null questions list does not stop a good snapshot becoming lastGood', async () => {
  const orca = makeOrca()
  const shaped = shapedSnapshot({ questions: null })
  activate(orca, {
    ...workerDeps(),
    runStatus: async () => ({ state: 'ok', reason: null, shaped, schemaVersion: 1 }),
  })
  await flush()
  await flush()
  const post = orca.posts.find((item) => item.name === 'status.changed')
  assert.ok(post)
  assert.equal(post.payload.snapshot.ownerNeeds.state, 'unreadable')
  assert.ok(post.payload.lastGood)
  assert.equal(post.payload.lastGood.snapshot.ownerNeeds.state, 'unreadable')
})

async function harness(overrides = {}) {
  const orca = makeOrca()
  const cards = []
  let calls = 0
  const deps = {
    ...workerDeps(),
    ...overrides,
  }
  activate(orca, deps)
  await flush()
  await flush()
  return { orca, cards, deps, open: (input) => orca.handlers.get('card.open')(input) }
}

test('card.open checks input strictly and runs nothing for bad input', async () => {
  let calls = 0
  const received = []
  const { orca, open } = await harness({
    runCard: async (input, deps) => {
      calls += 1
      received.push(input)
      return { state: 'sent' }
    },
  })
  for (const input of [
    null,
    undefined,
    'factory-lead',
    [],
    {},
    { botId: 'factory-lead' },
    { number: 41 },
    { botId: 'factory-lead', number: 41, extra: true },
    { botId: '../escape', number: 41 },
    { botId: 'bad/id', number: 41 },
    { botId: 'Factory Lead', number: 41 },
    { botId: 'factory-lead', number: 0 },
    { botId: 'factory-lead', number: -1 },
    { botId: 'factory-lead', number: 41.5 },
    { botId: 'factory-lead', number: '41' },
    { botId: 41, number: 41 },
  ]) {
    const result = await open(input)
    assert.deepEqual(result, { state: 'unavailable' }, `input ${JSON.stringify(input)}`)
  }
  assert.equal(calls, 0)
  assert.equal(received.length, 0)
  assert.equal(orca.logs.filter((line) => line.startsWith('card open ')).length > 0, true)
  assert.equal(orca.logs.some((line) => line.includes('factory-lead') || line.includes('41')), false)
})

test('card.open only opens a card listed in the worker snapshot', async () => {
  let calls = 0
  const { orca, open } = await harness({
    runCard: async () => {
      calls += 1
      return { state: 'sent' }
    },
  })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 99 }), { state: 'not-listed' })
  assert.deepEqual(await open({ botId: 'other-bot', number: 41 }), { state: 'not-listed' })
  assert.equal(calls, 0)
  const log = orca.logs.find((line) => line.startsWith('card open '))
  assert.equal(log, 'card open not-listed')
})

test('card.open checks the card against the current questions when claims are unreadable', async () => {
  const orca = makeOrca()
  let raw = rawSnapshot()
  const runCardInputs = []
  activate(orca, {
    ...workerDeps(),
    runStatus: async () => ({
      state: 'ok',
      reason: null,
      shaped: shapeStatus(raw),
      schemaVersion: 1,
    }),
    runCard: async (input) => {
      runCardInputs.push(input)
      return { state: 'sent' }
    },
  })
  await flush()
  await flush()
  const open = (input) => orca.handlers.get('card.open')(input)
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'sent' })

  raw = rawSnapshot({
    claims: null,
    questions: [
      {
        botId: 'factory-lead',
        number: 43,
        title: 'New question while claims are unreadable',
        text: 'Should this be listed?',
        askCount: 1,
        issue: 'AA-1',
        since: '2026-02-01T11:30:00Z',
      },
    ],
  })
  await orca.handlers.get('status.read')()
  const post = orca.posts.filter((item) => item.name === 'status.changed').pop()
  assert.ok(post)
  assert.equal(post.payload.snapshot.claims, null)
  assert.equal(post.payload.snapshot.ownerNeeds.state, 'ok')

  assert.deepEqual(await open({ botId: 'factory-lead', number: 43 }), { state: 'sent' })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'not-listed' })
  assert.equal(orca.logs.includes('card open sent'), true)
  assert.equal(orca.logs.includes('card open not-listed'), true)
  assert.deepEqual(
    runCardInputs.map((item) => item.number),
    [41, 43],
  )
})

test('card.open falls back to the last good questions when the current questions are unreadable', async () => {
  const orca = makeOrca()
  let raw = rawSnapshot()
  let state = 'ok'
  activate(orca, {
    ...workerDeps(),
    runStatus: async () => ({
      state,
      reason: state === 'ok' ? null : 'timed-out',
      shaped: state === 'ok' ? shapeStatus(raw) : null,
      schemaVersion: 1,
    }),
    runCard: async () => ({ state: 'sent' }),
  })
  await flush()
  await flush()
  const open = (input) => orca.handlers.get('card.open')(input)
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'sent' })

  state = 'bad-output'
  await orca.handlers.get('status.read')()
  const post = orca.posts.filter((item) => item.name === 'status.changed').pop()
  assert.equal(post.payload.snapshot, null)
  assert.ok(post.payload.lastGood)
  assert.equal(post.payload.lastGood.snapshot.questions.length, 2)
  assert.deepEqual(await open({ botId: 'factory-lead', number: 42 }), { state: 'sent' })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 43 }), { state: 'not-listed' })

  raw = rawSnapshot({ questions: null })
  state = 'ok'
  await orca.handlers.get('status.read')()
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'not-listed' })
})

test('card.open needs the questions feature and reports unsupported without it', async () => {
  let calls = 0
  const { orca, open } = await harness({
    runStatus: async () => ({
      state: 'ok',
      reason: null,
      shaped: shapedSnapshot({ features: ['ticket-detail', 'merge-line'] }),
      schemaVersion: 1,
    }),
    runCard: async () => {
      calls += 1
      return { state: 'sent' }
    },
  })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'unsupported' })
  assert.equal(calls, 0)
  assert.equal(orca.logs.includes('card open unsupported'), true)
})

test('card.open reports unsupported on a platform other than macOS', async () => {
  const { orca, open } = await harness({ platform: 'linux' })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'unsupported' })
  assert.equal(orca.logs.includes('card open unsupported'), true)
})

test('card.open shares one command for two presses on the same card and returns only a fixed state', async () => {
  let calls = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const inputs = []
  const { orca, open } = await harness({
    runCard: async (input, deps) => {
      calls += 1
      inputs.push(input)
      await gate
      return { state: 'sent', link: 'orca://bot/factory-lead?botItem=41', path: '/usr/bin/open', output: 'secret' }
    },
  })
  const first = open({ botId: 'factory-lead', number: 41 })
  const second = open({ botId: 'factory-lead', number: 41 })
  await flush()
  assert.equal(calls, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, { state: 'sent' })
  assert.deepEqual(b, { state: 'sent' })
  assert.equal(inputs.length, 1)
  assert.deepEqual(inputs[0], { botId: 'factory-lead', number: 41 })
  assert.equal(orca.logs.includes('card open sent'), true)
  assert.equal(
    orca.logs.some((line) => line.includes('orca://') || line.includes('/usr/bin/open') || line.includes('secret')),
    false,
  )
})

test('card.open runs separate commands for different cards instead of sharing another card flight', async () => {
  let calls = 0
  const inputs = []
  const releases = new Map()
  const { orca, open } = await harness({
    runCard: async (input) => {
      calls += 1
      inputs.push(input)
      return await new Promise((resolve) => {
        releases.set(input.number, resolve)
      })
    },
  })
  const first = open({ botId: 'factory-lead', number: 41 })
  const second = open({ botId: 'factory-lead', number: 42 })
  await flush()
  assert.equal(calls, 2)
  assert.deepEqual(
    inputs.map((item) => item.number).sort(),
    [41, 42],
  )
  releases.get(41)({ state: 'sent' })
  releases.get(42)({ state: 'refused' })
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, { state: 'sent' })
  assert.deepEqual(b, { state: 'refused' })
  assert.equal(orca.logs.includes('card open sent'), true)
  assert.equal(orca.logs.includes('card open refused'), true)
})

test('card.open maps unknown states and thrown runners to unavailable and logs only the state', async () => {
  let mode = 'unknown'
  const { orca, open } = await harness({
    runCard: async () => {
      if (mode === 'throw') throw new Error('boom /secret orca://bot/x?botItem=1')
      if (mode === 'refused') return { state: 'refused' }
      if (mode === 'missing') return { state: 'missing-command' }
      if (mode === 'timeout') return { state: 'timed-out' }
      if (mode === 'notListed') return { state: 'not-listed' }
      return { state: 'opened', path: '/secret' }
    },
  })
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'unavailable' })
  assert.equal(orca.logs.includes('card open unavailable'), true)
  mode = 'throw'
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'unavailable' })
  mode = 'refused'
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'refused' })
  mode = 'missing'
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'missing-command' })
  mode = 'timeout'
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'timed-out' })
  mode = 'notListed'
  assert.deepEqual(await open({ botId: 'factory-lead', number: 41 }), { state: 'not-listed' })
  assert.equal(orca.logs.some((line) => line.includes('/secret') || line.includes('orca://')), false)
  assert.equal(orca.logs.includes('card open refused'), true)
  assert.equal(orca.logs.includes('card open missing-command'), true)
  assert.equal(orca.logs.includes('card open timed-out'), true)
  assert.equal(orca.logs.includes('card open not-listed'), true)
})
