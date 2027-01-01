// Pure in-memory title store and timing policy for background `--remote` status
// reads. No I/O and no imports, so every rule is unit testable.

export const MIN_ATTEMPT_GAP_MS = 60_000
export const REFRESH_MS = 300_000

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isKey(value) {
  return typeof value === 'string' && value.length > 0
}

function hasTitle(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function keyPart(value) {
  return typeof value === 'string' ? value : null
}

// A line count belongs to one pull request of one repository for one ticket,
// so a number can never be shown against another pull request or repository.
function countKey(issue, repository, prNumber) {
  return JSON.stringify([issue, keyPart(repository), prNumber])
}

function claimCountKey(claim) {
  if (!isPlainObject(claim) || !isKey(claim.issue)) return null
  if (!isPlainObject(claim.pr)) return null
  const number = claim.pr.number
  if (!Number.isSafeInteger(number) || number < 1) return null
  return countKey(claim.issue, claim.repository, number)
}

export function createTitleStore({ now = Date.now } = {}) {
  const remembered = new Map()
  const rememberedCounts = new Map()
  const attemptedUnknown = new Set()
  let lastAttemptAt = null

  function entryFor(key) {
    let entry = remembered.get(key)
    if (!entry) {
      entry = {}
      remembered.set(key, entry)
    }
    return entry
  }

  function remember(shaped) {
    if (!isPlainObject(shaped)) return
    if (Array.isArray(shaped.claims)) {
      const liveCountKeys = new Set()
      for (const claim of shaped.claims) {
        if (!isPlainObject(claim) || !isKey(claim.issue)) continue
        const hasTitleValue = hasTitle(claim.title)
        const hasLinkValue = typeof claim.issueUrl === 'string' && claim.issueUrl.length > 0
        if (hasTitleValue || hasLinkValue) {
          const entry = entryFor(claim.issue)
          if (hasTitleValue) entry.title = claim.title
          if (hasLinkValue) entry.issueUrl = claim.issueUrl
        }
        const countsKey = claimCountKey(claim)
        if (countsKey === null) continue
        liveCountKeys.add(countsKey)
        const pr = claim.pr
        const additions = isCount(pr.additions) ? pr.additions : null
        const deletions = isCount(pr.deletions) ? pr.deletions : null
        if (additions !== null && deletions !== null) {
          rememberedCounts.set(countsKey, { additions, deletions })
        } else if (pr.state !== null && pr.state !== undefined) {
          // The forge answered. A null state means the forge read failed, so
          // the last known count stays until an answer replaces or clears it.
          rememberedCounts.delete(countsKey)
        }
      }
      for (const key of Array.from(rememberedCounts.keys())) {
        if (!liveCountKeys.has(key)) rememberedCounts.delete(key)
      }
    }
    if (Array.isArray(shaped.ownerQueue)) {
      for (const item of shaped.ownerQueue) {
        if (!isPlainObject(item) || !isKey(item.issue)) continue
        const hasTitleValue = hasTitle(item.title)
        const hasLinkValue = typeof item.url === 'string' && item.url.length > 0
        if (!hasTitleValue && !hasLinkValue) continue
        const entry = entryFor(item.issue)
        if (hasTitleValue) entry.title = item.title
        if (hasLinkValue) entry.url = item.url
      }
    }
  }

  function apply(shaped) {
    if (!isPlainObject(shaped)) return shaped
    const copy = { ...shaped }
    const features = Array.isArray(shaped.features) ? shaped.features : []
    const lineCountsSupported = features.indexOf('line-counts') !== -1
    if (Array.isArray(shaped.claims)) {
      copy.claims = shaped.claims.map((claim) => {
        if (!isPlainObject(claim)) return claim
        const next = { ...claim }
        if (isKey(next.issue)) {
          const entry = remembered.get(next.issue)
          if (entry) {
            if ((next.title === null || next.title === undefined) && hasTitle(entry.title)) {
              next.title = entry.title
            }
            if (
              (next.issueUrl === null || next.issueUrl === undefined) &&
              typeof entry.issueUrl === 'string'
            ) {
              next.issueUrl = entry.issueUrl
            }
          }
        }
        if (lineCountsSupported && isPlainObject(next.pr)) {
          const pr = next.pr
          const unknown =
            (pr.additions === null || pr.additions === undefined) &&
            (pr.deletions === null || pr.deletions === undefined)
          if (unknown) {
            const countsKey = claimCountKey(next)
            const counts = countsKey === null ? null : rememberedCounts.get(countsKey)
            if (counts) {
              next.pr = {
                ...pr,
                additions: counts.additions,
                deletions: counts.deletions,
              }
            }
          }
        }
        return next
      })
    }
    if (Array.isArray(shaped.shipped)) {
      copy.shipped = shaped.shipped.map((row) => {
        if (!isPlainObject(row)) return row
        if (row.title !== null && row.title !== undefined) return row
        if (!isKey(row.issue)) return row
        const entry = remembered.get(row.issue)
        if (!entry || !hasTitle(entry.title)) return row
        return { ...row, title: entry.title }
      })
    }
    if (Array.isArray(shaped.ownerQueue)) {
      copy.ownerQueue = shaped.ownerQueue.map((item) => {
        if (!isPlainObject(item)) return item
        const next = { ...item }
        if (isKey(next.issue)) {
          const entry = remembered.get(next.issue)
          if (entry) {
            if ((next.title === null || next.title === undefined) && hasTitle(entry.title)) {
              next.title = entry.title
            }
            if ((next.url === null || next.url === undefined) && typeof entry.url === 'string') {
              next.url = entry.url
            }
          }
        }
        return next
      })
    }
    return copy
  }

  function collectUnknown(shaped) {
    const unknown = new Set()
    if (!isPlainObject(shaped)) return unknown
    const seen = new Set()
    const known = new Set()
    const note = (ticket) => {
      if (!isPlainObject(ticket) || !isKey(ticket.issue)) return
      seen.add(ticket.issue)
      const cached = remembered.get(ticket.issue)
      if (hasTitle(ticket.title) || (cached && hasTitle(cached.title))) {
        known.add(ticket.issue)
      }
    }
    if (Array.isArray(shaped.claims)) shaped.claims.forEach(note)
    if (Array.isArray(shaped.ownerQueue)) shaped.ownerQueue.forEach(note)
    for (const key of seen) {
      if (!known.has(key)) unknown.add(key)
    }
    return unknown
  }

  function shouldAttempt(shaped, { inFlight = false } = {}) {
    if (inFlight) return false
    const current = now()
    if (lastAttemptAt === null) return true
    const elapsed = current - lastAttemptAt
    if (elapsed < MIN_ATTEMPT_GAP_MS) return false
    if (elapsed >= REFRESH_MS) return true
    for (const key of collectUnknown(shaped)) {
      if (!attemptedUnknown.has(key)) return true
    }
    return false
  }

  function startAttempt() {
    lastAttemptAt = now()
  }

  function completeAttempt(shaped) {
    for (const key of collectUnknown(shaped)) {
      attemptedUnknown.add(key)
    }
  }

  return { remember, apply, shouldAttempt, startAttempt, completeAttempt }
}
