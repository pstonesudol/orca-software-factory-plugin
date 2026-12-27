// Pure status bar wording for the Software Factory item. No I/O and no clock of
// its own: the caller passes the payload it already posts to the panel and `now`.

export const STALE_AFTER_MS = 10 * 60 * 1000

const STATUS_BAR_ITEM_ID = 'factory-status'
const TEXT_MAX = 64
const TOOLTIP_MAX = 256

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clamp(value, max) {
  if (value.length <= max) return value
  let cut = value.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut
}

function item(text, tone, tooltip) {
  return {
    id: STATUS_BAR_ITEM_ID,
    text: clamp(text, TEXT_MAX),
    tone,
    tooltip: clamp(tooltip, TOOLTIP_MAX),
  }
}

function usableSnapshot(snapshot) {
  return (
    isPlainObject(snapshot) &&
    isPlainObject(snapshot.limits) &&
    typeof snapshot.limits.slotsUsed === 'number' &&
    Number.isFinite(snapshot.limits.slotsUsed) &&
    typeof snapshot.limits.slots === 'number' &&
    Number.isFinite(snapshot.limits.slots) &&
    Array.isArray(snapshot.claims)
  )
}

function needsOwnerCount(claims) {
  let count = 0
  for (const claim of claims) {
    if (isPlainObject(claim) && claim.needsOwner === true) count += 1
  }
  return count
}

function ownerDataComplete(claims) {
  return claims.every((claim) => {
    if (!isPlainObject(claim)) return false
    if (claim.stage === 'released' || claim.stage === 'done') return true
    return typeof claim.needsOwner === 'boolean'
  })
}

function countText(prefix, snapshot, needsOwner, atLeast) {
  const { slotsUsed, slots } = snapshot.limits
  const verb = needsOwner === 1 ? 'needs' : 'need'
  const qualifier = atLeast === true ? 'at least ' : ''
  return `${prefix} ${slotsUsed}/${slots}, ${qualifier}${needsOwner} ${verb} you`
}

function ownerNeedsInfo(snapshot) {
  const needs = isPlainObject(snapshot.ownerNeeds) ? snapshot.ownerNeeds : null
  if (!needs) return { present: false, state: null, count: null, countKnown: null }
  return {
    present: true,
    state: typeof needs.state === 'string' ? needs.state : null,
    countKnown: typeof needs.countKnown === 'boolean' ? needs.countKnown : null,
    count:
      Number.isSafeInteger(needs.count) && needs.count >= 0 ? needs.count : null,
  }
}

function timeText(value) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function statusBarItemFor(payload, now) {
  const data = isPlainObject(payload) ? payload : {}
  const snapshot = isPlainObject(data.snapshot) ? data.snapshot : null

  if (data.state === 'ok' && usableSnapshot(snapshot)) {
    const needsInfo = ownerNeedsInfo(snapshot)
    if (!ownerDataComplete(snapshot.claims) || needsInfo.countKnown === false) {
      return item(
        'Factory status incomplete',
        'warning',
        'Software Factory status is incomplete; owner data is missing',
      )
    }
    const needsOwner = needsInfo.count !== null ? needsInfo.count : needsOwnerCount(snapshot.claims)
    const generatedAt = snapshot.generatedAt
    const generatedMs = typeof generatedAt === 'string' ? Date.parse(generatedAt) : Number.NaN
    const fresh =
      Number.isFinite(generatedMs) &&
      typeof now === 'number' &&
      Number.isFinite(now) &&
      now - generatedMs <= STALE_AFTER_MS

    if (fresh) {
      const readAt = timeText(data.readAt) ?? generatedAt
      const atLeast = needsInfo.state === 'unreadable'
      let tooltip = `Software Factory status read at ${readAt}; the number counts tickets and questions that need you`
      if (needsInfo.state === 'unreadable') tooltip += '; questions could not be read'
      else if (needsInfo.state === 'unsupported') tooltip += '; questions are not counted'
      return item(
        countText('Factory', snapshot, needsOwner, atLeast),
        needsOwner > 0 ? 'warning' : 'neutral',
        tooltip,
      )
    }

    const when = Number.isFinite(generatedMs) ? generatedAt : 'an unknown time'
    return item(
      'Factory stale',
      'warning',
      `Software Factory status is stale; data generated at ${when}`,
    )
  }

  if (data.state === 'ok') {
    return item('Factory status incomplete', 'warning', 'Software Factory status is incomplete')
  }

  const lastGood = isPlainObject(data.lastGood) ? data.lastGood : null
  if (lastGood && usableSnapshot(lastGood.snapshot)) {
    const lastRead = timeText(lastGood.readAt) ?? 'an unknown time'
    const state = timeText(data.state) ?? 'unavailable'
    return item(
      'Factory stale',
      'warning',
      `Software Factory status ${state}; last good read at ${lastRead}`,
    )
  }

  const state = timeText(data.state) ?? 'unavailable'
  const reason = timeText(data.reason)
  const detail = reason ? `${state} (${reason})` : state
  return item(
    'Factory status unavailable',
    'danger',
    `Software Factory status unavailable: ${detail}`,
  )
}
