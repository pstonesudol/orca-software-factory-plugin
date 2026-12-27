// Pure computation of the "things that need the owner" count and grouping for
// one status snapshot. No I/O and no clock: the caller passes the snapshot.

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownerDataComplete(claims) {
  if (!Array.isArray(claims)) return false
  return claims.every((claim) => {
    if (!isPlainObject(claim)) return false
    if (claim.stage === 'released' || claim.stage === 'done') return true
    return typeof claim.needsOwner === 'boolean'
  })
}

function questionTime(question) {
  if (!question || typeof question.since !== 'string') return Number.POSITIVE_INFINITY
  const ms = Date.parse(question.since)
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY
}

function sortQuestions(list) {
  return list
    .map((question, index) => ({ question, index, time: questionTime(question) }))
    .sort((first, second) => {
      if (first.time !== second.time) return first.time - second.time
      return first.index - second.index
    })
    .map((entry) => entry.question)
}

export function ownerNeedsFor(snapshot) {
  const snap = isPlainObject(snapshot) ? snapshot : {}
  const claims = Array.isArray(snap.claims) ? snap.claims : []
  const countKnown = ownerDataComplete(snap.claims)

  const countedClaimIssues = new Set()
  let countedClaims = 0
  for (const claim of claims) {
    if (!isPlainObject(claim) || claim.needsOwner !== true) continue
    countedClaims += 1
    if (typeof claim.issue === 'string' && claim.issue.length > 0) {
      countedClaimIssues.add(claim.issue)
    }
  }

  const features = Array.isArray(snap.features) ? snap.features : []
  let state
  if (!features.includes('questions')) state = 'unsupported'
  else if (!Array.isArray(snap.questions)) state = 'unreadable'
  else state = 'ok'

  const byIssue = {}
  const unlinked = []
  const orphanIssues = []
  let count = countedClaims
  if (state === 'ok') {
    const grouped = new Map()
    for (const question of snap.questions) {
      if (!isPlainObject(question)) continue
      const issue = typeof question.issue === 'string' && question.issue.length > 0 ? question.issue : null
      if (issue === null) {
        unlinked.push(question)
        count += 1
        continue
      }
      if (!grouped.has(issue)) grouped.set(issue, [])
      grouped.get(issue).push(question)
    }
    for (const [issue, list] of grouped) {
      byIssue[issue] = sortQuestions(list)
      if (!countedClaimIssues.has(issue)) {
        orphanIssues.push(issue)
        count += 1
      }
    }
  }

  return {
    state,
    count,
    countKnown,
    byIssue,
    unlinked: sortQuestions(unlinked),
    orphanIssues,
  }
}
