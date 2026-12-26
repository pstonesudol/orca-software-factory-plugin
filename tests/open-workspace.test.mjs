import assert from 'node:assert/strict'
import test from 'node:test'
import { openTicketWorkspace } from '../worker/open-workspace.mjs'

function hostWith(workspaces, options = {}) {
  const calls = []
  const hostCall = async (method, params) => {
    calls.push({ method, params })
    if (method === 'workspace.list') {
      if (options.listError) throw new Error('list failed')
      if (Object.prototype.hasOwnProperty.call(options, 'listResult')) return options.listResult
      return { workspaces, truncated: options.truncated === true }
    }
    if (method === 'workspace.open') {
      if (options.openError) throw new Error('open failed')
      if (options.openResult !== undefined) return options.openResult
      return { opened: true }
    }
    return null
  }
  return { hostCall, calls }
}

function worktree(overrides = {}) {
  return {
    id: 'workspace-id-secret-1',
    kind: 'worktree',
    name: 'zz-101-welcome-banner',
    path: '/Users/example/orca/workspaces/example-app/zz-101-welcome-banner',
    branch: 'factory/ZZ-101',
    hostId: 'local',
    ...overrides,
  }
}

test('one matching worktree in the ticket repository opens by its own id and the answer is one word', async () => {
  const host = hostWith([worktree()])
  const answer = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'example-app',
    hostCall: host.hostCall,
  })
  assert.equal(answer, 'opened')
  assert.equal(typeof answer, 'string')
  assert.equal(host.calls[0].method, 'workspace.list')
  assert.equal(host.calls[0].params, undefined)
  assert.deepEqual(host.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'workspace-id-secret-1' },
  })
  for (const leaked of [
    'workspace-id-secret-1',
    '/Users/example/secret',
    'zz-101-welcome-banner',
    'factory/ZZ-101',
    'example-app',
  ]) {
    assert.equal(answer.includes(leaked), false)
  }
})

test('a refs/heads prefix on either branch still matches', async () => {
  const host = hostWith([worktree({ branch: 'refs/heads/factory/ZZ-101' })])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: host.hostCall,
    }),
    'opened',
  )
  const host2 = hostWith([worktree({ branch: 'factory/ZZ-101' })])
  assert.equal(
    await openTicketWorkspace({
      branch: 'refs/heads/factory/ZZ-101',
      repository: 'example-app',
      hostCall: host2.hostCall,
    }),
    'opened',
  )
})

test('a folder row, another branch or another repository never matches', async () => {
  const host = hostWith([
    worktree({ id: 'folder-id', kind: 'folder' }),
    worktree({ id: 'other-branch-id', branch: 'factory/ZZ-999' }),
    worktree({
      id: 'other-repo-id',
      path: '/Users/example/orca/workspaces/other-app/zz-101-welcome-banner',
    }),
  ])
  const answer = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'example-app',
    hostCall: host.hostCall,
  })
  assert.equal(answer, 'workspace-missing')
  assert.equal(host.calls.length, 1)
})

test('two matching worktrees in the same repository open nothing and say ambiguous', async () => {
  const host = hostWith([
    worktree({ id: 'local-id', hostId: 'local' }),
    worktree({ id: 'remote-id', hostId: 'ssh:elsewhere', name: 'zz-101-other' }),
  ])
  const answer = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'example-app',
    hostCall: host.hostCall,
  })
  assert.equal(answer, 'workspace-ambiguous')
  assert.equal(host.calls.length, 1)
})

test('a project path that names the repository can match too', async () => {
  const host = hostWith([
    worktree({
      path: '/tmp/short-workspace',
      project: '/Users/example/src/example-app',
    }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: host.hostCall,
    }),
    'opened',
  )
})

test('no match gives workspace-missing, but truncated list gives workspace-unchecked', async () => {
  const missing = hostWith([worktree({ branch: 'factory/ZZ-999' })])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: missing.hostCall,
    }),
    'workspace-missing',
  )
  const truncated = hostWith([], { truncated: true })
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: truncated.hostCall,
    }),
    'workspace-unchecked',
  )
})

test('a missing branch or repository opens nothing, and a refused, throwing or malformed host call gives unavailable', async () => {
  const noBranch = hostWith([worktree()])
  assert.equal(
    await openTicketWorkspace({
      branch: '',
      repository: 'example-app',
      hostCall: noBranch.hostCall,
    }),
    'workspace-missing',
  )
  const noRepo = hostWith([worktree()])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: '',
      hostCall: noRepo.hostCall,
    }),
    'workspace-missing',
  )
  assert.equal(noBranch.calls.length + noRepo.calls.length, 0)

  for (const options of [
    { openError: true },
    { openResult: { opened: false } },
    { openResult: null },
    { listError: true },
    { listResult: null },
    { listResult: { workspaces: 'not a list' } },
  ]) {
    const host = hostWith([worktree()], options)
    assert.equal(
      await openTicketWorkspace({
        branch: 'factory/ZZ-101',
        repository: 'example-app',
        hostCall: host.hostCall,
      }),
      'unavailable',
    )
  }
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: null,
    }),
    'unavailable',
  )
})

test('no answer carries an id, path, name or branch', async () => {
  const cases = [
    hostWith([worktree()]),
    hostWith([worktree()], { openError: true }),
    hostWith([worktree(), worktree({ id: 'other' })]),
    hostWith([], { truncated: true }),
    hostWith([], { truncated: false }),
  ]
  for (const host of cases) {
    const answer = await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: host.hostCall,
    })
    const serialized = JSON.stringify(answer)
    for (const secret of [
      'workspace-id-secret-1',
      '/Users/example/secret',
      'zz-101-welcome-banner',
      'factory/ZZ-101',
      'example-app',
    ]) {
      assert.equal(serialized.includes(secret), false)
    }
  }
})
