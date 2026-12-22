import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from '../worker/main.mjs'

const workspaceContext = {
  workspaceId: 'ws-demo',
  branch: 'factory/DEV-555',
  displayName: 'software-factory-plugin',
  terminals: [],
}

function fakeRunner(mode: { timeoutGh?: boolean; missingGh?: boolean } = {}) {
  const calls: { file: string; args: string[]; options: Record<string, unknown> }[] = []
  const impl = (file: string, args: string[], opts: Record<string, unknown>, callback: (error: unknown, stdout: string, stderr: string) => void) => {
    calls.push({ file, args, options: opts })
    if (file === 'orca') {
      callback(null, 'orca 1.4.318\n', '')
      return
    }
    if (mode.missingGh) {
      callback(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }), '', '')
      return
    }
    if (mode.timeoutGh) {
      callback(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM', code: null }), '', '')
      return
    }
    callback(null, 'gh version 2.40.1\n', '')
  }
  return { impl, calls }
}

test('answers probe-status with both results and updates the status bar count', async () => {
  const runner = fakeRunner()
  main.setProbeRunner(runner.impl)
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': { opened: true },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const status = (await worker.request('probe-status')) as {
      count: number
      probes: { id: string; command: string; result: { status: string; version?: string } }[]
    }
    assert.equal(status.count, 1)
    assert.deepEqual(
      status.probes.map((probe) => [probe.id, probe.command, probe.result]),
      [
        ['orca', 'orca --version', { status: 'found', version: 'orca 1.4.318' }],
        ['gh', 'gh --version', { status: 'found', version: 'gh version 2.40.1' }],
      ],
    )
    assert.equal(runner.calls.length, 2)
    assert.deepEqual(runner.calls.map((call) => [call.file, call.args]), [
      ['orca', ['--version']],
      ['gh', ['--version']],
    ])
    for (const call of runner.calls) {
      assert.equal(call.options.shell, false)
      assert.equal(call.options.timeout, 5000)
    }
    const updates = host.callsOf('statusBar.update') as { id: string; text: string; tone: string }[]
    assert.equal(updates.length, 1)
    assert.equal(updates[0].id, 'probe-count')
    assert.equal(updates[0].text, 'SF 1')
    assert.equal(updates[0].tone, 'success')

    const answer = (await worker.request('open-wide-tab')) as { status: string; message: string }
    assert.equal(answer.status, 'opened')
    assert.match(answer.message, /Opened demo\/dashboard\.sfdemo\.json/)
    assert.deepEqual(host.callsOf('editor.open'), [
      { workspaceId: 'ws-demo', path: 'demo/dashboard.sfdemo.json' },
    ])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('a host refusal comes back as a worded status rather than a throw', async () => {
  main.setProbeRunner(fakeRunner().impl)
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': () => {
        throw hostError('not_permitted', 'editor.open is desktop only')
      },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const answer = (await worker.request('open-wide-tab')) as { status: string; code: string; message: string }
    assert.equal(answer.status, 'refused')
    assert.equal(answer.code, 'not_permitted')
    assert.match(answer.message, /Orca refused to open the wide tab \(not_permitted\)/)
    assert.match(answer.message, /demo\/dashboard\.sfdemo\.json/)
  } finally {
    await worker.deactivate()
  }
})

test('no focused workspace returns a worded no-workspace status', async () => {
  main.setProbeRunner(fakeRunner().impl)
  const host = mockHost({
    results: {
      'workspace.readContext': null,
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const answer = (await worker.request('open-wide-tab')) as { status: string; message: string }
    assert.equal(answer.status, 'no-workspace')
    assert.match(answer.message, /No focused workspace/)
    assert.equal(host.callsOf('editor.open').length, 0)
  } finally {
    await worker.deactivate()
  }
})

test('refresh command bumps the count, stores it and updates the status bar', async () => {
  main.setProbeRunner(fakeRunner().impl)
  const host = mockHost({
    storage: { 'probe-count': 4 },
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': { opened: true },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    let status = (await worker.request('probe-status')) as { count: number }
    assert.equal(status.count, 5)
    assert.deepEqual(host.data().storage, { 'probe-count': 5 })

    const commandResult = await worker.command('software-factory.refresh')
    assert.equal(commandResult, 'Software Factory probe count: 6')
    status = (await worker.request('probe-status')) as { count: number }
    assert.equal(status.count, 6)
    assert.deepEqual(host.data().storage, { 'probe-count': 6 })

    const updates = host.callsOf('statusBar.update') as { id: string; text: string; tone: string }[]
    assert.equal(updates.length, 2)
    assert.equal(updates[0].text, 'SF 5')
    assert.equal(updates[1].text, 'SF 6')

    const refreshed = (await worker.request('probe-status')) as {
      probes: { id: string; result: { status: string } }[]
    }
    assert.equal(refreshed.probes[0].result.status, 'found')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('posts a fresh snapshot to open panels after every completed round', async () => {
  main.setProbeRunner(fakeRunner().impl)
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': { opened: true },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    assert.equal(worker.posts.length, 1)
    const first = worker.posts[0] as {
      event: string
      payload: {
        count: number
        probes: { id: string; result: { status: string; version?: string } }[]
      }
    }
    assert.equal(first.event, 'probe-status')
    assert.equal(first.payload.count, 1)
    assert.deepEqual(
      first.payload.probes.map((probe) => [probe.id, probe.result.status]),
      [
        ['orca', 'found'],
        ['gh', 'found'],
      ],
    )

    const commandResult = await worker.command('software-factory.refresh')
    assert.equal(commandResult, 'Software Factory probe count: 2')
    assert.equal(worker.posts.length, 2)
    const second = worker.posts[1] as { event: string; payload: { count: number } }
    assert.equal(second.event, 'probe-status')
    assert.equal(second.payload.count, 2)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('missing command and timeout reach probe-status as worded results', async () => {
  main.setProbeRunner(fakeRunner({ missingGh: true }).impl)
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': { opened: true },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const status = (await worker.request('probe-status')) as {
      probes: { id: string; result: { status: string } }[]
    }
    assert.equal(status.probes[0].result.status, 'found')
    assert.equal(status.probes[1].result.status, 'not-found')
    const updates = host.callsOf('statusBar.update') as { tone: string }[]
    assert.equal(updates[0].tone, 'warning')
  } finally {
    await worker.deactivate()
  }

  main.setProbeRunner(fakeRunner({ timeoutGh: true }).impl)
  const timeoutHost = mockHost({
    results: {
      'workspace.readContext': workspaceContext,
      'editor.open': { opened: true },
    },
  })
  const timeoutWorker = await mountWorker(main, { host: timeoutHost })
  try {
    const status = (await timeoutWorker.request('probe-status')) as {
      probes: { id: string; result: { status: string } }[]
    }
    assert.equal(status.probes[1].result.status, 'timed-out')
  } finally {
    await timeoutWorker.deactivate()
  }
})
