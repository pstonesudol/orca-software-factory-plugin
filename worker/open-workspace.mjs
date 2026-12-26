// Finds the workspace for a ticket's factory branch and asks Orca to open it.
// It never builds a workspace id and returns one word only, never an id, path,
// name or branch.

const REFS_HEADS = /^refs\/heads\//

function stripRefsHeads(value) {
  return typeof value === 'string' ? value.replace(REFS_HEADS, '') : value
}

function isLocalRow(row) {
  return row.hostId === 'local' || row.hostId === null || row.hostId === undefined
}

export async function openTicketWorkspace({ branch, workspaceName, hostCall } = {}) {
  if (typeof hostCall !== 'function') return 'unavailable'
  if (typeof branch !== 'string' || branch.length === 0) return 'workspace-missing'
  if (typeof workspaceName !== 'string' || workspaceName.length === 0) workspaceName = null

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

  const wantedBranch = stripRefsHeads(branch)
  let matches = listing.workspaces.filter((row) => {
    if (!row || typeof row !== 'object') return false
    if (row.kind !== 'worktree') return false
    return stripRefsHeads(row.branch) === wantedBranch
  })

  const localMatches = matches.filter(isLocalRow)
  if (localMatches.length > 0) matches = localMatches

  if (matches.length > 1) {
    if (workspaceName !== null) {
      const named = matches.filter((row) => row.name === workspaceName)
      if (named.length === 1) matches = named
      else return 'unavailable'
    } else {
      return 'unavailable'
    }
  }

  if (matches.length === 0) {
    return listing.truncated === true ? 'workspace-unchecked' : 'workspace-missing'
  }

  const row = matches[0]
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
