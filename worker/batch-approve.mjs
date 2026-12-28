// Pure input and output allow-lists for approving several ready changes at
// once. Nothing here spawns a command or reads a file.

export const MAX_BATCH_ENTRIES = 50

const CONFIRMATION_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
const ISSUE_PATTERN = /^[A-Za-z0-9]+-[0-9]+$/
const HEAD_PATTERN = /^[0-9a-f]{40,64}$/
const CONTROL = /[\u0000-\u001f\u007f]/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function onlyKeys(value, keys) {
  const actual = Object.keys(value)
  if (actual.length !== keys.length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function validIssue(value) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    !CONTROL.test(value) &&
    ISSUE_PATTERN.test(value)
  )
}

function refusal(reason) {
  return { ok: false, reason, confirmationId: null, entries: [] }
}

export function validateBatchInput(input) {
  if (!isPlainObject(input)) return refusal('bad-input')
  if (!onlyKeys(input, ['confirmationId', 'entries'])) return refusal('bad-input')
  if (
    typeof input.confirmationId !== 'string' ||
    !CONFIRMATION_ID_PATTERN.test(input.confirmationId)
  ) {
    return refusal('bad-confirmation-id')
  }
  if (!Array.isArray(input.entries)) return refusal('bad-entries')
  if (input.entries.length < 1 || input.entries.length > MAX_BATCH_ENTRIES) {
    return refusal('bad-entries-count')
  }
  const seen = new Set()
  const entries = []
  for (const raw of input.entries) {
    if (!isPlainObject(raw) || !onlyKeys(raw, ['issue', 'head'])) {
      return refusal('bad-entry')
    }
    if (!validIssue(raw.issue)) return refusal('bad-issue')
    if (typeof raw.head !== 'string' || !HEAD_PATTERN.test(raw.head)) {
      return refusal('bad-head')
    }
    if (seen.has(raw.issue)) return refusal('duplicate-issue')
    seen.add(raw.issue)
    entries.push({ issue: raw.issue, head: raw.head })
  }
  return {
    ok: true,
    reason: null,
    confirmationId: input.confirmationId,
    entries,
  }
}

function safeInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

export function batchProgressAnswer(record) {
  if (!isPlainObject(record)) return { state: 'unknown' }
  const confirmationId =
    typeof record.confirmationId === 'string' &&
    CONFIRMATION_ID_PATTERN.test(record.confirmationId)
      ? record.confirmationId
      : null
  if (confirmationId === null) return { state: 'unknown' }
  const running = record.running === true
  const rawEntries = Array.isArray(record.entries) ? record.entries : []
  const entries = []
  for (const raw of rawEntries) {
    if (!isPlainObject(raw) || !validIssue(raw.issue)) continue
    const word =
      typeof raw.word === 'string' && raw.word.length > 0 && raw.word.length <= 64
        ? raw.word
        : null
    entries.push({ issue: raw.issue, word })
  }
  const total = safeInt(record.total) || entries.length
  const done = Math.min(safeInt(record.done), total)
  return {
    state: running ? 'running' : 'done',
    confirmationId,
    running,
    total,
    done,
    entries,
  }
}
