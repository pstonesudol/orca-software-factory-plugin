// Finds the workspace for a ticket's factory branch and asks Orca to open it.
// It never builds a workspace id and returns one word only, never an id, path,
// name or branch.

const REFS_HEADS = /^refs\/heads\//

function stripRefsHeads(value) {
  return typeof value === 'string' ? value.replace(REFS_HEADS, '') : value
}

function rowInRepository(row, repository) {
  if (typeof repository !== 'string' || repository.length === 0) return false
  const wanted = repository.toLowerCase()
  if (typeof row.path === 'string') {
    const parts = row.path.split(/[\\/]+/).filter(Boolean)
    if (parts.length >= 2 && parts[parts.length - 2].toLowerCase() === wanted) return true
  }
  if (typeof row.project === 'string') {
    const parts = row.project.split(/[\\/]+/).filter(Boolean)
    if (parts.length >= 1 && parts[parts.length - 1].toLowerCase() === wanted) return true
  }
  return false
}

function isLocalRow(row) {
  if (typeof row.hostId !== 'string' || row.hostId.length === 0) return true
  return row.hostId === 'local'
}

export async function openTicketWorkspace({ branch, repository, hostCall } = {}) {
  if (typeof hostCall !== 'function') return 'unavailable'
  if (typeof branch !== 'string' || branch.length === 0) return 'workspace-missing'

  let listing
  try {
    listing = await hostCall('workspace.list')
  } catch {
    return 'unavailable'
  }
  if (
    !listing ||
    typeof listing !== 'object' ||
    !Array.isArray(listing.workspaces)
  ) {
    return 'unavailable'
  }

  if (listing.truncated === true) return 'workspace-unchecked'

  const wantedBranch = stripRefsHeads(branch)
  const matches = listing.workspaces.filter((row) => {
    if (!row || typeof row !== 'object') return false
    if (row.kind !== 'worktree') return false
    return stripRefsHeads(row.branch) === wantedBranch
  })

  if (matches.length === 0) return 'workspace-missing'

  const local = matches.filter(isLocalRow)
  let candidates = local.length > 0 ? local : matches

  if (candidates.length > 1 && typeof repository === 'string' && repository.length > 0) {
    const inRepository = candidates.filter((row) => rowInRepository(row, repository))
    if (inRepository.length === 1) candidates = inRepository
    else if (inRepository.length > 1) candidates = inRepository
  }

  if (candidates.length !== 1) return 'workspace-ambiguous'

  const row = candidates[0]
  if (typeof row.id !== 'string' || row.id.length === 0) return 'unavailable'

  let opened
  try {
    opened = await hostCall('workspace.open', { workspaceId: row.id })
  } catch {
    return 'unavailable'
  }
  if (!opened || typeof opened !== 'object' || opened.opened !== true) return 'unavailable'
  return 'opened'
}
