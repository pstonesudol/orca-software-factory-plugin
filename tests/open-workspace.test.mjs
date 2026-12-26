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

test('one matching worktree opens by its own id and the answer is one word', async () => {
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

test('a custom repository slug still opens the one branch match in a different folder', async () => {
  const host = hostWith([
    worktree({
      id: 'custom-slug-workspace',
      path: '/Users/example/orca/workspaces/example-app/zz-101-welcome-banner',
    }),
  ])
  const opened = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'custom-slug',
    hostCall: host.hostCall,
  })
  assert.equal(opened, 'opened')
  assert.deepEqual(host.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'custom-slug-workspace' },
  })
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

test('a folder row or another branch never matches', async () => {
  const host = hostWith([
    worktree({ id: 'folder-id', kind: 'folder' }),
    worktree({ id: 'other-branch-id', branch: 'factory/ZZ-999' }),
  ])
  const answer = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'example-app',
    hostCall: host.hostCall,
  })
  assert.equal(answer, 'workspace-missing')
  assert.equal(host.calls.length, 1)
})

test('one local row plus one remote row opens the local one', async () => {
  const host = hostWith([
    worktree({ id: 'remote-id', hostId: 'ssh:elsewhere', name: 'zz-101-remote' }),
    worktree({ id: 'local-id', hostId: 'local', name: 'zz-101-local' }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: host.hostCall,
    }),
    'opened',
  )
  assert.deepEqual(host.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'local-id' },
  })
})

test('remote rows are used only when no local row matches', async () => {
  const host = hostWith([
    worktree({ id: 'remote-id-1', hostId: 'ssh:one', name: 'zz-101-one' }),
    worktree({ id: 'remote-id-2', hostId: 'ssh:two', name: 'zz-101-two' }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'custom-slug',
      hostCall: host.hostCall,
    }),
    'workspace-ambiguous',
  )
  const singleRemote = hostWith([
    worktree({ id: 'remote-only-id', hostId: 'ssh:one', name: 'zz-101-one' }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'custom-slug',
      hostCall: singleRemote.hostCall,
    }),
    'opened',
  )
  assert.deepEqual(singleRemote.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'remote-only-id' },
  })
})

test('several local branch matches that the repository tells apart open the repository row', async () => {
  const host = hostWith([
    worktree({
      id: 'other-repo-id',
      path: '/Users/example/orca/workspaces/other-app/zz-101-welcome-banner',
      project: '/Users/example/src/other-app',
    }),
    worktree({
      id: 'ticket-repo-id',
      path: '/Users/example/orca/workspaces/example-app/zz-101-welcome-banner',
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
  assert.deepEqual(host.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'ticket-repo-id' },
  })
})

test('a project path can tell several local branch matches apart', async () => {
  const host = hostWith([
    worktree({
      id: 'short-workspace-id',
      path: '/tmp/short-workspace',
      project: '/Users/example/src/other-app',
    }),
    worktree({
      id: 'project-repo-id',
      path: '/tmp/another-short-workspace',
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
  assert.deepEqual(host.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'project-repo-id' },
  })
})

test('several local branch matches the repository cannot tell apart open nothing and say ambiguous', async () => {
  const sameRepository = hostWith([
    worktree({ id: 'local-id', path: '/workspaces/example-app/one' }),
    worktree({ id: 'other-local-id', path: '/workspaces/example-app/two', name: 'zz-101-two' }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'example-app',
      hostCall: sameRepository.hostCall,
    }),
    'workspace-ambiguous',
  )
  assert.equal(sameRepository.calls.length, 1)

  const unrelatedSlug = hostWith([
    worktree({ id: 'local-id', path: '/workspaces/example-app/one' }),
    worktree({ id: 'other-local-id', path: '/workspaces/example-app/two', name: 'zz-101-two' }),
  ])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: 'custom-slug',
      hostCall: unrelatedSlug.hostCall,
    }),
    'workspace-ambiguous',
  )
  assert.equal(unrelatedSlug.calls.length, 1)
})

test('no branch match gives workspace-missing with a complete list and workspace-unchecked with a truncated list', async () => {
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

test('a truncated workspace list opens nothing even when one row matches and answers workspace-unchecked', async () => {
  const host = hostWith([worktree()], { truncated: true })
  const answer = await openTicketWorkspace({
    branch: 'factory/ZZ-101',
    repository: 'example-app',
    hostCall: host.hostCall,
  })
  assert.equal(answer, 'workspace-unchecked')
  assert.equal(host.calls.length, 1)
  assert.equal(host.calls[0].method, 'workspace.list')
  assert.equal(host.calls.some((call) => call.method === 'workspace.open'), false)
})

test('a missing branch opens nothing, and missing repository no longer blocks a branch match', async () => {
  const noBranch = hostWith([worktree()])
  assert.equal(
    await openTicketWorkspace({
      branch: '',
      repository: 'example-app',
      hostCall: noBranch.hostCall,
    }),
    'workspace-missing',
  )
  assert.equal(noBranch.calls.length, 0)

  const noRepo = hostWith([worktree()])
  assert.equal(
    await openTicketWorkspace({
      branch: 'factory/ZZ-101',
      repository: '',
      hostCall: noRepo.hostCall,
    }),
    'opened',
  )
  assert.deepEqual(noRepo.calls[1], {
    method: 'workspace.open',
    params: { workspaceId: 'workspace-id-secret-1' },
  })
})

test('a refused, throwing or malformed host call gives unavailable', async () => {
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
    hostWith([
      worktree({ id: 'local-id' }),
      worktree({ id: 'remote-id', hostId: 'ssh:elsewhere' }),
    ]),
    hostWith([worktree(), worktree({ id: 'other', hostId: 'ssh:elsewhere' })]),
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
      'local-id',
      'remote-id',
      '/Users/example/secret',
      'zz-101-welcome-banner',
      'factory/ZZ-101',
      'example-app',
    ]) {
      assert.equal(serialized.includes(secret), false)
    }
  }
})
